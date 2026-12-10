import {button, element, icon, image} from "./ui.js";
import {safeUrl, httpsUrl, libraryKey, normalizeStation, matches, radioSearch, podcastSearch, loadFeed, onlineFeeds} from "./sources.js";
import {Player, downloadEpisode, eraseEpisode} from "./player.js";

const node = (id) => document.getElementById(id);
const main = node("content");
const input = node("query");
const dialog = node("dialog");
const routes = {stations:"Stations", favorites:"Favorites", podcasts:"Podcasts", signals:"Signals"};
const searchLabels = {stations:"Search stations", favorites:"Search favorites", podcasts:"Search podcasts", signals:"Search RSS feeds"};
const genres = [["","All genres"],["jazz","Jazz"],["chillout","Chill"],["rock","Rock"],["electronic","Electronic"],["classical","Classical"],["talk","Talk"]];
const asset = (file) => `./assets/${file}.webp`;
const storageKey = "antenna-library-v1";

function restore() {
  try { return JSON.parse(localStorage.getItem(storageKey) || "{}") || {}; } catch { return {}; }
}

const stored = restore();
const library = {
  favorites:Array.isArray(stored.favorites) ? stored.favorites : [],
  recent:Array.isArray(stored.recent) ? stored.recent : [],
  follows:Array.isArray(stored.follows) ? stored.follows : [],
  saved:Array.isArray(stored.saved) ? stored.saved : [],
  downloads:Array.isArray(stored.downloads) ? stored.downloads : [],
  settings:{theme:"dark", accent:"amber", volume:0.8, relay:false, ...stored.settings},
};

let route = "stations";
let query = "";
let genre = "";
let showAll = false;
let podcastSection = "discover";
let signalSection = "discover";
let stations = [];
let directory = [];
let featuredPodcasts = [];
let remoteStations = null;
let remotePodcasts = [];
let externalFeeds = [];
let detail = null;
let article = null;
let networkMessage = "";
let searchController;
let searchTimer;
let onlineController;
let detailController;
let deferredInstall;
let toastTimer;
const downloading = new Set();

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(library));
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

function applyTheme() {
  document.documentElement.dataset.theme = library.settings.theme;
  document.documentElement.dataset.accent = library.settings.accent;
  document.querySelector('meta[name="theme-color"]').content = library.settings.theme === "light" ? "#f0e6d3" : "#231f1b";
}

function updateNowPlaying(track, playing) {
  main.querySelectorAll("[data-track]").forEach((row) => {
    row.dataset.playing = String(row.dataset.track === track?.id && playing);
  });
  if (track?.kind === "radio") {
    const liked = isFavorite(track);
    node("player-favorite").setAttribute("aria-pressed", String(liked));
    node("player-favorite").setAttribute("aria-label", liked ? "Remove from favorites" : "Add to favorites");
  }
}

const player = new Player({
  volume:Math.max(0,Math.min(1,Number(library.settings.volume) || 0)),
  changed:updateNowPlaying, notify:toast, downloaded:(id) => library.downloads.some((item) => item.id === id),
  share:(track) => shareItem(track), favorite:(track) => toggleFavorite(track),
  remember:({track, volume}) => {
    if (track?.kind === "radio") {
      library.recent = [track, ...library.recent.filter((entry) => entry.id !== track.id)].slice(0, 16);
    }
    if (volume != null) library.settings.volume = volume;
    save();
  },
});

function isFavorite(track) {
  return library.favorites.some((item) => item.id === track.id || item.url === track.url);
}

function toggleFavorite(track) {
  const already = isFavorite(track);
  library.favorites = already ? library.favorites.filter((item) => item.id !== track.id && item.url !== track.url) : [track, ...library.favorites];
  save();
  render();
  toast(already ? "Removed from favorites" : "Added to favorites");
}

function sourceOf(row, kind) {
  return {...row, title:String(row.title || row.url), url:safeUrl(row.url), site:safeUrl(row.site), kind};
}

function knownFeed(source) {
  return library.follows.some((feed) => libraryKey(feed.url) === libraryKey(source.url) && feed.kind === source.kind);
}

function toggleFollow(source) {
  const followed = knownFeed(source);
  library.follows = followed ? library.follows.filter((feed) =>
    libraryKey(feed.url) !== libraryKey(source.url) || feed.kind !== source.kind) : [source, ...library.follows];
  save();
  render();
  toast(followed ? "Unfollowed" : source.kind === "podcast" ? "Subscribed" : "Feed followed");
}

