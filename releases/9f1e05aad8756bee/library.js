import {historyLimit, playbackHistory} from "./history.mjs?v=1";

export const legacyLibraryKey = "antenna-library-v1";
const changeKey = "antenna-library-revision";
let database;
const changes = typeof BroadcastChannel === "function" ? new BroadcastChannel("antenna-library") : null;

function legacyValue() {
  try { return localStorage.getItem(legacyLibraryKey); }
  catch { return null; }
}

function parseLegacy(value) {
  try { return JSON.parse(value || "{}") || {}; }
  catch { return {}; }
}

export function legacyLibrary() { return parseLegacy(legacyValue()); }

function openDatabase() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("antenna-library", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("library");
      request.result.createObjectStore("feeds").createIndex("checked", "checked");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const legacySettings = (settings) => ({theme:"dark", accent:"amber", volume:0.8, relay:false, signalDays:7,
  views:{}, featured:{}, artwork:{}, ...settings});

function mergeSettings(current, previous, legacy) {
  previous = record(previous) ? previous : {};
  legacy = record(legacy) ? legacy : {};
  const merged = {...current};
  for (const key of new Set([...Object.keys(previous), ...Object.keys(legacy)])) {
    if (equal(previous[key], legacy[key])) continue;
    if (record(previous[key]) || record(legacy[key])) merged[key] = mergeSettings(current?.[key], previous[key], legacy[key]);
    else if (key in legacy) merged[key] = legacy[key];
    else delete merged[key];
  }
  return merged;
}

function changesFromOldWindow(current, previous, legacy) {
  // v41 writes full snapshots. Apply only changes relative to its preceding snapshot.
  const result = {...current, settings:mergeSettings(current.settings, legacySettings(previous.settings), legacySettings(legacy.settings))};
  for (const field of ["favorites", "follows", "saved", "history"]) {
    const key = ({kind, id, url}) => field === "follows" || (field === "favorites" && kind === "radio") ? `${kind}:${url}` : id;
    const entries = (library) => field === "history" ? playbackHistory(library) : library[field] || [];
    const earlier = new Map(entries(previous).map((item) => [key(item), item]));
    const incoming = new Map(entries(legacy).map((item) => [key(item), item]));
    const changed = [...incoming].filter(([id, item]) => !equal(earlier.get(id), item));
    const replaced = new Set(changed.map(([id]) => id));
    result[field] = [...changed.map(([, item]) => item), ...entries(current).filter((item) => {
      const id = key(item);
      return !replaced.has(id) && (incoming.has(id) || !earlier.has(id));
    })];
  }
  result.history.sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0));
  result.history = result.history.slice(0, historyLimit);
  result.saved = result.saved.slice(0, 30);
  return result;
}

export function readLibrary() { return updateLibrary(); }

export async function updateLibrary(change) {
  const db = await openDatabase();
  let written = false;
  const next = await new Promise((resolve, reject) => {
    const transaction = db.transaction("library", "readwrite");
    const store = transaction.objectStore("library");
    const request = store.get("current");
    const baseline = store.get("legacy");
    let updated;
    baseline.onsuccess = () => {
      try {
        const value = legacyValue();
        let current = request.result ?? parseLegacy(value);
        if (request.result && value !== null && baseline.result !== undefined && baseline.result !== value) {
          current = changesFromOldWindow(current, parseLegacy(baseline.result), parseLegacy(value));
        }
        updated = change ? change(current) : current;
        const applied = Boolean(change && updated);
        if (applied || current !== request.result) {
          store.put(updated || current, "current");
          written = applied || Boolean(request.result);
        }
        if (baseline.result !== value) store.put(value, "legacy");
      } catch (error) {
        reject(error);
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(updated);
    transaction.onabort = () => reject(transaction.error || new Error("Library transaction cancelled"));
  });
  if (written) {
    if (changes) changes.postMessage("changed");
    else try { localStorage.setItem(changeKey, crypto.randomUUID()); } catch {}
  }
  return next;
}

export function watchLibrary(callback) {
  const refresh = () => void readLibrary().then(callback).catch(console.error);
  changes?.addEventListener("message", refresh);
  window.addEventListener("storage", (event) => {
    if (event.key === changeKey || event.key === legacyLibraryKey) refresh();
  });
}

export async function recentFeeds() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction("feeds").objectStore("feeds").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function storeRecentFeed(key, feed) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("feeds", "readwrite");
    const store = transaction.objectStore("feeds");
    if (feed) {
      store.put({key, ...feed, items:feed.items.slice(0, 100).map(({body, text, ...item}) => ({...item,
        ...(body ? {body:{...body, html:String(body.html || "").slice(0, 16000)}} : {text:text?.slice(0, 16000)})}))}, key);
      const request = store.index("checked").openKeyCursor(null, "prev");
      let count = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (++count > 32) store.delete(cursor.primaryKey);
        cursor.continue();
      };
    } else store.delete(key);
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}
