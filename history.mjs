export const historyLimit = 100;

export function playbackHistory(library) {
  if (Array.isArray(library.history)) return library.history.filter((entry) => entry?.id && entry.track?.url).slice(0, historyLimit);
  if (!Array.isArray(library.recent)) return [];
  return library.recent.filter((track) => track?.kind === "radio" && track.id && track.url)
    .map((track) => ({id:`station:${track.id}`, track, playedAt:null})).slice(0, historyLimit);
}

export function mergePlaybackHistory(first, second) {
  const entries = new Map();
  for (const entry of [...playbackHistory(first), ...playbackHistory(second)]) {
    if (!entries.has(entry.id)) entries.set(entry.id, entry);
  }
  return [...entries.values()].sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0)).slice(0, historyLimit);
}