function shareItem(item) {
  const url = new URL(location.pathname, location.origin);
  if (item.kind === "radio") {
    url.hash = "stations";
    url.searchParams.set("station", item.url);
    url.searchParams.set("name", item.title);
  } else if (item.kind === "feed" || item.kind === "podcast") {
    url.hash = item.kind === "feed" ? "signals" : "podcasts";
    url.searchParams.set("feed", item.url);
    url.searchParams.set("name", item.title);
  }
  const address = item.kind === "episode" || item.kind === "article" ? item.link || item.url : url.href;
  if (!safeUrl(address)) return;
  if (navigator.share && (!navigator.canShare || navigator.canShare({url:address}))) {
    navigator.share({title:item.title, url:address}).catch((failure) => {
      if (failure.name !== "AbortError") copyLink(address);
    });
  } else {
    copyLink(address);
  }
}

async function copyLink(address) {
  try {
    await navigator.clipboard.writeText(address);
    toast("Link copied");
  } catch {
    openDialog("Share link", element("input"), [], (body) => {
      const text = body.querySelector("input");
      text.value = address;
      text.readOnly = true;
      text.setAttribute("aria-label", "Share link");
      setTimeout(() => { text.focus(); text.select(); }, 0);
    });
  }
}

function action(symbol, label, run, extra = {}) {
  return button("", run, {symbol, title:label, className:"icon-button", ...extra});
}

function header(title, right, subtitle) {
  const region = element("header", "page-head");
  const copy = element("div");
  copy.append(element("h1", "", title));
  if (subtitle) copy.append(element("p", "page-intro", subtitle));
  region.append(copy);
  if (right) region.append(right);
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
    line.append(button(label, () => { update(value); render(); }, {className:"", pressed:selected === value}));
  }
  return line;
}

function stationCard(station, queue, useArtwork = false) {
  const card = element("article", "card");
  card.dataset.track = station.id;
  const area = element("button", "card-play");
  area.type = "button";
  area.setAttribute("aria-label", `Play ${station.title}`);
  area.addEventListener("click", () => player.select(station, queue));
  const artwork = element("div", "card-art");
  const displayed = useArtwork ? "" : station.image;
  const picture = image(displayed, station.art || asset("radio"), displayed ? "external-art" : "");
  picture.loading = "lazy";
  artwork.append(picture);
  const glyph = element("span", "art-play");
  glyph.append(icon("play"));
  artwork.append(glyph);
  const copy = element("span", "card-copy");
  copy.append(element("strong", "", station.title), element("small", "", station.detail));
  area.append(artwork, copy);
  card.append(area, action("star", `${isFavorite(station) ? "Remove" : "Save"} ${station.title} ${isFavorite(station) ? "from" : "to"} favorites`,
    () => toggleFavorite(station), {className:"icon-button card-favorite", pressed:isFavorite(station)}));
  return card;
}

function stationGrid(list, ownArtwork) {
  const grid = element("div", "station-grid");
  for (const station of list) grid.append(stationCard(station, list, ownArtwork));
  return grid;
}

function resultRow(record, description, onOpen, actions, fallback) {
  const row = element("li", "result-row");
  const mainAction = element("button", "result-main");
  mainAction.type = "button";
  mainAction.addEventListener("click", onOpen);
  if (fallback) mainAction.append(image(record.image, fallback));
  const copy = element("span");
  copy.append(element("span","result-title",record.title));
  if (description) copy.append(element("span","result-detail",description));
  mainAction.append(copy);
  row.append(mainAction);
  if (actions?.length) {
    const controls = element("span", "result-actions");
    controls.append(...actions);
    row.append(controls);
  }
  return row;
}

