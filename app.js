import {button, element, icon, image} from "./ui.js?v=10";
import {bannerArtwork, cacheUncontrolledArtwork} from "./artwork.js?v=1";
import {historyLimit, playbackHistory} from "./history.mjs?v=1";
import {safeUrl, httpsUrl, libraryKey, normalizeStation, matches, stationGenres, hasStationGenre,
  matchesStation, radioSearch, radioGenres, podcastSearch, loadFeed, onlineFeeds, otrArchive, otrFeatured,
  searchOtr, loadOtr, articleIsRecent, expandArticle, resultPageSize} from "./sources.js?v=11";
import {podcastEpisodes} from "./podcast-episodes.js?v=1";
import {Player, formatTime} from "./player.js?v=28";
import {nowPlayingCover} from "./now-playing.js?v=1";
import {chatConversationUrl, chatExcerpt, chatPrompt} from "./chat-prompts.js?v=1";
import {tabReordering} from "./navigation.js?v=2";
import {legacyLibrary, readLibrary, updateLibrary, watchLibrary, recentFeeds, storeRecentFeed} from "./library.js?v=1";
import {backupSizeLimit, createBackup, readBackup, restoreBackup} from "./backup.js?v=1";
import {suggestedRadio} from "./suggested-radio.js?v=1";
import {currentDownloads, storeDownloads, downloadListKey, downloadRevision, runDownloadWork, hasEpisode, protectDownloads,
  fetchEpisode, saveEpisode, offlineEpisode, eraseEpisode, eraseCachedEpisode, openDownloadFolder, pendingDownload, stageDownload} from "./offline.js?v=4";
import {readCatalogue, catalogueHash, storedCatalogue, storeCatalogue, checkAppBuild} from "./updates.js?v=3";
import {notificationPermission, requestNotifications, sendNotification} from "./notifications.js?v=2";
import {chipPlayerSource, chipFeatured, searchChips, matchesChip, chipGame, gameForChip, loadChipGame,
  restoreChipTrack, decodeChip, convertChipWav} from "./chiptunes.js?v=12";

const node = (id) => document.getElementById(id);
const main = node("content");
const input = node("query");
const dialog = node("dialog");
const latestPodcasts = podcastEpisodes(displayDate);
const askTrack = node("ask-track") || externalLink("Ask ChatGPT about current audio", "#settings", true, "sparkles");
askTrack.id = "ask-track";
askTrack.hidden = true;
if (!askTrack.isConnected) node("copy-track").after(askTrack);
const standaloneMode = matchMedia("(display-mode: standalone)");
const routes = {stations:"Stations", favorites:"Favorites", podcasts:"Podcasts", otr:"Old Time Radio", chipplayer:"Chipplayer",
  signals:"Signals", history:"History", settings:"Settings"};
const mainTabs = ["stations", "favorites", "podcasts", "otr", "chipplayer", "signals"];
const defaultViews = {stations:"tiles", favorites:"tiles", podcasts:"list", otr:"list", chipplayer:"list", signals:"list", history:"list"};
const searchLabels = {stations:"Search stations or genres", favorites:"Search favorites", podcasts:"Search podcasts",
  otr:"Search the radio archive", chipplayer:"Search tracks, game titles or artists", signals:"Search RSS feeds", history:"Search playback history"};
const defaultSignalDays = 7;
const stationNotificationDelay = 7200;
const millisecondsPerDay = 86400000;
const feedFreshness = 300000;
const quickGenres = ["Jazz","Chill","Rock","Electronic","Classical","Talk"]
  .map((name) => stationGenres.find(({label}) => label === name));
const asset = (file) => `./assets/${file}.webp`;
const hostedAntenna = "https://kingbonj.github.io/antenna-web/";
const project = "https://github.com/kingbonj/antenna-web";
const appBuild = new URL(import.meta.url).searchParams.get("v");

const stored = legacyLibrary();
const notificationKey = "antenna-desktop-notifications";
const chatConversationKey = "antenna-chatgpt-conversation";

function legacyPreference(key) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

function signalDays(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : defaultSignalDays;
}

function navigationSettingsOf(value) {
  const savedOrder = Array.isArray(value?.order) ? value.order.filter((tab) => mainTabs.includes(tab)) : [];
  return {order:[...new Set([...savedOrder, ...mainTabs])],
    landing:typeof value?.landing === "string" && Object.hasOwn(routes, value.landing) ? value.landing : "stations"};
}

function librarySettings(value) {
  return {theme:"dark", accent:"amber", volume:0.8, relay:false, ...value,
    views:{...value?.views}, featured:{...value?.featured}, artwork:{...value?.artwork},
    signalDays:signalDays(value?.signalDays), navigation:navigationSettingsOf(value?.navigation),
    notifications:typeof value?.notifications === "boolean" ? value.notifications : undefined,
    chatConversation:typeof value?.chatConversation === "string" ? chatConversationUrl(value.chatConversation) : undefined};
}

