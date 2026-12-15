const cachePrefix = "antenna-web-shell-";
const shell = cachePrefix + "v55";
const downloads = "antenna-web-downloads-v1";
const artwork = "antenna-web-featured-artwork-v1";
const soundFonts = "antenna-web-soundfonts-v1";
const downloadDirectory = new URL("./downloaded/", self.registration.scope).href;
const artworkDirectory = new URL("./assets/featured/", self.registration.scope).href;
const chipCatalogue = new URL("./data/chip-catalogue.json?v=2", self.registration.scope).href;
const chipGameListings = new URL("./data/chip-game-listings.json?v=1", self.registration.scope).href;
const midiSoundFont = new URL("./vendor/timgm6mb/TimGM6mb.sf2?v=1", self.registration.scope).href;
const appEntry = "./releases/89c9837ed53ca9ce/app.js?v=48";
const modulePath = appEntry.slice(0, appEntry.lastIndexOf("/") + 1);
const build = new URL(appEntry, self.location.href).searchParams.get("v");
const indexPage = `./index.html?v=${build}`;
const appPages = new Set([new URL(self.registration.scope).pathname, new URL(indexPage, self.registration.scope).pathname]);
const directories = new Set(["stations", "podcasts", "feeds"].map((kind) =>
  new URL(`./data/${kind}.json`, self.registration.scope).href));
const resources = [
  indexPage, appEntry, ...["styles.css?v=28", "now-playing.js?v=1", "artwork.js?v=1", "updates.js?v=3", "notifications.js?v=2",
    "offline.js?v=4", "navigation.js?v=2", "ui.js?v=10", "player.js?v=28", "history.mjs?v=1", "radio-metadata.js?v=2",
    "sources.js?v=11", "podcast-episodes.js?v=1", "chiptunes.js?v=12", "chat-prompts.js?v=1", "library.js?v=1", "backup.js?v=1", "chip-playback.js?v=1",
    "chip-worker.js?v=8", "suggested-radio.js?v=1"].map((name) => modulePath + name),
  "./vendor/lamejs/lamejs.mjs",
  "./manifest.webmanifest", "./assets/icon-192.png?v=2", "./assets/radio.webp", "./assets/general_headphones.webp", "./assets/dm-sans.ttf", "./assets/instrument-serif.ttf",
];
const urls = new Set(resources.map((resource) => new URL(resource, self.registration.scope).href));
const readyClients = new Set();

self.addEventListener("install", (event) => {
  const requests = resources.map((url) => new Request(url, {cache:"reload"}));
  event.waitUntil((async () => {
    const cache = await caches.open(shell);
    await cache.addAll(requests);
    const page = await cache.match(indexPage);
    if (!(await page?.text())?.includes(`src="${appEntry}"`)) throw new Error("Antenna page and app build differ");
    await self.skipWaiting();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "app-build") event.ports[0]?.postMessage(build);
  if (event.data?.build === build && event.source?.id) {
    readyClients.add(event.source.id);
    event.waitUntil(pruneShells());
  }
});

async function pruneShells() {
  const windows = (await self.clients.matchAll({type:"window", includeUncontrolled:true}))
    .filter(({url}) => url.startsWith(self.registration.scope));
  if (windows.length && windows.every(({id}) => readyClients.has(id))) {
    const entries = (await caches.keys()).filter((key) => key.startsWith(cachePrefix) && key !== shell);
    // Retain the preceding shell for workers that finish after their window reloads.
    await Promise.all(entries.slice(0, -1).map((key) => caches.delete(key)));
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const scope = new URL(self.registration.scope);
    const windows = await self.clients.matchAll({type:"window", includeUncontrolled:true});
    const client = windows.find(({url}) => {
      const location = new URL(url);
      return location.origin === scope.origin && [scope.pathname, `${scope.pathname}index.html`].includes(location.pathname);
    });
    if (client) await client.focus();
    else await self.clients.openWindow(scope.href);
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.searchParams.has("refresh") && directories.has(url.origin + url.pathname)) return;
  if (request.url.startsWith(downloadDirectory)) {
    event.respondWith(serveDownload(request));
    return;
  }
  if (request.headers.has("Range")) return;
  if (request.mode === "navigate" && request.url.startsWith(self.registration.scope) && appPages.has(url.pathname)) {
    event.respondWith(navigate(request));
  } else if (request.destination === "image" && request.url.startsWith(artworkDirectory) && /^[a-z0-9-]+\.webp$/.test(request.url.slice(artworkDirectory.length))) {
    event.respondWith(serveArtwork(request));
  } else if (request.url === midiSoundFont) {
    event.respondWith(asset(request, soundFonts, true));
  } else if (urls.has(request.url) || request.url === chipCatalogue || request.url === chipGameListings || runtimeAsset(request)) {
    event.respondWith(asset(request, shell, !urls.has(request.url)));
  }
});

function runtimeAsset(request) {
  if (request.cache === "no-store" || !request.url.startsWith(self.registration.scope)) return false;
  const path = request.url.slice(self.registration.scope.length).split("?", 1)[0];
  return /^(?:releases\/|vendor\/|assets\/|data\/)/.test(path) || /\.(?:m?js|css)$/.test(path);
}

async function serveDownload(request) {
  const cache = await caches.open(downloads);
  const response = await cache.match(request.url);
  if (!response) return new Response(null, {status:404});
  const range = request.headers.get("Range");
  if (!range) return response;
  const blob = await response.blob();
  const parts = /^bytes=(\d*)-(\d*)$/.exec(range);
  const invalid = () => new Response(null, {status:416, headers:{"Content-Range":`bytes */${blob.size}`}});
  if (!parts || !parts[1] && !parts[2]) return invalid();
  const start = parts[1] ? Number(parts[1]) : Math.max(0, blob.size - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(Number(parts[2]), blob.size - 1) : blob.size - 1;
  if (start > end) return invalid();
  return new Response(blob.slice(start, end + 1), {status:206, headers:{
    "Content-Type":blob.type || "audio/mpeg",
    "Content-Range":`bytes ${start}-${end}/${blob.size}`,
    "Content-Length":String(end - start + 1),
    "Accept-Ranges":"bytes",
  }});
}

async function navigate(request) {
  const cache = await caches.open(shell);
  return await cache.match(indexPage) || fetch(request, {cache:"reload"});
}

async function asset(request, cacheName = shell, cacheOnDemand = false) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  if (cacheName === shell && (request.destination === "script" || request.destination === "worker" || request.destination === "style" ||
      directories.has(request.url) || /\.(?:m?js|css|wasm)$/.test(new URL(request.url).pathname))) {
    for (const key of (await caches.keys()).filter((key) => key !== shell && key.startsWith(cachePrefix)).reverse()) {
      const old = await caches.match(request, {cacheName:key});
      if (old) return old;
    }
  }
  const response = await fetch(request);
  if (cacheOnDemand && response.ok) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function serveArtwork(request) {
  const cache = await caches.open(artwork).catch(() => null);
  const cached = await cache?.match(request).catch(() => null);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && cache) await cache.put(request, response.clone()).catch(() => {});
  return response;
}