function listOf(rows, emptyMessage) {
  if (!rows.length) return blank(emptyMessage);
  const list = element("ul", "result-list");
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

function radioPage() {
  const page = document.createDocumentFragment();
  const add = button("Add station", () => addSource("radio"), {symbol:"plus"});
  page.append(header(route === "favorites" ? "Favorites" : "Discover radio", add));
  if (route === "favorites") {
    const found = library.favorites.filter((item) => matches(item, query));
    if (!found.length) page.append(blank(query ? "No favorites match that search." : "Save stations with the star to find them here.", query ? null :
      button("Browse stations", () => { location.hash = "stations"; }, {symbol:"arrow"})));
    else page.append(stationGrid(found, false));
    return page;
  }

  const selected = Boolean(query || genre || showAll);
  if (!selected) {
    const featured = stations.find((item) => /groove salad.*mp3/i.test(item.title)) || stations[0];
    if (featured) {
      const hero = element("section", "hero");
      const art = image(asset("ambient"), asset("ambient"));
      const copy = element("div", "hero-copy");
      const title = /groove salad/i.test(featured.title) ? "Groove Salad" : featured.title;
      const subtitle = /groove salad/i.test(featured.title) ? "SomaFM · Downtempo and ambient grooves" : featured.detail;
      const controls = element("div", "hero-actions");
      controls.append(button("Play station", () => player.select(featured, stations), {symbol:"play", className:"button primary"}),
        action("star", isFavorite(featured) ? "Remove featured station from favorites" : "Save featured station", () => toggleFavorite(featured), {pressed:isFavorite(featured)}));
      copy.append(element("p","hero-label","Featured station"), element("h2","",title), element("p","hero-sub",subtitle), controls);
      hero.append(art, copy);
      page.append(hero);
    }
  }

  const filters = element("div","filters");
  for (const [key,label] of genres) {
    filters.append(button(label, () => {
      genre = key;
      showAll = false;
      updateSearch();
    }, {className:"filter", pressed:genre === key}));
  }
  page.append(filters);
  if (selected) {
    const local = stations.filter((item) => matches(item, query) && (!genre || item.tags.toLowerCase().includes(genre)));
    const found = distinct([...(remoteStations || []), ...local], (item) => item.title.toLowerCase()).slice(0, 90);
    page.append(heading(query ? "Search results" : genre ? genres.find(([key]) => key === genre)?.[1] || "Stations" : "All stations",
      element("span","subtle", `${found.length} shown`)), statusLine());
    page.append(found.length ? stationGrid(found, false) : blank("No stations found. Try another name or genre."));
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
    action("share", `Share ${source.title}`, () => shareItem(source)),
  ], asset(source.kind === "podcast" ? "general_headphones" : "general_signal"));
}

function episodeRow(item, queue) {
  const downloaded = library.downloads.some((episode) => episode.id === item.id);
  const tools = [];
  if (item.url) {
    tools.push(action(downloaded ? "remove" : "download", downloaded ? `Remove download of ${item.title}` : `Download ${item.title}`,
      () => downloaded ? removeDownload(item) : download(item)));
  }
  tools.push(action("share", `Share ${item.title}`, () => shareItem(item)));
  return resultRow(item, [displayDate(item.date), downloaded ? "Downloaded" : ""].filter(Boolean).join(" · "),
    () => item.url ? player.select(item, queue) : openArticle({...item,kind:"article"}), tools, item.image || asset("general_headphones"));
}