const library = {
  favorites:Array.isArray(stored.favorites) ? stored.favorites : [],
  history:playbackHistory(stored),
  follows:Array.isArray(stored.follows) ? stored.follows : [],
  saved:Array.isArray(stored.saved) ? stored.saved : [],
  customStations:Array.isArray(stored.customStations) ? stored.customStations : [],
  downloads:currentDownloads(Array.isArray(stored.downloads) ? stored.downloads : []),
  settings:librarySettings(stored.settings),
};
function notificationsEnabled(settings = library.settings) {
  return settings.notifications ?? (legacyPreference(notificationKey) === "on");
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
const catalogueStatus = {stations:"loading", podcasts:"loading", feeds:"loading"};
let resultLimit = resultPageSize;
let timelineController;
let stations = [];
let catalogueStations = [];
const suggestedGroups = new Map();
for (const record of suggestedRadio) {
  const station = normalizeStation(record);
  if (!station) continue;
  station.suggestedArtwork = bannerArtwork.find(({id}) => id === record.suggestedArtwork)?.preview;
  if (!suggestedGroups.has(record.suggested)) suggestedGroups.set(record.suggested, []);
  suggestedGroups.get(record.suggested).push(station);
}
const suggestedStations = [...suggestedGroups.values()].flat();
const suggestedUrls = new Set(suggestedStations.map(({url}) => url));
let directory = [];
let featuredPodcasts = [];
let installedHash;
let catalogueStationCount = 0;
let catalogueResults = {items:[], hasMore:false, page:0};
let catalogueSearchFailed = false;
let externalFeeds = [];
let detail = null;
let article = null;
let articleReturn;
const readerScreens = new Map();
let traversedURL;
let networkMessage = "";
let searchController;
let searchTimer;
let onlineController;
let detailController;
let deferredInstall;
let toastTimer;
let radioNotificationTimer;
const downloading = new Set();
const removingDownloads = new Set();
let clearingDownloads = false;
let openingDownloadFolder = false;
let chipConversion = null;
const updateState = {app:{busy:false, message:"", build:null}, catalogue:{busy:false, message:""}};
const workerRegistration = navigator.serviceWorker?.register("./sw.js", {updateViaCache:"none"}).catch(() => null);
function reportShellBuild() { navigator.serviceWorker?.controller?.postMessage({build:appBuild}); }
navigator.serviceWorker?.addEventListener("controllerchange", reportShellBuild);
reportShellBuild();
const tabOrder = tabReordering(node("navigation"), () => library.settings.navigation.order, async (order, moved) => {
  if (await saveSetting("navigation", order, "order")) toast(`${routes[moved]} moved to position ${order.indexOf(moved) + 1}.`);
});

function applyLibrary(snapshot) {
  const before = library.customStations;
  for (const field of ["favorites", "follows", "saved"]) library[field] = Array.isArray(snapshot[field]) ? snapshot[field] : [];
  library.customStations = Array.isArray(snapshot.customStations) ? snapshot.customStations : [];
  if (JSON.stringify(before) !== JSON.stringify(library.customStations)) syncStations();
  library.history = playbackHistory(snapshot);
  library.settings = librarySettings(snapshot.settings);
}

async function commitLibrary(change) {
  try {
    const snapshot = await updateLibrary(change);
    if (!snapshot) return false;
    applyLibrary(snapshot);
    return true;
  } catch {
    toast("Couldn’t save the library change. Browser storage may be full or unavailable.");
    return false;
  }
}

function saveSetting(field, value, key) {
  return commitLibrary((current) => {
    const settings = {...current.settings};
    if (key === undefined) settings[field] = value;
    else {
      settings[field] = {...settings[field]};
      if (value === undefined) delete settings[field][key];
      else settings[field][key] = value;
    }
    return {...current, settings};
  });
}

async function changePlaybackHistory(update) {
  const saved = await commitLibrary(({recent, ...current}) => {
    const history = update(playbackHistory({...current, recent}));
    return history && {...current, history};
  });
  if (saved && route === "history") render();
  return saved;
}

function recordPlayback(track, song, firstStationEntry) {
  const {text, images, body, ...record} = track;
  if (track.kind === "episode" && !track.otr && text) record.chatExcerpt = chatExcerpt(text);
  const id = firstStationEntry || crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  const entry = {id, track:record, song, playedAt:Date.now()};
  changePlaybackHistory((history) => {
    if (firstStationEntry) {
      const previous = history.find((item) => item.id === firstStationEntry);
      return previous ? history.map((item) => item === previous ? {...entry, playedAt:previous.playedAt} : item) : null;
    }
    return [entry, ...history].slice(0, historyLimit);
  });
  clearTimeout(radioNotificationTimer);
  const details = song ? [song.artist, track.title] : [track.detail];
  const notify = () => void notifyDesktop(song?.title || track.title, ["Now playing", ...details].filter(Boolean).join(" · "), "now-playing");
  if (track.kind === "radio" && !song) {
    if (notificationsEnabled()) radioNotificationTimer = setTimeout(() => {
      if (player.track?.id === track.id && !player.audio.paused) notify();
    }, stationNotificationDelay);
  } else notify();
  return entry.id;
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
  askTrack.hidden = !track;
  if (track) setChatDestination(askTrack);
  else askTrack.removeAttribute("href");
  main.querySelectorAll("[data-track]").forEach((row) => {
    const active = row.dataset.track === track?.id && playing;
    const loading = row.dataset.track === requestedChip?.id;
    if (row.dataset.playing === String(active) && row.dataset.loading === String(loading)) return;
    row.dataset.playing = String(active);
    row.dataset.loading = String(loading);
    const control = row.querySelector("[data-play-title]");
    if (control) {
      const action = loading ? "Cancel loading" : active ? "Pause" : control.dataset.playLabel || "Play";
      const description = control.dataset.playDetail ? ` ${control.dataset.playDetail}` : "";
      control.setAttribute("aria-label", `${action} ${control.dataset.playTitle}${description}`);
    }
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
  played:recordPlayback,
  remember:(volume) => void saveSetting("volume", volume),
  presentationChanged:() => cover.update(),
});
const cover = nowPlayingCover(player, {displayDate, copyLink, stationAt:(address) => stations.find(({url}) => url === address)});

function applyVolume() {
  player.audio.volume = Math.max(0, Math.min(1, Number(library.settings.volume) || 0));
  node("volume").value = player.audio.volume;
  player.updateMute();
}
askTrack.addEventListener("click", (event) => {
  const track = player.track;
  if (!track) return;
  openChatPrompt(event, promptFor(track, {song:player.currentSong, duration:player.duration}));
});

function sameFavorite(item, track) {
  return item.kind === track.kind && (item.id === track.id || (track.kind === "radio" && item.url === track.url));
}

function isFavorite(track) { return library.favorites.some((item) => sameFavorite(item, track)); }

async function toggleFavorite(track) {
  const saved = await commitLibrary((current) => {
    const favorites = Array.isArray(current.favorites) ? current.favorites : [];
    return {...current, favorites:favorites.some((item) => sameFavorite(item, track)) ?
      favorites.filter((item) => !sameFavorite(item, track)) : [track, ...favorites]};
  });
  if (!saved) return;
  render();
  toast(isFavorite(track) ? "Added to favorites" : "Removed from favorites");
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

function syncStations() {
  const bundled = [...catalogueStations.filter(({url}) => !suggestedUrls.has(url)), ...suggestedStations];
  const bundledUrls = new Set(bundled.map(({url}) => url));
  catalogueStationCount = bundled.length;
  stations = [...library.customStations.filter(({url}) => !bundledUrls.has(url)), ...bundled];
}

function applyCatalogue(records) {
  catalogueStations = records.stations;
  syncStations();
  featuredPodcasts = records.podcasts;
  directory = records.feeds;
  for (const category of Object.keys(catalogueStatus)) catalogueStatus[category] = "ready";
}

function followedSource(source) {
  return library.follows.find((feed) => libraryKey(feed.url) === libraryKey(source.url) && feed.kind === source.kind);
}

function knownFeed(source) { return Boolean(followedSource(source)); }

async function toggleFollow(source) {
  const opened = detail;
  const subscription = detail?.source === source && detail.rememberRelay ? {...source, relay:true} : source;
  const key = libraryKey(source.url);
  const same = (feed) => libraryKey(feed.url) === key && feed.kind === source.kind;
  const saved = await commitLibrary((current) => {
    const follows = Array.isArray(current.follows) ? current.follows : [];
    return {...current, follows:follows.some(same) ? follows.filter((feed) => !same(feed)) : [subscription, ...follows]};
  });
  if (!saved) return;
  const following = knownFeed(source);
  if (source.kind === "feed") {
    if (!following) {
      timelineFeeds.delete(key);
      void storeRecentFeed(key, null).catch(console.error);
    } else if (opened?.source === source && opened.feed) rememberTimelineFeed(key, opened.feed, opened.days);
  }
  render();
  toast(!following ? "Unfollowed" : source.kind === "podcast" ? "Subscribed" : "Feed followed");
}

function itemLink(item) {
  if (["episode", "article", "otr", "chip"].includes(item.kind)) return safeUrl(item.link) || safeUrl(item.url);
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(location.hostname);
  if (item.kind === "chip-game") {
    const game = local ? new URL(hostedAntenna) : new URL(location.pathname, location.origin);
    game.hash = "chipplayer";
    game.searchParams.set("game", item.cataloguePath);
    return game.href;
  }
  const address = safeUrl(item.url);
  if (!address) return "";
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
    const control = action(view, label, async () => {
      if (pageView() === view) return;
      const page = route;
      if (!await saveSetting("views", view, page) || page !== route || !control.isConnected) return;
      const change = () => {
        main.dataset.view = pageView();
        for (const option of group.children) option.setAttribute("aria-pressed", String(option === control));
      };
      if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        document.startViewTransition(change);
      } else change();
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

function chooseBannerArtwork(key, original) {
  const body = element("div", "artwork-picker");
  const search = element("input");
  search.type = "search";
  const choices = element("div", "artwork-choices");
  const status = element("p", "subtle");
  status.setAttribute("role", "status");
  const selected = bannerArtwork.find((option) => option.id === library.settings.artwork[key]);
  const active = selected?.id || "";
  const options = [{id:"", title:"Default artwork", src:original, preview:original},
    ...(selected ? [selected] : []), ...bannerArtwork.filter((option) => option.id !== active)];
  let limit = resultPageSize;
  const more = button("Load more", () => {
    const previous = choices.childElementCount;
    limit += resultPageSize;
    renderChoices();
    choices.children[previous]?.focus();
  }, {className:"button small outlined"});

  async function choose(id) {
    if (!await saveSetting("artwork", id || undefined, key)) return;
    render();
    dialog.close();
  }

  function renderChoices() {
    const results = options.filter((option) => matches(option, search.value.trim()));
    choices.replaceChildren(...results.slice(0, limit).map((option) => {
      const control = button(option.title, () => choose(option.id), {className:"artwork-option", pressed:active === option.id});
      const preview = image(option.preview, option.preview);
      preview.loading = "lazy";
      if (option.preview !== option.src) cacheUncontrolledArtwork(preview);
      preview.addEventListener("error", () => {
        preview.hidden = true;
        control.disabled = !navigator.onLine && Boolean(option.id);
      }, {once:true});
      const swatch = element("span", "artwork-preview");
      swatch.append(preview);
      control.prepend(swatch);
      return control;
    }));
    status.textContent = results.length ? "" : "No matching artwork.";
    status.hidden = Boolean(results.length);
    more.hidden = results.length <= limit;
  }

  search.addEventListener("input", () => {
    limit = resultPageSize;
    renderChoices();
    choices.scrollTop = 0;
  });
  body.append(labeledField("Search artwork", search), choices, status, more);
  dialog.addEventListener("close", () => {
    (main.querySelector(`[data-banner-artwork="${key}"]`) || main).focus({preventScroll:true});
  }, {once:true});
  renderChoices();
  openDialog("Choose banner artwork", body, [], () => search.focus());
}

function featuredBanner(label, title, subtitle, art, actions, className, key, fallback = art) {
  const banner = element("section", `hero ${className}`.trim());
  const copy = element("div", "hero-copy");
  const controls = element("div", "hero-actions");
  controls.append(...actions.filter(Boolean));
  const custom = bannerArtwork.find((option) => option.id === library.settings.artwork[key]);
  const picture = image(custom?.src || art, custom?.src || fallback, "hero-background");
  if (custom) {
    banner.classList.add("custom-artwork");
    if (custom.preview !== custom.src) cacheUncontrolledArtwork(picture);
    const alternatives = [...new Set([custom.preview, art, fallback])].filter((src) => src !== custom.src);
    picture.addEventListener("error", () => {
      const next = alternatives.shift();
      if (next) picture.src = next;
      else picture.hidden = true;
    });
  }
  const edit = button("Artwork", () => chooseBannerArtwork(key, art),
    {symbol:"picture", title:"Change banner artwork", className:"button small artwork-change"});
  edit.dataset.bannerArtwork = key;
  controls.append(edit);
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
  stations:(term, signal, page) => radioSearch(term, null, signal, page),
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
  const pageSize = resultPageSize;
  let limit = pageSize;
  let online = [];
  let shown = 0;
  let page = 0;
  let hasMore = false;
  let failed = false;
  let useSaved = false;
  let pending;
  let timer;
  const more = button("Load more", () => {
    if (pending) return;
    if (shown < matchingItems().length) {
      limit += pageSize;
      showChoices(document.activeElement === more);
    } else if (hasMore || failed) {
      void searchFeaturedCatalogue(search.value.trim(), page + 1);
    }
  }, {className:"button small outlined"});
  async function commit(item) {
    const featured = item ? {id:featureId(item), ...(remember ? {item} : {})} : undefined;
    if (!await saveSetting("featured", featured, key)) return;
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
    more.lastElementChild.textContent = shown === results.length && failed ? "Retry online search" : "Load more";
    if (focusNew) (buttons.find((control) => !previousIds.has(control.dataset.featureId)) || (!more.hidden && more) || search).focus();
  }
  async function searchFeaturedCatalogue(term, nextPage, ticket = new AbortController()) {
    const requestedMore = document.activeElement === more;
    pending = ticket;
    failed = false;
    showChoices();
    try {
      const response = await searchOnline(term, ticket.signal, nextPage, {useSaved});
      if (ticket.signal.aborted) return;
      online = [...online, ...(Array.isArray(response) ? response : response.items)];
      hasMore = Boolean(response.hasMore);
      useSaved = Boolean(response.saved);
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
    hasMore = failed = useSaved = false;
    const term = search.value.trim();
    if (searchOnline && term.length > 1 && navigator.onLine) {
      const ticket = new AbortController();
      pending = ticket;
      timer = setTimeout(() => searchFeaturedCatalogue(term, 1, ticket), 250);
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

function featureCollection(section, items, {label, empty, defaultItem, remember = false, compact = Boolean(query.trim()), controls, subtitle, candidates = items, acceptPin} = {}) {
  const key = `${route}:${section}`;
  const saved = library.settings.featured[key];
  const pinned = remember && saved?.item && (!acceptPin || acceptPin(saved.item)) ? saved.item : null;
  const item = items.find((entry) => featureId(entry) === saved?.id) || restoreChipTrack(pinned) || defaultItem || items[0];
  const [artwork, className] = featureLooks[route];
  const art = asset(artwork);
  const searchOnline = section === "discover" ? featureSearches[route] : null;
  const change = (candidates.length || items.length || searchOnline || (!compact && pinned)) ? button(compact ? "Feature a search result" : "Change featured item",
    () => chooseFeatured(key, [...items, ...candidates, pinned], remember, item, searchOnline),
    {symbol:"list", title:compact ? "Feature a search result" : "Change featured item", className:"button small feature-change"}) : null;
  if (compact) return change || document.createDocumentFragment();
  if (!item) return empty ? featuredBanner("", empty, "", art, [change], `${className} empty-feature`, key) : document.createDocumentFragment();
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
    play.dataset.playTitle = item.title;
    actions = [play, item.kind === "chip" || item.otr ? favoriteAction(item, play.dataset.playTitle) : null];
  }
  const coverUrl = item === defaultItem && defaultItem?.kind === "radio" ? "" : httpsUrl(item.image);
  const artUrl = route === "signals" && item.kind === "article" && coverUrl ? coverUrl : art;
  const banner = featuredBanner(label, item.title, subtitle?.(item) || item.detail || item.publisher || item.topic,
    artUrl, [...actions, askChatGPT(item), change], className, key, art);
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
  area.dataset.resultId = station.id;
  area.type = "button";
  area.dataset.playTitle = station.title;
  if (station.detail) area.dataset.playDetail = station.detail;
  area.addEventListener("click", () => player.select(station, queue));
  const artwork = element("div", "card-art");
  const displayed = useArtwork ? "" : station.image;
  const picture = image(displayed || station.suggestedArtwork, station.art || asset("radio"), displayed ? "external-art" : "");
  picture.loading = "lazy";
  artwork.append(picture);
  const glyph = element("span", "art-play");
  glyph.append(icon("play"), icon("pause"));
  artwork.append(glyph);
  const copy = element("span", "card-copy");
  copy.append(element("strong", "", station.title), " ", element("small", "", station.detail));
  area.append(artwork, copy);
  const controls = element("div", "card-actions");
  controls.append(action("star", `${isFavorite(station) ? "Remove" : "Save"} ${station.title} ${isFavorite(station) ? "from" : "to"} favorites`,
    () => toggleFavorite(station), {pressed:isFavorite(station)}));
  const copyControl = copyAction(station);
  if (copyControl) controls.append(copyControl);
  controls.append(askChatGPT(station));
  card.append(area, controls);
  return card;
}

function stationGrid(list, ownArtwork, queue = list) {
  const grid = element("ul", "station-grid");
  grid.setAttribute("role", "list");
  for (const station of list) grid.append(stationCard(station, queue, ownArtwork));
  return grid;
}

function resultRow(record, description, onOpen, actions, fallback) {
  const row = element("li", "result-row");
  const mainAction = element(typeof onOpen === "string" ? "a" : "button", "result-main");
  mainAction.dataset.resultId = featureId(record);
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

function visibleResults(items) {
  return items.slice(0, detail?.limit ?? resultLimit);
}

function withLocalResults(local, key) {
  const {items, firstPageCount = items.length} = catalogueResults;
  return distinct([...items.slice(0, firstPageCount), ...local, ...items.slice(firstPageCount)], key);
}

function appendLoadMore(container, count, online = false) {
  const limit = detail?.limit ?? resultLimit;
  const hasLocal = count > limit;
  const hasOnline = online && (catalogueResults.hasMore || catalogueSearchFailed);
  if (!hasLocal && !hasOnline) return;
  const label = !hasLocal && catalogueSearchFailed ? "Retry search" : "Load more";
  const control = button(label, () => {
    if (!hasLocal && searchController) return;
    if (!hasLocal) {
      searchCatalogue(catalogueResults.page + 1, limit + resultPageSize);
      return;
    }
    if (detail) detail.limit += resultPageSize;
    else resultLimit += resultPageSize;
    render();
  }, {className:"button small outlined results-more"});
  control.id = "results-more";
  control.setAttribute("aria-disabled", String(!hasLocal && Boolean(searchController)));
  container.append(control);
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
    else page.append(stationGrid(visibleResults(found), false, found));
    appendLoadMore(page, found.length);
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
    const found = withLocalResults(local, (item) => item.title.toLowerCase());
    const shown = visibleResults(found);
    page.append(featureCollection("discover", found, {remember:true, compact:true, candidates:stations}));
    page.append(heading(term ? "Search results" : genre?.label || "All stations",
      element("span","subtle", `${shown.length} shown`)), statusLine());
    if (found.length) page.append(stationGrid(shown, false, found));
    else if (!searchController) page.append(blank("No stations found. Try another name or genre."));
    appendLoadMore(page, found.length, true);
    return page;
  }

  const choices = shelfNames.map((name) => stations.find((item) => name.test(item.title))).filter(Boolean);
  const popular = distinct([...choices, ...stations], (item) => item.title.toLowerCase()).slice(0, 6);
  const shelf = element("section","shelf");
  shelf.append(heading("Popular stations", button("See all", () => { showAll = true; updateSearch(); }, {symbol:"arrow",className:"button small"})));
  shelf.append(popular.length ? stationGrid(popular, true) : blank("The station directory couldn’t load."));
  page.append(shelf);
  if (suggestedGroups.size) {
    const suggested = element("section", "station-suggestions");
    const title = heading("Suggested stations");
    title.id = "suggested-stations";
    suggested.setAttribute("aria-labelledby", title.id);
    suggested.append(title);
    for (const [name, entries] of suggestedGroups) {
      const group = element("section", "shelf suggestion-group");
      const label = element("h3", "", name);
      label.id = `suggested-${name.toLowerCase().replaceAll(" ", "-")}`;
      group.setAttribute("aria-labelledby", label.id);
      group.append(label, stationGrid(entries, false));
      suggested.append(group);
    }
    page.append(suggested);
  }
  const recentStations = distinct(library.history.map(({track}) => track).filter((track) => track.kind === "radio"), (track) => track.id).slice(0, 6);
  if (recentStations.length) {
    const recent = element("section","shelf");
    recent.append(heading("Recently played"), stationGrid(recentStations, true));
    page.append(recent);
  }
  return page;
}

function historyPage() {
  const page = document.createDocumentFragment();
  const clear = button("Clear history", () => {
    const confirm = button("Clear history", async () => {
      dialog.close();
      if (await changePlaybackHistory(() => [])) {
        main.focus({preventScroll:true});
        toast("Playback history cleared");
      }
    }, {symbol:"remove",className:"button primary"});
    openDialog("Clear playback history?", element("p", "", "Remove all plays from your history."), [confirm]);
  }, {symbol:"remove",className:"button small outlined"});
  clear.id = "history-clear";
  clear.disabled = library.history.length === 0;
  page.append(header("History", clear));
  const entries = library.history.filter(({track, song}) => matches({...track, title:song?.title || track.title,
    topic:[song?.artist, track.title, track.detail].filter(Boolean).join(" ")}, query));
  const clock = new Intl.DateTimeFormat(undefined, {dateStyle:"medium",timeStyle:"short"});
  page.append(listOf(visibleResults(entries).map(({id, track, song, playedAt}) => {
    const category = track.kind === "radio" ? "Live radio" : track.kind === "chip" ? "Chiptune" : track.otr ? "Old Time Radio" : "Podcast";
    const date = new Date(playedAt);
    const info = [song?.artist, song ? track.title : track.detail, category,
      playedAt != null && Number.isFinite(date.valueOf()) ? clock.format(date) : null].filter(Boolean).join(" · ");
    const row = resultRow({...track, id, title:song?.title || track.title}, info, () => player.select(track),
      [copyAction(track), askChatGPT(track, {song:song || null})], track.art || asset("general_headphones"));
    if (song) row.firstElementChild.setAttribute("aria-description", `Tunes to ${track.title}.`);
    return row;
  }), query.trim() ? "No plays match this search." : "Tracks and episodes you play will appear here."));
  appendLoadMore(page, entries.length);
  return page;
}

function feedRow(source) {
  const followed = knownFeed(source);
  const info = followed ? (source.kind === "podcast" ? "Subscribed" : "Following") : source.detail || source.topic || new URL(source.url).hostname;
  return resultRow(source, info, () => openFeed(source), [
    action(followed ? "star" : "plus", followed ? `Unfollow ${source.title}` : `Follow ${source.title}`, () => toggleFollow(source), {pressed:followed}),
    copyAction(source),
    askChatGPT(source),
  ], asset(source.kind === "podcast" ? "general_headphones" : "general_signal"));
}

function isDownloaded(item) {
  return library.downloads.some((entry) => entry.id === item.id);
}

function isChipWav(item) {
  return item.kind === "chip" && item.format !== "mp3";
}

function episodeActions(item) {
  const share = copyAction(item);
  const ask = askChatGPT(item);
  if (!item.url) return [share, ask];
  const saved = library.downloads.find(({id}) => id === item.id);
  const downloadControl = action(saved ? "remove" : "download",
    downloading.has(item.id) ? `${saved ? "Converting" : "Downloading"} ${item.title}` :
      saved ? `Remove download of ${item.title}` : `Download ${item.title}`,
    () => saved ? removeDownload(item) : download(item));
  downloadControl.dataset.downloadId = item.id;
  const busy = clearingDownloads || downloading.has(item.id) || removingDownloads.has(item.id);
  downloadControl.setAttribute("aria-disabled", String(busy));
  const replace = item.kind === "chip" && saved?.limited ? action("download", `Download full track for ${item.title}`,
    () => download(item)) : null;
  if (replace) {
    replace.dataset.downloadId = item.id;
    replace.dataset.downloadAction = "replace";
    replace.setAttribute("aria-disabled", String(busy));
  }
  return [replace, downloadControl, share, ask];
}

function episodeRow(item, queue, showSeries = false) {
  const description = [showSeries && item.detail, item.episodeNumber != null && `Episode ${item.episodeNumber}`,
    item.seconds ? formatTime(item.seconds) : displayDate(item.date), isDownloaded(item) && "Downloaded"].filter(Boolean).join(" · ");
  if (item.otr) return playableRow(item, queue, description, [favoriteAction(item), ...episodeActions(item)]);
  return resultRow(item, description, () => item.url ? player.select(item, queue) : openArticle(item),
    episodeActions(item), asset("general_headphones"));
}

function externalLink(label, address, iconOnly = false, symbol = "link") {
  const link = element("a", iconOnly ? "icon-button" : "button small outlined");
  link.href = address;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.append(icon(symbol));
  if (iconOnly) {
    link.title = label;
    link.setAttribute("aria-label", label);
  } else link.append(element("span", "", label));
  return link;
}

function readChatConversation(settings = library.settings) {
  return settings.chatConversation ?? chatConversationUrl(legacyPreference(chatConversationKey));
}

function promptFor(item, {song, duration} = {}) {
  const game = item.kind === "chip" ? gameForChip(item)?.title : undefined;
  return chatPrompt(item, {song, game, duration});
}

function setChatDestination(link, conversation = readChatConversation()) {
  link.href = conversation || "#settings";
  link.target = conversation ? "_blank" : "_self";
}

function showChatPrompt(conversation, prompt) {
  const text = element("textarea");
  text.rows = 7;
  text.value = prompt;
  text.readOnly = true;
  text.setAttribute("aria-label", "Prompt to copy");
  openDialog("Copy prompt for ChatGPT", text, [externalLink("Open conversation", conversation)], () => { text.focus(); text.select(); });
}

async function openChatPrompt(event, prompt) {
  event.preventDefault();
  const conversation = readChatConversation();
  setChatDestination(event.currentTarget, conversation);
  if (!conversation) {
    cover.collapse(false);
    const focus = () => node("chat-conversation-url")?.focus();
    if (route === "settings") focus();
    else {
      window.addEventListener("hashchange", focus, {once:true});
      location.hash = "settings";
    }
    toast("Save your ChatGPT conversation to continue.");
    return;
  }
  try {
    await navigator.clipboard.writeText(prompt);
  } catch {
    showChatPrompt(conversation, prompt);
    return;
  }
  if (navigator.userActivation?.isActive === false) showChatPrompt(conversation, prompt);
  else window.open(conversation, "_blank", "noopener,noreferrer");
  toast("Prompt copied. Paste it into your ChatGPT conversation.");
}

function askChatGPT(item, {iconOnly = true, song} = {}) {
  const prompt = promptFor(item, {song});
  const link = externalLink(iconOnly ? `Ask ChatGPT about ${song?.title || item.title}` : "Ask ChatGPT", "#settings", iconOnly, "sparkles");
  setChatDestination(link);
  link.classList.remove("small");
  link.addEventListener("click", (event) => openChatPrompt(event, prompt));
  return link;
}

function paintChipConversionProgress(meter, amount, percent) {
  if (percent == null) {
    amount.textContent = "Preparing WAV…";
    meter.setAttribute("aria-describedby", amount.id);
    return;
  }
  meter.removeAttribute("aria-describedby");
  meter.value = percent;
  amount.textContent = percent === 100 ? "Saving MP3…" : `${percent}%`;
  if (percent === 100) meter.setAttribute("aria-valuetext", amount.textContent);
}

function chipConversionProgress() {
  const {index, total, title, percent} = chipConversion;
  const panel = element("div", "chip-conversion-progress");
  const details = element("div", "chip-conversion-details");
  const track = element("span", "", `Track ${index} of ${total} · ${title}`);
  track.id = "chip-conversion-track";
  const amount = element("span");
  amount.id = "chip-conversion-amount";
  amount.setAttribute("aria-hidden", "true");
  const meter = element("progress");
  meter.id = "chip-conversion-meter";
  meter.max = 100;
  meter.setAttribute("aria-labelledby", track.id);
  paintChipConversionProgress(meter, amount, percent);
  details.append(track, amount);
  panel.append(details, meter);
  return panel;
}

function updateChipConversionProgress(percent) {
  chipConversion.percent = percent;
  const meter = node("chip-conversion-meter");
  if (meter) paintChipConversionProgress(meter, node("chip-conversion-amount"), percent);
}

function chipGameRow(item) {
  return resultRow(item, item.detail, () => openChipGame(item), [favoriteAction(item, `${item.title} game`), copyAction(item), askChatGPT(item)]);
}

function linkChipTrackToGame(row, track, game) {
  if (!game) return row;
  const play = row.firstElementChild;
  const group = element("div", "chip-track-copy");
  const metadata = element("div", "chip-track-meta");
  const gameTitle = button(game.title, () => openChipGame(game, track.id), {className:"chip-track-game"});
  gameTitle.dataset.chipTrackGame = track.id;
  metadata.append(gameTitle, play.querySelector(".result-detail"));
  play.replaceWith(group);
  group.append(play, metadata);
  return row;
}

function appendChipTracks(page, tracks, shown, {showDownloads = false, inGame = false} = {}) {
  const playable = tracks.filter((track) => track.engine);
  const visiblePlayable = shown.filter((track) => track.engine);
  const other = shown.filter((track) => track.kind === "chip" && !track.engine);
  if (visiblePlayable.length) {
    page.append(listOf(visiblePlayable.map((item) => {
      const download = library.downloads.find((entry) => entry.id === item.id);
      const game = !inGame && gameForChip(item);
      const description = [inGame || game ? item.detail.split(" · ").at(-1) : item.detail,
        download && (download.limited ? "Saved preview" : "Downloaded"),
        download?.estimated && "Estimated length",
        showDownloads && download && (isChipWav(download) ? "WAV" : "MP3")].filter(Boolean).join(" · ");
      const row = playableRow(item, playable, description, [favoriteAction(item), ...episodeActions(item),
        externalLink(`Open ${item.title} on chiptune.app`, item.link, true)]);
      row.classList.add("chip-result");
      return linkChipTrackToGame(row, item, game);
    })));
  }
  if (other.length) {
    page.append(heading("Play on chiptune.app"), listOf(other.map((item) => {
      const game = !inGame && gameForChip(item);
      return linkChipTrackToGame(resultRow(item, game ? item.detail.split(" · ").at(-1) : item.detail,
        item.link, [favoriteAction(item), copyAction(item), askChatGPT(item)]), item, game);
    })));
  }
}

function chipGamePage() {
  const page = document.createDocumentFragment();
  const {source, tracks, folders, complete, filter, parent} = detail;
  const downloads = library.downloads.filter((item) => gameForChip(item)?.id === source.id);
  const actions = document.createDocumentFragment();
  actions.append(favoriteAction(source, `${source.title} game`), copyAction(source), askChatGPT(source));
  if (tracks && !complete) actions.append(externalLink(`Open ${source.title} on chiptune.app`, source.link, true));
  page.append(button(parent ? "Back to game" : chipSection === "favorites" ? "Back to favorites" : "Back to Chipplayer", back,
    {symbol:"back", className:"button small otr-back"}), header(source.title, actions, source.detail, source));
  if (!tracks) {
    page.append(blank("Loading tracks…"));
    return page;
  }
  if (!complete) page.append(blank(tracks.length || folders.length || downloads.length ? "Showing saved listings. The complete track list is unavailable." :
    "No tracks are available in the saved catalogue.", button("Try again", () => loadSelectedChipGame(detail), {className:"button small outlined"})));
  const entries = distinct([...folders, ...tracks, ...downloads], featureId).filter((item) => matchesChip(item, filter));
  const shown = visibleResults(entries);
  const visibleFolders = shown.filter((item) => item.kind === "chip-game");
  if (visibleFolders.length) page.append(heading("Folders"), listOf(visibleFolders.map(chipGameRow)));
  if (shown.some((item) => item.kind === "chip")) page.append(heading("Tracks"));
  appendChipTracks(page, entries, shown, {inGame:true});
  if (!entries.length && (filter || complete)) page.append(blank(filter ? "No matching tracks or folders." : "This game has no listed tracks."));
  appendLoadMore(page, entries.length);
  return page;
}

function chipplayerPage() {
  if (detail?.source.kind === "chip-game") return chipGamePage();
  const page = document.createDocumentFragment();
  const searching = Boolean(query.trim());
  const discovering = chipSection === "discover";
  const showDownloads = chipSection === "downloads";
  const libraryItems = showDownloads ? library.downloads : library.favorites;
  const local = libraryItems.filter((item) => item.kind === "chip").map(restoreChipTrack);
  const favoriteGames = chipSection === "favorites" ? library.favorites.filter((item) => item.kind === "chip-game") : [];
  const tracks = discovering && searching ? catalogueResults.items :
    [...favoriteGames, ...local].filter((item) => matchesChip(item, query));
  const shown = visibleResults(tracks);
  const games = shown.filter((item) => item.kind === "chip-game");
  page.append(header("Chipplayer", externalLink("chiptune.app", chipPlayerSource), "Video game music and tracker modules from Chip Player JS."),
    tabs([["discover","Discover"], ["favorites","Favorites"], ["downloads","Downloads"]], chipSection, (value) => {
      chipSection = value;
      query = input.value = "";
      updateSearch();
    }));
  page.append(featureCollection(chipSection, tracks.filter((item) => item.kind === "chip"), {label:"Featured track", remember:discovering,
    defaultItem:discovering && !searching ? chipFeatured[1] : null,
    empty:chipSection === "downloads" ? "Downloaded tracks" : chipSection === "favorites" ? "Your favourite games and tracks" : "Your favorite tracks",
    candidates:discovering ? [...chipFeatured, ...local, ...library.downloads.filter((item) => item.kind === "chip")] : local,
    subtitle:(item) => item.id === "chip:juzbmz42" ? "Super Nintendo soundtrack · SPC" : item.detail}));
  if (discovering) page.append(heading(searching ? "Search results" : "Favourite tracks"), statusLine());
  if (showDownloads && (chipConversion || local.some(isChipWav))) {
    const convert = button(chipConversion ? "Converting WAV downloads…" : "Convert WAV downloads to MP3",
      convertChipDownloads, {symbol:"download", className:"button small outlined"});
    convert.id = "chip-convert";
    convert.setAttribute("aria-disabled", String(Boolean(chipConversion || clearingDownloads || openingDownloadFolder)));
    page.append(heading("Offline tracks", convert));
    if (chipConversion) page.append(chipConversionProgress());
  }
  if (games.length) page.append(heading(chipSection === "favorites" ? "Favourite games" : "Games"), listOf(games.map(chipGameRow)));
  if (games.length && chipSection === "favorites" && shown.some((item) => item.kind === "chip")) page.append(heading("Favourite tracks"));
  appendChipTracks(page, tracks, shown, {showDownloads});
  if (!tracks.length && !networkMessage) {
    page.append(blank(searching ? "No matching tracks." : chipSection === "downloads" ? "Download a track to listen offline." :
      chipSection === "favorites" ? "Star a game or track to find it here." : "Star a track to find it here."));
  }
  appendLoadMore(page, tracks.length, discovering && searching);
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
    const {source, recordings, error, filter} = detail;
    const entries = recordings?.items.filter((item) => matches(item, filter)) || [];
    const controls = document.createDocumentFragment();
    controls.append(externalLink("Archive item", source.url), askChatGPT({...source, title:recordings?.title || source.title}));
    page.append(button("Back to Old Time Radio", back, {symbol:"back",className:"button small otr-back"}),
      header(recordings?.title || source.title, controls, source.detail, source));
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
        listOf(visibleResults(entries).map((item) => episodeRow(item, entries)),
          filter ? "No recordings match this search." : "This item has no public audio files Antenna can play."));
      appendLoadMore(page, entries.length);
    }
    return page;
  }

  const term = query.trim();
  const local = term ? otrFeatured.filter((record) => matches(record, term)) : otrFeatured;
  const results = distinct([...local, ...catalogueResults.items]);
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
      listOf(visibleResults(entries).map((item) => episodeRow(item, entries, true)), "Downloaded radio episodes will appear here."));
    appendLoadMore(page, entries.length);
    return page;
  }
  const seriesRow = (item) => resultRow(item, item.detail, () => openOtr(item), [favoriteAction(item), copyAction(item), askChatGPT(item)], item.art);
  if (otrSection === "favorites") {
    const favorites = library.favorites.filter((item) => item.kind === "otr" || item.otr);
    const entries = favorites.filter((item) => matches({...item, topic:item.detail}, query));
    const shown = visibleResults(entries);
    const series = shown.filter((item) => item.kind === "otr");
    const recordings = entries.filter((item) => item.otr);
    const visibleRecordings = shown.filter((item) => item.otr);
    page.append(featureCollection(otrSection, entries, {label:"Featured favorite", empty:"Your favorite series and recordings", candidates:favorites}));
    if (series.length) page.append(heading("Series"), listOf(series.map(seriesRow)));
    if (visibleRecordings.length) page.append(heading("Recordings"), listOf(visibleRecordings.map((item) => episodeRow(item, recordings, true))));
    if (!entries.length) page.append(blank(term ? "No matching favorites." : "Star a series or recording to find it here."));
    appendLoadMore(page, entries.length);
    return page;
  }
  page.append(featureCollection("discover", results, {label:"Featured series", remember:true, empty:"Discover Old Time Radio",
    candidates:[...otrFeatured, ...library.favorites.filter((item) => item.kind === "otr")],
    subtitle:(item) => item.id === otrFeatured[0].id ? "Classic radio crime drama · Old Time Radio Researchers" : item.detail}));
  page.append(heading(term ? "Search results" : "Featured series"), statusLine());
  if (results.length || (!searchController && !networkMessage)) {
    page.append(listOf(visibleResults(results).map(seriesRow),
      "No matching series or recordings. Try a different title."));
  }
  appendLoadMore(page, results.length, Boolean(term));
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

function articleCutoff() {
  return Date.now() - library.settings.signalDays * millisecondsPerDay;
}

function updateArticleHistory(days) {
  library.settings.signalDays = days;
  timelineController?.abort();
  timelineController = null;
  for (const entry of timelineFeeds.values()) entry.checked = 0;
  if (onTimeline()) resultLimit = resultPageSize;
}

function refreshFeedHistory() {
  if (navigator.onLine && !article && detail?.source.kind === "feed" && detail.days < library.settings.signalDays) {
    void openFeed(detail.source, detail.useRelay, detail.rememberRelay);
  }
}

function featuredSignalFeed(section, feeds = followedFeeds()) {
  const candidates = distinct([...feeds, ...directory], (item) => libraryKey(item.url));
  const preferred = feeds[0] || directory.find((item) => item.title === "Planet GNOME");
  return query.trim() ? document.createDocumentFragment() :
    featureCollection(section, candidates, {label:"Featured feed", empty:"Your newsfeed", defaultItem:preferred,
      remember:true, acceptPin:(item) => item.kind === "feed"});
}

async function refreshTimeline(force = false) {
  if (!onTimeline() || !navigator.onLine || timelineController) return;
  const feeds = followedFeeds().filter((source) => force || Date.now() - (timelineFeeds.get(libraryKey(source.url))?.checked || 0) > feedFreshness);
  if (!feeds.length) return;
  const ticket = new AbortController();
  const since = articleCutoff();
  const days = library.settings.signalDays;
  timelineController = ticket;
  render();
  let index = 0;
  async function fetchNext() {
    while (index < feeds.length && !ticket.signal.aborted) {
      const source = feeds[index++];
      const key = libraryKey(source.url);
      try {
        const feed = await loadFeed(source, library.settings.relay || source.relay, ticket.signal, since);
        if (!ticket.signal.aborted) rememberTimelineFeed(key, feed, days);
      } catch {
        if (!ticket.signal.aborted) timelineFeeds.set(key, {items:[], ...timelineFeeds.get(key), checked:Date.now(), failed:true});
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(4, feeds.length)}, fetchNext));
  if (timelineController !== ticket) return;
  timelineController = null;
  if (onTimeline()) render();
}

function rememberTimelineFeed(key, feed, days) {
  const checked = Date.now();
  const record = {...feed, days, checked, refreshed:checked};
  timelineFeeds.set(key, record);
  void storeRecentFeed(key, record).catch(console.error);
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
  section.append(featuredSignalFeed("timeline", feeds));
  if (!feeds.length) {
    section.append(blank("Follow a feed to see its latest articles here.",
      button("Browse feeds", () => selectSignalsSection("discover"), {symbol:"search",className:"button small outlined"})));
    return section;
  }
  const loaded = feeds.map((source) => timelineFeeds.get(libraryKey(source.url))).filter(Boolean);
  const cutoff = articleCutoff();
  const articles = loaded.flatMap(({items}) => items).filter((item) => articleIsRecent(item.date, cutoff))
    .map((item) => {
      const time = Date.parse(item.date);
      return {item, time:Number.isFinite(time) ? time : -Infinity};
    }).sort((a, b) => b.time - a.time).map(({item}) => item);
  const allArticles = distinct(articles, (item) => item.link || item.id);
  const unique = query.trim() ? allArticles.filter((item) => matches({...item, topic:item.publisher}, query) ||
    matches({...item, topic:item.publisher, tags:expandArticle(item).text.slice(0, 500)}, query)) : allArticles;
  const refresh = button("Refresh feeds", () => refreshTimeline(true), {symbol:"refresh",className:"button small outlined"});
  refresh.id = "timeline-refresh";
  refresh.setAttribute("aria-disabled", String(Boolean(timelineController) || !navigator.onLine));
  const failures = loaded.filter(({failed}) => failed).length;
  const lastRefresh = Math.max(0, ...loaded.map((record) => record.refreshed || 0));
  const freshness = lastRefresh ? `Last refreshed ${new Intl.DateTimeFormat(undefined,
    {dateStyle:"medium", timeStyle:"short"}).format(lastRefresh)}.` : "";
  const message = !navigator.onLine ? (loaded.length ? "You’re offline. Showing articles already loaded." : "Connect to load your followed feeds.") :
    timelineController ? "Refreshing followed feeds…" : failures ?
      `${failures} ${failures === 1 ? "feed" : "feeds"} couldn’t load.` : "";
  const status = element("p", "status-line", message);
  status.hidden = !message;
  status.setAttribute("role", "status");
  section.append(heading(query ? "Search results" : "Latest articles", refresh), status);
  if (freshness) section.append(element("p", "status-line subtle", freshness));
  if (unique.length) {
    const list = listOf(visibleResults(unique).map((item) => articleRow(expandArticle(item), true)));
    list.classList.add("timeline-list");
    section.append(list);
    appendLoadMore(section, unique.length);
  } else if (!timelineController && (navigator.onLine || loaded.length)) {
    section.append(blank(query ? "No articles match this search." : "No articles from your followed feeds are within your article history."));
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
      listOf(visibleResults(entries).map((item) => episodeRow(item, entries)), "Downloaded podcast episodes will appear here."));
    appendLoadMore(page, entries.length);
    return page;
  }
  if (section === "saved") {
    const saved = library.saved.filter((item) => matches(item, query));
    page.append(featuredSignalFeed(section), listOf(visibleResults(saved).map((item) => articleRow(item)), "Saved articles will appear here."));
    appendLoadMore(page, saved.length);
    return page;
  }
  if (section === "following") {
    const followed = library.follows.filter((item) => item.kind === kind);
    const subscribed = followed.filter((item) => matches(item, query));
    page.append(featureCollection(section, subscribed, {label:isPodcast ? "Featured subscription" : "Featured feed",
      empty:isPodcast ? "Your podcast subscriptions" : "Publishers you follow", candidates:followed}), listOf(visibleResults(subscribed).map(feedRow), "Feeds you follow will appear here."));
    appendLoadMore(page, subscribed.length);
    return page;
  }
  if (isPodcast) {
    const local = featuredPodcasts.filter((item) => matches(item, query));
    const results = withLocalResults(local, (item) => libraryKey(item.url));
    const searching = Boolean(query.trim());
    const rows = visibleResults(results).map((source) => {
      const row = feedRow(source);
      if (searching) row.firstElementChild.after(latestPodcasts.cell(source));
      return row;
    });
    const list = listOf(rows, searching ? "No podcasts matched. You can add a show by its RSS URL." : "Search for a show or add a podcast feed.");
    page.append(featureCollection(section, results, {label:"Featured podcast", remember:true, empty:"Discover podcasts",
      candidates:[...featuredPodcasts, ...library.follows.filter((item) => item.kind === "podcast")]}),
      heading(searching ? "Podcast results" : "Featured podcasts"), statusLine());
    if (searching && rows.length) {
      list.classList.add("podcast-results");
      const columns = element("div", "podcast-columns");
      columns.setAttribute("aria-hidden", "true");
      columns.append(element("span", "", "Podcast"), element("span", "", "Latest episode"));
      page.append(columns);
    }
    page.append(list);
    appendLoadMore(page, results.length, searching);
    return page;
  }
  const showOnline = query.trim().length > 1;
  const online = showOnline ? button("Find more online", findOnline, {symbol:"search",className:"button small outlined"}) : null;
  const starter = ["BBC News", "Retro Dodo", "Planet GNOME", "Fedora Magazine", "Leeds City Council News", "Science Museum Blog", "Time Extension", "Grist"];
  const local = query ? directory.filter((item) => matches(item, query)) : distinct([
    ...starter.map((name) => directory.find((item) => item.title === name)).filter(Boolean), ...directory], (item) => libraryKey(item.url));
  const seen = new Set(local.map((item) => libraryKey(item.url)));
  const additional = distinct(externalFeeds.filter((item) => !seen.has(libraryKey(item.url))), (item) => libraryKey(item.url));
  const results = [...additional, ...local];
  const shown = visibleResults(results);
  const visibleLocal = shown.slice(additional.length);
  page.append(featureCollection(section, results, {label:"Featured feed", remember:true, empty:"Your feed directory",
    candidates:[...directory, ...followedFeeds()]}),
    heading(query ? "Feed results" : "Discover publishers", online), statusLine());
  if (additional.length) {
    page.append(heading("Feedrule results"), listOf(shown.slice(0, additional.length).map(feedRow)));
    if (visibleLocal.length) page.append(heading("Antenna directory"));
  }
  if (visibleLocal.length || !additional.length) page.append(listOf(visibleLocal.map(feedRow), "No feeds matched. Search online or add a feed URL."));
  appendLoadMore(page, results.length);
  return page;
}

function articleRow(item, showPreview = false) {
  const saved = library.saved.some((entry) => entry.id === item.id);
  const row = resultRow(item, [item.publisher, displayDate(item.date)].filter(Boolean).join(" · "), () => openArticle(item), [
    action("bookmark", saved ? "Remove saved article" : "Save article", () => toggleSaved(item), {pressed:saved}),
    copyAction(item),
    askChatGPT(item),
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
  if (item.bookmarkOnly) {
    body.append(element("p", "article-text", item.link ? "Open the publisher’s link to read this saved article." :
      "This saved article has no offline copy."));
    return body;
  }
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
    const saveLabel = article.bookmarkOnly ? (saved ? "Remove saved link" : "Save link") :
      (saved ? "Remove saved copy" : "Save offline");
    actions.append(button(saveLabel,
      () => toggleSaved(article), {symbol:"bookmark"}));
    const address = itemLink(article);
    if (address) actions.append(button("Copy link", () => copyLink(address), {symbol:"copy"}));
    actions.append(askChatGPT(article, {iconOnly:false}));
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
  controls.append(button(followLabel, () => toggleFollow(source), {symbol:followed ? "star" : "plus"}), copyAction(source),
    askChatGPT({...source, title:feed?.title || source.title, site:feed?.site || source.site}));
  page.append(header(feed?.title || source.title, controls,
    source.detail || source.topic || new URL(source.url).hostname, source));
  if (loading) page.append(blank("Loading the publisher feed…"));
  else if (error) page.append(blank(detail.useRelay ? "The feed couldn’t load. Try again or check its address." :
    "This publisher’s feed is unavailable directly in the browser. The public feed relay receives the feed address.",
    button(detail.useRelay ? "Try again" : source.kind === "feed" ? "Use relay for this feed" : "Try with feed relay",
      () => openFeed(source, true, source.kind === "feed" && !library.settings.relay), {symbol:"arrow"})));
  else if (source.kind === "podcast") {
    page.append(listOf(visibleResults(feed.items).map((item) => episodeRow(item, feed.items)), "This feed has no episodes."));
    appendLoadMore(page, feed.items.length);
  } else {
    const cutoff = articleCutoff();
    const items = feed.items.filter((item) => articleIsRecent(item.date, cutoff));
    page.append(listOf(visibleResults(items).map((item) => articleRow(expandArticle(item))), "This feed has no articles within your article history."));
    appendLoadMore(page, items.length);
  }
  return page;
}

function render() {
  node("section-name").textContent = routes[route];
  main.dataset.section = route;
  const otrDetail = route === "otr" && detail;
  const chipDetail = route === "chipplayer" && detail?.source.kind === "chip-game" && detail;
  const label = otrDetail ? "Search within this item" :
    chipDetail ? "Search tracks in this game" :
    route === "otr" && otrSection === "downloads" ? "Search downloaded radio episodes" :
    route === "otr" && otrSection === "favorites" ? "Search Old Time Radio favorites" :
    route === "chipplayer" && chipSection === "downloads" ? "Search downloaded tracks" :
    route === "chipplayer" && chipSection === "favorites" ? "Search favorite games and tracks" :
    route === "signals" && signalSection === "timeline" ? "Search articles" : searchLabels[route];
  node("search-form").hidden = !label;
  if (label) {
    input.setAttribute("aria-label", label);
    input.placeholder = label;
  }
  node("clear-search").hidden = !((otrDetail || chipDetail) ? detail.filter : query);
  document.querySelectorAll("[data-nav]").forEach((tab) => {
    if (tab.dataset.nav === route) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  const focusedControl = document.activeElement?.closest(".filters, .view-switch, #results-more, #timeline-refresh, #history-clear, #chip-convert") && document.activeElement.id;
  const focusedDownload = document.activeElement?.dataset.downloadId;
  const focusedDownloadAction = document.activeElement?.dataset.downloadAction;
  const focusedFavorite = document.activeElement?.dataset.favoriteId;
  const focusedTab = document.activeElement?.dataset.sectionTab;
  const focusedArticle = document.activeElement?.dataset.articleId;
  const focusedArtwork = document.activeElement?.dataset.bannerArtwork;
  const focusedHistoryEntry = route === "history" && document.activeElement?.dataset.resultId;
  const previousResults = focusedControl === "results-more" ? new Set([...main.querySelectorAll("[data-result-id]")].map((item) => item.dataset.resultId)) : null;
  const body = route === "settings" ? settingsPage() :
    route === "history" ? historyPage() :
    route === "chipplayer" ? chipplayerPage() :
    route === "otr" ? otrPage() :
    detail || article ? detailPage() :
    route === "stations" || route === "favorites" ? radioPage() : signalsPage();
  const view = pageView();
  if (view) main.dataset.view = view;
  else delete main.dataset.view;
  const category = {stations:"stations", podcasts:"podcasts", signals:"feeds"}[route];
  const directoryPending = category && catalogueStatus[category] !== "ready" && !detail && !article;
  const notice = directoryPending ? element("p", "status-line subtle", catalogueStatus[category] === "loading" ?
    "Loading the directory…" : "The directory is unavailable. Try refreshing the source library in Settings.") : null;
  notice?.setAttribute("role", "status");
  main.replaceChildren(...(notice ? [notice] : []), body);
  latestPodcasts.show(main, library.settings.relay);
  if (previousResults) {
    const added = [...main.querySelectorAll("[data-result-id]")].find((item) => !previousResults.has(item.dataset.resultId));
    (added || node(focusedControl) || main).focus({preventScroll:!added});
  } else if (focusedControl === "chip-convert") {
    (node(focusedControl) || main.querySelector('[data-section-tab="downloads"]') || main).focus({preventScroll:true});
  } else if (focusedControl) node(focusedControl)?.focus({preventScroll:true});
  else if (focusedDownload) {
    const controls = [...main.querySelectorAll("[data-download-id]")].filter((item) => item.dataset.downloadId === focusedDownload);
    const control = controls.find((item) => item.dataset.downloadAction === focusedDownloadAction);
    (control || controls[0] || main).focus({preventScroll:true});
  }
  else if (focusedFavorite) {
    const control = [...main.querySelectorAll("[data-favorite-id]")].find((item) => item.dataset.favoriteId === focusedFavorite);
    (control || main.querySelector(".subnav [aria-pressed=true]") || main).focus({preventScroll:true});
  }
  else if (focusedTab) main.querySelector(`[data-section-tab="${focusedTab}"]`)?.focus({preventScroll:true});
  else if (focusedArtwork) main.querySelector(`[data-banner-artwork="${focusedArtwork}"]`)?.focus({preventScroll:true});
  else if (focusedHistoryEntry) {
    const control = [...main.querySelectorAll("[data-result-id]")].find((item) => item.dataset.resultId === focusedHistoryEntry);
    (control || main).focus({preventScroll:true});
  }
  else if (focusedArticle) {
    const control = [...main.querySelectorAll("[data-article-id]")].find((item) => item.dataset.articleId === focusedArticle);
    control?.focus({preventScroll:true});
  }
  main.setAttribute("aria-busy","false");
  updateNowPlaying(player.track, player.playing, player.pendingChip?.track);
}

function back() {
  if (history.state?.readerBack && history.state.readerScreen && (article || detail)) {
    saveReaderScreen();
    history.back();
    return;
  }
  if (route === "chipplayer" && detail?.source.kind === "chip-game") {
    if (history.state?.chipGame === detail.source.id) history.back();
    else {
      const url = new URL(location.href);
      url.searchParams.delete("game");
      history.replaceState(history.state, "", url);
      returnFromChipGame();
    }
    return;
  }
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
  else refreshFeedHistory();
  if (route === "otr") {
    input.value = query;
    main.focus({preventScroll:true});
  }
}

async function refreshArticle() {
  const current = article;
  const source = detail?.source || followedFeeds().find((feed) =>
    timelineFeeds.get(libraryKey(feed.url))?.items.some((item) => item.id === current.id));
  if (!source) return;
  detailController?.abort();
  const ticket = new AbortController();
  detailController = ticket;
  try {
    const days = library.settings.signalDays;
    const feed = await loadFeed(source, detail?.useRelay ?? (library.settings.relay || source.relay), ticket.signal, articleCutoff());
    if (ticket.signal.aborted || article !== current) return;
    if (knownFeed(source)) rememberTimelineFeed(libraryKey(source.url), feed, days);
    if (detail) Object.assign(detail, {feed, days});
    const updated = feed.items.find((item) => item.id === current.id);
    if (updated) {
      article = expandArticle(updated);
      render();
      if (history.state?.readerScreen) saveReaderScreen();
    } else toast("This article is no longer in the publisher feed.");
  } catch {
    if (!ticket.signal.aborted && article === current) toast("Couldn’t refresh this article.");
  }
}

function navigationKey(command) {
  if (command === "back") {
    if (dialog.open) dialog.close();
    else if (cover.open) cover.collapse();
    else if (detail || article) back();
    else history.back();
  } else if (command === "refresh") {
    if (!navigator.onLine) toast("Connect to the internet to refresh this view.");
    else if (article) void refreshArticle();
    else if (detail?.source.kind === "chip-game") void loadSelectedChipGame(detail);
    else if (detail && route === "otr") void openOtr(detail.source, false, detail.filter);
    else if (detail) void openFeed(detail.source, detail.useRelay, false, false, true);
    else if (onTimeline()) void refreshTimeline(true);
    else if (route === "signals" && signalSection === "discover" && externalFeeds.length) void findOnline();
    else if (query.trim() || genre || showAll) {
      if (route === "podcasts") latestPodcasts.refresh();
      updateSearch();
    } else location.reload();
  }
}

function saveReaderScreen() {
  const id = history.state?.readerScreen || crypto.randomUUID();
  readerScreens.delete(id);
  readerScreens.set(id, {route, query, genre, showAll, signalSection, podcastSection, otrSection, chipSection,
    detail, article, articleReturn, resultLimit, catalogueResults, externalFeeds, catalogueSearchFailed, networkMessage,
    scroll:window.scrollY, focus:document.activeElement?.dataset.resultId || document.activeElement?.dataset.articleId});
  if (readerScreens.size > 24) readerScreens.delete(readerScreens.keys().next().value);
  history.replaceState({...history.state, readerScreen:id}, "");
}

function pushReaderScreen(parameters) {
  saveReaderScreen();
  const url = new URL(location.href);
  url.hash = route;
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
  history.pushState({readerScreen:crypto.randomUUID(), readerBack:true}, "", url);
}

function restoreReaderScreen(screen) {
  searchController?.abort();
  searchController = null;
  onlineController?.abort();
  clearTimeout(searchTimer);
  detailController?.abort();
  timelineController?.abort();
  timelineController = null;
  ({route, query, genre, showAll, signalSection, podcastSection, otrSection, chipSection,
    detail, article, articleReturn, resultLimit, catalogueResults, externalFeeds, catalogueSearchFailed, networkMessage} = screen);
  input.value = detail?.filter ?? query;
  if (!detail && !article && networkMessage.startsWith("Searching") && !catalogueResults.page) updateSearch();
  else render();
  if (screen.focus) {
    const active = [...main.querySelectorAll("[data-result-id],[data-article-id]")].find((control) =>
      (control.dataset.resultId || control.dataset.articleId) === screen.focus);
    active?.focus({preventScroll:true});
  }
  window.scrollTo(0, screen.scroll);
  if (onTimeline()) void refreshTimeline();
  else refreshFeedHistory();
}

function openArticle(item) {
  pushReaderScreen({article:item.id});
  articleReturn = {id:item.id, scroll:window.scrollY};
  article = item;
  render();
  saveReaderScreen();
  window.scrollTo(0,0);
  main.querySelector("h1")?.focus({preventScroll:true});
}

async function openFeed(source, useRelay = library.settings.relay || (source.kind === "feed" && followedSource(source)?.relay), rememberRelay = false, push = true, force = false) {
  if (push && detail?.source.url !== source.url) pushReaderScreen({feed:source.url, name:source.title});
  detailController?.abort();
  article = null;
  const key = libraryKey(source.url);
  const cached = source.kind === "feed" && timelineFeeds.get(key);
  const days = library.settings.signalDays;
  const reusable = cached?.title && (!navigator.onLine || !cached.failed && cached.days >= days && Date.now() - cached.checked <= feedFreshness);
  if (reusable && !rememberRelay && !force) {
    detail = {source, feed:cached, days:cached.days, useRelay, limit:resultPageSize};
    render();
    if (history.state?.readerScreen) saveReaderScreen();
    window.scrollTo(0,0);
    return;
  }
  const ticket = new AbortController();
  detailController = ticket;
  detail = {source, loading:true, days, useRelay, rememberRelay};
  render();
  window.scrollTo(0,0);
  try {
    const feed = await loadFeed(source, useRelay, ticket.signal, source.kind === "feed" ? articleCutoff() : undefined);
    if (ticket.signal.aborted) return;
    if (source.kind === "podcast" && source.image) {
      feed.items = feed.items.map((episode) => episode.image ? episode : {...episode, image:source.image});
    }
    detail = {source, feed, days, useRelay, rememberRelay, limit:resultPageSize};
    if (source.kind === "feed" && knownFeed(source)) {
      rememberTimelineFeed(key, feed, days);
      if (rememberRelay) {
        await commitLibrary((current) => ({...current, follows:(current.follows || []).map((entry) =>
          entry.kind === "feed" && libraryKey(entry.url) === key ? {...entry, relay:true} : entry)}));
      }
    }
  } catch {
    if (ticket.signal.aborted) return;
    detail = {source, error:true, useRelay};
  }
  render();
  if (history.state?.readerScreen) saveReaderScreen();
}

async function openOtr(source, push = true, filter = "") {
  if (push && detail?.source.id !== source.id) pushReaderScreen({otr:source.id, name:source.title});
  detailController?.abort();
  const ticket = new AbortController();
  detailController = ticket;
  detail = {source, filter, limit:resultPageSize};
  input.value = filter;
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
  if (history.state?.readerScreen) saveReaderScreen();
}

function openChipGame(game, fromTrack, push = true) {
  const source = chipGame(game.cataloguePath);
  if (!source) return;
  const parent = detail?.source.kind === "chip-game" ? detail : null;
  if (push) {
    const url = new URL(location.href);
    url.hash = "chipplayer";
    url.searchParams.set("game", source.cataloguePath);
    history.pushState({...history.state, chipGame:source.id}, "", url);
  }
  detail = {source, parent, filter:"", limit:resultPageSize, scroll:window.scrollY, fromTrack};
  input.value = "";
  void loadSelectedChipGame(detail);
  window.scrollTo(0, 0);
  main.focus({preventScroll:true});
}

function returnFromChipGame(target = null) {
  detailController?.abort();
  let current = detail;
  while (current.parent && current.parent.source.id !== target?.id) current = current.parent;
  const {source, parent, scroll, fromTrack} = current;
  detail = parent;
  input.value = parent ? parent.filter : query;
  render();
  const controls = fromTrack ? "[data-chip-track-game]" : "[data-result-id]";
  const origin = [...main.querySelectorAll(controls)].find((control) =>
    fromTrack ? control.dataset.chipTrackGame === fromTrack : control.dataset.resultId === source.id);
  (origin || main).focus({preventScroll:true});
  window.scrollTo(0, scroll);
}

async function loadSelectedChipGame(selected) {
  detailController?.abort();
  const ticket = new AbortController();
  detailController = ticket;
  selected.tracks = null;
  render();
  try {
    const listing = await loadChipGame(selected.source, ticket.signal);
    if (ticket.signal.aborted) return;
    Object.assign(selected, listing);
  } catch {
    if (ticket.signal.aborted) return;
    Object.assign(selected, {tracks:[], folders:[], complete:false});
  }
  render();
}

async function toggleSaved(item) {
  const saved = await commitLibrary((current) => {
    const articles = Array.isArray(current.saved) ? current.saved : [];
    return {...current, saved:articles.some((entry) => entry.id === item.id) ? articles.filter((entry) => entry.id !== item.id) :
      [{...item, text:(item.text || "").slice(0,90000)}, ...articles].slice(0, 30)};
  });
  if (!saved) return;
  render();
  const present = library.saved.some((entry) => entry.id === item.id);
  if (item.bookmarkOnly) toast(present ? "Link saved" : "Saved link removed");
  else toast(present ? "Saved for offline reading" : "Saved copy removed");
}

async function download(item) {
  if (clearingDownloads || downloading.has(item.id) || removingDownloads.has(item.id)) return;
  if (!window.caches) { toast("Open Antenna over HTTPS or localhost to save downloads."); return; }
  const chip = item.kind === "chip";
  const label = chip ? "track" : "episode";
  if (chip && !navigator.onLine) { toast("Connect to the internet to download the track."); return; }
  void protectDownloads();
  const revision = downloadRevision();
  downloading.add(item.id);
  render();
  try {
    const saved = await runDownloadWork(async () => {
      library.downloads = currentDownloads(library.downloads);
      const previous = library.downloads.find(({id}) => id === item.id);
      if (revision !== downloadRevision() || (previous && !(chip && previous.limited) && await hasEpisode(item.id))) return false;
      toast(`Downloading ${label}…`);
      const {audio, limited, estimated} = chip ? await decodeChip(item, null, "mp3", (percent) => {
        toast(percent ? `Encoding MP3… ${percent}%` : "Encoding MP3…");
      }) :
        {audio:await fetchEpisode(item, (percent) => { if (percent != null) toast(`Downloading… ${percent}%`); })};
      if (limited) throw new Error("This decoder returned a preview");
      return runDownloadWork(async () => {
        if (revision !== downloadRevision()) return false;
        const original = previous && await offlineEpisode(item.id, {asBlob:true});
        const items = currentDownloads(library.downloads);
        const record = {...item, text:"", size:audio.size};
        if (item.kind === "episode" && !item.otr && item.text) record.chatExcerpt = chatExcerpt(item.text);
        if (chip) {
          record.format = "mp3";
          delete record.limited;
          if (estimated) record.estimated = true;
          else delete record.estimated;
        }
        const next = [record, ...items.filter(({id}) => id !== item.id)];
        stageDownload(items, record, audio.type);
        try {
          await saveEpisode(item, audio);
          storeDownloads(next);
        }
        catch (error) {
          try {
            if (original?.blob) await saveEpisode(previous, original.blob);
            else await eraseEpisode(item.id);
            storeDownloads(items);
          } catch (rollbackError) { console.warn("Download recovery will run at startup", rollbackError); }
          throw error;
        }
        library.downloads = next;
        if (window.antennaDesktop?.downloads && original?.inCache) await eraseCachedEpisode(item.id).catch(() => {});
        return record;
      });
    }, item.id);
    if (saved) {
      toast(`${chip ? "Track" : "Episode"} saved for offline listening`);
      void notifyDesktop("Download complete", item.title, `download-${item.id}`);
    }
  } catch (error) {
    toast(error.name === "QuotaExceededError" ? "There’s not enough browser storage. Remove a download and try again." :
      error.message?.includes("120 MB") ? error.message : `Couldn’t save this ${label} for offline listening.`);
  } finally {
    downloading.delete(item.id);
    render();
  }
}

async function reconcileDownloads() {
  await runDownloadWork(async () => {
    let items = currentDownloads(library.downloads);
    const pending = pendingDownload();
    if (pending?.item?.id) {
      const {item, type} = pending;
      const existing = await offlineEpisode(item.id, {asBlob:true});
      const sameType = !type || existing?.blob?.type === type || (window.antennaDesktop && item.kind !== "chip");
      if (existing?.blob?.size === item.size && sameType) {
        items = [item, ...items.filter(({id}) => id !== item.id)];
      }
      storeDownloads(items);
      library.downloads = items;
      if (["settings", "podcasts", "otr", "chipplayer"].includes(route)) render();
    }
    const present = await Promise.all(items.map(({id}) => hasEpisode(id).catch(() => true)));
    const verified = items.filter((_, index) => present[index]);
    if (verified.length === items.length) return;
    storeDownloads(verified);
    library.downloads = verified;
    if (["settings", "podcasts", "otr", "chipplayer"].includes(route)) render();
    toast("Missing offline files were cleared from Downloads. You can download them again.");
  });
}

async function convertChipDownloads() {
  if (chipConversion || clearingDownloads || openingDownloadFolder) return;
  const downloads = currentDownloads(library.downloads).filter(isChipWav);
  if (!downloads.length) return;
  let converted = 0;
  let failed = 0;
  try {
    for (const [index, {id, title}] of downloads.entries()) {
      if (downloading.has(id) || removingDownloads.has(id)) continue;
      chipConversion = {index:index + 1, total:downloads.length, title, percent:null};
      downloading.add(id);
      render();
      try {
        const changed = await runDownloadWork(async () => {
          const revision = downloadRevision();
          const item = currentDownloads(library.downloads).find((entry) => entry.id === id);
          if (!item || !isChipWav(item)) return false;
          const original = await offlineEpisode(id, {asBlob:true});
          if (!original?.blob) throw new Error("Saved track unavailable");
          const alreadyMp3 = original.blob.type === "audio/mpeg";
          const audio = alreadyMp3 ? original.blob : await convertChipWav(original.blob, updateChipConversionProgress);
          updateChipConversionProgress(100);
          return runDownloadWork(async () => {
            const items = currentDownloads(library.downloads);
            const current = items.find((entry) => entry.id === id);
            if (revision !== downloadRevision() || !current || !isChipWav(current)) return false;
            if (!alreadyMp3) await saveEpisode(current, audio);
            const next = items.map((entry) => entry === current ? {...current, format:"mp3", size:audio.size} : entry);
            try { storeDownloads(next); }
            catch (error) {
              if (!alreadyMp3) await saveEpisode(current, original.blob).catch(() => {});
              throw error;
            }
            library.downloads = next;
            if (window.antennaDesktop?.downloads && (!alreadyMp3 || !original.inCache)) {
              await eraseCachedEpisode(id).catch(() => {});
            }
            return true;
          });
        }, id);
        if (changed) converted++;
      } catch { failed++; }
      finally { downloading.delete(id); }
    }
    const summary = converted ? `${converted} ${converted === 1 ? "track" : "tracks"} converted to MP3.` : "";
    const failure = failed ? `${failed} ${failed === 1 ? "WAV couldn’t" : "WAVs couldn’t"} be converted.` : "";
    toast([summary, failure].filter(Boolean).join(" ") || "No WAV downloads to convert.");
  } finally {
    chipConversion = null;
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
  if (openingDownloadFolder || chipConversion) return;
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
  let saving = false;
  if (isRadio) box.append(labeledField("Station name", label));
  box.append(labeledField(isRadio ? "Stream URL" : "RSS feed URL", address));
  const submit = async () => {
    if (saving) return;
    const url = (isRadio ? httpsUrl : safeUrl)(address.value.trim());
    address.setCustomValidity(url ? "" : isRadio ? "Enter an HTTPS stream URL." : "Enter an RSS feed address.");
    if (!address.reportValidity()) return;
    if (isRadio) {
      const station = normalizeStation({name:label.value.trim() || new URL(url).hostname, url});
      saving = true;
      const saved = await commitLibrary((current) => {
        const favorites = current.favorites || [];
        const customStations = current.customStations || [];
        return {...current, favorites:favorites.some((item) => sameFavorite(item, station)) ? favorites : [station, ...favorites],
          customStations:customStations.some(({url}) => url === station.url) ? customStations : [station, ...customStations]};
      });
      saving = false;
      if (!saved) return;
      dialog.close();
      render();
      player.select(station);
    } else {
      dialog.close();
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
  const count = (key, value, name) => catalogueStatus[key] === "ready" ? `${value.toLocaleString()} ${name}` :
    `${name} ${catalogueStatus[key] === "loading" ? "loading…" : "unavailable"}`;
  return [count("stations", catalogueStationCount, "stations"), count("podcasts", featuredPodcasts.length, "podcasts"),
    count("feeds", directory.length, "RSS sources")].join(" · ");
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
  if (state.build) {
    if (player.playing || player.pendingChip || downloading.size) {
      openDialog("Reload Antenna?", element("p", "", "Reloading stops playback and any downloads in progress."), [
        button("Reload Antenna", () => location.reload(), {className:"button primary"}),
      ]);
    } else location.reload();
    return;
  }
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
    element("span", "", "Show what’s playing when tracks change, as well as completed downloads and app updates."));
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
      permission === "unsupported" ? "System notifications are unavailable in this browser." :
      permission === "default" && notificationsEnabled() ? "Allow notifications in this browser to use your saved preference." : "";
  }
  enabled.addEventListener("change", async () => {
    const requested = enabled.checked;
    enabled.disabled = true;
    try { await saveSetting("notifications", requested && await requestNotifications()); }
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
    const storage = element("p", "settings-description");
    storage.hidden = true;
    section.append(storage);
    void navigator.storage?.estimate?.().then(({usage:used, quota}) => {
      if (!Number.isFinite(used) || !Number.isFinite(quota)) return;
      const size = new Intl.NumberFormat(undefined, {style:"unit", unit:"megabyte", maximumFractionDigits:0});
      storage.textContent = `Browser storage: about ${size.format(used / 1e6)} used of ${size.format(quota / 1e6)} available to Antenna.`;
      storage.hidden = false;
    }).catch(console.error);
  }
  const remove = button("Delete all downloads", deleteAllDownloads, {symbol:"remove",className:"button small outlined"});
  remove.disabled = !count || clearingDownloads || Boolean(downloading.size || removingDownloads.size);
  actions.append(remove);
  section.append(actions);
  return section;
}

function backupSettings() {
  const section = settingsSection("Backup and restore");
  const status = element("p", "settings-feedback");
  status.setAttribute("role", "status");
  const save = button("Download backup", async () => {
    save.disabled = true;
    status.textContent = "";
    try {
      const snapshot = await readLibrary();
      const settings = librarySettings(snapshot.settings);
      const backup = createBackup({...snapshot, settings:{...settings, chatConversation:readChatConversation(settings),
        notifications:notificationsEnabled(settings)}});
      const file = new Blob([JSON.stringify(backup), "\n"], {type:"application/json"});
      if (file.size > backupSizeLimit) {
        status.textContent = "Your library is too large for a 5 MB backup.";
        return;
      }
      const link = element("a");
      link.href = URL.createObjectURL(file);
      link.download = "antenna-backup.json";
      link.hidden = true;
      document.body.append(link);
      link.click();
      const address = link.href;
      link.remove();
      setTimeout(() => URL.revokeObjectURL(address), 30000);
      status.textContent = "Backup ready.";
    } catch {
      status.textContent = "Couldn’t open the library to create a backup.";
    } finally { save.disabled = false; }
  }, {symbol:"download",className:"button small outlined"});

  const fileInput = element("input");
  fileInput.type = "file";
  fileInput.accept = ".json,application/json";
  fileInput.hidden = true;
  const restore = button("Restore from file", () => fileInput.click(), {className:"button small outlined"});
  restore.id = "restore-backup";
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    restore.disabled = true;
    status.textContent = "";
    try {
      const backup = await readBackup(file);
      if (route !== "settings") return;
      const copy = element("div");
      copy.append(element("p", "", "Restore the preferences from this file and merge its library with this device’s library?"));
      const counts = [
        [backup.follows, "subscription"], [backup.favorites, "favourite"], [backup.customStations, "custom station"],
        [backup.saved, "saved link"], [backup.history, "history entry", "history entries"],
      ];
      const summary = element("ul");
      for (const [entries, singular, plural = `${singular}s`] of counts) {
        if (entries.length) summary.append(element("li", "", `${entries.length.toLocaleString()} ${entries.length === 1 ? singular : plural}`));
      }
      if (summary.childElementCount) copy.append(summary);
      const confirm = button("Restore backup", async () => {
        confirm.disabled = true;
        if (!await commitLibrary((current) => restoreBackup(current, backup))) {
          confirm.disabled = false;
          return;
        }
        applyTheme();
        applyVolume();
        tabOrder.applyOrder();
        updateArticleHistory(library.settings.signalDays);
        dialog.close();
        render();
        if (onTimeline()) void refreshTimeline();
        node("restore-backup")?.focus({preventScroll:true});
        toast("Library and settings restored.");
      }, {className:"button primary"});
      openDialog("Restore Antenna backup?", copy, [confirm]);
    } catch (error) {
      status.textContent = error.message || "Couldn’t read this backup.";
    } finally { restore.disabled = false; }
  });
  const actions = element("div", "settings-notification-actions");
  actions.append(save, restore, status, fileInput);
  section.append(element("p", "", "Download a small JSON file with your settings, subscriptions, favourites, custom stations, saved links and playback history. Offline downloads, article copies and caches stay on this device."), actions);
  return section;
}

function chatSettings() {
  const section = settingsSection("ChatGPT");
  const form = element("form", "settings-choices chat-settings");
  const address = element("input");
  address.id = "chat-conversation-url";
  address.type = "url";
  address.value = readChatConversation();
  address.setAttribute("aria-describedby", "chat-settings-description");
  const description = element("p", "settings-description", "Save the address of an existing ChatGPT conversation. Ask ChatGPT opens that conversation and copies the prompt for you to paste and send.");
  description.id = "chat-settings-description";
  const saveAddress = element("button", "button small outlined", "Save conversation");
  saveAddress.type = "submit";
  address.addEventListener("input", () => address.setCustomValidity(""));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const conversation = chatConversationUrl(address.value);
    if (address.value.trim() && !conversation) {
      address.setCustomValidity("Enter an address from an existing chat on chatgpt.com.");
      address.reportValidity();
      return;
    }
    if (await saveSetting("chatConversation", conversation)) {
      address.value = conversation;
      if (player.track) updateNowPlaying(player.track, player.playing, player.pendingChip?.track);
      toast(conversation ? "ChatGPT conversation saved on this device." : "ChatGPT conversation removed. Save an address to use Ask ChatGPT.");
    }
  });
  form.append(labeledField("ChatGPT conversation URL", address), saveAddress);
  section.append(form, description);
  return section;
}

function showTabOrder() {
  const list = element("ol", "tab-order-list");

  function refresh(focusTab, direction) {
    const order = library.settings.navigation.order;
    let nextFocus;
    list.replaceChildren(...order.map((tab, index) => {
      const row = element("li");
      const controls = element("div", "tab-order-controls");
      const up = button("Up", () => move(tab, -1), {title:`Move ${routes[tab]} up`, className:"button small outlined"});
      const down = button("Down", () => move(tab, 1), {title:`Move ${routes[tab]} down`, className:"button small outlined"});
      up.disabled = index === 0;
      down.disabled = index === order.length - 1;
      controls.append(up, down);
      row.append(element("span", "", routes[tab]), controls);
      if (tab === focusTab) nextFocus = direction < 0 ? (up.disabled ? down : up) : (down.disabled ? up : down);
      return row;
    }));
    nextFocus?.focus();
  }

  async function move(tab, direction) {
    await tabOrder.step(tab, direction);
    refresh(tab, direction);
  }

  refresh();
  openDialog("Reorder tabs", list, [], () => list.querySelector("button:not(:disabled)")?.focus());
}

function navigationSettings() {
  const section = settingsSection("Navigation");
  const landing = element("select");
  for (const [key, label] of Object.entries(routes)) {
    const option = element("option", "", label);
    option.value = key;
    landing.append(option);
  }
  landing.value = library.settings.navigation.landing;
  landing.addEventListener("change", async () => {
    if (!await saveSetting("navigation", landing.value, "landing")) landing.value = library.settings.navigation.landing;
  });
  const choices = element("div", "settings-choices navigation-settings");
  choices.append(labeledField("Landing page", landing), button("Reorder tabs", showTabOrder,
    {symbol:"list", className:"button small outlined"}));
  section.append(choices, element("p", "settings-description", "The landing page opens when you launch Antenna. Drag the main tabs to change their order."));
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
    select.addEventListener("change", async () => {
      if (await saveSetting(key, select.value)) applyTheme();
      else select.value = library.settings[key];
    });
    choices.append(labeledField(label, select));
  }
  appearance.append(choices);

  const updates = settingsSection("Updates");
  updates.append(settingsUpdateRow("app", "Antenna app", "Check the app’s hosting address for a new PWA build.", () => checkSettingsUpdate("app")),
    settingsUpdateRow("catalogue", "Source library", "Refresh the bundled stations, podcasts and RSS directories.", () => checkSettingsUpdate("catalogue")));

  const feeds = settingsSection("RSS feeds");
  const days = element("input");
  days.type = "number";
  days.min = "1";
  days.step = "1";
  days.required = true;
  days.value = library.settings.signalDays;
  days.setAttribute("aria-describedby", "signal-history-description");
  days.addEventListener("change", async () => {
    const next = days.valueAsNumber;
    if (!Number.isSafeInteger(next) || next < 1) {
      days.value = library.settings.signalDays;
      toast("Enter a whole number of days greater than zero.");
      return;
    }
    if (next === library.settings.signalDays) return;
    if (await saveSetting("signalDays", next)) updateArticleHistory(next);
    else days.value = library.settings.signalDays;
  });
  const history = element("div", "settings-choices");
  history.append(labeledField("Article history (days)", days));
  const historyDescription = element("p", "settings-description", "Older dated articles are hidden in Signals. Undated articles remain available.");
  historyDescription.id = "signal-history-description";
  const relay = element("input");
  relay.type = "checkbox";
  relay.checked = library.settings.relay;
  relay.addEventListener("change", async () => {
    if (!await saveSetting("relay", relay.checked)) relay.checked = library.settings.relay;
  });
  const relayLabel = element("label", "settings-relay");
  const relayCopy = element("span");
  relayCopy.append(element("strong", "", "Use the RSS2JSON feed relay"),
    element("span", "", "The relay receives the feed URL when Antenna requests a publisher’s feed."));
  relayLabel.append(relay, relayCopy);
  feeds.append(history, historyDescription, relayLabel);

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
  page.append(heading, featuredBanner("", "Antenna", "Appearance, downloads and updates", asset("radio"), [], "settings-hero", "settings:banner"),
    navigationSettings(), appearance, backupSettings(), updates, downloadsSettings(), notificationsSettings(), chatSettings(), feeds, about);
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
    resultLimit = resultPageSize;
    networkMessage = results.length ? "" : "Feedrule found no English-language feeds for this search.";
  } catch {
    if (ticket.signal.aborted) return;
    networkMessage = "Couldn’t reach Feedrule. Local results are still available.";
  }
  render();
}

function searchCatalogue(pageNumber, nextLimit = resultLimit) {
  const term = query.trim();
  const radio = route === "stations";
  const otr = route === "otr";
  const chip = route === "chipplayer";
  const useSaved = pageNumber > 1 && Boolean(catalogueResults.saved);
  const search = radio ? (value, signal, page) => radioSearch(value, genre, signal, page) :
    chip ? (value, signal, page) => searchChips(value, signal, page, {includeGames:true, useSaved}) : featureSearches[route];
  const ticket = new AbortController();
  searchController = ticket;
  networkMessage = otr ? "Searching the Internet Archive…" : "Searching…";
  render();
  searchTimer = setTimeout(async () => {
    try {
      const results = await search(term, ticket.signal, pageNumber);
      if (ticket.signal.aborted) return;
      const items = distinct([...catalogueResults.items, ...results.items], featureId);
      const firstPageCount = pageNumber === 1 ? (nextLimit === resultPageSize ? items.length : 0) : catalogueResults.firstPageCount;
      catalogueResults = {...results, page:pageNumber, items, firstPageCount};
      catalogueSearchFailed = false;
      networkMessage = results.saved ? (items.length ? "Showing results from the saved catalogue." :
        "No matches in the saved catalogue. Try the live catalogue on chiptune.app.") : "";
      resultLimit = Math.max(resultLimit, nextLimit);
    } catch {
      if (ticket.signal.aborted) return;
      catalogueSearchFailed = true;
      if (chip) networkMessage = "Couldn’t search chiptune.app. Try again or open the catalogue directly.";
      else if (otr) networkMessage = navigator.onLine ? "Couldn’t search the Internet Archive." : "Connect to the internet to search the archive.";
      else networkMessage = radio ? "Using the saved station directory." : "Podcast search is unavailable. You can add a show by RSS URL.";
    }
    searchController = null;
    render();
  }, pageNumber === 1 ? 200 : 0);
}

function updateSearch() {
  searchController?.abort();
  searchController = null;
  onlineController?.abort();
  clearTimeout(searchTimer);
  externalFeeds = [];
  resultLimit = resultPageSize;
  catalogueResults = {items:[], hasMore:false, page:0};
  catalogueSearchFailed = false;
  networkMessage = "";
  const section = {podcasts:podcastSection, otr:otrSection, chipplayer:chipSection}[route];
  if (route === "stations" && (query.trim() || genre || showAll) || section === "discover" && query.trim()) {
    searchCatalogue(1);
  } else render();
}

function setQuery(value) {
  if (detail && (route === "otr" || route === "chipplayer" && detail.source.kind === "chip-game")) {
    detail.filter = value.trim();
    detail.limit = resultPageSize;
    render();
    return;
  }
  if (query === value) return;
  if (detail || article) {
    detailController?.abort();
    detail = article = null;
  }
  query = value;
  updateSearch();
  if (onTimeline()) void refreshTimeline();
}

function navigate() {
  const part = location.hash.slice(1);
  if (part === "content" && main.dataset.section) return;
  cover.collapse(false);
  if (dialog.open && dialog.querySelector(".artwork-picker")) dialog.close();
  timelineController?.abort();
  timelineController = null;
  const params = new URLSearchParams(location.search);
  const sharedStation = httpsUrl(params.get("station"));
  const landing = sharedStation ? "stations" : library.settings.navigation.landing;
  route = Object.hasOwn(routes, part) ? part : !part || part === "content" ? landing : "stations";
  detailController?.abort();
  detail = article = articleReturn = null;
  if (route === "signals") signalSection = "timeline";
  query = input.value = "";
  genre = null;
  showAll = false;
  updateSearch();
  if (sharedStation && route === "stations") {
    const preset = stations.find(({url}) => url === sharedStation) || normalizeStation({url:sharedStation,
      name:params.get("name") || new URL(sharedStation).hostname});
    if (preset) {
      showAll = true;
      catalogueResults.items = [preset];
      query = input.value = preset.title;
      render();
    }
  }
  const savedArticle = route === "signals" && library.saved.find(({id}) => id === params.get("article"));
  if (savedArticle) {
    article = savedArticle;
    render();
    main.querySelector("h1")?.focus({preventScroll:true});
    return;
  }
  const feed = safeUrl(params.get("feed"));
  if (feed && (route === "podcasts" || route === "signals")) return openFeed({url:feed,title:params.get("name") || new URL(feed).hostname,
    kind:route === "podcasts" ? "podcast" : "feed"}, undefined, false, false);
  const archive = params.get("otr");
  if (route === "otr" && /^[a-zA-Z0-9_.-]+$/.test(archive || "")) return openOtr({id:archive, kind:"otr",
    title:params.get("name") || archive, url:`${otrArchive.replace(/\/oldtimeradio$/, "")}/${archive}`}, false);
  const game = route === "chipplayer" && chipGame(params.get("game"));
  if (game) return openChipGame(game, undefined, false);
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
  } else if (online) refreshFeedHistory();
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
window.antennaDesktop?.onNavigationKey?.(navigationKey);
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const keys = [event.key, event.code];
  const command = keys.includes("BrowserBack") ? "back" : keys.includes("BrowserRefresh") ? "refresh" : "";
  if (!command) return;
  event.preventDefault();
  if (!event.repeat) navigationKey(command);
});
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
window.addEventListener("hashchange", (event) => {
  if (event.newURL === traversedURL) { traversedURL = undefined; return; }
  navigate();
});
for (const link of document.querySelectorAll("a[data-nav], a.brand")) {
  const url = new URL(location.pathname, location.origin);
  url.hash = link.hash;
  link.href = url.href;
}
window.navigation?.addEventListener("navigate", (event) => {
  if (event.info?.antennaTab && event.canIntercept) {
    event.intercept({handler:navigate, focusReset:"manual", scroll:"manual"});
  }
});
document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-nav], a.brand");
  if (!link || event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  if (location.href === link.href) return;
  if (article || (detail ? detail.source.kind !== "chip-game" : query.trim())) saveReaderScreen();
  if (window.navigation?.navigate && window.NavigateEvent?.prototype.intercept) {
    const pending = window.navigation.navigate(link.href, {info:{antennaTab:true}});
    void pending.committed.catch(() => {});
    void pending.finished.catch((error) => { if (error.name !== "AbortError") console.error(error); });
  } else {
    history.pushState(null, "", link.href);
    navigate();
  }
});
window.addEventListener("popstate", () => {
  const screen = readerScreens.get(history.state?.readerScreen);
  if (screen) {
    traversedURL = location.href;
    restoreReaderScreen(screen);
    setTimeout(() => { traversedURL = undefined; }, 0);
    return;
  }
  if (route !== "chipplayer" || location.hash !== "#chipplayer") {
    traversedURL = location.href;
    navigate();
    setTimeout(() => { traversedURL = undefined; }, 0);
    return;
  }
  const game = chipGame(new URLSearchParams(location.search).get("game"));
  if (game?.id === detail?.source.id) return;
  if (detail && (!game || detail.parent?.source.id === game.id)) returnFromChipGame(game);
  else if (game) openChipGame(game, undefined, false);
});
window.addEventListener("storage", (event) => {
  if (event.key === downloadListKey) {
    library.downloads = currentDownloads();
    if (["settings", "podcasts", "otr", "chipplayer"].includes(route)) render();
  }
});
watchLibrary((snapshot) => {
  const before = library.settings;
  const changed = ["favorites", "follows", "saved", "customStations"].some((field) =>
    JSON.stringify(snapshot[field] || []) !== JSON.stringify(library[field]));
  const historyChanged = JSON.stringify(playbackHistory(snapshot)) !== JSON.stringify(library.history);
  applyLibrary(snapshot);
  const settingsChanged = JSON.stringify(before) !== JSON.stringify(library.settings);
  tabOrder.applyOrder();
  if (before.theme !== library.settings.theme || before.accent !== library.settings.accent) applyTheme();
  if (before.volume !== library.settings.volume) applyVolume();
  if (before.signalDays !== library.settings.signalDays) updateArticleHistory(library.settings.signalDays);
  if (changed || settingsChanged || historyChanged && ["history", "stations"].includes(route)) render();
  if (onTimeline() && (changed || settingsChanged)) void refreshTimeline();
});
window.addEventListener("online",connectivity);
window.addEventListener("offline",connectivity);
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  if (!window.antennaDesktop) deferredInstall = event;
});
window.addEventListener("appinstalled", () => { node("install").hidden = true; toast("Antenna installed"); });
node("install").hidden = Boolean(window.antennaDesktop || standaloneMode.matches || navigator.standalone);

