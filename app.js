import {button, element, icon, image} from "./ui.js?v=6";
import {safeUrl, httpsUrl, libraryKey, normalizeStation, matches, stationGenres, hasStationGenre,
  matchesStation, radioSearch, radioGenres, podcastSearch, loadFeed, onlineFeeds, otrArchive, otrFeatured,
  searchOtr, loadOtr} from "./sources.js?v=8";
import {Player, formatTime} from "./player.js?v=15";
import {currentDownloads, storeDownloads, downloadListKey, downloadRevision, runDownloadWork,
  fetchEpisode, saveEpisode, eraseEpisode, openDownloadFolder} from "./offline.js?v=2";
import {readCatalogue, catalogueHash, storedCatalogue, storeCatalogue, checkAppBuild} from "./updates.js?v=2";
import {notificationPermission, requestNotifications, sendNotification} from "./notifications.js?v=1";
import {chipPlayerSource, chipFeatured, searchChips, decodeChip} from "./chiptunes.js?v=3";

const node = (id) => document.getElementById(id);
const main = node("content");
const input = node("query");
const dialog = node("dialog");
const standaloneMode = matchMedia("(display-mode: standalone)");
const routes = {stations:"Stations", favorites:"Favorites", podcasts:"Podcasts", otr:"Old Time Radio", chipplayer:"Chipplayer",
  signals:"Signals", settings:"Settings"};
const defaultViews = {stations:"tiles", favorites:"tiles", podcasts:"list", otr:"list", chipplayer:"list", signals:"list"};
const searchLabels = {stations:"Search stations or genres", favorites:"Search favorites", podcasts:"Search podcasts",
  otr:"Search the radio archive", chipplayer:"Search music, games or artists", signals:"Search RSS feeds"};
const otrEpisodeLimit = 48;
const quickGenres = ["Jazz","Chill","Rock","Electronic","Classical","Talk"]
  .map((name) => stationGenres.find(({label}) => label === name));
const asset = (file) => `./assets/${file}.webp`;
const storageKey = "antenna-library-v1";
const hostedAntenna = "https://kingbonj.github.io/antenna-web/";
const project = "https://github.com/kingbonj/antenna-web";
const appBuild = new URL(import.meta.url).searchParams.get("v");

function restore() {
  try { return JSON.parse(localStorage.getItem(storageKey) || "{}") || {}; } catch { return {}; }
}

const stored = restore();
const library = {
  favorites:Array.isArray(stored.favorites) ? stored.favorites : [],
  recent:Array.isArray(stored.recent) ? stored.recent : [],
  follows:Array.isArray(stored.follows) ? stored.follows : [],
  saved:Array.isArray(stored.saved) ? stored.saved : [],
  downloads:currentDownloads(Array.isArray(stored.downloads) ? stored.downloads : []),
  settings:{theme:"dark", accent:"amber", volume:0.8, relay:false, ...stored.settings,
    views:{...stored.settings?.views}, featured:{...stored.settings?.featured}},
};
const notificationKey = "antenna-desktop-notifications";

function notificationsEnabled() {
  try { return localStorage.getItem(notificationKey) === "on"; }
  catch { return false; }
}

let route = "stations";
let query = "";
let genre = null;
let showAll = false;
let podcastSection = "discover";
let otrSection = "discover";
let chipSection = "discover";
let signalSection = "timeline";
const timelineFeeds = new Map();
const timelinePageSize = 30;
let timelineLimit = timelinePageSize;
let timelineController;
let timelineObserver;
let stations = [];
const addedStations = [];
let directory = [];
let featuredPodcasts = [];
let installedHash;
let catalogueStationCount = 0;
let remoteStations = null;
let remotePodcasts = [];
let remoteChips = [];
let otrResults = null;
let externalFeeds = [];
let detail = null;
let article = null;
let articleReturn;
let networkMessage = "";
let searchController;
let searchTimer;
let onlineController;
let detailController;
let deferredInstall;
let toastTimer;
const downloading = new Set();
const removingDownloads = new Set();
let clearingDownloads = false;
let openingDownloadFolder = false;
const updateState = {app:{busy:false, message:"", build:null}, catalogue:{busy:false, message:""}};
const workerRegistration = navigator.serviceWorker?.register("./sw.js", {updateViaCache:"none"}).catch(() => null);

function save({featureKey, favorites = false} = {}) {
  try {
    const current = restore();
    if (!favorites && Array.isArray(current.favorites)) library.favorites = current.favorites;
    const featured = {...current.settings?.featured};
    if (featureKey) {
      if (library.settings.featured[featureKey]) featured[featureKey] = library.settings.featured[featureKey];
      else delete featured[featureKey];
    }
    library.settings.featured = featured;
    const next = featureKey ? {...library, ...current, settings:{...library.settings, ...current.settings, featured}} :
      favorites ? {...library, ...current, favorites:library.favorites} : library;
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    toast("Browser storage is full or unavailable.");
  }
}

function toast(message) {
  const banner = node("toast");
  banner.textContent = message;
  banner.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { banner.hidden = true; }, 4200);
}

async function notifyDesktop(title, body, tag) {
  if (!notificationsEnabled()) return false;
  try { return await sendNotification(workerRegistration, {title, body, tag}); }
  catch { return false; }
}

function applyTheme() {
  document.documentElement.dataset.theme = library.settings.theme;
  document.documentElement.dataset.accent = library.settings.accent;
  document.querySelector('meta[name="theme-color"]').content = library.settings.theme === "light" ? "#f0e6d3" : "#231f1b";
}

function updateNowPlaying(track, playing, requestedChip) {
  main.querySelectorAll("[data-track]").forEach((row) => {
    const active = row.dataset.track === track?.id && playing;
    const loading = row.dataset.track === requestedChip?.id;
    if (row.dataset.playing === String(active) && row.dataset.loading === String(loading)) return;
    row.dataset.playing = String(active);
    row.dataset.loading = String(loading);
    const control = row.querySelector("[data-play-title]");
    if (control) control.setAttribute("aria-label", `${loading ? "Cancel loading" : active ? "Pause" : "Play"} ${control.dataset.playTitle}`);
    if (control?.classList.contains("hero-play")) {
      control.firstElementChild.replaceWith(icon(loading ? "close" : active ? "pause" : "play"));
      control.lastElementChild.textContent = loading ? "Cancel loading" : active ? "Pause" : control.dataset.playLabel;
    }
  });
  const favorite = node("player-favorite");
  favorite.hidden = !(track?.kind === "radio" || track?.kind === "chip" || track?.otr);
  if (!favorite.hidden) {
    const liked = isFavorite(track);
    favorite.setAttribute("aria-pressed", String(liked));
    favorite.setAttribute("aria-label", liked ? "Remove from favorites" : "Add to favorites");
  }
}

const player = new Player({
  volume:Math.max(0,Math.min(1,Number(library.settings.volume) || 0)),
  changed:updateNowPlaying, notify:toast, downloaded:(id) => library.downloads.find((item) => item.id === id),
  copy:(track) => copyLink(itemLink(track)), favorite:(track) => toggleFavorite(track),
  remember:({track, volume}) => {
    if (track?.kind === "radio") {
      library.recent = [track, ...library.recent.filter((entry) => entry.id !== track.id)].slice(0, 16);
    }
    if (volume != null) library.settings.volume = volume;
    save();
  },
});

function sameFavorite(item, track) {
  return item.kind === track.kind && (item.id === track.id || (track.kind === "radio" && item.url === track.url));
}

function isFavorite(track) { return library.favorites.some((item) => sameFavorite(item, track)); }

function toggleFavorite(track) {
  const current = restore().favorites;
  if (Array.isArray(current)) library.favorites = current;
  const already = isFavorite(track);
  library.favorites = already ? library.favorites.filter((item) => !sameFavorite(item, track)) : [track, ...library.favorites];
  save({favorites:true});
  render();
  toast(already ? "Removed from favorites" : "Added to favorites");
}

function sourceOf(row, kind) {
  return {...row, title:String(row.title || row.url), url:safeUrl(row.url), site:safeUrl(row.site), kind};
}

function catalogueRecords(snapshot) {
  return {
    stations:snapshot.stations.map(normalizeStation).filter(Boolean),
    podcasts:snapshot.podcasts.map((row) => sourceOf(row, "podcast")).filter((row) => row.url),
    feeds:snapshot.feeds.map((row) => sourceOf(row, "feed")).filter((row) => row.url),
  };
}

function validateCatalogue(snapshot) {
  const records = catalogueRecords(snapshot);
  if (Object.keys(records).some((key) => !records[key].length || records[key].length !== snapshot[key].length)) {
    throw new Error("Incomplete source library");
  }
  return records;
}

function applyCatalogue(records) {
  catalogueStationCount = records.stations.length;
  const bundledUrls = new Set(records.stations.map(({url}) => url));
  stations = [...addedStations.filter(({url}) => !bundledUrls.has(url)), ...records.stations];
  featuredPodcasts = records.podcasts;
  directory = records.feeds;
}

function followedSource(source) {
  return library.follows.find((feed) => libraryKey(feed.url) === libraryKey(source.url) && feed.kind === source.kind);
}

function knownFeed(source) { return Boolean(followedSource(source)); }

function toggleFollow(source) {
  const followed = knownFeed(source);
  const subscription = detail?.source === source && detail.rememberRelay ? {...source, relay:true} : source;
  library.follows = followed ? library.follows.filter((feed) =>
    libraryKey(feed.url) !== libraryKey(source.url) || feed.kind !== source.kind) : [subscription, ...library.follows];
  save();
  if (source.kind === "feed") {
    const key = libraryKey(source.url);
    if (followed) timelineFeeds.delete(key);
    else if (detail?.source === source && detail.feed) timelineFeeds.set(key, {items:detail.feed.items, checked:Date.now()});
  }
  render();
  toast(followed ? "Unfollowed" : source.kind === "podcast" ? "Subscribed" : "Feed followed");
}

function itemLink(item) {
  if (["episode", "article", "otr", "chip"].includes(item.kind)) return safeUrl(item.link) || safeUrl(item.url);
  const address = safeUrl(item.url);
  if (!address) return "";
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(location.hostname);
  if (local && (item.kind !== "radio" || item.id === item.url)) return address;
  const url = local ? new URL(hostedAntenna) : new URL(location.pathname, location.origin);
  if (item.kind === "radio") {
    url.hash = "stations";
    url.searchParams.set("station", item.url);
    url.searchParams.set("name", item.title);
  } else if (item.kind === "feed" || item.kind === "podcast") {
    url.hash = item.kind === "feed" ? "signals" : "podcasts";
    url.searchParams.set("feed", item.url);
    url.searchParams.set("name", item.title);
  }
  return url.href;
}

