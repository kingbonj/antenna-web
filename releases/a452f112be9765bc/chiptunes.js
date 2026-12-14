import {resultPageSize} from "./sources.js?v=11";

export const chipPlayerSource = "https://chiptune.app/";
const musicHosts = new Set(["chiptune.app", "gifx.co", "api.modarchive.org", "modland.com"]);
const gameRoot = /^(?:Game (?:Mods|MIDI)|Nintendo(?: .*)?|Sega .*|VGM Rips|vgmusic\.com MIDI)$/i;
const arrangementRoot = /^(?:Game (?:Mods|MIDI)|vgmusic\.com MIDI)(?:\/|$)/i;
const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");
const catalogueLimit = 500;
let catalogueRequest;
let gameListingsRequest;
let retryLiveCatalogueAfter = 0;
const engines = {
  ay:"gme", gbs:"gme", nsf:"gme", nsfe:"gme", spc:"gme",
  it:"xmp", mod:"xmp", s3m:"xmp", xm:"xmp",
  mid:"midi", midi:"midi", smf:"midi", rmi:"midi",
  vgm:"vgm", vgz:"vgm", gym:"vgm", s98:"vgm", dro:"vgm",
  sid:"sid", v2m:"v2m",
};

export function chipTrack(item) {
  if (!/^[a-z0-9_-]{3,24}$/i.test(item?.song_id || "") || typeof item.file !== "string") return null;
  const path = item.file.split("/");
  const file = path.pop();
  const extension = /\.([a-z0-9]+)$/i.exec(file)?.[1].toLowerCase();
  if (!extension) return null;
  const rawUrl = URL.canParse(item.href) ? new URL(item.href) : null;
  const address = rawUrl?.protocol === "https:" && musicHosts.has(rawUrl.hostname) && !rawUrl.username && !rawUrl.password;
  const engine = Object.hasOwn(engines, extension) && address ? engines[extension] : null;
  const link = new URL(chipPlayerSource);
  link.searchParams.set("play", item.song_id);
  const title = file.slice(0, -extension.length - 1).replaceAll("_", " ").trim() || file;
  return {id:`chip:${item.song_id}`, title, kind:"chip", engine, url:engine ? rawUrl.href : "", link:link.href, cataloguePath:item.file,
    detail:[path.at(-1), extension.toUpperCase()].filter(Boolean).join(" · "), art:"./assets/electronic.webp"};
}

export function chipGame(path) {
  if (typeof path !== "string" || path.length > 1024) return null;
  const parts = path.split("/");
  if (parts.length < 2 || !gameRoot.test(parts[0]) || parts.some((part) => !part || part === "." || part === ".." || part.includes("\\"))) return null;
  const title = parts.pop();
  return {id:`chip-game:${path}`, kind:"chip-game", title, detail:parts.join(" · "), cataloguePath:path,
    link:new URL(`browse/${encodePath(path)}`, chipPlayerSource).href};
}

export function gameForChip(track) {
  let file = track.cataloguePath;
  if (!file && typeof track.url === "string") {
    const url = URL.parse(track.url);
    const prefix = url?.origin === "https://gifx.co" ? "/music/" : url?.origin === chipPlayerSource.slice(0, -1) ? "/catalog/" : "";
    if (prefix && url.pathname.startsWith(prefix)) {
      try { file = decodeURIComponent(url.pathname.slice(prefix.length)); } catch { return null; }
    }
  }
  return chipGame(file?.split("/").slice(0, -1).join("/"));
}

export function restoreChipTrack(item) {
  if (item?.kind !== "chip" || item.engine || !/^chip:[a-z0-9_-]{3,24}$/i.test(item.id || "")) return item;
  const extension = /(?:^| · )(mid|midi|smf|rmi)$/i.exec(item.detail || "")?.[1].toLowerCase();
  if (!extension) return item;
  if (item.cataloguePath && !/^(?:modarchive\.org|modland\.com)\//i.test(item.cataloguePath)) {
    return {...item, engine:"midi", url:new URL(`catalog/${encodePath(item.cataloguePath)}`, chipPlayerSource).href};
  }
  return {...item, engine:"midi", url:new URL(`?play=${encodeURIComponent(item.id.slice(5))}`, chipPlayerSource).href, lookupMidi:true};
}

