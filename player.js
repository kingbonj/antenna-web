import {icon} from "./ui.js?v=6";
import {stationStreams, stationWebsite} from "./sources.js?v=9";
import {decodeChip} from "./chiptunes.js?v=4";
import {offlineEpisode} from "./offline.js?v=2";

const stationStartTimeout = 10000;
const el = (id) => document.getElementById(id);

export function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const elapsed = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(elapsed / 60);
  return `${minutes}:${String(elapsed % 60).padStart(2, "0")}`;
}

export class Player {
  constructor({volume, changed, notify, downloaded, copy, favorite, remember}) {
    this.audio = el("audio");
    this.audio.volume = volume;
    this.changed = changed;
    this.notify = notify;
    this.downloaded = downloaded;
    this.remember = remember;
    this.track = null;
    this.queue = [];
    this.request = 0;
    this.pauseCount = 0;
    this.blobUrl = "";
    this.radioStart = null;
    this.radioSource = "";
    this.pendingChip = null;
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
    this.audio.addEventListener("playing", () => this.status(this.track?.limited ? `${this.track.detail} · 6-minute preview` : this.track?.detail));
    this.audio.addEventListener("ended", () => {
      if (!this.seekable || this.queue.length < 2) return;
      if (this.pendingChip) this.pendingChip.advanceOnFailure = true;
      else this.skip(1);
    });
    this.audio.addEventListener("error", () => {
      if (!this.track || !this.audio.error || this.radioStart) return;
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
        seekto: ({seekTime}) => this.seek(seekTime), seekbackward: ({seekOffset}) => this.seek(this.audio.currentTime - (seekOffset || 10)),
        seekforward: ({seekOffset}) => this.seek(this.audio.currentTime + (seekOffset || 10)),
      };
      for (const [name, handler] of Object.entries(actions)) {
        try { session.setActionHandler(name, handler); } catch {}
      }
    }
  }

  get playing() {
    return Boolean(this.radioStart) || !this.audio.paused;
  }

  get seekable() {
    return this.track?.kind === "episode" || this.track?.kind === "chip";
  }

  setVolume(volume) {
    this.audio.volume = volume;
    this.audio.muted = false;
    el("volume").value = volume;
    this.remember({volume});
    this.updateMute();
  }

  updateMute() {
    const control = el("mute");
    control.replaceChildren(icon(this.audio.muted ? "mute" : "volume"));
    control.setAttribute("aria-label", this.audio.muted ? "Unmute" : "Mute");
  }

  async select(track, queue = [track]) {
    if (!track.url) return;
    const cancelled = this.pendingChip?.track.id === track.id;
    const advanceOnFailure = this.pendingChip?.advanceOnFailure;
    this.cancelChip();
    if (cancelled) return;
    if (this.track?.id === track.id) {
      if (this.playing) return this.pause();
      if (this.audio.getAttribute("src") && this.track.url === track.url && this.track.alternateUrl === track.alternateUrl) {
        this.track = {...track, limited:this.track.limited};
        this.queue = queue.filter((item) => item.url);
        return this.toggle();
      }
    }
    const saved = this.downloaded(track.id);
    let source;
    let blob;
    if (track.kind === "chip") {
      const update = {track, advanceOnFailure, controller:new AbortController()};
      this.pendingChip = update;
      this.updateControls();
      try {
        const offline = saved && await offlineEpisode(track.id).catch(() => null);
        if (this.pendingChip !== update) return;
        if (offline) {
          source = offline.url;
          blob = offline.blob;
          track = {...track, limited:saved.limited};
        } else if (navigator.onLine) {
          const decoded = await decodeChip(track, update.controller.signal);
          blob = decoded.audio;
          track = {...track, limited:decoded.limited};
        } else {
          this.notify(saved ? "This download couldn’t be opened. Try downloading it again when connected." : "Download this track while online to play it offline.");
        }
      }
      catch {
        if (!update.controller.signal.aborted) this.notify("This tune couldn’t play. Try its link on chiptune.app.");
      }
      if (this.pendingChip !== update) return;
      this.pendingChip = null;
      if (!source && !blob) {
        this.updateControls();
        if (update.advanceOnFailure && this.audio.ended) return this.skip(1);
        return;
      }
    }
    const attempt = ++this.request;
    this.radioStart = null;
    this.radioSource = "";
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
    if (navigator.mediaSession && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title:track.title, artist:track.detail || "Antenna",
        artwork:[{src:new URL(track.image || track.art || "./assets/icon-512.png?v=2", location.href).href}],
      });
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
    this.remember({track});
    if (pauseCount === this.pauseCount) await this.resume(attempt);
    else this.status(track.detail);
  }

  status(text) {
    el("track-detail").textContent = text || "Antenna";
    this.stationLink.hidden = true;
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
        this.status(index ? "Trying another stream…" : "Connecting…");
        if (this.audio.src !== source || this.audio.error) this.audio.src = source;
        let timer;
        try {
          const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("Stream timed out")), stationStartTimeout);
          });
          await Promise.race([this.audio.play(), deadline]);
          if (this.radioStart === startup && this.radioSource !== source) {
            this.radioSource = source;
            this.remember({track:this.track});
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
    this.audio.pause();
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

  skip(direction) {
    if (this.queue.length < 2) return;
    const current = this.queue.findIndex((item) => item.id === this.track?.id);
    const index = (Math.max(0, current) + direction + this.queue.length) % this.queue.length;
    return this.select(this.queue[index], this.queue);
  }

  seek(seconds) {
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
  }

  updateTime() {
    const length = this.audio.duration;
    const available = this.seekable && Number.isFinite(length) && length > 0;
    el("seek-bar").hidden = !available;
    if (!available) return;
    el("position").max = length;
    el("position").value = this.audio.currentTime;
    el("elapsed").textContent = formatTime(this.audio.currentTime);
    el("duration").textContent = formatTime(length);
    try {
      navigator.mediaSession?.setPositionState({duration:length, playbackRate:this.audio.playbackRate, position:Math.min(length,this.audio.currentTime)});
    } catch {}
  }
}