async function copyLink(address) {
  if (!address) return;
  try {
    await navigator.clipboard.writeText(address);
    toast("Link copied");
  } catch {
    const text = element("input");
    text.value = address;
    text.readOnly = true;
    text.setAttribute("aria-label", "Link to copy");
    openDialog("Copy link", text, [], () => { text.focus(); text.select(); });
  }
}

function action(symbol, label, run, extra = {}) {
  return button("", run, {symbol, title:label, className:"icon-button", ...extra});
}

function copyAction(item) {
  const address = itemLink(item);
  return address ? action("copy", `Copy link to ${item.title}`, () => copyLink(address)) : null;
}

function favoriteAction(item, title = item.title) {
  const saved = isFavorite(item);
  const control = action("star", saved ? `Remove ${title} from favorites` : `Add ${title} to favorites`,
    () => toggleFavorite(item), {pressed:saved});
  control.dataset.favoriteId = title === item.title ? item.id : `featured:${item.id}`;
  return control;
}

function pageView() {
  const saved = library.settings.views[route];
  return saved === "list" || saved === "tiles" ? saved : defaultViews[route];
}

function viewSwitch() {
  const group = element("div", "view-switch");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "View layout");
  for (const [view, label] of [["list","List view"],["tiles","Tile view"]]) {
    const control = action(view, label, () => {
      if (pageView() === view) return;
      library.settings.views[route] = view;
      main.dataset.view = view;
      for (const option of group.children) option.setAttribute("aria-pressed", String(option === control));
      save();
    }, {pressed:pageView() === view});
    control.id = `view-${view}`;
    group.append(control);
  }
  return group;
}

function header(title, right, subtitle, source) {
  const region = element("header", "page-head");
  const copy = element("div");
  copy.append(element("h1", "", title));
  if (subtitle) copy.append(element("p", "page-intro", subtitle));
  const controls = element("div", "page-actions");
  if (pageView()) controls.append(viewSwitch());
  if (right) controls.append(right);
  if (source) {
    const fallback = asset(featureLooks[route][0]);
    const cover = image(httpsUrl(source.image), fallback, "detail-cover");
    cover.referrerPolicy = "no-referrer";
    const titleGroup = element("div", "detail-title");
    titleGroup.append(cover, copy);
    region.append(titleGroup, controls);
    return region;
  }
  region.append(copy, controls);
  return region;
}

function heading(title, right) {
  const region = element("div", "section-head");
  region.append(element("h2", "", title));
  if (right) region.append(right);
  return region;
}

function blank(text, control) {
  const region = element("div", "empty");
  region.append(element("p", "", text));
  if (control) region.append(control);
  return region;
}

function statusLine() {
  const line = element("p", "status-line", networkMessage);
  line.hidden = !networkMessage;
  line.setAttribute("role", "status");
  return line;
}

function tabs(items, selected, update) {
  const line = element("div", "subnav");
  for (const [value, label] of items) {
    const control = button(label, () => { update(value); render(); }, {className:"", pressed:selected === value});
    control.dataset.sectionTab = value;
    line.append(control);
  }
  return line;
}

function featuredBanner(label, title, subtitle, art, actions, className = "", fallback = art) {
  const banner = element("section", `hero ${className}`.trim());
  const copy = element("div", "hero-copy");
  const controls = element("div", "hero-actions");
  controls.append(...actions.filter(Boolean));
  const picture = image(art, fallback);
  picture.referrerPolicy = "no-referrer";
  if (label) copy.append(element("p", "hero-label", label));
  copy.append(element("h2", "", title));
  if (subtitle) copy.append(element("p", "hero-sub", subtitle));
  if (controls.childElementCount) copy.append(controls);
  banner.append(picture, copy);
  return banner;
}

const featureLooks = {
  stations:["jazz", ""], favorites:["general_vinyl", ""], chipplayer:["chip-featured", "chip-hero"],
  otr:["otr-featured", "otr-hero"], podcasts:["podcast-featured", "podcast-hero"], signals:["signals-featured", "signals-hero"],
};
const featureId = (item) => item?.id || item?.url;
const featureSearches = {
  stations:(term, signal) => radioSearch(term, null, signal),
  otr:(term, signal, page) => searchOtr(term, page, signal),
  chipplayer:searchChips, podcasts:podcastSearch, signals:onlineFeeds,
};

function chooseFeatured(key, items, remember, active, searchOnline) {
  const body = element("div", "feature-picker");
  const search = element("input");
  search.type = "search";
  search.value = query.trim();
  const choices = element("div", "feature-choices");
  const status = element("p", "status-line");
  status.setAttribute("role", "status");
  const options = distinct(items.filter(featureId), featureId);
  const pageSize = 50;
  let limit = pageSize;
  let online = [];
  let shown = 0;
  let page = 0;
  let hasMore = false;
  let failed = false;
  let pending;
  let timer;
  const more = button("Show more items", () => {
    if (pending) return;
    if (shown < matchingItems().length) {
      limit += pageSize;
      showChoices(document.activeElement === more);
    } else if (hasMore || failed) {
      void searchCatalogue(search.value.trim(), page + 1);
    }
  }, {className:"button small outlined"});
  function commit(item) {
    if (item) library.settings.featured[key] = {id:featureId(item), ...(remember ? {item} : {})};
    else delete library.settings.featured[key];
    save({featureKey:key});
    query = input.value = "";
    genre = null;
    showAll = false;
    updateSearch();
    dialog.close();
  }
  function matchingItems() {
    const term = search.value.trim();
    const local = options.filter((item) => key === "stations:discover" ? matchesStation(item, term) :
      matches({...item, topic:item.detail || item.topic || item.publisher,
        tags:item.kind === "article" ? item.text?.slice(0, 500) : item.tags}, term));
    return distinct([...online, ...local], featureId);
  }
  function showChoices(focusNew = false) {
    const results = matchingItems();
    const previousIds = focusNew ? new Set([...choices.children].map((control) => control.dataset.featureId)) : null;
    const focusedId = choices.contains(document.activeElement) && document.activeElement.dataset.featureId;
    const buttons = results.slice(0, limit).map((item) => {
      const select = button(item.title, () => commit(item), {className:"feature-option", pressed:featureId(item) === featureId(active)});
      select.dataset.featureId = featureId(item);
      if (item.detail || item.publisher) select.append(element("small", "", item.detail || item.publisher));
      return select;
    });
    shown = buttons.length;
    choices.replaceChildren(...buttons);
    if (focusedId) buttons.find((control) => control.dataset.featureId === focusedId)?.focus({preventScroll:true});
    const message = pending ? "Searching the online catalogue…" : failed ? "Online search is unavailable. Showing local matches." :
      searchOnline && search.value.trim().length > 1 && !navigator.onLine ? "You’re offline. Showing local matches." :
      !shown ? (searchOnline && search.value.trim().length < 2 ? "Enter at least two characters to search online." : "No matching items.") : "";
    status.textContent = message;
    status.hidden = !message;
    more.hidden = shown === results.length && !hasMore && !failed && !(pending && document.activeElement === more);
    more.setAttribute("aria-disabled", String(Boolean(pending)));
    more.lastElementChild.textContent = shown < results.length ? "Show more items" : failed ? "Retry online search" : "Load more results";
    if (focusNew) (buttons.find((control) => !previousIds.has(control.dataset.featureId)) || (!more.hidden && more) || search).focus();
  }
  async function searchCatalogue(term, nextPage, ticket = new AbortController()) {
    const requestedMore = document.activeElement === more;
    pending = ticket;
    failed = false;
    showChoices();
    try {
      const response = await searchOnline(term, ticket.signal, nextPage);
      if (ticket.signal.aborted) return;
      online = [...online, ...(Array.isArray(response) ? response : response.items)];
      hasMore = Boolean(response.hasMore);
      page = nextPage;
    } catch {
      if (ticket.signal.aborted) return;
      failed = true;
    }
    pending = null;
    showChoices(requestedMore && document.activeElement === more);
  }
  function updateChoices() {
    clearTimeout(timer);
    pending?.abort();
    pending = null;
    online = [];
    limit = pageSize;
    page = 0;
    hasMore = failed = false;
    const term = search.value.trim();
    if (searchOnline && term.length > 1 && navigator.onLine) {
      const ticket = new AbortController();
      pending = ticket;
      timer = setTimeout(() => searchCatalogue(term, 1, ticket), 250);
    }
    showChoices();
    choices.scrollTop = 0;
  }
  search.addEventListener("input", updateChoices);
  body.append(labeledField("Search available items", search), status, choices, more);
  dialog.addEventListener("close", () => {
    clearTimeout(timer);
    pending?.abort();
    main.querySelector(".feature-change")?.focus({preventScroll:true});
  }, {once:true});
  const reset = library.settings.featured[key] ? [button("Use default", () => commit(null))] : [];
  openDialog("Choose featured item", body, reset, () => search.focus());
  updateChoices();
}