export const chipFeatured = [
  ["XUXQr3z8", "Tetris", "Game Mods/- Arranged -/Tetris (Arcade, 1988)/tetris.mod"],
  ["juzbmz42", "Chrono Trigger", "Nintendo SNES/Chrono Trigger/102 Chrono Trigger.spc"],
  ["lG3ciF5F", "Castlevania", "Nintendo/Castlevania/Castlevania.nsfe"],
  ["EvnABi6g", "Aryx", "Contemporary/Random Tracker Tunes/aryx.s3m"],
].map(([song_id, title, file]) => ({...chipTrack({song_id, file,
  href:new URL(`catalog/${encodePath(file)}`, chipPlayerSource).href}), title}));

function chipWords(value) {
  return value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) || [];
}

function chipMatch(value, words) {
  const tokens = chipWords(value);
  const phrase = tokens.join("");
  const query = words.join("");
  if (phrase === query) return 3;
  if (words.every((word) => tokens.some((token) => token.startsWith(word)))) return 2;
  return query.length >= 3 && phrase.includes(query) ? 1 : 0;
}

function gameTitleMatch(title, words) {
  const qualified = /^(.*?)\s+\([^)]*\)$/.exec(title);
  return Math.max(chipMatch(title, words), qualified ? chipMatch(qualified[1], words) : 0);
}

function trackMatch(path, words) {
  const pathParts = path.split("/");
  const filename = pathParts.pop().replace(/\.[^.]+$/, "");
  const folder = pathParts.at(-1) || "";
  const exactFolder = chipMatch(folder, words) === 3;
  const soundtrack = exactFolder && gameRoot.test(pathParts[0] || "") && !arrangementRoot.test(path);
  const folderScore = gameTitleMatch(folder, words) * 3 + (exactFolder ? 2 : 0) + (soundtrack ? 2 : 0);
  const score = Math.max(chipMatch(filename, words) * 4, folderScore);
  return score || chipMatch(path, words);
}

export function matchesChip(track, query) {
  const words = chipWords(query);
  return !words.length || Boolean(trackMatch(track.cataloguePath || `${track.detail || ""}/${track.title}`, words));
}

function orderedTracks(items, words) {
  const tracks = new Map();
  for (const track of items) {
    if (!track) continue;
    const score = trackMatch(track.cataloguePath, words) + (track.engine ? 20 : 0);
    const existing = tracks.get(track.id);
    if (!existing || score > existing.score) tracks.set(track.id, {track, score});
  }
  return [...tracks.values()].sort((a, b) => b.score - a.score).map(({track}) => track);
}

async function catalogueJson(endpoint, params, signal) {
  const response = await fetch(new URL(`api/${endpoint}?${new URLSearchParams(params)}`, chipPlayerSource),
    {credentials:"omit", signal:AbortSignal.any([signal, AbortSignal.timeout(6500)])});
  if (!response.ok) throw new Error("Chipplayer catalogue unavailable");
  return response.json();
}

async function gameTracks(rows, words, signal) {
  const games = new Map();
  for (const {file} of rows) {
    if (typeof file !== "string") continue;
    const parts = file.split("/");
    if (parts.length < 3 || !gameRoot.test(parts[0])) continue;
    const score = gameTitleMatch(parts.at(-2), words);
    if (score < 2) continue;
    const path = parts.slice(0, -1).join("/");
    const playable = Object.hasOwn(engines, parts.at(-1).split(".").at(-1).toLowerCase());
    const scoreWithSource = score * 4 + Number(playable) + (arrangementRoot.test(path) ? 0 : 2);
    games.set(path, Math.max(games.get(path) || 0, scoreWithSource));
  }
  const paths = [...games].sort((a, b) => b[1] - a[1]).slice(0, 2);
  const results = await Promise.allSettled(paths.map(async ([path]) => {
    const entries = await catalogueJson("browse", {path}, signal);
    return tracksFromListing(entries);
  }));
  signal.throwIfAborted();
  return {games:[...games].sort((a, b) => b[1] - a[1]).map(([path]) => chipGame(path)).filter(Boolean),
    tracks:results.flatMap((result) => result.status === "fulfilled" ? result.value : [])};
}

function tracksFromListing(entries) {
  return entries.filter((entry) => entry.type === "file").map(({songId, path:file, href}) => chipTrack({song_id:songId, file, href})).filter(Boolean);
}

function trackFromRow([song_id, file, href]) {
  return chipTrack({song_id, file, href:href || new URL(`catalog/${encodePath(file)}`, chipPlayerSource).href});
}

