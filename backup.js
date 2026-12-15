import {chatConversationUrl} from "./chat-prompts.js?v=1";
import {mergePlaybackHistory, playbackHistory} from "./history.mjs?v=1";
import {libraryKey, safeUrl} from "./sources.js?v=11";

const format = "antenna-config";
const version = 1;
export const backupSizeLimit = 5 * 1024 * 1024;
const favoritesKinds = ["radio", "otr", "episode", "chip", "chip-game"];
const followKinds = ["feed", "podcast"];
const bookmarkKinds = ["article", "episode"];
const pages = ["stations", "favorites", "podcasts", "otr", "chipplayer", "signals", "history", "settings"];
const mainTabs = pages.slice(0, 6);
const engines = ["gme", "xmp", "midi", "vgm", "sid", "v2m"];
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const text = (value, limit = 1024) => typeof value === "string" ? value.slice(0, limit) : "";
const links = ["url", "alternateUrl", "link", "site", "image", "programmeLink"];
const details = ["detail", "topic", "publisher", "tags", "country", "countrycode", "language", "cataloguePath", "date", "aired"];

function itemConfig(item, kinds) {
  if (!record(item) || !kinds.includes(item.kind) || !text(item.title).trim()) return null;
  const result = {kind:item.kind, title:text(item.title), id:text(item.id, 8192)};
  for (const key of links) {
    const url = safeUrl(text(item[key], 8192));
    if (url) result[key] = url;
  }
  if (!result.id && !result.url || ["radio", "otr", ...followKinds].includes(result.kind) && !result.url) return null;
  if (!result.id) delete result.id;
  for (const key of details) {
    const value = text(item[key]);
    if (value) result[key] = value;
  }
  if (typeof item.art === "string" && /^\.\/assets\/[\w-]+\.(?:webp|png)$/.test(item.art)) result.art = item.art;
  for (const key of ["otr", "lookupMidi", "relay"]) if (item[key] === true) result[key] = true;
  for (const key of ["episodeNumber", "seconds"]) {
    if (Number.isFinite(item[key]) && item[key] >= 0) result[key] = item[key];
  }
  if (item.kind === "radio") {
    if (Number.isFinite(item.bitrate) && item.bitrate > 0) result.bitrate = item.bitrate;
    if (text(item.codec, 32)) result.codec = text(item.codec, 32);
  }
  if (engines.includes(item.engine)) result.engine = item.engine;
  return result;
}

function selections(value, clean) {
  const entries = record(value) ? Object.entries(value) : [];
  return Object.fromEntries(entries.filter(([key]) => /^[a-z]+:[a-z-]+$/.test(key)).flatMap(([key, choice]) => {
    const saved = clean(choice);
    return saved ? [[key, saved]] : [];
  }));
}

function settingsConfig(settings = {}) {
  return {
    theme: settings.theme === "light" ? "light" : "dark",
    accent: ["teal", "red", "blue"].includes(settings.accent) ? settings.accent : "amber",
    volume: Number.isFinite(settings.volume) && settings.volume >= 0 && settings.volume <= 1 ? settings.volume : 0.8,
    relay: settings.relay === true,
    signalDays: Number.isSafeInteger(settings.signalDays) && settings.signalDays > 0 ? settings.signalDays : 7,
    notifications: settings.notifications === true,
    chatConversation: chatConversationUrl(settings.chatConversation),
    navigation: {
      order: Array.isArray(settings.navigation?.order) ? settings.navigation.order.filter((page) => mainTabs.includes(page)) : [],
      landing: pages.includes(settings.navigation?.landing) ? settings.navigation.landing : "stations",
    },
    views: Object.fromEntries(pages.filter((page) => ["list", "tiles"].includes(settings.views?.[page]))
      .map((page) => [page, settings.views[page]])),
    artwork: selections(settings.artwork, (choice) => /^[a-z0-9-]{1,100}$/.test(text(choice, 101)) ? choice : null),
    featured: selections(settings.featured, (choice) => {
      if (!record(choice) || !text(choice.id, 8192)) return null;
      const item = itemConfig(choice.item, [...favoritesKinds, ...followKinds, ...bookmarkKinds]);
      return {id:text(choice.id, 8192), ...(item && {item})};
    }),
  };
}

function list(value, kinds) {
  return Array.isArray(value) ? value.map((item) => itemConfig(item, kinds)).filter(Boolean) : [];
}

export function createBackup(library) {
  return {format, version, settings:settingsConfig(library.settings),
    favorites:list(library.favorites, favoritesKinds),
    follows:list(library.follows, followKinds),
    customStations:list(library.customStations, ["radio"]),
    saved:list(library.saved, bookmarkKinds).map((item) => ({...item, bookmarkOnly:true})),
    history:playbackHistory(library).flatMap((entry) => {
      const id = text(entry.id, 8192);
      const track = itemConfig(entry.track, favoritesKinds);
      if (!id || !track?.url) return [];
      const title = text(entry.song?.title);
      const song = title ? {title, artist:text(entry.song.artist)} : undefined;
      return [{id, track, song, playedAt:Number.isFinite(entry.playedAt) ? entry.playedAt : null}];
    }),
  };
}

export async function readBackup(file) {
  if (file.size > backupSizeLimit) throw new Error("This backup is larger than 5 MB.");
  let data;
  try { data = JSON.parse(await file.text()); }
  catch { throw new Error("This file isn’t a readable Antenna backup."); }
  if (data?.format !== format) throw new Error("This file isn’t an Antenna backup.");
  if (data.version !== version) throw new Error("This Antenna backup uses an unsupported version.");
  if (!record(data.settings) || !["favorites", "follows", "customStations", "saved", "history"].every((key) => Array.isArray(data[key]))) {
    throw new Error("This Antenna backup is incomplete.");
  }
  const backup = createBackup(data);
  if (["favorites", "follows", "customStations", "saved", "history"].some((key) => backup[key].length < data[key].length)) {
    throw new Error("This Antenna backup contains invalid library entries.");
  }
  return backup;
}

function mergeItems(current, restored, key) {
  const entries = new Map((Array.isArray(current) ? current : []).map((item) => [key(item), item]));
  for (const item of Array.isArray(restored) ? restored : []) if (!entries.has(key(item))) entries.set(key(item), item);
  return [...entries.values()];
}

function mergeFavorites(current, restored) {
  const favorites = Array.isArray(current) ? [...current] : [];
  const idKey = (item) => item.id && `${item.kind}:${item.id}`;
  const radioKey = (item) => item.kind === "radio" && item.url && libraryKey(item.url);
  const ids = new Set(favorites.map(idKey).filter(Boolean));
  const radioUrls = new Set(favorites.map(radioKey).filter(Boolean));
  for (const item of restored) {
    const id = idKey(item);
    const url = radioKey(item);
    if (ids.has(id) || radioUrls.has(url)) continue;
    favorites.push(item);
    if (id) ids.add(id);
    if (url) radioUrls.add(url);
  }
  return favorites;
}

export function restoreBackup(current, backup) {
  const stationKey = (item) => libraryKey(item.url);
  return {...current,
    settings: backup.settings,
    favorites: mergeFavorites(current.favorites, backup.favorites),
    follows: mergeItems(backup.follows, current.follows, (item) => `${item.kind}:${libraryKey(item.url)}`),
    customStations: mergeItems(current.customStations, backup.customStations, stationKey),
    saved: mergeItems(current.saved, backup.saved, (item) => item.id || item.link || item.url).slice(0, 30),
    history: mergePlaybackHistory(current, backup),
  };
}
