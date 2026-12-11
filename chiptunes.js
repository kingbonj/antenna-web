import {resultPageSize} from "./sources.js?v=9";

export const chipPlayerSource = "https://chiptune.app/";
const musicHosts = new Set(["chiptune.app", "gifx.co", "api.modarchive.org", "modland.com"]);
const gameRoot = /^(?:Game (?:Mods|MIDI)|Nintendo(?: .*)?|Sega .*|VGM Rips|vgmusic\.com MIDI)$/i;
const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");
const catalogueLimit = 500;
let catalogueRequest;
let retryLiveCatalogueAfter = 0;
const engines = {
  ay:"gme", gbs:"gme", nsf:"gme", nsfe:"gme", spc:"gme",
  it:"xmp", mod:"xmp", s3m:"xmp", xm:"xmp",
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
  const folderScore = gameTitleMatch(folder, words) * 3 + (chipMatch(folder, words) === 3 ? 2 : 0);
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
    games.set(path, Math.max(games.get(path) || 0, score * 2 + Number(playable)));
  }
  const paths = [...games].sort((a, b) => b[1] - a[1]).slice(0, 2);
  const results = await Promise.allSettled(paths.map(async ([path]) => {
    const entries = await catalogueJson("browse", {path}, signal);
    return entries.filter((entry) => entry.type === "file").map(({songId, path:file, href}) => chipTrack({song_id:songId, file, href}));
  }));
  signal.throwIfAborted();
  return results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
}

function savedCatalogue() {
  catalogueRequest ??= fetch("./data/chip-catalogue.json?v=1", {signal:AbortSignal.timeout(12000)}).then(async (response) => {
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
  for (const {row:[song_id, file, href]} of rows) {
    if (seen.has(song_id)) continue;
    const track = chipTrack({song_id, file, href:href || new URL(`catalog/${encodePath(file)}`, chipPlayerSource).href});
    if (!track) continue;
    seen.add(song_id);
    items.push(track);
    if (items.length > limit) break;
  }
  const hasExactGameTracks = rows.some(({row}) => gameTitleMatch(row[1].split("/").at(-2) || "", words) === 3);
  if (includeGames && !hasExactGameTracks) {
    const matched = [];
    for (const path of games) {
      const parts = path.split("/");
      const title = parts.at(-1);
      const score = gameTitleMatch(title, words);
      if (score && (!items.length || score === 3)) matched.push({path, title, score});
    }
    matched.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    const gameItems = matched.slice(0, limit + 1).map(({path, title}) => ({id:`chip-game:${path}`, kind:"chip-game", title,
      detail:path.split("/").slice(0, -1).join(" · "), link:new URL(`browse/${encodePath(path)}`, chipPlayerSource).href}));
    items.unshift(...gameItems);
  }
  return {items:items.slice(0, limit), hasMore:limit < catalogueLimit && items.length > limit, saved:true};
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
      const items = orderedTracks([...rows.map(chipTrack), ...expanded], words);
      if (items.length) return {items:items.slice(0, limit), hasMore:limit < catalogueLimit && (rows.length === limit || items.length > limit)};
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

function runChipWorker(message, signal, transfer = [], onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./chip-worker.js?v=5", import.meta.url), {type:"module"});
    const timeout = message.format === "mp3" ? 90000 : 35000;
    const timer = setTimeout(() => finish(new Error("Chiptune took too long to process")), timeout);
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
      if (data.progress != null) onProgress?.(data.progress);
      else if (data.error) finish(new Error(data.error));
      else finish(null, {
        audio:new Blob([new Uint8Array(data.buffer, 0, data.size)], {type:data.type}), limited:data.limited,
      });
    };
    worker.onerror = () => finish(new Error("Chiptune decoder unavailable"));
    if (signal?.aborted) abort();
    else worker.postMessage(message, transfer);
  });
}

export function decodeChip(track, signal, format = "wav") {
  return runChipWorker({urls:chipAudioUrls(track.url), engine:track.engine, format}, signal);
}

export async function convertChipWav(audio, onProgress) {
  const wav = await audio.arrayBuffer();
  return (await runChipWorker({wav, format:"mp3"}, null, [wav], onProgress)).audio;
}