function gamePageItems(entries) {
  return {tracks:tracksFromListing(entries), folders:entries.filter((entry) => entry.type === "directory").map((entry) => chipGame(entry.path)).filter(Boolean), complete:true};
}

export async function loadChipGame(game, signal) {
  const path = game.cataloguePath;
  const cache = await globalThis.caches?.open("antenna-chip-game-pages-v1").catch(() => null);
  const key = new URL(`./data/chip-game?${new URLSearchParams({path})}`, document.baseURI);
  if (navigator.onLine && Date.now() >= retryLiveCatalogueAfter) {
    try {
      const listing = await catalogueJson("browse", {path}, signal);
      if (Array.isArray(listing) && listing.length) {
        if (cache) await cache.put(key, new Response(JSON.stringify(listing))).catch(() => {});
        return gamePageItems(listing);
      }
    } catch { signal.throwIfAborted(); }
  }
  const stored = await cache?.match(key).then((response) => response?.json()).catch(() => null);
  signal.throwIfAborted();
  if (Array.isArray(stored)) return gamePageItems(stored);
  gameListingsRequest ??= fetch("./data/chip-game-listings.json?v=1", {signal:AbortSignal.timeout(12000)}).then((response) => {
    if (!response.ok) throw new Error("Saved game listings unavailable");
    return response.json();
  }).catch(() => {
    gameListingsRequest = null;
    return {};
  });
  const listings = await gameListingsRequest;
  signal.throwIfAborted();
  if (Object.hasOwn(listings, path)) return gamePageItems(listings[path]);
  const {tracks, games} = await savedCatalogue();
  signal.throwIfAborted();
  const parent = (value) => value.slice(0, value.lastIndexOf("/"));
  return {tracks:tracks.filter((row) => parent(row[1]) === path).map(trackFromRow).filter(Boolean),
    folders:games.filter((folder) => parent(folder) === path).map(chipGame).filter(Boolean), complete:false};
}

function savedCatalogue() {
  catalogueRequest ??= fetch("./data/chip-catalogue.json?v=2", {signal:AbortSignal.timeout(12000)}).then(async (response) => {
    if (!response.ok) throw new Error("Saved Chipplayer catalogue unavailable");
    return response.json();
  }).catch((error) => {
    catalogueRequest = null;
    throw error;
  });
  return catalogueRequest;
}

async function searchSavedChips(words, limit, signal, includeGames) {
  const {tracks, games} = await savedCatalogue();
  signal.throwIfAborted();
  const rows = tracks.map((row) => ({row, score:trackMatch(row[1], words)})).filter(({score}) => score);
  rows.sort((a, b) => b.score - a.score);
  const items = [];
  const seen = new Set();
  for (const {row} of rows) {
    if (seen.has(row[0])) continue;
    const track = trackFromRow(row);
    if (!track) continue;
    seen.add(row[0]);
    items.push(track);
    if (items.length > limit) break;
  }
  const matched = [];
  if (includeGames) {
    for (const path of games) {
      const title = path.split("/").at(-1);
      const score = gameTitleMatch(title, words);
      if (score && (score >= 2 || !items.length)) matched.push({path, title, score});
    }
    matched.sort((a, b) => b.score - a.score || Number(arrangementRoot.test(a.path)) - Number(arrangementRoot.test(b.path)) || a.title.localeCompare(b.title));
  }
  return {...pagedChipResults(matched.map(({path}) => chipGame(path)).filter(Boolean), items, limit), saved:true};
}

function pagedChipResults(games, tracks, limit, hasMoreTracks = false) {
  const gameLimit = Math.max(limit - tracks.length, Math.floor(limit / 4));
  const items = [...games.slice(0, gameLimit), ...tracks].slice(0, limit);
  return {items, hasMore:limit < catalogueLimit && (hasMoreTracks || games.length > gameLimit || items.length < games.length + tracks.length)};
}

export async function searchChips(query, signal, page = 1, {includeGames = false, useSaved = false} = {}) {
  const words = chipWords(query.slice(0, 120));
  if (!words.length) return {items:[], hasMore:false};
  const limit = Math.min(page * resultPageSize, catalogueLimit);
  if (!useSaved && Date.now() >= retryLiveCatalogueAfter) {
    try {
      const {items:rows} = await catalogueJson("search", {query:words.join(" "), limit}, signal);
      if (!Array.isArray(rows)) throw new Error("Unexpected Chipplayer catalogue response");
      const expanded = await gameTracks(rows, words, signal);
      const tracks = orderedTracks([...rows.map(chipTrack), ...expanded.tracks], words);
      if (tracks.length) return pagedChipResults(includeGames ? expanded.games : [], tracks, limit, rows.length === limit);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof TypeError) retryLiveCatalogueAfter = Date.now() + 5 * 60 * 1000;
    }
  }
  return searchSavedChips(words, limit, signal, includeGames);
}

