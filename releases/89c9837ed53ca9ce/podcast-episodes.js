import {libraryKey, loadLatestPodcastEpisode} from "./sources.js?v=11";
import {element} from "./ui.js?v=10";

export function podcastEpisodes(displayDate) {
  const sources = new WeakMap();
  const cache = new Map();
  const active = new Map();
  const visible = new Set();
  let cells = new Map();
  let useRelay;

  function setEpisode(cell, episode, loading = false) {
    const label = element("span", "podcast-latest-label", "Latest episode");
    label.setAttribute("aria-hidden", "true");
    const title = element("span", "podcast-latest-title", episode?.title || "");
    const note = element(episode?.date ? "time" : "span", "result-detail",
      loading ? "Loading episode…" : episode ? displayDate(episode.date) || "Date unavailable" :
        episode === null ? "No episodes listed" : "Episode details unavailable");
    if (episode?.date) note.dateTime = /^\d{4}-\d{2}-\d{2}$/.test(episode.date) ? episode.date : new Date(episode.date).toISOString();
    cell.replaceChildren(label, ...(episode ? [title] : []), note);
  }

  function pump() {
    if (!navigator.onLine) return;
    for (const cell of visible) {
      if (active.size >= 4) break;
      const {source, key} = cells.get(cell);
      if (active.has(key)) continue;
      if (cache.get(key)?.expires > Date.now()) continue;
      const ticket = new AbortController();
      active.set(key, ticket);
      void loadLatestPodcastEpisode(source, useRelay, ticket.signal).catch(() => undefined).then((episode) => {
        if (ticket.signal.aborted) return;
        if (cache.size >= 128) cache.delete(cache.keys().next().value);
        cache.set(key, {episode, expires:Date.now() + (episode === undefined ? 30000 : 300000)});
        for (const [current, result] of cells) if (result.key === key) setEpisode(current, episode);
      }).finally(() => {
        active.delete(key);
        pump();
      });
    }
  }

  const observer = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
    for (const {target, isIntersecting} of entries) {
      if (cells.has(target) && isIntersecting) visible.add(target);
      else visible.delete(target);
    }
    pump();
  }, {rootMargin:"180px 0px"}) : null;

  return {
    cell(source) {
      const cell = element("div", "podcast-latest");
      cell.setAttribute("role", "group");
      cell.setAttribute("aria-label", "Latest episode");
      sources.set(cell, source);
      return cell;
    },
    show(main, relay) {
      if (!cells.size && !main.querySelector(".podcast-latest")) return;
      observer?.disconnect();
      visible.clear();
      useRelay = relay;
      cells = new Map([...main.querySelectorAll(".podcast-latest")].map((cell) => {
        const source = sources.get(cell);
        return [cell, {source, key:JSON.stringify([libraryKey(source.url), source.appleId, relay])}];
      }));
      const keys = new Set([...cells.values()].map(({key}) => key));
      for (const [key, ticket] of active) if (!keys.has(key) || !navigator.onLine) ticket.abort();
      for (const [cell, {key}] of cells) {
        const result = cache.get(key);
        if (result?.expires > Date.now()) setEpisode(cell, result.episode);
        else if (!navigator.onLine) setEpisode(cell, undefined);
        else {
          setEpisode(cell, undefined, true);
          if (observer) observer.observe(cell);
          else visible.add(cell);
        }
      }
      pump();
    },
    refresh() {
      cache.clear();
      for (const ticket of active.values()) ticket.abort();
    },
  };
}