function featureCollection(section, items, {label, empty, defaultItem, remember = false, compact = Boolean(query.trim()), controls, subtitle, keepItem, candidates = items} = {}) {
  const key = `${route}:${section}`;
  const saved = library.settings.featured[key];
  const pinned = remember && saved?.item && (!keepItem || keepItem(saved.item)) ? saved.item : null;
  const item = items.find((entry) => featureId(entry) === saved?.id) || pinned || defaultItem || items[0];
  const [artwork, className] = featureLooks[route];
  const art = asset(artwork);
  const searchOnline = section === "discover" ? featureSearches[route] : null;
  const change = (candidates.length || items.length || searchOnline || (!compact && pinned)) ? button(compact ? "Feature a result" : "Change",
    () => chooseFeatured(key, [...items, ...candidates, pinned], remember, item, searchOnline),
    {symbol:"list", title:compact ? "Feature a search result" : "Change featured item", className:"button small feature-change"}) : null;
  if (compact) return change || document.createDocumentFragment();
  if (!item) return empty ? featuredBanner("", empty, "", art, [change], `${className} empty-feature`) : document.createDocumentFragment();
  let actions;
  if (controls) actions = controls(item);
  else if (item.kind === "article") actions = [button("Read article", () => openArticle(item), {symbol:"arrow", className:"button primary"})];
  else if (item.kind === "otr") actions = [button("Open series", () => openOtr(item), {symbol:"arrow", className:"button primary"}),
    favoriteAction(item, `featured series ${item.title}`)];
  else if (item.kind === "feed" || item.kind === "podcast") actions = [button(item.kind === "feed" ? "Open feed" : "Open podcast", () => openFeed(item),
    {symbol:"arrow", className:"button primary"})];
  else if (item.kind === "chip" && !item.engine) actions = [externalLink("chiptune.app", item.link), favoriteAction(item, `featured track ${item.title}`)];
  else {
    const playLabel = item.kind === "chip" ? "Play track" : "Play episode";
    const queue = items.filter((entry) => item.kind === "chip" ? entry.engine : entry.kind === "episode" && entry.url);
    const play = button(playLabel, () => player.select(item, queue.some((entry) => featureId(entry) === featureId(item)) ? queue : [item, ...queue]),
      {symbol:"play",className:"button primary hero-play"});
    play.dataset.playLabel = playLabel;
    play.dataset.playTitle = `featured ${item.kind === "chip" ? "track" : "episode"} ${item.title}`;
    actions = [play, item.kind === "chip" || item.otr ? favoriteAction(item, play.dataset.playTitle) : null];
  }
  const coverUrl = item === defaultItem && defaultItem?.kind === "radio" ? "" : httpsUrl(item.image);
  const artUrl = route === "signals" && item.kind === "article" && coverUrl ? coverUrl : art;
  const banner = featuredBanner(label, item.title, subtitle?.(item) || item.detail || item.publisher || item.topic,
    artUrl, [...actions, change], className, art);
  if (coverUrl && artUrl !== coverUrl) {
    const cover = image(coverUrl, art, "hero-cover");
    cover.referrerPolicy = "no-referrer";
    cover.addEventListener("error", () => { cover.hidden = true; }, {once:true});
    banner.append(cover);
  }
  if (banner.querySelector(".hero-play")) banner.dataset.track = item.id;
  return banner;
}

function stationCard(station, queue, useArtwork = false) {
  const card = element("li", "card");
  card.dataset.track = station.id;
  const area = element("button", "card-play");
  area.type = "button";
  area.dataset.playTitle = station.title;
  area.setAttribute("aria-label", `Play ${station.title}`);
  area.addEventListener("click", () => player.select(station, queue));
  const artwork = element("div", "card-art");
  const displayed = useArtwork ? "" : station.image;
  const picture = image(displayed, station.art || asset("radio"), displayed ? "external-art" : "");
  picture.loading = "lazy";
  artwork.append(picture);
  const glyph = element("span", "art-play");
  glyph.append(icon("play"), icon("pause"));
  artwork.append(glyph);
  const copy = element("span", "card-copy");
  copy.append(element("strong", "", station.title), element("small", "", station.detail));
  area.append(artwork, copy);
  const controls = element("div", "card-actions");
  controls.append(action("star", `${isFavorite(station) ? "Remove" : "Save"} ${station.title} ${isFavorite(station) ? "from" : "to"} favorites`,
    () => toggleFavorite(station), {pressed:isFavorite(station)}));
  const copyControl = copyAction(station);
  if (copyControl) controls.append(copyControl);
  card.append(area, controls);
  return card;
}

function stationGrid(list, ownArtwork) {
  const grid = element("ul", "station-grid");
  grid.setAttribute("role", "list");
  for (const station of list) grid.append(stationCard(station, list, ownArtwork));
  return grid;
}

function resultRow(record, description, onOpen, actions, fallback) {
  const row = element("li", "result-row");
  const mainAction = element(typeof onOpen === "string" ? "a" : "button", "result-main");
  if (typeof onOpen === "string") {
    mainAction.href = onOpen;
    mainAction.target = "_blank";
    mainAction.rel = "noopener noreferrer";
  } else {
    mainAction.type = "button";
    mainAction.addEventListener("click", onOpen);
  }
  if (fallback) {
    const picture = image(record.image, fallback);
    picture.loading = "lazy";
    mainAction.append(picture);
  }
  const copy = element("span");
  copy.append(element("span","result-title",record.title));
  if (description) copy.append(element("span","result-detail",description));
  mainAction.append(copy);
  row.append(mainAction);
  if (actions?.length) {
    const controls = element("span", "result-actions");
    controls.append(...actions.filter(Boolean));
    row.append(controls);
  }
  return row;
}

function listOf(rows, emptyMessage) {
  if (!rows.length) return blank(emptyMessage);
  const list = element("ul", "result-list");
  list.setAttribute("role", "list");
  list.append(...rows);
  return list;
}