function chipAudioUrls(value) {
  const url = new URL(value);
  if (url.origin === "https://gifx.co" && url.pathname.startsWith("/music/")) {
    return [new URL(`/catalog/${url.pathname.slice("/music/".length)}`, chipPlayerSource).href, url.href];
  }
  if (url.origin === new URL(chipPlayerSource).origin && url.pathname.startsWith("/catalog/")) {
    return [url.href, `https://gifx.co/music/${url.pathname.slice("/catalog/".length)}`];
  }
  return [url.href];
}

async function resolveSavedMidi(track, signal) {
  const id = track.id.slice(5);
  try {
    const page = await fetch(track.url, {credentials:"omit", signal:AbortSignal.any([signal, AbortSignal.timeout(6500)])});
    if (page.ok) {
      // The share page publishes the file address as JSON. Read it without running its scripts.
      const config = (await page.text()).match(/\bwindow\.__chipConfig\s*=\s*(\{[^\r\n]*?\});<\/script>/)?.[1];
      if (config) {
        const {songId, songPath, songUrl} = JSON.parse(config);
        const source = songId === id && chipTrack({song_id:songId, file:songPath, href:songUrl});
        if (source?.engine === "midi") return source.url;
      }
    }
  } catch { signal.throwIfAborted(); }
  const query = chipWords(track.title).join(" ");
  try {
    const {items} = await catalogueJson("search", {query, limit:100}, signal);
    const source = chipTrack(items.find((item) => item.song_id === id));
    if (source?.engine === "midi") return source.url;
  } catch { signal.throwIfAborted(); }
  const {tracks} = await savedCatalogue();
  signal.throwIfAborted();
  const entry = tracks.find(([songId]) => songId === id);
  const source = entry && chipTrack({song_id:id, file:entry[1], href:entry[2] || new URL(`catalog/${encodePath(entry[1])}`, chipPlayerSource).href});
  if (source?.engine !== "midi") throw new Error("The saved MIDI file could not be found");
  return source.url;
}

function runChipWorker(message, signal, transfer = [], onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./chip-worker.js?v=8", import.meta.url), {type:"module"});
    const timeout = message.format === "mp3" ? 90000 : message.engine === "midi" ? 55000 : 35000;
    let timer;
    function watchProgress() {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new Error("Chiptune took too long to respond")), timeout);
    }
    function finish(error, result) {
      clearTimeout(timer);
      worker.terminate();
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(result);
    }
    const abort = () => finish(signal.reason);
    signal?.addEventListener("abort", abort, {once:true});
    worker.onmessage = ({data}) => {
      if (data.progress != null) {
        watchProgress();
        onProgress?.(data.progress);
      } else if (data.error) finish(new Error(data.error));
      else if (data.stream) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve({stream:{duration:data.duration, pull:() => worker.postMessage({pull:true}), close:() => worker.terminate(),
          listen(listener) {
            worker.onmessage = (event) => listener(event.data);
            worker.onerror = () => listener({error:"Chiptune playback stopped"});
          },
        }});
      }
      else finish(null, {
        audio:new Blob([new Uint8Array(data.buffer, 0, data.size)], {type:data.type}), limited:data.limited, estimated:data.estimated,
      });
    };
    worker.onerror = () => finish(new Error("Chiptune decoder unavailable"));
    watchProgress();
    if (signal?.aborted) abort();
    else worker.postMessage(message, transfer);
  });
}

export async function decodeChip(track, signal, format = "wav", onProgress, progressive = false) {
  const url = track.lookupMidi ? await resolveSavedMidi(track, signal || AbortSignal.timeout(18000)) : track.url;
  const sidPath = /^High Voltage SID Collection\/(.+\.sid)$/i.exec(track.cataloguePath)?.[1];
  return runChipWorker({urls:chipAudioUrls(url), engine:track.engine, sidPath, format, progressive}, signal, [], onProgress);
}

export async function convertChipWav(audio, onProgress) {
  const wav = await audio.arrayBuffer();
  return (await runChipWorker({wav, format:"mp3"}, null, [wav], onProgress)).audio;
}
