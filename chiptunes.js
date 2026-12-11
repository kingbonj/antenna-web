import {resultPageSize} from "./sources.js?v=9";

export const chipPlayerSource = "https://chiptune.app/";
const musicHosts = new Set(["chiptune.app", "gifx.co", "api.modarchive.org", "modland.com"]);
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
  return {id:`chip:${item.song_id}`, title, kind:"chip", engine, url:engine ? rawUrl.href : "", link:link.href,
    detail:[path.at(-1), extension.toUpperCase()].filter(Boolean).join(" · "), art:"./assets/electronic.webp"};
}

export const chipFeatured = [
  ["XUXQr3z8", "Tetris", "Game Mods/- Arranged -/Tetris (Arcade, 1988)/tetris.mod"],
  ["juzbmz42", "Chrono Trigger", "Nintendo SNES/Chrono Trigger/102 Chrono Trigger.spc"],
  ["lG3ciF5F", "Castlevania", "Nintendo/Castlevania/Castlevania.nsfe"],
  ["EvnABi6g", "Aryx", "Contemporary/Random Tracker Tunes/aryx.s3m"],
].map(([song_id, title, file]) => ({...chipTrack({song_id, file,
  href:`https://gifx.co/music/${file.split("/").map(encodeURIComponent).join("/")}`}), title}));

export async function searchChips(query, signal, page = 1) {
  const maximum = 500;
  const limit = Math.min(page * resultPageSize, maximum);
  const params = new URLSearchParams({query:query.slice(0, 120), limit});
  const response = await fetch(new URL(`api/search?${params}`, chipPlayerSource),
    {credentials:"omit", signal:AbortSignal.any([signal, AbortSignal.timeout(10000)])});
  if (!response.ok) throw new Error("Chipplayer catalogue unavailable");
  const {items} = await response.json();
  if (!Array.isArray(items)) throw new Error("Unexpected Chipplayer catalogue response");
  const tracks = new Map();
  for (const item of items) {
    const track = chipTrack(item);
    if (track && (!tracks.has(track.id) || (!tracks.get(track.id).engine && track.engine))) tracks.set(track.id, track);
  }
  return {items:[...tracks.values()], hasMore:items.length === limit && limit < maximum};
}

function runChipWorker(message, signal, transfer = [], onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./chip-worker.js?v=4", import.meta.url), {type:"module"});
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
  return runChipWorker({url:track.url, engine:track.engine, format}, signal);
}

export async function convertChipWav(audio, onProgress) {
  const wav = await audio.arrayBuffer();
  return (await runChipWorker({wav, format:"mp3"}, null, [wav], onProgress)).audio;
}
