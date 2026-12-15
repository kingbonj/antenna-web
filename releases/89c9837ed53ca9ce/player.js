import {icon} from "./ui.js?v=10";
import {stationStreams, stationWebsite} from "./sources.js?v=11";
import {decodeChip} from "./chiptunes.js?v=12";
import {offlineEpisode} from "./offline.js?v=4";
import {connectChipOutput, prepareChipOutput} from "./chip-playback.js?v=1";
import {radioSongReader} from "./radio-metadata.js?v=2";

const stationStartTimeout = 10000;
const radioSongInterval = 30000;
const el = (id) => document.getElementById(id);

export function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const elapsed = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(elapsed / 60);
  return `${minutes}:${String(elapsed % 60).padStart(2, "0")}`;
}

export class Player {
  constructor({volume, changed, notify, downloaded, copy, favorite, remember, played, presentationChanged = () => {}}) {
    this.audio = el("audio");
    this.audio.volume = volume;
    this.changed = changed;
    this.presentationChanged = presentationChanged;
    this.notify = notify;
    this.downloaded = downloaded;
    this.remember = remember;
    this.played = played;
    this.track = null;
    this.queue = [];
    this.request = 0;
    this.playedRequest = -1;
    this.stationEntry = null;
    this.currentSong = null;
    this.radioMonitor = null;
    this.pauseCount = 0;
    this.blobUrl = "";
    this.radioStart = null;
    this.radioSource = "";
    this.radioInfo = null;
    this.pendingChip = null;
    this.chipStream = null;
    this.playButton = el("play-pause");
    this.stationLink = el("station-website");
    el("volume").value = volume;
    el("volume").addEventListener("input", (event) => this.setVolume(Number(event.target.value)));
    el("mute").addEventListener("click", () => {
      this.audio.muted = !this.audio.muted;
      this.updateMute();
    });
    this.playButton.addEventListener("click", () => this.toggle());
    el("previous").addEventListener("click", () => this.skip(-1));
    el("next").addEventListener("click", () => this.skip(1));
    el("copy-track").addEventListener("click", () => this.track && copy(this.track));
    el("player-favorite").addEventListener("click", (event) => {
      if (this.track && !event.currentTarget.hidden) favorite(this.track);
    });
    el("position").addEventListener("input", (event) => this.seek(Number(event.target.value)));
    for (const event of ["play","pause","ended","playing"]) this.audio.addEventListener(event, () => this.updateControls());
    for (const event of ["durationchange","timeupdate","loadedmetadata"]) this.audio.addEventListener(event, () => this.updateTime());
    this.audio.addEventListener("waiting", () => { if (!this.radioStart && !this.audio.paused) this.status("Buffering…"); });
    this.audio.addEventListener("playing", () => this.onPlaying());
    this.audio.addEventListener("pause", () => { if (this.audio.paused) this.stopRadioMonitor(); });
    this.audio.addEventListener("ended", () => {
      if (this.audio.ended && !this.chipStream) this.onEnded();
    });
    this.audio.addEventListener("error", () => {
      if (!this.track || !this.audio.error || this.radioStart) return;
      this.stopRadioMonitor();
      if (this.track.kind === "radio") {
        this.audio.pause();
        this.radioSource = "";
        this.stationUnavailable();
      } else {
        this.status("Audio unavailable");
      }
      this.updateControls();
    });
    const session = navigator.mediaSession;
    if (session) {
      const actions = {
        play: () => this.resume(), pause: () => this.pause(), stop: () => this.pause(),
        previoustrack: () => this.skip(-1), nexttrack: () => this.skip(1),
        seekto: ({seekTime}) => this.seek(seekTime), seekbackward: ({seekOffset}) => this.seek(this.currentTime - (seekOffset || 10)),
        seekforward: ({seekOffset}) => this.seek(this.currentTime + (seekOffset || 10)),
      };
      for (const [name, handler] of Object.entries(actions)) {
        try { session.setActionHandler(name, handler); } catch {}
      }
    }
  }

  get playing() {
    return this.chipStream ? this.chipStream.playing : Boolean(this.radioStart) || !this.audio.paused;
  }

  get currentTime() { return this.chipStream?.currentTime ?? this.audio.currentTime; }
  get duration() { return this.chipStream?.duration ?? this.audio.duration; }
  get ended() { return this.chipStream?.ended ?? this.audio.ended; }

  get seekable() {
    return this.track?.kind === "episode" || this.track?.kind === "chip";
  }

