const cachePrefix = "antenna-web-shell-";
const shell = cachePrefix + "v2";
const downloads = "antenna-web-downloads-v1";
const downloadDirectory = new URL("./downloaded/", self.registration.scope).href;
const resources = [
  "./index.html", "./styles.css", "./app.js", "./ui.js", "./player.js", "./sources.js", "./manifest.webmanifest",
  "./data/stations.json", "./data/feeds.json", "./data/podcasts.json",
  "./assets/icon-192.png", "./assets/icon-512.png", "./assets/icon-maskable.png", "./assets/apple-touch-icon.png",
  "./assets/dm-sans.ttf", "./assets/instrument-serif.ttf",
  ...["general_tower","general_signal","general_vinyl","ambient","jazz","electronic","rock","classical",
    "country","radio","pop","talk","general_headphones","soul","hiphop"].map((kind) => `./assets/${kind}.webp`),
];
const urls = new Set(resources.map((resource) => new URL(resource, self.registration.scope).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(shell).then((cache) => cache.addAll(resources)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const entries = await caches.keys();
    await Promise.all(entries.filter((key) => key.startsWith(cachePrefix) && key !== shell).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.url.startsWith(downloadDirectory)) {
    event.respondWith(serveDownload(request));
    return;
  }
  if (request.headers.has("Range")) return;
  if (request.mode === "navigate" && request.url.startsWith(self.registration.scope)) {
    event.respondWith(navigate(request));
  } else if (urls.has(request.url)) {
    event.respondWith(asset(request));
  }
});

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
  try {
    const response = await fetch(request);
    if (response.ok) return response;
  } catch {}
  const cache = await caches.open(shell);
  return await cache.match("./index.html") || Response.error();
}

async function asset(request) {
  const cache = await caches.open(shell);
  return await cache.match(request) || await fetch(request);
}
