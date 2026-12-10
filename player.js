import {icon} from "./ui.js";

export const downloadCache = "antenna-web-downloads-v1";
const maxDownload = 120 * 1024 * 1024;
const cacheKey = (id) => new URL(`./downloaded/${encodeURIComponent(id)}`, location.href);
const el = (id) => document.getElementById(id);

export async function downloadEpisode(episode, onProgress) {
  const response = await fetch(episode.url, {credentials:"omit", signal:AbortSignal.timeout(15 * 60 * 1000)});
  if (!response.ok || !response.body) throw new Error("Download unavailable");
  const total = Number(response.headers.get("Content-Length"));
  if (total > maxDownload) throw new Error("This episode exceeds the 120 MB offline limit");
  const reader = response.body.getReader();
  const pieces = [];
  let size = 0;
  let lastPercent = -1;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxDownload) throw new Error("This episode exceeds the 120 MB offline limit");
      pieces.push(value);
      const percent = !total ? null : Math.min(99, Math.floor(100 * size / total));
      if (lastPercent !== percent) onProgress(percent);
      lastPercent = percent;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (!size) throw new Error("The downloaded episode was empty");
  const blob = new Blob(pieces, {type:response.headers.get("Content-Type") || "audio/mpeg"});
  const cache = await caches.open(downloadCache);
  await cache.put(cacheKey(episode.id), new Response(blob, {headers:{
    "Content-Type":blob.type, "Content-Length":String(size), "Accept-Ranges":"bytes",
  }}));
  onProgress(100);
  return size;
}

export async function eraseEpisode(id) {
  const cache = await caches.open(downloadCache);
  await cache.delete(cacheKey(id));
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const elapsed = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(elapsed / 60);
  return `${minutes}:${String(elapsed % 60).padStart(2, "0")}`;
}

export class Player {
  constructor({volume, changed, notify, downloaded, share, favorite, remember}) {
    this.audio = el("audio");
    this.audio.volume = volume;
    this.changed = changed;
    this.notify = notify;
    this.downloaded = downloaded;
    this.remember = remember;
    this.track = null;
    this.queue = [];
    this.request = 0;
    this.blobUrl = "";
    this.playButton = el("play-pause");
    this.favoriteButton = el("player-favorite");
    el("volume").value = volume;
    el("volume").addEventListener("input", (event) => {
      this.audio.volume = Number(event.target.value);
      this.audio.muted = false;
      remember({volume:this.audio.volume});
    });
    el("mute").addEventListener("click", () => {
      this.audio.muted = !this.audio.muted;
      const name = this.audio.muted ? "Unmute" : "Mute";
      el("mute").replaceChildren(icon(this.audio.muted ? "mute" : "volume"));
      el("mute").setAttribute("aria-label", name);
    });
    this.playButton.addEventListener("click", () => this.toggle());
    el("previous").addEventListener("click", () => this.skip(-1));
    el("next").addEventListener("click", () => this.skip(1));
    el("share-track").addEventListener("click", () => this.track && share(this.track));
    this.favoriteButton.addEventListener("click", () => this.track?.kind === "radio" && favorite(this.track));
    el("position").addEventListener("input", (event) => this.seek(Number(event.target.value)));
    for (const event of ["play","pause","ended","playing"]) this.audio.addEventListener(event, () => this.updateControls());
    for (const event of ["durationchange","timeupdate","loadedmetadata"]) this.audio.addEventListener(event, () => this.updateTime());
    this.audio.addEventListener("waiting", () => { if (!this.audio.paused) this.status("Buffering…"); });
    this.audio.addEventListener("playing", () => this.status(this.track?.detail));
    this.audio.addEventListener("ended", () => { if (this.track?.kind === "episode" && this.queue.length > 1) this.skip(1); });
    this.audio.addEventListener("error", () => {
      if (!this.track || !this.audio.getAttribute("src")) return;
      this.status("Audio unavailable");
      this.updateControls();
    });
    const session = navigator.mediaSession;
    if (session) {
      const actions = {
        play: () => this.resume(), pause: () => this.audio.pause(), stop: () => this.audio.pause(),
        previoustrack: () => this.skip(-1), nexttrack: () => this.skip(1),
        seekto: ({seekTime}) => this.seek(seekTime), seekbackward: ({seekOffset}) => this.seek(this.audio.currentTime - (seekOffset || 10)),
        seekforward: ({seekOffset}) => this.seek(this.audio.currentTime + (seekOffset || 10)),
      };
      for (const [name, handler] of Object.entries(actions)) {
        try { session.setActionHandler(name, handler); } catch {}
      }
    }
  }

  async select(track, queue = [track]) {
    if (!track.url) return;
    if (this.track?.id === track.id && this.audio.getAttribute("src")) return this.toggle();
    const attempt = ++this.request;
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
    this.favoriteButton.hidden = track.kind !== "radio";
    this.status("Connecting…");
    this.updateControls();
    if (navigator.mediaSession && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title:track.title, artist:track.detail || "Antenna",
        artwork:[{src:new URL(track.image || track.art || "./assets/icon-512.png", location.href).href}],
      });
    }
    let source = track.url;
    if (this.downloaded(track.id)) {
      try {
        const cache = await caches.open(downloadCache);
        const address = cacheKey(track.id);
        const response = await cache.match(address);
        if (response) {
          if (navigator.serviceWorker.controller) source = address.href;
          else {
            const blob = await response.blob();
            if (attempt !== this.request) return;
            source = this.blobUrl = URL.createObjectURL(blob);
          }
          if (attempt !== this.request) return;
        }
      } catch {}
    }
    if (attempt !== this.request) return;
    this.audio.src = source;
    this.remember({track});
    await this.resume(attempt);
  }

  status(text) {
    el("track-detail").textContent = text || "Antenna";
  }

  async resume(attempt = this.request) {
    if (!this.track || !this.audio.getAttribute("src")) return;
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
    if (this.audio.paused) {
      if (this.audio.error) this.audio.load();
      return this.resume();
    }
    this.audio.pause();
  }

  skip(direction) {
    if (this.queue.length < 2) return;
    const current = this.queue.findIndex((item) => item.id === this.track?.id);
    const index = (Math.max(0, current) + direction + this.queue.length) % this.queue.length;
    return this.select(this.queue[index], this.queue);
  }

  seek(seconds) {
    if (this.track?.kind === "episode" && Number.isFinite(this.audio.duration) && Number.isFinite(seconds)) {
      this.audio.currentTime = Math.min(this.audio.duration, Math.max(0, seconds));
    }
  }

  updateControls() {
    const playing = !this.audio.paused;
    this.playButton.replaceChildren(icon(playing ? "pause" : "play"));
    this.playButton.setAttribute("aria-label", playing ? "Pause" : "Play");
    this.playButton.disabled = !this.track;
    el("share-track").disabled = !this.track;
    el("next").disabled = el("previous").disabled = this.queue.length < 2;
    if (navigator.mediaSession) navigator.mediaSession.playbackState = playing ? "playing" : this.track ? "paused" : "none";
    this.updateTime();
    this.changed(this.track, playing);
  }

  updateTime() {
    const length = this.audio.duration;
    const available = this.track?.kind === "episode" && Number.isFinite(length) && length > 0;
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
