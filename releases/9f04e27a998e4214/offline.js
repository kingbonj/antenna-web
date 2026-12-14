const downloadCache = "antenna-web-downloads-v1";
export const downloadListKey = "antenna-offline-library-v1";
const maxDownload = 120 * 1024 * 1024;
const cacheKey = (id) => new URL(`./downloaded/${encodeURIComponent(id)}`, location.href);
const extensions = {
  "audio/mpeg":"mp3", "audio/mp3":"mp3", "audio/aac":"aac", "audio/mp4":"m4a", "audio/x-m4a":"m4a",
  "audio/wav":"wav", "audio/wave":"wav", "audio/x-wav":"wav", "audio/flac":"flac", "audio/x-flac":"flac",
  "audio/ogg":"ogg", "application/ogg":"ogg", "audio/opus":"opus", "audio/webm":"webm", "video/mp4":"mp4",
};
const pending = new Map();

function savedDownloadState() {
  try {
    const raw = localStorage.getItem(downloadListKey);
    if (raw != null) return JSON.parse(raw);
  } catch {}
  return null;
}

export function currentDownloads(fallback = []) {
  const saved = savedDownloadState();
  if (Array.isArray(saved)) return saved;
  return Array.isArray(saved?.items) ? saved.items : fallback;
}

export function downloadRevision() {
  return savedDownloadState()?.revision || "";
}

export function storeDownloads(items, cleared = false) {
  const revision = cleared ? crypto.randomUUID() : downloadRevision();
  localStorage.setItem(downloadListKey, JSON.stringify({items, revision}));
}

export function pendingDownload() { return savedDownloadState()?.pending; }

export function stageDownload(items, item, type) {
  localStorage.setItem(downloadListKey, JSON.stringify({items, revision:downloadRevision(), pending:{item, type}}));
}

export function runDownloadWork(task, episodeId) {
  const lock = episodeId ? `antenna-offline-episode:${episodeId}` : "antenna-offline-downloads";
  if (navigator.locks) return navigator.locks.request(lock, task);
  const next = (pending.get(lock) || Promise.resolve()).then(task);
  const settled = next.catch(() => {}).finally(() => { if (pending.get(lock) === settled) pending.delete(lock); });
  pending.set(lock, settled);
  return next;
}

function audioExtension(type, url) {
  const suffix = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname)?.[1].toLowerCase();
  if (extensions[type]) return extensions[type];
  if (suffix === "oga") return "ogg";
  return Object.values(extensions).includes(suffix) ? suffix : "bin";
}

async function writeDesktop(episode, blob) {
  await window.antennaDesktop.downloads.save({id:episode.id, title:episode.title,
    extension:audioExtension(blob.type, episode.url), bytes:new Uint8Array(await blob.arrayBuffer())});
}

export async function fetchEpisode(episode, onProgress) {
  const response = await fetch(episode.url, {credentials:"omit", signal:AbortSignal.timeout(15 * 60 * 1000)});
  if (!response.ok || !response.body) throw new Error("Download unavailable");
  const type = (response.headers.get("Content-Type") || "application/octet-stream").split(";")[0].toLowerCase().trim();
  if (/^(text\/|application\/(?:json|xml))/.test(type)) throw new Error("This address returned a document instead of audio");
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
  return new Blob(pieces, {type});
}

export async function saveEpisode(episode, blob) {
  if (window.antennaDesktop?.downloads) await writeDesktop(episode, blob);
  else {
    const cache = await caches.open(downloadCache);
    await cache.put(cacheKey(episode.id), new Response(blob, {headers:{
      "Content-Type":blob.type, "Content-Length":String(blob.size), "Accept-Ranges":"bytes",
    }}));
  }
}

export async function offlineEpisode(id, {asBlob = false} = {}) {
  const file = await window.antennaDesktop?.downloads?.read(id).catch(() => null);
  if (file) return {blob:new Blob([file.bytes], {type:file.type})};
  const cache = await caches.open(downloadCache);
  const address = cacheKey(id);
  const response = await cache.match(address);
  if (!response) return null;
  // Keep a stable copy for playback while a legacy Chipplayer WAV may be replaced.
  const legacyChip = id.startsWith("chip:") && response.headers.get("Content-Type") === "audio/wav";
  return !asBlob && !legacyChip && navigator.serviceWorker.controller ? {url:address.href} :
    {blob:await response.blob(), inCache:true};
}

export async function hasEpisode(id) {
  const desktop = window.antennaDesktop?.downloads;
  if (desktop && (!desktop.has || await desktop.has(id))) return true;
  const cache = await caches.open(downloadCache);
  return Boolean(await cache.match(cacheKey(id)));
}

let durabilityRequested = false;
export async function protectDownloads() {
  if (durabilityRequested || window.antennaDesktop || !navigator.storage?.persist) return;
  durabilityRequested = true;
  try {
    if (localStorage.getItem("antenna-storage-persistence-requested")) return;
    if (!await navigator.storage.persisted?.()) await navigator.storage.persist();
    localStorage.setItem("antenna-storage-persistence-requested", "true");
  } catch (error) { console.warn("Download storage persistence is unavailable", error); }
}

export async function eraseEpisode(id) {
  await window.antennaDesktop?.downloads?.remove(id);
  await eraseCachedEpisode(id);
}

export async function eraseCachedEpisode(id) {
  const cache = await caches.open(downloadCache);
  await cache.delete(cacheKey(id));
}

export async function openDownloadFolder(episodes) {
  const desktop = window.antennaDesktop?.downloads;
  if (!desktop) return 0;
  const cache = await caches.open(downloadCache);
  let skipped = 0;
  for (const episode of episodes) {
    try {
      const key = cacheKey(episode.id);
      const response = await cache.match(key);
      if (!response) continue;
      if (!await desktop.read(episode.id)) await writeDesktop(episode, await response.blob());
      await cache.delete(key);
    } catch { skipped++; }
  }
  await desktop.open();
  return skipped;
}