function displayDate(dateValue) {
  if (!dateValue) return "";
  const date = new Date(dateValue);
  return Number.isNaN(date.valueOf()) ? "" : new Intl.DateTimeFormat(undefined,{dateStyle:"medium"}).format(date);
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
    : [["discover","Discover feeds"],["following","Following"],["saved","Saved articles"]],
    section, (value) => {
      if (isPodcast) {
        podcastSection = value;
        updateSearch();
      } else {
        signalSection = value;
      }
    }));
  if (section === "downloads") {
    const entries = library.downloads.filter((item) => matches(item, query));
    page.append(listOf(entries.map((item) => episodeRow(item, entries)), "Downloaded episodes will appear here."));
    return page;
  }
  if (section === "saved") {
    page.append(listOf(library.saved.filter((item) => matches(item, query)).map(articleRow), "Saved articles will appear here."));
    return page;
  }
  if (section === "following") {
    page.append(listOf(library.follows.filter((item) => item.kind === kind && matches(item, query)).map(feedRow), "Feeds you follow will appear here."));
    return page;
  }
  if (isPodcast) {
    const local = featuredPodcasts.filter((item) => matches(item, query));
    const results = distinct([...remotePodcasts, ...local], (item) => libraryKey(item.url));
    page.append(heading(query ? "Podcast results" : "Featured podcasts"), statusLine(),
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
  page.append(heading(query ? "Feed results" : "Discover publishers", online), statusLine());
  if (additional.length) {
    page.append(heading("Feedrule results"), listOf(additional.map(feedRow)));
    if (local.length) page.append(heading("Antenna directory"));
  }
  if (local.length || !additional.length) page.append(listOf(local.map(feedRow), "No feeds matched. Search online or add a feed URL."));
  return page;
}

function articleRow(item) {
  const saved = library.saved.some((entry) => entry.id === item.id);
  return resultRow(item, [item.publisher, displayDate(item.date)].filter(Boolean).join(" · "), () => openArticle(item), [
    action("bookmark", saved ? "Remove saved article" : "Save article", () => toggleSaved(item), {pressed:saved}),
    action("share", "Share article", () => shareItem(item)),
  ], item.image || null);
}

function detailPage() {
  const page = document.createDocumentFragment();
  page.append(button(route === "podcasts" ? "Back to podcasts" : "Back to feeds", back, {symbol:"back",className:"button small"}));
  if (article) {
    const reader = element("article","article");
    reader.append(element("h1","",article.title), element("p","article-meta",[article.publisher, displayDate(article.date)].filter(Boolean).join(" · ")));
    const actions = element("div","article-actions");
    const saved = library.saved.some((item) => item.id === article.id);
    actions.append(button(saved ? "Remove saved copy" : "Save offline", () => toggleSaved(article), {symbol:"bookmark"}),
      button("Share", () => shareItem(article), {symbol:"share"}));
    if (article.link) {
      const link = element("a","button outlined");
      link.href = article.link;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(icon("link"), element("span","","Open publisher"));
      actions.append(link);
    }
    reader.append(actions, element("p","article-text",article.text || "This feed provides a link to the original article."));
    page.append(reader);
    return page;
  }
  const {source, feed, loading, error} = detail;
  const followed = knownFeed(source);
  const followLabel = source.kind === "podcast" ? (followed ? "Unsubscribe" : "Subscribe") : (followed ? "Unfollow" : "Follow");
  page.append(header(feed?.title || source.title, button(followLabel, () => toggleFollow(source), {symbol:followed ? "star" : "plus"}),
    source.detail || source.topic || new URL(source.url).hostname));
  if (loading) page.append(blank("Loading the publisher feed…"));
  else if (error) page.append(blank(library.settings.relay ? "The feed couldn’t load. Try again or check its address." :
    "This publisher’s feed is unavailable directly in the browser. You can try the public feed relay.",
    button(library.settings.relay ? "Try again" : "Try with feed relay", () => openFeed(source, true), {symbol:"arrow"})));
  else if (source.kind === "podcast") {
    page.append(listOf(feed.items.map((item) => episodeRow(item, feed.items)), "This feed has no episodes."));
  } else {
    page.append(listOf(feed.items.map((item) => articleRow({...item,kind:"article"})), "This feed has no articles."));
  }
  return page;
}

function render() {
  node("section-name").textContent = routes[route];
  input.setAttribute("aria-label", searchLabels[route]);
  input.placeholder = searchLabels[route];
  node("clear-search").hidden = !query;
  document.querySelectorAll("[data-nav]").forEach((tab) => {
    if (tab.dataset.nav === route) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  const body = detail || article ? detailPage() : route === "stations" || route === "favorites" ? radioPage() : signalsPage();
  main.replaceChildren(body);
  main.setAttribute("aria-busy","false");
  updateNowPlaying(player.track, !player.audio.paused);
}

function back() {
  if (article) article = null;
  else {
    detailController?.abort();
    detail = null;
  }
  render();
}

function openArticle(item) {
  article = item;
  render();
  main.querySelector("h1")?.scrollIntoView({block:"nearest"});
}

async function openFeed(source, relay = library.settings.relay) {
  detailController?.abort();
  const ticket = new AbortController();
  detailController = ticket;
  article = null;
  detail = {source, loading:true};
  render();
  window.scrollTo(0,0);
  try {
    const feed = await loadFeed(source, relay, ticket.signal);
    if (ticket.signal.aborted) return;
    detail = {source, feed};
  } catch {
    if (ticket.signal.aborted) return;
    detail = {source, error:true};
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
  if (downloading.has(item.id)) return;
  if (!window.caches) { toast("Open Antenna over HTTPS or localhost to save episodes."); return; }
  downloading.add(item.id);
  toast("Downloading episode…");
  try {
    await downloadEpisode(item, (percent) => { if (percent != null) toast(`Downloading… ${percent}%`); });
    library.downloads = [{...item,text:""}, ...library.downloads.filter((shown) => shown.id !== item.id)];
    save();
    render();
    toast("Episode saved for offline listening");
  } catch (error) {
    toast(error.message?.includes("120 MB") ? error.message : "This episode couldn’t download in the browser. Streaming may still work.");
  } finally {
    downloading.delete(item.id);
  }
}

async function removeDownload(item) {
  try {
    await eraseEpisode(item.id);
    library.downloads = library.downloads.filter((entry) => entry.id !== item.id);
    save();
    render();
    toast("Download removed");
  } catch { toast("Couldn’t remove this download."); }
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
      if (!stations.some((item) => item.url === station.url)) stations.unshift(station);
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

function openSettings() {
  const box = element("div","dialog-content");
  box.style.padding = "0";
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
    box.append(labeledField(label, select));
  }
  const relay = element("input");
  relay.type = "checkbox";
  relay.checked = library.settings.relay;
  relay.addEventListener("change", () => { library.settings.relay = relay.checked; save(); });
  const relayLabel = element("label","check");
  relayLabel.append(relay, element("span","","Use the RSS2JSON relay when a publisher blocks direct requests. The relay receives the feed URL."));
  box.append(relayLabel);
  const source = element("a","subtle","Source and license");
  source.href = "https://github.com/kingbonj/antenna-web";
  box.append(source);
  openDialog("Settings", box);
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

function updateSearch() {
  searchController?.abort();
  onlineController?.abort();
  clearTimeout(searchTimer);
  externalFeeds = [];
  remoteStations = null;
  remotePodcasts = [];
  networkMessage = "";
  if (route === "stations" && (query || genre || showAll) || route === "podcasts" && query && podcastSection === "discover") {
    const ticket = new AbortController();
    searchController = ticket;
    networkMessage = "Searching…";
    searchTimer = setTimeout(async () => {
      try {
        if (route === "stations") remoteStations = await radioSearch(query.trim(), genre, ticket.signal);
        else remotePodcasts = await podcastSearch(query.trim(), ticket.signal);
        if (ticket.signal.aborted) return;
        networkMessage = "";
      } catch {
        if (ticket.signal.aborted) return;
        networkMessage = route === "stations" ? "Using the saved station directory." : "Podcast search is unavailable. You can add a show by RSS URL.";
      }
      render();
    },200);
  }
  render();
}

function setQuery(value) {
  if (query === value) return;
  if (detail || article) {
    detailController?.abort();
    detail = article = null;
  }
  query = value;
  updateSearch();
}

function navigate() {
  const part = location.hash.slice(1);
  if (part === "content") return;
  route = Object.hasOwn(routes,part) ? part : "stations";
  detailController?.abort();
  detail = article = null;
  query = input.value = "";
  genre = "";
  showAll = false;
  updateSearch();
  window.scrollTo(0,0);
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
}

document.querySelectorAll("[data-icon]").forEach((control) => control.prepend(icon(control.dataset.icon)));
node("settings").addEventListener("click",openSettings);
node("mobile-settings").addEventListener("click",openSettings);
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
window.addEventListener("online",connectivity);
window.addEventListener("offline",connectivity);
window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); deferredInstall = event; });
window.addEventListener("appinstalled", () => { node("install").hidden = true; toast("Antenna installed"); });
if (matchMedia("(display-mode: standalone)").matches || navigator.standalone) node("install").hidden = true;
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});

async function boot() {
  applyTheme();
  connectivity();
  const read = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Bundled data unavailable");
    return response.json();
  };
  const files = await Promise.allSettled([read("./data/stations.json"),read("./data/feeds.json"),read("./data/podcasts.json")]);
  stations = (files[0].value || []).map(normalizeStation).filter(Boolean);
  directory = (files[1].value || []).map((entry) => sourceOf(entry,"feed")).filter((entry) => entry.url);
  featuredPodcasts = (files[2].value || []).map((entry) => sourceOf(entry,"podcast")).filter((entry) => entry.url);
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