function distinct(list, key = (item) => item.url) {
  const seen = new Set();
  return list.filter((item) => {
    const value = key(item);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

const shelfNames = [/classic vinyl hd$/i, /indie pop rocks/i, /bbc world service/i, /secret agent.*mp3/i, /^kexp$/i, /space station soma/i];

function selectGenre(choice) {
  genre = choice;
  showAll = false;
  updateSearch();
}

function stationFilters() {
  const filters = element("div","filters");
  filters.setAttribute("role","group");
  filters.setAttribute("aria-label","Filter stations by genre");
  const pinned = [null, ...quickGenres];
  if (genre && !quickGenres.includes(genre)) pinned.push(genre);
  for (const [index, choice] of pinned.entries()) {
    const filter = button(choice?.label || "All genres", () => selectGenre(choice), {
      className:"filter", pressed:genre === choice,
    });
    filter.id = `station-filter-${index}`;
    filters.append(filter);
  }
  const more = button("More genres", openGenres, {className:"filter"});
  more.id = "more-genres";
  more.setAttribute("aria-haspopup","dialog");
  filters.append(more);
  return filters;
}

function openGenres() {
  const box = element("div","genre-picker");
  const search = element("input");
  search.type = "search";
  search.maxLength = 80;
  search.autocomplete = "off";
  search.autofocus = true;
  const choices = element("div","genre-options");
  choices.setAttribute("role","group");
  choices.setAttribute("aria-label","Genres");
  const status = element("p","status-line");
  status.setAttribute("role","status");
  box.append(labeledField("Search genres", search), choices, status);

  const bundled = [...new Set(stations.flatMap(({tags}) => tags.toLowerCase().split(",").map((tag) => tag.trim())).filter(Boolean))].sort();
  const curatedNames = new Set(stationGenres.flatMap(({label,tags}) => [label.toLowerCase(),tags[0]]));
  let pending;
  let timer;
  function renderChoices(online = [], message = "") {
    const term = search.value.trim().toLowerCase();
    const options = stationGenres.filter(({label,tags}) => [label.toLowerCase(),...tags].some((tag) => tag.includes(term)));
    if (term) {
      const more = [...new Set([...online.map((tag) => tag.toLowerCase()), ...bundled.filter((tag) => tag.includes(term))])]
        .filter((tag) => !curatedNames.has(tag)).slice(0,24);
      options.push(...more.map((tag) => ({label:tag,tags:[tag]})));
    } else {
      options.unshift(null);
    }
    const focused = choices.contains(document.activeElement) ? document.activeElement.textContent : null;
    const buttons = options.map((option) => button(option?.label || "All genres", () => {
      dialog.close();
      selectGenre(option);
    }, {className:"filter",pressed:genre?.label === option?.label}));
    choices.replaceChildren(...buttons);
    if (focused) buttons.find((control) => control.textContent === focused)?.focus({preventScroll:true});
    status.textContent = message || (options.length ? "" : "No matching genres.");
    status.hidden = !status.textContent;
  }

  search.addEventListener("input", () => {
    pending?.abort();
    clearTimeout(timer);
    const term = search.value.trim();
    if (term.length < 2 || !navigator.onLine) {
      renderChoices();
      return;
    }
    const ticket = new AbortController();
    pending = ticket;
    renderChoices([], "Searching Radio Browser…");
    timer = setTimeout(async () => {
      try {
        const online = await radioGenres(term, ticket.signal);
        if (!ticket.signal.aborted) renderChoices(online);
      } catch {
        if (!ticket.signal.aborted) renderChoices([], "Couldn’t reach Radio Browser. Showing saved genres.");
      }
    }, 200);
  });
  dialog.addEventListener("close", () => {
    clearTimeout(timer);
    pending?.abort();
    if (!dialog.open) node("more-genres")?.focus({preventScroll:true});
  }, {once:true});
  renderChoices();
  openDialog("Filter by genre", box);
}

function radioPage() {
  const page = document.createDocumentFragment();
  const add = button("Add station", () => addSource("radio"), {symbol:"plus"});
  const controls = (queue) => (item) => [
    button("Play station", () => player.select(item, queue.some((entry) => entry.id === item.id) ? queue : [item, ...queue]),
      {symbol:"play", className:"button primary"}),
    action("star", isFavorite(item) ? "Remove featured station from favorites" : "Save featured station", () => toggleFavorite(item), {pressed:isFavorite(item)}),
    copyAction(item),
  ];
  page.append(header(route === "favorites" ? "Favorites" : "Discover radio", add));
  if (route === "favorites") {
    const favorites = library.favorites.filter((item) => item.kind === "radio");
    const found = favorites.filter((item) => matches(item, query));
    page.append(featureCollection("radio", found, {label:"Featured favorite", empty:"Your favorite stations", controls:controls(found), candidates:favorites}));
    if (!found.length) page.append(blank(query ? "No favorites match that search." : "Save stations with the star to find them here.", query ? null :
      button("Browse stations", () => { location.hash = "stations"; }, {symbol:"arrow"})));
    else page.append(stationGrid(found, false));
    return page;
  }

  const term = query.trim();
  const selected = Boolean(term || genre || showAll);
  if (!selected) {
    const featured = stations.find((item) => item.title === "Classic Vinyl HD") || stations[0];
    page.append(featureCollection("discover", stations, {label:"Featured station", defaultItem:featured, remember:true, controls:controls(stations),
      subtitle:(item) => item.title === "Classic Vinyl HD" ? "WALM Radio · Jazz, swing and classic hits" : item.detail}));
  }

  page.append(stationFilters());
  if (selected) {
    const local = stations.filter((item) => (!genre || hasStationGenre(item, genre.tags)) && matchesStation(item, term));
    const found = distinct([...(remoteStations || []), ...local], (item) => item.title.toLowerCase()).slice(0, 90);
    page.append(featureCollection("discover", found, {remember:true, compact:true, candidates:stations}));
    page.append(heading(term ? "Search results" : genre?.label || "All stations",
      element("span","subtle", `${found.length} shown`)), statusLine());
    if (found.length) page.append(stationGrid(found, false));
    else if (!searchController) page.append(blank("No stations found. Try another name or genre."));
    return page;
  }

  const choices = shelfNames.map((name) => stations.find((item) => name.test(item.title))).filter(Boolean);
  const popular = distinct([...choices, ...stations], (item) => item.title.toLowerCase()).slice(0, 6);
  const shelf = element("section","shelf");
  shelf.append(heading("Popular stations", button("See all", () => { showAll = true; updateSearch(); }, {symbol:"arrow",className:"button small"})));
  shelf.append(popular.length ? stationGrid(popular, true) : blank("The station directory couldn’t load."));
  page.append(shelf);
  if (library.recent.length) {
    const recent = element("section","shelf");
    recent.append(heading("Recently played"), stationGrid(library.recent.slice(0, 6), true));
    page.append(recent);
  }
  return page;
}

function feedRow(source) {
  const followed = knownFeed(source);
  const info = followed ? (source.kind === "podcast" ? "Subscribed" : "Following") : source.detail || source.topic || new URL(source.url).hostname;
  return resultRow(source, info, () => openFeed(source), [
    action(followed ? "star" : "plus", followed ? `Unfollow ${source.title}` : `Follow ${source.title}`, () => toggleFollow(source), {pressed:followed}),
    copyAction(source),
  ], asset(source.kind === "podcast" ? "general_headphones" : "general_signal"));
}

function isDownloaded(item) {
  return library.downloads.some((entry) => entry.id === item.id);
}

function episodeActions(item) {
  const share = copyAction(item);
  if (!item.url) return [share];
  const saved = isDownloaded(item);
  const downloadControl = action(saved ? "remove" : "download",
    downloading.has(item.id) ? `Downloading ${item.title}` : saved ? `Remove download of ${item.title}` : `Download ${item.title}`,
    () => saved ? removeDownload(item) : download(item));
  downloadControl.dataset.downloadId = item.id;
  downloadControl.setAttribute("aria-disabled", String(clearingDownloads || downloading.has(item.id) || removingDownloads.has(item.id)));
  return [downloadControl, share];
}

function episodeRow(item, queue, showSeries = false) {
  const description = [showSeries && item.detail, item.episodeNumber != null && `Episode ${item.episodeNumber}`,
    item.seconds ? formatTime(item.seconds) : displayDate(item.date), isDownloaded(item) && "Downloaded"].filter(Boolean).join(" · ");
  if (item.otr) return playableRow(item, queue, description, [favoriteAction(item), ...episodeActions(item)]);
  return resultRow(item, description, () => item.url ? player.select(item, queue) : openArticle({...item,kind:"article"}),
    episodeActions(item), asset("general_headphones"));
}

function externalLink(label, address, iconOnly = false) {
  const link = element("a", iconOnly ? "icon-button" : "button small outlined");
  link.href = address;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.append(icon("link"));
  if (iconOnly) {
    link.title = label;
    link.setAttribute("aria-label", label);
  } else link.append(element("span", "", label));
  return link;
}

function chipplayerPage() {
  const page = document.createDocumentFragment();
  const searching = Boolean(query.trim());
  const discovering = chipSection === "discover";
  const libraryItems = chipSection === "downloads" ? library.downloads : library.favorites;
  const local = libraryItems.filter((item) => item.kind === "chip");
  const tracks = discovering ? (searching ? remoteChips : chipFeatured) :
    local.filter((item) => matches({...item, topic:item.detail}, query));
  const playable = tracks.filter((track) => track.engine);
  const other = tracks.filter((track) => !track.engine);
  page.append(header("Chipplayer", externalLink("chiptune.app", chipPlayerSource), "Video game music and tracker modules from Chip Player JS."),
    tabs([["discover","Discover"], ["favorites","Favorites"], ["downloads","Downloads"]], chipSection, (value) => {
      chipSection = value;
      query = input.value = "";
      updateSearch();
    }));
  page.append(featureCollection(chipSection, tracks, {label:"Featured track", remember:discovering,
    defaultItem:discovering && !searching ? chipFeatured[1] : null,
    empty:chipSection === "downloads" ? "Downloaded tracks" : "Your favorite tracks",
    candidates:discovering ? [...chipFeatured, ...local, ...library.downloads.filter((item) => item.kind === "chip")] : local,
    subtitle:(item) => item.id === "chip:juzbmz42" ? "Super Nintendo soundtrack · SPC" : item.detail}));
  if (discovering) page.append(heading(searching ? "Search results" : "Featured tracks"), statusLine());
  if (playable.length) {
    page.append(listOf(playable.map((item) => {
      const download = library.downloads.find((entry) => entry.id === item.id);
      const description = [item.detail, download && (download.limited ? "Downloaded preview" : "Downloaded")].filter(Boolean).join(" · ");
      const row = playableRow(item, playable, description, [favoriteAction(item), ...episodeActions(item),
        externalLink(`Open ${item.title} on chiptune.app`, item.link, true)]);
      row.classList.add("chip-result");
      return row;
    })));
  }
  if (other.length) {
    page.append(heading("Play on chiptune.app"), listOf(other.map((item) =>
      resultRow(item, item.detail, item.link, [favoriteAction(item), copyAction(item)]))));
  }
  if (!tracks.length && !networkMessage) {
    page.append(blank(searching ? "No matching tracks." : chipSection === "favorites" ? "Star a track to find it here." :
      chipSection === "downloads" ? "Download a track to listen offline." : "No tracks are available."));
  }
  return page;
}

function playableRow(item, queue, description, actions = [copyAction(item)]) {
  const row = resultRow(item, description, () => player.select(item, queue), actions);
  row.classList.add("playable-result");
  row.dataset.track = item.id;
  const control = row.firstElementChild;
  control.dataset.playTitle = item.title;
  const glyph = element("span", "result-play-icon");
  glyph.append(icon("play"), icon("pause"));
  control.prepend(glyph);
  return row;
}

function otrPage() {
  const page = document.createDocumentFragment();
  if (detail) {
    const {source, recordings, error, filter, limit} = detail;
    const entries = recordings?.items.filter((item) => matches(item, filter)) || [];
    page.append(button("Back to Old Time Radio", back, {symbol:"back",className:"button small otr-back"}),
      header(recordings?.title || source.title, externalLink("Archive item", source.url), source.detail, source));
    if (error) {
      page.append(blank(navigator.onLine ? "This Internet Archive item couldn’t load." : "Connect to the internet to load recordings.",
        button("Try again", () => openOtr(source))));
    } else if (!recordings) {
      const loading = blank("Loading recordings…");
      loading.setAttribute("role", "status");
      page.append(loading);
    } else if (recordings.restricted) {
      page.append(blank("The Internet Archive restricts access to this item."));
    } else {
      page.append(heading(entries.length === 1 ? "1 recording" : `${entries.length} recordings`),
        listOf(entries.slice(0, limit).map((item) => episodeRow(item, entries)),
          filter ? "No recordings match this search." : "This item has no public audio files Antenna can play."));
      if (entries.length > limit) {
        const more = button("Show more recordings", () => { detail.limit += otrEpisodeLimit; render(); }, {className:"button small outlined otr-more"});
        more.id = "otr-more";
        page.append(more);
      }
    }
    return page;
  }

  const term = query.trim();
  const local = term ? otrFeatured.filter((record) => matches(record, term)) : otrFeatured;
  const results = distinct([...local, ...(otrResults?.items || [])]);
  page.append(header("Old Time Radio", externalLink("Internet Archive", otrArchive),
    "Search for series and standalone episodes. Open a series to search its recordings."),
    tabs([["discover","Discover"], ["favorites","Favorites"], ["downloads","Downloads"]], otrSection, (value) => {
      otrSection = value;
      query = input.value = "";
      updateSearch();
    }));
  if (otrSection === "downloads") {
    const downloads = library.downloads.filter((item) => item.otr);
    const entries = downloads.filter((item) => matches({...item, topic:item.detail}, query));
    page.append(featureCollection(otrSection, entries, {label:"Featured recording", empty:"Downloaded recordings", candidates:downloads}),
      listOf(entries.map((item) => episodeRow(item, entries, true)), "Downloaded radio episodes will appear here."));
    return page;
  }
  const seriesRow = (item) => resultRow(item, item.detail, () => openOtr(item), [favoriteAction(item), copyAction(item)], item.art);
  if (otrSection === "favorites") {
    const favorites = library.favorites.filter((item) => item.kind === "otr" || item.otr);
    const entries = favorites.filter((item) => matches({...item, topic:item.detail}, query));
    const series = entries.filter((item) => item.kind === "otr");
    const recordings = entries.filter((item) => item.otr);
    page.append(featureCollection(otrSection, entries, {label:"Featured favorite", empty:"Your favorite series and recordings", candidates:favorites}));
    if (series.length) page.append(heading("Series"), listOf(series.map(seriesRow)));
    if (recordings.length) page.append(heading("Recordings"), listOf(recordings.map((item) => episodeRow(item, recordings, true))));
    if (!entries.length) page.append(blank(term ? "No matching favorites." : "Star a series or recording to find it here."));
    return page;
  }
  page.append(featureCollection("discover", results, {label:"Featured series", remember:true, empty:"Discover Old Time Radio",
    candidates:[...otrFeatured, ...library.favorites.filter((item) => item.kind === "otr")],
    subtitle:(item) => item.id === otrFeatured[0].id ? "Classic radio crime drama · Old Time Radio Researchers" : item.detail}));
  page.append(heading(term ? "Search results" : "Featured series"), statusLine());
  if (results.length || (!searchController && !networkMessage)) {
    page.append(listOf(results.map(seriesRow),
      "No matching series or recordings. Try a different title."));
  }
  if (otrResults?.hasMore || (networkMessage && !searchController)) {
    const more = button(networkMessage && !searchController ? "Try again" : "Load more results",
      () => { if (!searchController) updateSearch((otrResults?.page || 0) + 1); }, {className:"button small outlined otr-more"});
    more.id = "otr-more";
    more.setAttribute("aria-disabled", String(Boolean(searchController)));
    page.append(more);
  }
  return page;
}

function displayDate(dateValue) {
  if (!dateValue) return "";
  const date = new Date(dateValue);
  const timeZone = /^\d{4}-\d{2}-\d{2}$/.test(dateValue) ? "UTC" : undefined;
  return Number.isNaN(date.valueOf()) ? "" : new Intl.DateTimeFormat(undefined,{dateStyle:"medium", timeZone}).format(date);
}

function onTimeline() {
  return route === "signals" && signalSection === "timeline" && !detail && !article;
}

function followedFeeds() {
  return distinct(library.follows.filter((source) => source.kind === "feed"), (source) => libraryKey(source.url));
}

async function refreshTimeline(force = false) {
  if (!onTimeline() || !navigator.onLine || timelineController) return;
  const feeds = followedFeeds().filter((source) => force || Date.now() - (timelineFeeds.get(libraryKey(source.url))?.checked || 0) > 300000);
  if (!feeds.length) return;
  const ticket = new AbortController();
  timelineController = ticket;
  render();
  let index = 0;
  async function fetchNext() {
    while (index < feeds.length && !ticket.signal.aborted) {
      const source = feeds[index++];
      const key = libraryKey(source.url);
      try {
        const feed = await loadFeed(source, library.settings.relay || source.relay, ticket.signal);
        if (!ticket.signal.aborted) timelineFeeds.set(key, {items:feed.items, checked:Date.now()});
      } catch {
        if (!ticket.signal.aborted) timelineFeeds.set(key, {items:timelineFeeds.get(key)?.items || [], checked:Date.now(), failed:true});
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(4, feeds.length)}, fetchNext));
  if (timelineController !== ticket) return;
  timelineController = null;
  if (onTimeline()) render();
}

function selectSignalsSection(value) {
  if (signalSection === value) return;
  signalSection = value;
  query = input.value = "";
  updateSearch();
  if (onTimeline()) void refreshTimeline();
}

function signalsTimeline() {
  const section = document.createDocumentFragment();
  const feeds = followedFeeds();
  if (!feeds.length) {
    section.append(featureCollection("timeline", [], {empty:"Your newsfeed"}), blank("Follow a feed to see its latest articles here.",
      button("Browse feeds", () => selectSignalsSection("discover"), {symbol:"search",className:"button small outlined"})));
    return section;
  }
  const feedKeys = new Set(feeds.map((source) => libraryKey(source.url)));
  const loaded = [...feedKeys].flatMap((feedKey) => {
    const entry = timelineFeeds.get(feedKey);
    return entry ? [{...entry, feedKey}] : [];
  });
  const articles = loaded.flatMap(({items, feedKey}) => items.map((item) => ({...item, feedKey, kind:"article"})))
    .map((item) => {
      const time = Date.parse(item.date);
      return {item, time:Number.isFinite(time) ? time : -Infinity};
    }).sort((a, b) => b.time - a.time).map(({item}) => item);
  const allArticles = distinct(articles, (item) => item.link || item.id);
  const unique = allArticles.filter((item) => matches({...item, topic:item.publisher, tags:item.text.slice(0, 500)}, query));
  const refresh = button("Refresh feeds", () => refreshTimeline(true), {symbol:"refresh",className:"button small outlined"});
  refresh.id = "timeline-refresh";
  refresh.setAttribute("aria-disabled", String(Boolean(timelineController) || !navigator.onLine));
  const failures = loaded.filter(({failed}) => failed).length;
  const message = !navigator.onLine ? "You’re offline. Showing articles already loaded." :
    timelineController ? "Refreshing followed feeds…" : failures ?
      `${failures} ${failures === 1 ? "feed" : "feeds"} couldn’t load.` : "";
  const status = element("p", "status-line", message);
  status.hidden = !message;
  status.setAttribute("role", "status");
  section.append(featureCollection("timeline", unique, {label:"Featured article", remember:true, empty:"Your newsfeed", candidates:allArticles,
    keepItem:(item) => feedKeys.has(item.feedKey)}),
    heading(query ? "Search results" : "Latest articles", refresh), status);
  if (unique.length) {
    const list = listOf(unique.slice(0, timelineLimit).map((item) => articleRow(item, true)));
    list.classList.add("timeline-list");
    section.append(list);
    if (unique.length > timelineLimit) {
      const next = button("Show more articles", () => { timelineLimit += timelinePageSize; render(); }, {className:"button small outlined timeline-more"});
      next.id = "timeline-more";
      section.append(next);
    }
  } else if (!timelineController) {
    section.append(blank(query ? "No articles match this search." : "No articles are available from your followed feeds yet."));
  }
  return section;
}

function signalsPage() {
  const page = document.createDocumentFragment();
  const isPodcast = route === "podcasts";
  const section = isPodcast ? podcastSection : signalSection;
  const kind = isPodcast ? "podcast" : "feed";
  const add = button(isPodcast ? "Add podcast" : "Add feed", () => addSource(kind), {symbol:"plus"});
  page.append(header(isPodcast ? "Podcasts" : "Signals", add,
    isPodcast ? "Find shows, follow series, and save episodes." : "Follow publishers and read their RSS feeds."));
  page.append(tabs(isPodcast
    ? [["discover","Discover"],["following","Subscriptions"],["downloads","Downloads"]]
    : [["timeline","All feeds"],["discover","Discover feeds"],["following","Following"],["saved","Saved articles"]],
    section, (value) => {
      if (isPodcast) {
        podcastSection = value;
        updateSearch();
      } else {
        selectSignalsSection(value);
      }
    }));
  if (section === "timeline") {
    page.append(signalsTimeline());
    return page;
  }
  if (section === "downloads") {
    const downloads = library.downloads.filter((item) => item.kind !== "chip" && !item.otr);
    const entries = downloads.filter((item) => matches({...item, topic:item.detail}, query));
    page.append(featureCollection(section, entries, {label:"Featured download", empty:"Downloaded episodes", candidates:downloads}),
      listOf(entries.map((item) => episodeRow(item, entries)), "Downloaded podcast episodes will appear here."));
    return page;
  }
  if (section === "saved") {
    const saved = library.saved.filter((item) => matches(item, query));
    page.append(featureCollection(section, saved, {label:"Featured saved article", empty:"Your reading list", candidates:library.saved}),
      listOf(saved.map((item) => articleRow(item)), "Saved articles will appear here."));
    return page;
  }
  if (section === "following") {
    const followed = library.follows.filter((item) => item.kind === kind);
    const subscribed = followed.filter((item) => matches(item, query));
    page.append(featureCollection(section, subscribed, {label:isPodcast ? "Featured subscription" : "Featured publisher",
      empty:isPodcast ? "Your podcast subscriptions" : "Publishers you follow", candidates:followed}), listOf(subscribed.map(feedRow), "Feeds you follow will appear here."));
    return page;
  }
  if (isPodcast) {
    const local = featuredPodcasts.filter((item) => matches(item, query));
    const results = distinct([...remotePodcasts, ...local], (item) => libraryKey(item.url));
    page.append(featureCollection(section, results, {label:"Featured podcast", remember:true, empty:"Discover podcasts",
      candidates:[...featuredPodcasts, ...library.follows.filter((item) => item.kind === "podcast")]}),
      heading(query ? "Podcast results" : "Featured podcasts"), statusLine(),
      listOf(results.map(feedRow), query ? "No podcasts matched. You can add a show by its RSS URL." : "Search for a show or add a podcast feed."));
    return page;
  }
  const showOnline = query.trim().length > 1;
  const online = showOnline ? button("Find more online", findOnline, {symbol:"search",className:"button small outlined"}) : null;
  const starter = ["BBC News", "Retro Dodo", "Planet GNOME", "Fedora Magazine", "Leeds City Council News", "Science Museum Blog", "Time Extension", "Grist"];
  const local = query ? directory.filter((item) => matches(item, query)).slice(0, 100) :
    starter.map((name) => directory.find((item) => item.title === name)).filter(Boolean);
  const seen = new Set(local.map((item) => libraryKey(item.url)));
  const additional = distinct(externalFeeds.filter((item) => !seen.has(libraryKey(item.url))), (item) => libraryKey(item.url));
  page.append(featureCollection(section, [...additional, ...local], {label:"Featured publisher", remember:true, empty:"Your feed directory",
    candidates:[...directory, ...followedFeeds()]}),
    heading(query ? "Feed results" : "Discover publishers", online), statusLine());
  if (additional.length) {
    page.append(heading("Feedrule results"), listOf(additional.map(feedRow)));
    if (local.length) page.append(heading("Antenna directory"));
  }
  if (local.length || !additional.length) page.append(listOf(local.map(feedRow), "No feeds matched. Search online or add a feed URL."));
  return page;
}

function articleRow(item, showPreview = false) {
  const saved = library.saved.some((entry) => entry.id === item.id);
  const row = resultRow(item, [item.publisher, displayDate(item.date)].filter(Boolean).join(" · "), () => openArticle(item), [
    action("bookmark", saved ? "Remove saved article" : "Save article", () => toggleSaved(item), {pressed:saved}),
    copyAction(item),
  ], httpsUrl(item.image) ? asset("general_signal") : null);
  const mainAction = row.firstElementChild;
  mainAction.dataset.articleId = item.id;
  const picture = mainAction.querySelector("img");
  if (picture) picture.referrerPolicy = "no-referrer";
  if (showPreview && item.text) {
    const snippet = item.text.replace(/\s+/g, " ");
    const preview = element("span", "article-preview", snippet.length > 220 ? `${snippet.slice(0, 219).trimEnd()}…` : snippet);
    preview.setAttribute("aria-hidden", "true");
    mainAction.lastElementChild.append(preview);
  }
  return row;
}

function renderArticleBody(item) {
  const body = element("div", "article-body");
  const text = item.text || "";
  const appendText = (value) => { if (value.trim()) body.append(element("p", "article-text", value.trim())); };
  function appendImage(url, alt = "") {
    const figure = element("figure", "article-image");
    const picture = element("img");
    picture.alt = alt;
    picture.loading = "lazy";
    picture.decoding = "async";
    picture.referrerPolicy = "no-referrer";
    picture.addEventListener("error", () => { figure.hidden = true; }, {once:true});
    picture.src = url;
    figure.append(picture);
    body.append(figure);
  }
  const inline = Array.isArray(item.images) ? item.images.filter(({url, offset}) => httpsUrl(url) &&
    Number.isInteger(offset) && offset >= 0 && offset <= text.length) : [];
  if (httpsUrl(item.image) && !inline.some(({url}) => url === item.image)) appendImage(item.image);
  let cursor = 0;
  for (const {url, offset, alt} of inline) {
    if (offset < cursor) continue;
    appendText(text.slice(cursor, offset));
    appendImage(url, typeof alt === "string" ? alt : "");
    cursor = offset;
  }
  appendText(text.slice(cursor));
  if (!body.childElementCount) appendText("This feed provides a link to the original article.");
  return body;
}

function detailPage() {
  const page = document.createDocumentFragment();
  const backLabel = route === "podcasts" ? "Back to podcasts" : !article ? "Back to feeds" : detail ? "Back to feed" :
    signalSection === "saved" ? "Back to saved articles" : "Back to all feeds";
  page.append(button(backLabel, back, {symbol:"back",className:"button small"}));
  if (article) {
    const reader = element("article","article");
    const title = element("h1","",article.title);
    title.tabIndex = -1;
    reader.append(title, element("p","article-meta",[article.publisher, displayDate(article.date)].filter(Boolean).join(" · ")));
    const actions = element("div","article-actions");
    const saved = library.saved.some((item) => item.id === article.id);
    actions.append(button(saved ? "Remove saved copy" : "Save offline", () => toggleSaved(article), {symbol:"bookmark"}));
    const address = itemLink(article);
    if (address) actions.append(button("Copy link", () => copyLink(address), {symbol:"copy"}));
    if (article.link) {
      const link = element("a","button outlined");
      link.href = article.link;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(icon("link"), element("span","","Open publisher"));
      actions.append(link);
    }
    reader.append(actions, renderArticleBody(article));
    page.append(reader);
    return page;
  }
  const {source, feed, loading, error} = detail;
  const followed = knownFeed(source);
  const followLabel = source.kind === "podcast" ? (followed ? "Unsubscribe" : "Subscribe") : (followed ? "Unfollow" : "Follow");
  const controls = document.createDocumentFragment();
  controls.append(button(followLabel, () => toggleFollow(source), {symbol:followed ? "star" : "plus"}), copyAction(source));
  page.append(header(feed?.title || source.title, controls,
    source.detail || source.topic || new URL(source.url).hostname, source));
  if (loading) page.append(blank("Loading the publisher feed…"));
  else if (error) page.append(blank(detail.useRelay ? "The feed couldn’t load. Try again or check its address." :
    "This publisher’s feed is unavailable directly in the browser. The public feed relay receives the feed address.",
    button(detail.useRelay ? "Try again" : source.kind === "feed" ? "Use relay for this feed" : "Try with feed relay",
      () => openFeed(source, true, source.kind === "feed" && !library.settings.relay), {symbol:"arrow"})));
  else if (source.kind === "podcast") {
    page.append(listOf(feed.items.map((item) => episodeRow(item, feed.items)), "This feed has no episodes."));
  } else {
    page.append(listOf(feed.items.map((item) => articleRow({...item,kind:"article"})), "This feed has no articles."));
  }
  return page;
}

function render() {
  node("section-name").textContent = routes[route];
  main.dataset.section = route;
  timelineObserver?.disconnect();
  const otrDetail = route === "otr" && detail;
  const label = otrDetail ? "Search within this item" :
    route === "otr" && otrSection === "downloads" ? "Search downloaded radio episodes" :
    route === "otr" && otrSection === "favorites" ? "Search Old Time Radio favorites" :
    route === "chipplayer" && chipSection === "downloads" ? "Search downloaded tracks" :
    route === "chipplayer" && chipSection === "favorites" ? "Search favorite tracks" :
    route === "signals" && signalSection === "timeline" ? "Search articles" : searchLabels[route];
  node("search-form").hidden = !label;
  if (label) {
    input.setAttribute("aria-label", label);
    input.placeholder = label;
  }
  node("clear-search").hidden = !(otrDetail ? detail.filter : query);
  document.querySelectorAll("[data-nav]").forEach((tab) => {
    if (tab.dataset.nav === route) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  const focusedControl = document.activeElement?.closest(".filters, .view-switch, .otr-more, #timeline-refresh, #timeline-more") && document.activeElement.id;
  const focusedDownload = document.activeElement?.dataset.downloadId;
  const focusedFavorite = document.activeElement?.dataset.favoriteId;
  const focusedTab = document.activeElement?.dataset.sectionTab;
  const focusedArticle = document.activeElement?.dataset.articleId;
  const previousResults = ["otr-more", "timeline-more"].includes(focusedControl) ? main.querySelectorAll(".result-main").length : null;
  const body = route === "settings" ? settingsPage() :
    route === "chipplayer" ? chipplayerPage() :
    route === "otr" ? otrPage() :
    detail || article ? detailPage() :
    route === "stations" || route === "favorites" ? radioPage() : signalsPage();
  const view = pageView();
  if (view) main.dataset.view = view;
  else delete main.dataset.view;
  main.replaceChildren(body);
  if (previousResults != null) {
    const added = main.querySelectorAll(".result-main")[previousResults];
    (added || node(focusedControl) || main).focus({preventScroll:!added});
  } else if (focusedControl) node(focusedControl)?.focus({preventScroll:true});
  else if (focusedDownload) {
    const control = [...main.querySelectorAll("[data-download-id]")].find((item) => item.dataset.downloadId === focusedDownload);
    (control || main).focus({preventScroll:true});
  }
  else if (focusedFavorite) {
    const control = [...main.querySelectorAll("[data-favorite-id]")].find((item) => item.dataset.favoriteId === focusedFavorite);
    (control || main.querySelector(".subnav [aria-pressed=true]") || main).focus({preventScroll:true});
  }
  else if (focusedTab) main.querySelector(`[data-section-tab="${focusedTab}"]`)?.focus({preventScroll:true});
  else if (focusedArticle) {
    const control = [...main.querySelectorAll("[data-article-id]")].find((item) => item.dataset.articleId === focusedArticle);
    control?.focus({preventScroll:true});
  }
  const more = onTimeline() && node("timeline-more");
  if (more && "IntersectionObserver" in window) {
    timelineObserver = new IntersectionObserver((entries) => {
      if (more.isConnected && entries.some(({isIntersecting}) => isIntersecting)) {
        timelineLimit += timelinePageSize;
        render();
      }
    }, {rootMargin:"0px 0px 80px 0px"});
    timelineObserver.observe(more);
  }
  main.setAttribute("aria-busy","false");
  updateNowPlaying(player.track, player.playing, player.pendingChip?.track);
}

function back() {
  const origin = article && articleReturn;
  if (article) article = articleReturn = null;
  else {
    detailController?.abort();
    detail = null;
  }
  render();
  if (origin) {
    const button = [...main.querySelectorAll("[data-article-id]")].find((item) => item.dataset.articleId === origin.id);
    (button || main).focus({preventScroll:true});
    window.scrollTo(0, origin.scroll);
  }
  if (onTimeline()) void refreshTimeline();
  if (route === "otr") {
    input.value = query;
    main.focus({preventScroll:true});
  }
}

function openArticle(item) {
  articleReturn = {id:item.id, scroll:window.scrollY};
  article = item;
  render();
  window.scrollTo(0,0);
  main.querySelector("h1")?.focus({preventScroll:true});
}

async function openFeed(source, useRelay = library.settings.relay || (source.kind === "feed" && followedSource(source)?.relay), rememberRelay = false) {
  detailController?.abort();
  const ticket = new AbortController();
  detailController = ticket;
  article = null;
  detail = {source, loading:true};
  render();
  window.scrollTo(0,0);
  try {
    const feed = await loadFeed(source, useRelay, ticket.signal);
    if (ticket.signal.aborted) return;
    detail = {source, feed, rememberRelay};
    if (source.kind === "feed" && knownFeed(source)) {
      timelineFeeds.set(libraryKey(source.url), {items:feed.items, checked:Date.now()});
      if (rememberRelay) {
        followedSource(source).relay = true;
        save();
      }
    }
  } catch {
    if (ticket.signal.aborted) return;
    detail = {source, error:true, useRelay};
  }
  render();
}

async function openOtr(source) {
  detailController?.abort();
  const ticket = new AbortController();
  detailController = ticket;
  detail = {source, filter:"", limit:otrEpisodeLimit};
  input.value = "";
  render();
  window.scrollTo(0,0);
  main.focus({preventScroll:true});
  try {
    const recordings = await loadOtr(source, ticket.signal);
    if (ticket.signal.aborted) return;
    detail.recordings = recordings;
  } catch {
    if (ticket.signal.aborted) return;
    detail.error = true;
  }
  render();
}

function toggleSaved(item) {
  const already = library.saved.some((entry) => entry.id === item.id);
  library.saved = already ? library.saved.filter((entry) => entry.id !== item.id) : [{...item, text:item.text.slice(0,90000)}, ...library.saved].slice(0, 30);
  save();
  render();
  toast(already ? "Saved copy removed" : "Saved for offline reading");
}

async function download(item) {
  if (clearingDownloads || downloading.has(item.id) || removingDownloads.has(item.id)) return;
  if (!window.caches) { toast("Open Antenna over HTTPS or localhost to save downloads."); return; }
  const chip = item.kind === "chip";
  const label = chip ? "track" : "episode";
  const revision = downloadRevision();
  downloading.add(item.id);
  render();
  try {
    const saved = await runDownloadWork(async () => {
      library.downloads = currentDownloads(library.downloads);
      if (revision !== downloadRevision() || isDownloaded(item)) return false;
      toast(`Downloading ${label}…`);
      const {audio, limited} = chip ? await decodeChip(item, AbortSignal.timeout(35000)) :
        {audio:await fetchEpisode(item, (percent) => { if (percent != null) toast(`Downloading… ${percent}%`); })};
      return runDownloadWork(async () => {
        if (revision !== downloadRevision()) return false;
        await saveEpisode(item, audio);
        const record = {...item, text:"", size:audio.size};
        if (chip) record.limited = limited;
        const next = [record, ...currentDownloads(library.downloads).filter(({id}) => id !== item.id)];
        try { storeDownloads(next); }
        catch (error) {
          await eraseEpisode(item.id).catch(() => {});
          throw error;
        }
        library.downloads = next;
        return record;
      });
    }, item.id);
    if (saved) {
      toast(`${saved.limited ? "6-minute preview" : chip ? "Track" : "Episode"} saved for offline listening`);
      void notifyDesktop("Download complete", item.title, `download-${item.id}`);
    }
  } catch (error) {
    toast(error.message?.includes("120 MB") ? error.message : `Couldn’t save this ${label} for offline listening.`);
  } finally {
    downloading.delete(item.id);
    render();
  }
}

async function removeDownload(item) {
  if (clearingDownloads || removingDownloads.has(item.id) || downloading.has(item.id)) return;
  removingDownloads.add(item.id);
  render();
  try {
    await runDownloadWork(() => runDownloadWork(async () => {
      await eraseEpisode(item.id);
      const remaining = currentDownloads(library.downloads).filter((entry) => entry.id !== item.id);
      storeDownloads(remaining);
      library.downloads = remaining;
    }), item.id);
    toast("Download removed");
  } catch { toast("Couldn’t remove this download."); }
  finally { removingDownloads.delete(item.id); render(); }
}

function deleteAllDownloads() {
  openDialog("Delete all downloads?", element("p", "", "Remove all episodes and chiptunes saved for offline listening."), [
    button("Delete all downloads", async () => {
      if (clearingDownloads || downloading.size || removingDownloads.size) return;
      dialog.close();
      clearingDownloads = true;
      render();
      try {
        const removed = await runDownloadWork(async () => {
          const items = currentDownloads(library.downloads);
          const results = await Promise.allSettled(items.map(({id}) => eraseEpisode(id)));
          const remaining = items.filter((_, index) => results[index].status === "rejected");
          storeDownloads(remaining, true);
          library.downloads = remaining;
          return remaining.length === 0;
        });
        toast(removed ? "All downloads removed" : "Some downloads couldn’t be removed. Try again.");
      } catch { toast("Couldn’t remove downloads."); }
      finally { clearingDownloads = false; render(); }
    }, {symbol:"remove",className:"button primary"}),
  ]);
}

async function showDownloadFolder() {
  if (openingDownloadFolder) return;
  openingDownloadFolder = true;
  render();
  try {
    const skipped = await runDownloadWork(() => openDownloadFolder(currentDownloads(library.downloads)));
    if (skipped) toast("The folder opened. Some earlier downloads are still in browser storage.");
  }
  catch { toast("Couldn’t open the Antenna download folder."); }
  finally { openingDownloadFolder = false; render(); }
}

function openDialog(title, content, actions = [], onOpen) {
  if (dialog.open) dialog.close();
  const inner = element("div","dialog-content");
  const headingNode = element("h2","",title);
  headingNode.id = "dialog-title";
  const footer = element("div","dialog-actions");
  footer.append(button(actions.length ? "Cancel" : "Close", () => dialog.close()), ...actions);
  inner.append(headingNode, content, footer);
  dialog.setAttribute("aria-labelledby",headingNode.id);
  dialog.replaceChildren(inner);
  dialog.showModal();
  onOpen?.(inner);
}

function labeledField(caption, control) {
  const label = element("label");
  label.append(element("span","",caption), control);
  return label;
}

function addSource(kind) {
  const isRadio = kind === "radio";
  const box = element("div","dialog-content");
  box.style.padding = "0";
  const address = element("input");
  address.type = "url";
  address.placeholder = "https://…";
  address.required = true;
  const label = element("input");
  label.maxLength = 160;
  if (isRadio) box.append(labeledField("Station name", label));
  box.append(labeledField(isRadio ? "Stream URL" : "RSS feed URL", address));
  const submit = () => {
    const url = (isRadio ? httpsUrl : safeUrl)(address.value.trim());
    address.setCustomValidity(url ? "" : isRadio ? "Enter an HTTPS stream URL." : "Enter an RSS feed address.");
    if (!address.reportValidity()) return;
    dialog.close();
    if (isRadio) {
      const station = normalizeStation({name:label.value.trim() || new URL(url).hostname, url});
      if (!isFavorite(station)) toggleFavorite(station);
      if (!stations.some((item) => item.url === station.url)) {
        addedStations.unshift(station);
        stations.unshift(station);
      }
      player.select(station);
    } else {
      openFeed({url, title:new URL(url).hostname, kind});
    }
  };
  address.addEventListener("input", () => address.setCustomValidity(""));
  address.addEventListener("keydown", (event) => { if (event.key === "Enter") submit(); });
  openDialog(isRadio ? "Add a station by URL" : kind === "podcast" ? "Add a podcast feed" : "Add an RSS feed",
    box, [button(isRadio ? "Save and play" : "Preview feed", submit, {className:"button primary"})]);
}

function settingsSection(title) {
  const section = element("section", "settings-panel");
  section.append(element("h2", "", title));
  return section;
}

function catalogueCounts() {
  return `${catalogueStationCount.toLocaleString()} stations · ${featuredPodcasts.length.toLocaleString()} podcasts · ${directory.length.toLocaleString()} RSS sources`;
}

function settingsUpdateLabel(kind) {
  if (kind === "app" && updateState.app.build) return "Reload Antenna";
  return kind === "app" ? "Check for app updates" : "Check for library updates";
}

function settingsUpdateMessage(kind) {
  if (updateState[kind].message) return updateState[kind].message;
  try {
    const checked = Number(localStorage.getItem(`antenna-${kind}-checked-at`));
    if (checked) return `Last checked ${new Intl.DateTimeFormat(undefined,
      {dateStyle:"medium", timeStyle:"short"}).format(new Date(checked))}`;
  } catch {}
  return "";
}

function syncSettingsUpdate(kind) {
  const control = node(`${kind}-check`);
  if (!control) return;
  control.querySelector("span").textContent = settingsUpdateLabel(kind);
  control.setAttribute("aria-disabled", String(updateState[kind].busy));
  node(`${kind}-update-status`).textContent = settingsUpdateMessage(kind);
  if (kind === "catalogue") node("catalogue-counts").textContent = catalogueCounts();
}

function settingsUpdateRow(kind, title, description, run) {
  const row = element("div", "settings-update");
  const copy = element("div");
  copy.append(element("h3", "", title), element("p", "", description));
  if (kind === "catalogue") {
    const counts = element("p", "settings-counts", catalogueCounts());
    counts.id = "catalogue-counts";
    copy.append(counts);
  }
  const status = element("p", "settings-feedback", settingsUpdateMessage(kind));
  status.id = `${kind}-update-status`;
  status.setAttribute("role", "status");
  copy.append(status);
  const control = button(settingsUpdateLabel(kind), run, {className:"button small outlined"});
  control.id = `${kind}-check`;
  control.setAttribute("aria-disabled", String(updateState[kind].busy));
  row.append(copy, control);
  return row;
}

async function checkSettingsUpdate(kind) {
  const state = updateState[kind];
  if (state.busy) return;
  if (state.build) { location.reload(); return; }
  if (kind === "app" && !workerRegistration) {
    state.message = "App updates require service worker support.";
    syncSettingsUpdate(kind);
    return;
  }
  state.busy = true;
  state.message = "Checking for updates…";
  syncSettingsUpdate(kind);
  try {
    if (kind === "app") {
      const registration = await workerRegistration;
      if (!registration) throw new Error("App update service unavailable");
      const build = await checkAppBuild(registration);
      state.build = build === appBuild ? null : build;
      state.message = state.build ? `Build ${build} is ready. Reload to start it.` : "Antenna is up to date.";
      if (state.build) void notifyDesktop("Antenna update ready", `Build ${build} is ready to open from Settings.`, "app-update");
    } else {
      const snapshot = await readCatalogue(true);
      const records = validateCatalogue(snapshot);
      const hash = await catalogueHash(snapshot);
      await storeCatalogue(snapshot);
      if (hash === installedHash) state.message = "The source library is up to date.";
      else {
        applyCatalogue(records);
        installedHash = hash;
        state.message = "The source library was updated.";
        if (route !== "settings") render();
      }
    }
    try { localStorage.setItem(`antenna-${kind}-checked-at`, String(Date.now())); } catch {}
  } catch {
    state.message = !navigator.onLine ? "Can’t reach the app’s hosting address while offline." :
      kind === "app" ? "Couldn’t check for an app update. Try again." : "Couldn’t refresh the source library. Try again.";
  } finally {
    state.busy = false;
    syncSettingsUpdate(kind);
  }
}

function notificationsSettings() {
  const section = settingsSection("Notifications");
  const enabled = element("input");
  enabled.type = "checkbox";
  const label = element("label", "settings-relay");
  const copy = element("span");
  copy.append(element("strong", "", "Desktop notifications"),
    element("span", "", "Show system notifications for completed downloads and app updates."));
  label.append(enabled, copy);
  const status = element("p", "settings-feedback");
  status.setAttribute("role", "status");
  const test = button("Send test notification", async () => {
    const sent = await notifyDesktop("Antenna", "Desktop notifications are working.", "test-notification");
    status.textContent = sent ? "Test notification sent." : "Antenna couldn’t send a notification.";
  }, {className:"button small outlined"});
  function sync() {
    const permission = notificationPermission();
    enabled.disabled = ["unsupported", "denied"].includes(permission);
    enabled.checked = notificationsEnabled() && permission === "granted";
    test.disabled = !enabled.checked;
    status.textContent = permission === "denied" ? "Notifications are blocked by your browser’s site settings." :
      permission === "unsupported" ? "System notifications are unavailable in this browser." : "";
  }
  enabled.addEventListener("change", async () => {
    const requested = enabled.checked;
    enabled.disabled = true;
    try { localStorage.setItem(notificationKey, requested && await requestNotifications() ? "on" : "off"); }
    catch { toast("Couldn’t save the notification preference."); }
    sync();
  });
  sync();
  const actions = element("div", "settings-notification-actions");
  actions.append(test, status);
  section.append(label, actions);
  return section;
}

function downloadsSettings() {
  const section = settingsSection("Downloads");
  const count = library.downloads.length;
  const hasChips = library.downloads.some((item) => item.kind === "chip");
  const bytes = library.downloads.reduce((total, item) => total + (Number(item.size) || 0), 0);
  const usage = bytes > 0 ? ` · ${new Intl.NumberFormat(undefined,{maximumFractionDigits:1}).format(bytes / (1024 * 1024))} MB` : "";
  const name = hasChips ? (count === 1 ? "item" : "items") : (count === 1 ? "episode" : "episodes");
  section.append(element("p", "", `${count} ${name} saved for offline listening${usage}`));
  const actions = element("div", "settings-notification-actions");
  if (window.antennaDesktop?.downloads) {
    const folder = button("Open download folder", showDownloadFolder, {symbol:"folder",className:"button small outlined"});
    folder.disabled = openingDownloadFolder || clearingDownloads || Boolean(downloading.size || removingDownloads.size);
    actions.append(folder);
  } else {
    section.append(element("p", "", "Saved audio is available under Downloads in Podcasts, Old Time Radio and Chipplayer."));
  }
  const remove = button("Delete all downloads", deleteAllDownloads, {symbol:"remove",className:"button small outlined"});
  remove.disabled = !count || clearingDownloads || Boolean(downloading.size || removingDownloads.size);
  actions.append(remove);
  section.append(actions);
  return section;
}

function settingsPage() {
  const page = element("div", "settings-page");
  const heading = element("header", "page-head");
  heading.append(element("h1", "", "Settings"));
  const appearance = settingsSection("Appearance");
  const choices = element("div", "settings-choices");
  for (const [key,label,options] of [
    ["theme","Gruvbox theme",[["dark","Dark"],["light","Light"]]],
    ["accent","Accent colour",[["amber","Amber"],["teal","Teal"],["red","Red"],["blue","Blue"]]],
  ]) {
    const select = element("select");
    for (const [value,description] of options) {
      const option = element("option","",description);
      option.value = value;
      select.append(option);
    }
    select.value = library.settings[key];
    select.addEventListener("change", () => {
      library.settings[key] = select.value;
      applyTheme();
      save();
    });
    choices.append(labeledField(label, select));
  }
  appearance.append(choices);

  const updates = settingsSection("Updates");
  updates.append(settingsUpdateRow("app", "Antenna app", "Check the app’s hosting address for a new PWA build.", () => checkSettingsUpdate("app")),
    settingsUpdateRow("catalogue", "Source library", "Refresh the bundled stations, podcasts and RSS directories.", () => checkSettingsUpdate("catalogue")));

  const feeds = settingsSection("RSS feeds");
  const relay = element("input");
  relay.type = "checkbox";
  relay.checked = library.settings.relay;
  relay.addEventListener("change", () => { library.settings.relay = relay.checked; save(); });
  const relayLabel = element("label", "settings-relay");
  const relayCopy = element("span");
  relayCopy.append(element("strong", "", "Use the RSS2JSON feed relay"),
    element("span", "", "The relay receives the feed URL when Antenna requests a publisher’s feed."));
  relayLabel.append(relay, relayCopy);
  feeds.append(relayLabel);

  const about = settingsSection("About Antenna");
  const identity = element("div", "settings-about");
  const mark = image("./assets/icon-192.png?v=2", "./assets/radio.webp");
  mark.width = mark.height = 42;
  const copy = element("div");
  copy.append(element("h3", "", "Antenna Web"), element("p", "", `Build ${appBuild} · Nebletech Industries`));
  identity.append(mark, copy);
  const links = element("div", "settings-links");
  links.append(externalLink("Source code", project), externalLink("GPLv3 licence", `${project}/blob/main/LICENCE`),
    externalLink("Credits", `${project}/blob/main/NOTICE.md`));
  about.append(identity, element("p", "settings-description", "An installable app for live radio, podcasts, Old Time Radio, chiptunes and RSS, ported from Antenna for Android."), links);
  page.append(heading, featuredBanner("", "Antenna", "Appearance, downloads and updates", asset("radio"), [], "settings-hero"),
    appearance, updates, downloadsSettings(), notificationsSettings(), feeds, about);
  return page;
}

async function findOnline() {
  onlineController?.abort();
  const ticket = new AbortController();
  onlineController = ticket;
  const term = query;
  networkMessage = "Searching Feedrule…";
  render();
  try {
    const results = await onlineFeeds(term, ticket.signal);
    if (ticket.signal.aborted) return;
    externalFeeds = results;
    networkMessage = results.length ? "" : "Feedrule found no English-language feeds for this search.";
  } catch {
    if (ticket.signal.aborted) return;
    networkMessage = "Couldn’t reach Feedrule. Local results are still available.";
  }
  render();
}

function updateSearch(otrPageNumber = 1) {
  searchController?.abort();
  searchController = null;
  onlineController?.abort();
  clearTimeout(searchTimer);
  externalFeeds = [];
  remoteStations = null;
  remotePodcasts = [];
  remoteChips = [];
  if (otrPageNumber === 1) otrResults = null;
  networkMessage = "";
  const term = query.trim();
  const radio = route === "stations";
  const otr = route === "otr" && otrSection === "discover";
  const chip = route === "chipplayer" && chipSection === "discover";
  if (radio && (term || genre || showAll) || route === "podcasts" && term && podcastSection === "discover" || (otr || chip) && term) {
    const ticket = new AbortController();
    const selectedGenre = genre;
    searchController = ticket;
    networkMessage = otr ? "Searching the Internet Archive…" : "Searching…";
    searchTimer = setTimeout(async () => {
      try {
        const results = chip ? await searchChips(term, ticket.signal) : otr ? await searchOtr(term, otrPageNumber, ticket.signal) :
          radio ? await radioSearch(term, selectedGenre, ticket.signal) : await podcastSearch(term, ticket.signal);
        if (ticket.signal.aborted) return;
        if (chip) remoteChips = results;
        else if (otr) otrResults = {...results, page:otrPageNumber, items:[...(otrResults?.items || []), ...results.items]};
        else if (radio) remoteStations = results;
        else remotePodcasts = results;
        networkMessage = "";
      } catch {
        if (ticket.signal.aborted) return;
        if (chip) networkMessage = "Couldn’t search chiptune.app. Try again or open the catalogue directly.";
        else if (otr) networkMessage = navigator.onLine ? "Couldn’t search the Internet Archive." : "Connect to the internet to search the archive.";
        else networkMessage = radio ? "Using the saved station directory." : "Podcast search is unavailable. You can add a show by RSS URL.";
      }
      searchController = null;
      render();
    },200);
  }
  render();
}

function setQuery(value) {
  if (route === "otr" && detail) {
    detail.filter = value.trim();
    detail.limit = otrEpisodeLimit;
    render();
    return;
  }
  if (query === value) return;
  if (detail || article) {
    detailController?.abort();
    detail = article = null;
  }
  query = value;
  if (onTimeline()) timelineLimit = timelinePageSize;
  updateSearch();
  if (onTimeline()) void refreshTimeline();
}

function navigate() {
  const part = location.hash.slice(1);
  if (part === "content") return;
  timelineController?.abort();
  timelineController = null;
  route = Object.hasOwn(routes,part) ? part : "stations";
  detailController?.abort();
  detail = article = articleReturn = null;
  if (route === "signals") {
    signalSection = "timeline";
    timelineLimit = timelinePageSize;
  }
  query = input.value = "";
  genre = null;
  showAll = false;
  updateSearch();
  window.scrollTo(0,0);
  if (onTimeline()) void refreshTimeline();
}

async function install() {
  if (deferredInstall) {
    const request = deferredInstall;
    deferredInstall = null;
    await request.prompt();
    return;
  }
  const box = element("div","dialog-content");
  box.style.padding = "0";
  const list = element("ul");
  ["Windows · In Chrome or Edge, select the install icon in the address bar or use the browser’s app install menu.",
    "macOS · In Safari, choose File → Add to Dock. Chrome and Edge also offer an install menu.",
    "Linux · In Chrome or Chromium, select the install icon or use the browser’s app install menu."
  ].forEach((line) => list.append(element("li","",line)));
  box.append(list);
  openDialog("Install Antenna",box);
}

function connectivity() {
  const online = navigator.onLine;
  document.body.dataset.offline = String(!online);
  node("connection-label").textContent = online ? "Online" : "Offline";
  if (!online) {
    timelineController?.abort();
    timelineController = null;
  }
  if (onTimeline()) {
    if (online) void refreshTimeline(true);
    else render();
  }
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen({navigationUI:"hide"});
  } catch {
    toast("Couldn’t change fullscreen mode.");
  }
}

document.querySelectorAll("[data-icon]").forEach((control) => control.prepend(icon(control.dataset.icon)));
if (document.fullscreenEnabled) {
  const fullscreen = node("fullscreen");
  fullscreen.hidden = false;
  fullscreen.addEventListener("click", toggleFullscreen);
  fullscreen.setAttribute("aria-keyshortcuts", "Control+Shift+F F11");
  document.addEventListener("keydown", (event) => {
    const shortcut = event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "f";
    const fullscreenKey = !event.ctrlKey && (event.key === "F11" || event.key === "ZoomToggle");
    if (event.defaultPrevented || event.altKey || event.metaKey || (!shortcut && !fullscreenKey)) return;
    event.preventDefault();
    if (!event.repeat) toggleFullscreen();
  });
  document.addEventListener("fullscreenchange", () => {
    const active = Boolean(document.fullscreenElement);
    const label = active ? "Exit fullscreen" : "Enter fullscreen";
    fullscreen.setAttribute("aria-label", label);
    fullscreen.title = `${label} (Ctrl+Shift+F)`;
    fullscreen.replaceChildren(icon(active ? "exitFullscreen" : "fullscreen"));
  });
  fullscreen.title = "Enter fullscreen (Ctrl+Shift+F)";
}
node("install").addEventListener("click",install);
input.addEventListener("input", () => setQuery(input.value));
node("clear-search").addEventListener("click", () => { input.value = ""; setQuery(""); input.focus(); });
node("search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!query.trim()) return;
  if (route === "podcasts" || route === "signals") {
    const url = safeUrl(query.trim());
    if (url) openFeed({url,title:new URL(url).hostname,kind:route === "podcasts" ? "podcast" : "feed"});
  }
});
window.addEventListener("hashchange",navigate);
window.addEventListener("storage", (event) => {
  if (event.key === downloadListKey) {
    library.downloads = currentDownloads();
    if (["settings", "podcasts", "otr", "chipplayer"].includes(route)) render();
  } else if (event.key === storageKey) {
    const current = restore();
    const favorites = Array.isArray(current.favorites) ? current.favorites : [];
    const featured = {...current.settings?.featured};
    const changed = JSON.stringify(favorites) !== JSON.stringify(library.favorites) ||
      JSON.stringify(featured) !== JSON.stringify(library.settings.featured);
    library.favorites = favorites;
    library.settings.featured = featured;
    if (changed) render();
  }
});
window.addEventListener("online",connectivity);
window.addEventListener("offline",connectivity);
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  if (!window.antennaDesktop) deferredInstall = event;
});
window.addEventListener("appinstalled", () => { node("install").hidden = true; toast("Antenna installed"); });
node("install").hidden = Boolean(window.antennaDesktop || standaloneMode.matches || navigator.standalone);

async function boot() {
  applyTheme();
  connectivity();
  let snapshot;
  try {
    snapshot = await storedCatalogue();
    if (snapshot) applyCatalogue(validateCatalogue(snapshot));
  } catch {
    snapshot = null;
  }
  if (!snapshot) {
    snapshot = await readCatalogue();
    applyCatalogue(catalogueRecords(snapshot));
  }
  installedHash = await catalogueHash(snapshot).catch(() => null);
  navigate();
  const parameters = new URLSearchParams(location.search);
  const feed = safeUrl(parameters.get("feed"));
  if (feed && (route === "podcasts" || route === "signals")) {
    openFeed({url:feed,title:parameters.get("name") || new URL(feed).hostname,kind:route === "podcasts" ? "podcast" : "feed"});
  }
  const url = httpsUrl(parameters.get("station"));
  if (url && route === "stations") {
    const preset = stations.find((station) => station.url === url) || normalizeStation({url,name:parameters.get("name") || new URL(url).hostname});
    if (preset) {
      showAll = true;
      remoteStations = [preset];
      query = input.value = preset.title;
      render();
    }
  }
}

boot();