async function loadDirectories() {
  try {
    const saved = await storedCatalogue();
    if (saved) {
      applyCatalogue(validateCatalogue(saved));
      installedHash = await catalogueHash(saved).catch(() => null);
      if (route === "settings") syncSettingsUpdate("catalogue");
      else render();
      return;
    }
  } catch (error) { console.warn("Couldn’t read the last catalogue", error); }
  const snapshot = await readCatalogue(false, (kind, rows) => {
    catalogueStatus[kind] = rows?.length ? "ready" : "unavailable";
    if (rows?.length) {
      if (kind === "stations") {
        const incoming = rows.map(normalizeStation).filter(Boolean);
        catalogueStations = incoming;
        syncStations();
        const current = catalogueResults.items[0];
        if (current?.id === current?.url && query === current?.title) {
          const known = incoming.find(({url}) => url === current.url);
          if (known) catalogueResults.items[0] = known;
        }
      } else if (kind === "podcasts") featuredPodcasts = rows.map((row) => sourceOf(row, "podcast")).filter((row) => row.url);
      else directory = rows.map((row) => sourceOf(row, "feed")).filter((row) => row.url);
    }
    if (route === "settings") syncSettingsUpdate("catalogue");
    else if (route === kind || route === "favorites" && kind === "stations" || route === "signals" && kind === "feeds") render();
  });
  installedHash = await catalogueHash(snapshot).catch(() => null);
  try {
    validateCatalogue(snapshot);
    if (!await storedCatalogue()) await storeCatalogue(snapshot);
  } catch {}
}

async function boot() {
  try { applyLibrary(await readLibrary()); }
  catch { toast("Couldn’t open browser library storage. Existing local preferences may still be available."); }
  syncStations();
  applyVolume();
  applyTheme();
  tabOrder.applyOrder();
  connectivity();
  navigate();
  void reconcileDownloads().catch(console.error);
  void loadDirectories().catch(console.error);
  void recentFeeds().then((feeds) => {
    for (const feed of feeds) {
      if (!timelineFeeds.get(feed.key)?.refreshed && followedFeeds().some((source) => libraryKey(source.url) === feed.key)) {
        timelineFeeds.set(feed.key, {...feed, ...timelineFeeds.get(feed.key), items:feed.items});
      }
    }
    if (onTimeline()) {
      render();
      void refreshTimeline();
    } else if (!navigator.onLine && !article && detail?.source.kind === "feed" && timelineFeeds.has(libraryKey(detail.source.url))) {
      void openFeed(detail.source, detail.useRelay, false, false);
    }
  }).catch(console.error);
}

void boot().catch((error) => {
  console.error(error);
  main.replaceChildren(blank("Antenna couldn’t finish starting.", button("Reload Antenna", () => location.reload())));
  main.setAttribute("aria-busy", "false");
});