  setVolume(volume) {
    this.audio.volume = volume;
    this.audio.muted = false;
    el("volume").value = volume;
    this.remember(volume);
    this.updateMute();
  }

  updateMute() {
    this.chipStream?.volume(this.audio.muted ? 0 : this.audio.volume);
    const control = el("mute");
    control.replaceChildren(icon(this.audio.muted ? "mute" : "volume"));
    control.setAttribute("aria-label", this.audio.muted ? "Unmute" : "Mute");
  }

  async select(track, queue = [track], {forceFile = false, restart = false, position, autoplay = true} = {}) {
    if (!track.url) return;
    const sameRequest = this.pendingChip?.track.id === track.id;
    if (sameRequest && forceFile && this.pendingChip.forceFile) {
      this.pendingChip.position = position;
      return;
    }
    const advanceOnFailure = this.pendingChip?.advanceOnFailure;
    this.cancelChip();
    if (sameRequest && !forceFile) return;
    const saved = this.downloaded(track.id);
    if (!forceFile && !restart && this.track?.id === track.id) {
      if (this.playing) return this.pause();
      if ((this.chipStream || this.audio.getAttribute("src")) && this.track.url === track.url && this.track.alternateUrl === track.alternateUrl &&
          !(this.track.limited && saved && !saved.limited)) {
        this.track = {...track, limited:this.track.limited};
        this.queue = queue.filter((item) => item.url);
        return this.toggle();
      }
    }
    let source;
    let blob;
    let stream;
    let output;
    if (track.kind === "chip") {
      const outputReady = !saved && !forceFile ? prepareChipOutput() : null;
      const update = {track, advanceOnFailure, forceFile, position, controller:new AbortController()};
      this.pendingChip = update;
      this.updateControls();
      try {
        const offline = saved && await offlineEpisode(track.id, {asBlob:Boolean(saved.limited)}).catch(() => null);
        if (this.pendingChip !== update) return;
        if (offline) {
          source = offline.url;
          blob = offline.blob;
          track = {...track, limited:saved.limited};
        } else if (navigator.onLine) {
          output = await outputReady;
          const decoded = await decodeChip(track, update.controller.signal, forceFile ? "mp3" : "wav", null, Boolean(output));
          blob = decoded.audio;
          stream = decoded.stream;
          track = {...track, limited:decoded.limited};
        } else {
          this.notify(saved ? "This download couldn’t be opened. Try downloading it again when connected." : "Download this track while online to play it offline.");
        }
      }
      catch {
        if (!update.controller.signal.aborted) this.notify("This tune couldn’t play. Try its link on chiptune.app.");
      }
      if (this.pendingChip !== update) { stream?.close(); return; }
      this.pendingChip = null;
      if (!source && !blob && !stream) {
        this.updateControls();
        if (update.advanceOnFailure && this.ended) return this.skip(1);
        return;
      }
      position = update.position;
    }
    const attempt = ++this.request;
    this.chipStream?.close();
    this.chipStream = null;
    this.stopRadioMonitor();
    this.currentSong = null;
    this.radioStart = null;
    this.radioSource = "";
    this.radioInfo = null;
    this.queue = queue.filter((item) => item.url);
    this.track = track;
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = "";
    }
    el("track-title").textContent = track.title;
    el("player-art").src = track.image || track.art || "./assets/radio.webp";
    el("player-art").onerror = () => {
      el("player-art").onerror = null;
      el("player-art").src = track.art || "./assets/radio.webp";
    };
    this.status("Connecting…");
    this.updateControls();
    this.updateMediaMetadata();
    if (stream) {
      try {
        this.chipStream = connectChipOutput(output, stream, () => {
          if (attempt !== this.request) return;
          if (this.playedRequest !== attempt) this.onPlaying();
          this.updateTime();
        }, () => {
          if (attempt !== this.request) return;
          this.updateControls();
          this.onEnded();
        }, () => {
          if (attempt === this.request) void this.select(track, queue, {forceFile:true, position:this.currentTime, autoplay:this.playing});
        });
        this.updateMute();
        if (autoplay) await this.resume(attempt);
        else this.updateControls();
      } catch {
        stream.close();
        return this.select(track, queue, {forceFile:true, autoplay});
      }
      return;
    }
    if (track.kind === "radio") return this.resume(attempt);
    const pauseCount = this.pauseCount;
    source = blob ? (this.blobUrl = URL.createObjectURL(blob)) : source || track.url;
    if (track.kind === "episode" && saved) {
      let offline;
      try {
        offline = await offlineEpisode(track.id);
      } catch {}
      if (attempt !== this.request) return;
      if (offline?.url) source = offline.url;
      else if (offline?.blob) source = this.blobUrl = URL.createObjectURL(offline.blob);
      else if (!navigator.onLine) {
        this.status("Offline file unavailable");
        this.notify("This offline file couldn’t be opened. Download the episode again when connected.");
        return;
      }
    }
    if (attempt !== this.request) return;
    this.audio.src = source;
    if (position !== undefined) {
      const applyPosition = () => { if (attempt === this.request) this.seek(position); };
      this.audio.addEventListener("loadedmetadata", applyPosition, {once:true});
      this.audio.load();
    }
    if (autoplay && pauseCount === this.pauseCount) await this.resume(attempt);
    else this.status(track.detail);
  }

  onPlaying() {
    if (!this.track || (this.chipStream ? !this.chipStream.playing : this.audio.paused || !this.audio.currentSrc)) return;
    if (this.playedRequest !== this.request) {
      this.playedRequest = this.request;
      this.stationEntry = this.played(this.track);
    }
    if (this.track.kind === "radio") {
      this.status(this.currentSong ? [this.currentSong.artist, this.currentSong.title].filter(Boolean).join(" · ") : this.track.detail);
      const source = this.audio.currentSrc;
      if (this.radioMonitor?.source !== source) this.monitorRadio(source);
    } else this.status(this.track.limited ? `${this.track.detail} · Saved preview` : this.track.detail);
  }

  updateMediaMetadata() {
    if (!navigator.mediaSession || !window.MediaMetadata) return;
    const {track, currentSong:song} = this;
    navigator.mediaSession.metadata = new MediaMetadata({
      title:song?.title || track.title, artist:song?.artist || (song ? track.title : track.detail) || "Antenna",
      album:song ? track.title : "",
      artwork:[{src:new URL(track.image || track.art || "./assets/icon-512.png?v=2", location.href).href}],
    });
  }

  monitorRadio(source) {
    this.stopRadioMonitor();
    const monitor = {source, controller:new AbortController()};
    this.radioMonitor = monitor;
    const {signal} = monitor.controller;
    const readSong = radioSongReader(source, (info) => {
      if (signal.aborted || this.audio.paused || this.audio.currentSrc !== source) return;
      const previous = this.radioInfo?.address === source ? this.radioInfo : {};
      const reported = Object.fromEntries(Object.entries(info).filter(([, value]) => value !== undefined && value !== ""));
      this.radioInfo = {...previous, ...reported, address:source};
      this.presentationChanged();
    });
    let failed = false;
    const poll = async () => {
      try {
        const song = await readSong(signal);
        if (signal.aborted || this.audio.paused || this.audio.currentSrc !== source) return;
        failed = false;
        if (song && (song.title !== this.currentSong?.title || song.artist !== this.currentSong?.artist)) {
          const initial = !this.currentSong;
          this.currentSong = song;
          this.status([song.artist, song.title].filter(Boolean).join(" · "));
          this.updateMediaMetadata();
          this.played(this.track, song, initial ? this.stationEntry : null);
        }
        monitor.timer = setTimeout(poll, radioSongInterval);
      } catch {
        if (!signal.aborted && (!failed || this.currentSong)) monitor.timer = setTimeout(poll, radioSongInterval * 2);
        failed = true;
      }
    };
    void poll();
  }

  stopRadioMonitor() {
    if (!this.radioMonitor) return;
    clearTimeout(this.radioMonitor.timer);
    this.radioMonitor.controller.abort();
    this.radioMonitor = null;
  }

  status(text) {
    el("track-detail").textContent = text || "Antenna";
    this.stationLink.hidden = true;
    this.presentationChanged();
  }

  stationUnavailable() {
    this.status(navigator.onLine ? "Stream unavailable" : "You’re offline");
    const website = stationWebsite(this.track);
    if (!website) return;
    this.stationLink.href = website.url;
    this.stationLink.textContent = website.label;
    this.stationLink.hidden = false;
  }

  async startRadio() {
    if (this.playing) return;
    const startup = {};
    this.radioStart = startup;
    const sources = [...new Set([this.radioSource, ...stationStreams(this.track)].filter(Boolean))];
    this.updateControls();
    try {
      for (const [index, source] of sources.entries()) {
        if (this.audio.src !== source || this.audio.error) this.audio.src = source;
        this.status(index ? "Trying another stream…" : "Connecting…");
        let timer;
        try {
          const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("Stream timed out")), stationStartTimeout);
          });
          await Promise.race([this.audio.play(), deadline]);
          if (this.radioStart === startup && this.radioSource !== source) {
            this.radioSource = source;
          }
          return;
        } catch (error) {
          if (this.radioStart !== startup || error.name === "AbortError") return;
          if (error.name === "NotAllowedError") {
            this.status("Press Play to listen");
            return;
          }
        } finally {
          clearTimeout(timer);
        }
      }
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
      this.radioSource = "";
      this.stationUnavailable();
    } finally {
      if (this.radioStart === startup) {
        this.radioStart = null;
        this.updateControls();
      }
    }
  }

  async resume(attempt = this.request) {
    if (attempt !== this.request || !this.track) return;
    if (this.track.kind === "radio") return this.startRadio();
    if (this.chipStream) {
      if (this.chipStream.ended) return this.select(this.track, this.queue, {restart:true});
      await this.chipStream.play();
      this.updateControls();
      return;
    }
    const saved = this.track.limited && this.downloaded(this.track.id);
    if (this.audio.paused && saved && !saved.limited) return this.select(this.track, this.queue);
    if (!this.audio.getAttribute("src")) return;
    try {
      await this.audio.play();
    } catch (error) {
      if (attempt !== this.request || error.name === "AbortError") return;
      if (error.name === "NotAllowedError") {
        this.status("Press Play to listen");
      } else {
        this.status("Audio unavailable");
        this.notify("This audio couldn’t play. Try another stream or check your connection.");
      }
      this.updateControls();
    }
  }

  toggle() {
    if (this.playing) return this.pause();
    if (this.track?.kind !== "radio" && this.audio.error) this.audio.load();
    return this.resume();
  }

  pause() {
    this.pauseCount++;
    this.cancelChip();
    this.stopRadioMonitor();
    this.chipStream?.pause();
    this.audio.pause();
    if (this.chipStream) this.updateControls();
    if (!this.radioStart) return;
    this.radioStart = null;
    this.audio.removeAttribute("src");
    this.audio.load();
    this.status(this.track.detail);
    this.updateControls();
  }

  cancelChip() {
    if (!this.pendingChip) return;
    this.pendingChip.controller.abort();
    this.pendingChip = null;
    this.updateControls();
  }

  onEnded() {
    this.playedRequest = -1;
    this.currentSong = null;
    this.stopRadioMonitor();
    if (!this.seekable || this.queue.length < 2) return;
    if (this.pendingChip) this.pendingChip.advanceOnFailure = true;
    else this.skip(1);
  }

  skip(direction) {
    if (this.queue.length < 2) return;
    const current = this.queue.findIndex((item) => item.id === this.track?.id);
    const index = (Math.max(0, current) + direction + this.queue.length) % this.queue.length;
    return this.select(this.queue[index], this.queue);
  }

  seek(seconds) {
    if (this.chipStream && Number.isFinite(seconds)) {
      void this.select(this.track, this.queue, {forceFile:true, position:seconds, autoplay:this.playing});
      return;
    }
    if (this.seekable && Number.isFinite(this.audio.duration) && Number.isFinite(seconds)) {
      this.audio.currentTime = Math.min(this.audio.duration, Math.max(0, seconds));
    }
  }

  updateControls() {
    const playing = this.playing;
    this.playButton.replaceChildren(icon(playing ? "pause" : "play"));
    this.playButton.setAttribute("aria-label", playing ? "Pause" : "Play");
    this.playButton.disabled = !this.track;
    el("copy-track").disabled = !this.track;
    el("next").disabled = el("previous").disabled = this.queue.length < 2;
    if (navigator.mediaSession) navigator.mediaSession.playbackState = playing ? "playing" : this.track ? "paused" : "none";
    this.updateTime();
    this.changed(this.track, playing, this.pendingChip?.track);
    this.presentationChanged();
  }

  updateTime() {
    const length = this.duration;
    const available = this.seekable && Number.isFinite(length) && length > 0;
    el("seek-bar").hidden = !available;
    if (!available) return;
    el("position").max = length;
    el("position").value = this.currentTime;
    el("elapsed").textContent = formatTime(this.currentTime);
    el("duration").textContent = formatTime(length);
    try {
      navigator.mediaSession?.setPositionState({duration:length, playbackRate:this.audio.playbackRate, position:Math.min(length,this.currentTime)});
    } catch {}
  }
}
