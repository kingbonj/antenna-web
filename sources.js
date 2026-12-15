import {officialRainwaveStream} from "./radio-metadata.js?v=2";

const radioServers = ["https://de1.api.radio-browser.info", "https://de2.api.radio-browser.info"];
const syndicationTags = new Set(["content", "encoded", "description", "summary"]);
const topicOutput = "https://raw.githubusercontent.com/feedrule/indexer/output/";
const searchOutput = "https://feedrule.github.io/indexer/search/";
const artwork = {
  ambient: /ambient|chill|downtempo|sleep/i, jazz: /jazz|swing|bossa/i,
  electronic: /electro|dance|house|trance|chiptune|synth/i, classical: /classical|opera|orchestra/i,
  rock: /rock|grunge|metal|punk/i, country: /country|folk|americana/i,
  talk: /talk|news|sport|bbc/i, soul: /soul|blues|r&b|gospel/i,
  hiphop: /hip.?hop|rap/i, pop: /pop|disco|hits/i,
};
const indexCache = new Map();
const expandedArticles = new WeakMap();
export const resultPageSize = 25;

export const stationGenres = [
  ["Ambient", "ambient"], ["Blues", "blues"], ["Chill", "chillout", "downtempo"],
  ["Chiptune", "chiptune"], ["Classical", "classical"], ["Country", "country"],
  ["Dance", "dance"], ["Disco", "disco"], ["Electronic", "electronic"], ["Folk", "folk"],
  ["Hip-hop", "hip hop", "hip-hop", "hiphop"], ["House", "house"], ["Indie", "indie"],
  ["Jazz", "jazz"], ["Latin", "latin"], ["Metal", "metal"], ["News", "news"],
  ["Oldies", "oldies"], ["Pop", "pop"], ["R&B", "r&b", "rhythm and blues"],
  ["Reggae", "reggae"], ["Rock", "rock"], ["Soul", "soul"],
  ["Soundtracks", "soundtrack", "film score", "movie score"], ["Talk", "talk"],
  ["Techno", "techno"], ["Trance", "trance"],
  ["Video game music", "video game", "videogame", "game music", "chiptune"],
].map(([label, ...tags]) => ({label, tags}));

export function safeUrl(value, base) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const url = new URL(value, base);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return "";
}

export function httpsUrl(value, base) {
  const address = safeUrl(value, base);
  return address.startsWith("https:") ? address : "";
}

export function libraryKey(value) {
  const address = safeUrl(value);
  if (!address) return value;
  const url = new URL(address);
  return url.host.replace(/^www\./, "") + url.pathname.replace(/\/+$/, "") + url.search;
}

function stableStreamUrl(value) {
  const address = httpsUrl(value);
  if (!address) return "";
  const url = new URL(address);
  // Use Zeno's public redirector so each request gets a current edge URL.
  if (/^stream-\d+\.zeno\.fm$/.test(url.hostname) && !url.port &&
      /^\/[a-z0-9]+\/?$/i.test(url.pathname) && [...url.searchParams.keys()].every((key) => key === "zt")) {
    return `https://stream.zeno.fm${url.pathname.replace(/\/$/, "")}`;
  }
  return address;
}

export function stationStreams(station) {
  const official = officialRainwaveStream(station.url, station.alternateUrl, station.site);
  if (official) return [official];
  return [...new Set([station.url, station.alternateUrl].map(stableStreamUrl).filter(Boolean))];
}

export function stationWebsite(station) {
  const site = safeUrl(station.site);
  const streams = stationStreams(station);
  for (const address of streams) {
    const url = new URL(address);
    if (url.hostname !== "streaming.live365.com") continue;
    const stationId = /^\/(a\d+)(?:\/playlist\.m3u8)?\/?$/i.exec(url.pathname)?.[1];
    if (stationId) return {url:`https://live365.com/station/${stationId.toLowerCase()}`, label:"Open Live365"};
  }
  if (site && !streams.includes(stableStreamUrl(site))) return {url:site, label:"Station website"};
  return null;
}

export function normalizeStation(data) {
  const official = officialRainwaveStream(data.url_resolved, data.url, data.homepage);
  const original = official || httpsUrl(data.url);
  const stream = official || httpsUrl(data.url_resolved) || original;
  if (!stream || typeof data.name !== "string" || !data.name.trim()) return null;
  const name = data.name.trim().slice(0, 160);
  const tags = String(data.tags || "").slice(0, 500);
  const key = Object.keys(artwork).find((kind) => artwork[kind].test(tags + " " + name)) || "radio";
  const bitrate = Number(data.bitrate);
  const codec = typeof data.codec === "string" ? data.codec.trim().slice(0, 32) : "";
  return {
    id: data.stationuuid || stream, kind: "radio", title: name, url: stream,
    ...(original && original !== stream ? {alternateUrl:original} : {}),
    site: safeUrl(data.homepage), image: httpsUrl(data.favicon), art: `./assets/${key}.webp`,
    ...(Number.isFinite(bitrate) && bitrate > 0 && {bitrate}),
    ...(codec && {codec}),
    country: data.country || "", countrycode: data.countrycode || "", tags, language: data.language || "",
    detail: [data.country, data.bitrate > 0 && `${data.bitrate} kbps`].filter(Boolean).join(" · ") || "Internet radio",
    score: Number(data.clickcount) || 0,
  };
}

export function matches(record, query) {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const haystack = [record.title, record.name, record.topic, record.tags, record.country, record.language, record.url, record.site]
    .filter(Boolean).join(" ").toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

async function request(url, signal, milliseconds = 9500) {
  const timeout = AbortSignal.timeout(milliseconds);
  const response = await fetch(url, {signal: signal ? AbortSignal.any([timeout, signal]) : timeout, credentials: "omit"});
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response;
}

export const otrArchive = "https://archive.org/details/oldtimeradio";
const archive = "https://archive.org";
const archiveArt = "./assets/general_tower.webp";
const archiveDate = /(?<!\d)(19\d{2}|20\d{2}|\d{2})(?:[-. ](0[1-9]|1[0-2])[-. ](0[1-9]|[12]\d|3[01])|(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d))/;

function otrRecord(identifier, title, detail = "") {
  if (typeof identifier !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,99}$/i.test(identifier) ||
      typeof title !== "string" || !title.trim()) return null;
  const id = encodeURIComponent(identifier);
  return {
    id:identifier, title:title.trim().slice(0, 220), detail, kind:"otr",
    url:`${archive}/details/${id}`, image:`${archive}/services/img/${id}`, art:archiveArt,
  };
}

export const otrFeatured = [
  ["OTRR_Dragnet_Singles", "Dragnet", "Crime · OTRR"],
  ["OTRR_Gunsmoke_Singles", "Gunsmoke", "Western · OTRR"],
  ["OTRR_Suspense_Singles", "Suspense", "Thriller · OTRR"],
  ["TheJackBennyProgram", "The Jack Benny Program", "Comedy"],
  ["OTRR_Dimension_X_Singles", "Dimension X", "Science fiction · OTRR"],
  ["the-shadow-1938-10-09-141-death-stalks-the-shadow", "The Shadow", "Mystery"],
  ["OTRR_X_Minus_One_Singles", "X Minus One", "Science fiction · OTRR"],
  ["OTRR_YoursTrulyJohnnyDollar_Singles", "Yours Truly, Johnny Dollar", "Detective · OTRR"],
].map(([id, title, detail]) => otrRecord(id, title, detail));

export async function searchOtr(query, page, signal) {
  const words = query.slice(0, 120).match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) || [];
  if (!words.length) return {items:[], hasMore:false};
  const title = words.map((word) => `"${word}"`).join(" AND ");
  const rows = resultPageSize;
  const params = new URLSearchParams({
    q:`collection:oldtimeradio AND mediatype:audio AND -access-restricted-item:true AND format:(MP3 OR "Ogg Vorbis" OR FLAC OR WAVE OR AAC) AND title:(${title})`,
    rows, page, output:"json", "sort[]":"downloads desc",
  });
  for (const field of ["identifier", "title"]) params.append("fl[]", field);
  const response = await request(`${archive}/advancedsearch.php?${params}`, signal);
  const {response:results} = await response.json();
  if (!Array.isArray(results?.docs)) throw new Error("Unexpected Internet Archive search response");
  return {
    items:results.docs.map(({identifier, title}) => otrRecord(identifier, title)).filter(Boolean),
    hasMore:results.numFound > page * rows,
  };
}

function archiveFlag(value) {
  return value === true || value === 1 || /^(true|1)$/i.test(value);
}

function fileDuration(value) {
  const seconds = String(value ?? "").split(":").reduce((time, part) => time * 60 + Number(part), 0);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

function recordingOrder(file, basename) {
  let episodeNumber;
  let aired = 0;
  for (const raw of [basename, file.title, file.date]) {
    const text = String(raw || "").replaceAll("_", " ");
    const date = archiveDate.exec(text);
    if (date && !aired) {
      const year = Number(date[1]) + (date[1].length === 2 ? 1900 : 0);
      aired = year * 10000 + Number(date[2] || date[4]) * 100 + Number(date[3] || date[5]);
    }
    const labelled = /\b(?:episode|ep\.?|broadcast|show)\s*[-:# ]*\s*(\d{1,4})(?!\d)/i.exec(text);
    const dated = date && /^[\s.\-]*(\(\s*)?(\d{1,4})(?!\d)(?=$|[\s.)\-]|[A-Z])/.exec(text.slice(date.index + date[0].length));
    const leading = !date && /^\s*\(?(\d{1,4})(?=[\s.)\-])/.exec(text);
    const number = labelled?.[1] ?? dated?.[2] ?? leading?.[1];
    if (episodeNumber == null && number != null && (Number(number) < 1900 || Number(number) > 2099)) {
      episodeNumber = Number(number);
    }
  }
  return {episodeNumber, aired};
}

export async function loadOtr(record, signal) {
  const id = encodeURIComponent(record.id);
  const response = await request(`${archive}/metadata/${id}`, signal, 15000);
  const payload = await response.json();
  const metadata = payload.metadata;
  if (!metadata) throw new Error("Archive item unavailable");
  const title = String(metadata.title || record.title).trim().slice(0, 220) || record.title;
  if (archiveFlag(payload.is_dark) || archiveFlag(metadata["access-restricted-item"])) return {title, items:[], restricted:true};
  const unique = new Map();
  for (const file of payload.files || []) {
    const name = file.name;
    if (typeof name !== "string" || archiveFlag(file.private) || !/\.(mp3|ogg|oga|m4a|aac|flac|wav)$/i.test(name)) continue;
    const parts = name.split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) continue;
    const key = file.original || name;
    const quality = /\.mp3$/i.test(name) ? (file.source === "original" ? 3 : 2) : (file.source === "original" ? 1 : 0);
    if (!unique.has(key) || quality > unique.get(key).quality) {
      unique.set(key, {file, parts, quality, track:parseInt(file.track, 10) || 0});
    }
  }
  const files = [...unique.values()];
  const trackNumbers = new Set(files.map(({track}) => track));
  // Some series combine uploads whose track numbers restart at one.
  const orderedTracks = !trackNumbers.has(0) && trackNumbers.size === files.length;
  const entries = files.map(({file, parts, track}) => {
    const basename = parts.at(-1).replace(/\.[^.]+$/, "");
    const {episodeNumber, aired} = recordingOrder(file, basename);
    const fileName = basename.replaceAll("_", " ").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
    const name = String(file.title || fileName).trim() || title;
    const url = `${archive}/download/${id}/${parts.map(encodeURIComponent).join("/")}`;
    return {aired, track, item:{id:url, kind:"episode", title:name.slice(0, 220), url, detail:title, otr:true,
      episodeNumber, aired:aired ? String(aired).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3") : "",
      programmeLink:record.url, art:record.art, tags:fileName, seconds:fileDuration(file.length)}};
  });
  const useArchiveTracks = orderedTracks && !entries.some(({item}) => item.episodeNumber != null);
  const unnumbered = Number.MAX_SAFE_INTEGER;
  const order = ({item, track}) => item.episodeNumber ?? (useArchiveTracks ? track : unnumbered);
  const items = entries.sort((a, b) => order(a) - order(b) || (a.aired || unnumbered) - (b.aired || unnumbered)).map(({item}) => item);
  return {title, items};
}

async function radioDirectory(path, params, signal) {
  for (const server of radioServers) {
    try {
      const response = await request(`${server}/json/${path}?${params}`, signal, 3500);
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new Error("Unexpected Radio Browser response");
      return rows;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  throw new Error("Radio Browser is unavailable");
}

function genreTags(query) {
  const term = query.toLowerCase();
  const genre = stationGenres.find(({label}) => label.toLowerCase() === term) ||
    stationGenres.find(({tags}) => tags[0] === term);
  return genre?.tags || [term];
}

export function hasStationGenre(station, tags) {
  const stationTags = (station.tags || "").toLowerCase();
  return tags.some((tag) => stationTags.includes(tag));
}

export function matchesStation(station, query) {
  return matches(station, query) || hasStationGenre(station, genreTags(query));
}

export async function radioSearch(query, genre, signal, page = 1) {
  const filters = genre?.tags || [""];
  const lookups = filters.map((tag) => ({name:query, tag}));
  if (query) {
    for (const term of genreTags(query)) {
      if (genre) lookups.push(...filters.map((tag) => ({tag, tagList:term})));
      else lookups.push({tag:term});
    }
  }
  const attempts = await Promise.allSettled(lookups.map(({name, tag, tagList}) => {
    const params = new URLSearchParams({hidebroken:"true", is_https:"true", order:"clickcount", reverse:"true",
      limit:resultPageSize + 1, offset:(page - 1) * resultPageSize});
    if (name) params.set("name", name);
    if (tag) params.set("tag", tag);
    if (tagList) params.set("tagList", tagList);
    return radioDirectory("stations/search", params, signal);
  }));

  const results = attempts.filter(({status}) => status === "fulfilled");
  if (!results.length) throw attempts[0].reason;
  const items = results.flatMap(({value}) => value.slice(0, resultPageSize).filter((item) => !item.hls).map(normalizeStation).filter(Boolean))
    .filter((station) => !genre || hasStationGenre(station, genre.tags));
  return {items, hasMore:results.some(({value}) => value.length > resultPageSize)};
}

export async function radioGenres(query, signal) {
  const params = new URLSearchParams({order:"stationcount", reverse:"true", hidebroken:"true", limit:"24"});
  const tags = await radioDirectory(`tags/${encodeURIComponent(query)}`, params, signal);
  return tags.map(({name}) => typeof name === "string" ? name.trim() : "").filter(Boolean);
}

function podcastCountry() {
  const region = navigator.language.split("-").at(-1);
  return /^[A-Z]{2}$/.test(region) ? region : "GB";
}

export async function podcastSearch(query, signal, page = 1) {
  const limit = Math.min(page * resultPageSize, 100);
  const params = new URLSearchParams({term:query, country:podcastCountry(), media:"podcast", entity:"podcast", limit});
  const response = await request(`https://itunes.apple.com/search?${params}`, signal);
  const results = (await response.json()).results;
  const items = results.map((item) => ({
    title: String(item.collectionName || item.trackName || "Podcast"), url: safeUrl(item.feedUrl),
    site: safeUrl(item.collectionViewUrl), image: httpsUrl(item.artworkUrl600 || item.artworkUrl100),
    appleId: Number.isSafeInteger(item.collectionId) ? item.collectionId : undefined,
    detail: String(item.artistName || ""), kind: "podcast",
  })).filter((item) => item.url);
  return {items, hasMore:results.length === limit && limit < 100};
}

function feedElements(node, names) {
  return [...node.children].filter((child) => names.has(child.localName.toLowerCase()));
}

function child(node, name) {
  return [...node.children].find((item) => item.localName.toLowerCase() === name);
}

function xmlBase(node, address) {
  if (!node) return "";
  const inherited = xmlBase(node.parentElement, address);
  return safeUrl(node.getAttributeNS("http://www.w3.org/XML/1998/namespace", "base"), inherited || address) || inherited;
}

function findLink(node, base) {
  const link = [...node.children].find((item) => item.localName === "link" &&
    (!item.hasAttribute("rel") || item.getAttribute("rel") === "alternate"));
  return safeUrl(link?.getAttribute("href") || link?.textContent, xmlBase(link, base) || base);
}

function feedImageUrl(value, base) {
  return httpsUrl(safeUrl(value, base).replace(/^http:/, "https:"));
}

function articleContent(html, base) {
  const template = document.createElement("template");
  template.innerHTML = html || "";
  const fragment = template.content;
  fragment.querySelectorAll("script,style,iframe,template,noscript,svg,object,embed").forEach((node) => node.remove());
  fragment.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  fragment.querySelectorAll("p,li,h1,h2,h3,h4,blockquote,div,section,figure,figcaption,pre").forEach((node) => node.append("\n\n"));
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const images = [];
  const seen = new Set();
  let text = "";
  let segment = "";
  function flush() {
    const chunk = segment.replace(/\r\n?/g, "\n").replace(/[\t ]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (chunk) text = [text, chunk].filter(Boolean).join("\n\n").slice(0, 160000);
    segment = "";
  }
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) segment += node.nodeValue;
    else if (node.localName === "img" && images.length < 20) {
      const tiny = ["width", "height"].some((name) => /^(0|1)(px)?$/i.test(node.getAttribute(name) || ""));
      if (tiny) continue;
      const url = ["data-src", "data-lazy-src", "src"].map((name) => feedImageUrl(node.getAttribute(name), base)).find(Boolean);
      if (!url || seen.has(url)) continue;
      flush();
      if (text.length >= 160000) break;
      seen.add(url);
      images.push({url, alt:(node.getAttribute("alt") || "").slice(0, 300), offset:text.length});
    }
  }
  flush();
  return {text, images};
}

const mediaNamespace = "http://search.yahoo.com/mrss/";

function xmlImage(node, address) {
  const children = [...node.children];
  const media = [...node.getElementsByTagNameNS(mediaNamespace, "*")];
  const cover = media.find((item) => item.localName === "content" &&
    (item.getAttribute("medium") === "image" || /^image\//i.test(item.getAttribute("type") || "")));
  const enclosure = children.find((item) => (item.localName === "enclosure" || item.getAttribute("rel") === "enclosure") &&
    /^image\//i.test(item.getAttribute("type") || ""));
  const thumbnail = media.find((item) => item.localName === "thumbnail") || child(node, "thumbnail");
  const image = child(node, "image");
  return [cover, enclosure, thumbnail, image, image && child(image, "url")].filter(Boolean).map((item) => {
    const value = item.getAttribute("url") || item.getAttribute("href") || (item.localName === "url" ? item.textContent : "");
    return feedImageUrl(value, xmlBase(item, address) || address);
  }).find(Boolean);
}

export function articleIsRecent(date, cutoff) {
  const time = Date.parse(date);
  return !Number.isFinite(time) || time >= cutoff;
}

export function expandArticle(item) {
  if (!item.body) return item;
  if (!expandedArticles.has(item)) {
    const {body, ...record} = item;
    const content = articleContent(body.html, body.base);
    expandedArticles.set(item, {...record, ...content, image:record.image || content.images[0]?.url || ""});
  }
  return expandedArticles.get(item);
}

function article(item, feedUrl, feedTitle, deferBody) {
  const link = safeUrl(item.link, feedUrl);
  const url = httpsUrl(item.media, feedUrl);
  const title = String(item.title || "Untitled").trim().slice(0, 220);
  const record = {
    id: feedUrl + "!" + (item.id || link || title), title, link, url, publisher: feedTitle,
    body:{html:item.content,base:item.contentBase || link || feedUrl}, date:item.date || "", image:feedImageUrl(item.image, feedUrl),
    art:"./assets/general_headphones.webp", detail:feedTitle, kind:deferBody ? "article" : "episode",
  };
  return deferBody ? record : expandArticle(record);
}

function relevantEntries(entries, since, dateOf) {
  return since == null ? entries.slice(0, 125) : entries.filter((entry) => articleIsRecent(dateOf(entry), since));
}

function latestEpisode(entries, titleOf, dateOf) {
  let latest = null;
  let latestTime = -Infinity;
  for (const entry of entries) {
    const date = String(dateOf(entry) || "").trim().replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, "$1T$2Z");
    const time = Date.parse(date);
    if (latest && (!Number.isFinite(time) || time <= latestTime)) continue;
    const title = String(titleOf(entry) || "").trim().replace(/\s+/g, " ").slice(0, 220) || "Untitled episode";
    latest = {title, date:Number.isFinite(time) ? date : ""};
    if (Number.isFinite(time)) latestTime = time;
  }
  return latest;
}

function parseFeed(payload, address, since, episodeSummary) {
  if (payload.trimStart().startsWith("{")) {
    const feed = JSON.parse(payload);
    if (!String(feed.version).startsWith("https://jsonfeed.org/version/")) throw new Error("Unsupported JSON feed");
    const entries = feed.items || [];
    if (episodeSummary) return latestEpisode(entries, (item) => item.title, (item) => item.date_published);
    const title = feed.title || new URL(address).hostname;
    return {title, items: relevantEntries(entries, since, (item) => item.date_published || item.date_modified).map((item) => article({
      id:item.id, title:item.title, link:item.url || item.external_url, date:item.date_published || item.date_modified,
      content:item.content_html || (item.content_text || "").replaceAll("&","&amp;").replaceAll("<","&lt;"),
      image:item.image || item.banner_image || item.attachments?.find((file) => file.mime_type?.startsWith("image/"))?.url,
      media:item.attachments?.find((file) => file.mime_type?.startsWith("audio/"))?.url,
    }, address, title, since != null))};
  }
  const document = new DOMParser().parseFromString(payload, "application/xml");
  const kind = document.documentElement.localName.toLowerCase();
  if (!["rss", "feed", "rdf"].includes(kind)) throw new Error("Unsupported feed");
  const root = document.documentElement;
  const channel = kind === "feed" ? root : child(root, "channel");
  if (!channel) throw new Error("Missing feed channel");
  const title = child(channel, "title")?.textContent?.trim() || new URL(address).hostname;
  const nodes = feedElements(kind === "rdf" ? root : channel, new Set([kind === "feed" ? "entry" : "item"]));
  if (episodeSummary) return latestEpisode(nodes, (node) => child(node, "title")?.textContent,
    (node) => (child(node, "pubdate") || child(node, "published") || child(node, "date"))?.textContent);
  const dateOf = (node) => (child(node, "pubdate") || child(node, "published") || child(node, "updated") || child(node, "date"))?.textContent;
  return {title, items: relevantEntries(nodes, since, dateOf).map((node) => {
    const enclosure = [...node.children].find((item) =>
      (item.localName === "enclosure" || item.getAttribute("rel") === "enclosure") &&
      (/^audio\//i.test(item.getAttribute("type") || "") || /\.(mp3|m4a|aac|ogg)(?:$|[?#])/i.test(item.getAttribute("url") || item.getAttribute("href") || "")));
    const body = feedElements(node, syndicationTags).filter((item) => item.namespaceURI !== mediaNamespace).sort((a, b) =>
      Number(["encoded", "content"].includes(b.localName)) - Number(["encoded", "content"].includes(a.localName)))[0];
    return article({
      id: child(node, "guid")?.textContent || child(node, "id")?.textContent, title:child(node, "title")?.textContent,
      link:findLink(node, address), media:safeUrl(enclosure?.getAttribute("url") || enclosure?.getAttribute("href"), xmlBase(enclosure, address) || address),
      content: body?.children.length ? new XMLSerializer().serializeToString(body) : body?.textContent,
      contentBase:xmlBase(body || node, address),
      date:dateOf(node),
      image:xmlImage(node, address),
    }, address, title, since != null);
  })};
}

async function retrieveFeed(source, useRelay, signal, since, episodeSummary = false) {
  const direct = httpsUrl(source.url) || httpsUrl(source.url.replace(/^http:/, "https:"));
  try {
    if (!direct) throw new Error("Missing HTTPS endpoint");
    const response = await request(direct, signal);
    return parseFeed(await response.text(), response.url || direct, since, episodeSummary);
  } catch (error) {
    if (!useRelay || signal?.aborted) throw error;
  }
  const params = new URLSearchParams({rss_url:source.url});
  const response = await request(`https://api.rss2json.com/v1/api.json?${params}`, signal);
  const feed = await response.json();
  if (feed.status !== "ok") throw new Error("The feed relay is unavailable");
  if (episodeSummary) return latestEpisode(feed.items || [], (item) => item.title, (item) => item.pubDate);
  const title = feed.feed?.title || source.title;
  return {title, items: relevantEntries(feed.items || [], since, (item) => item.pubDate).map((item) => article({
    id:item.guid, title:item.title, link:item.link, date:item.pubDate, content:item.content || item.description,
    media:item.enclosure?.type?.startsWith("audio/") || /\.(mp3|m4a|aac)(?:$|[?#])/i.test(item.enclosure?.link || "") ? item.enclosure.link : "",
    image:item.thumbnail || (item.enclosure?.type?.startsWith("image/") ? item.enclosure.link : ""),
  }, source.url, title, since != null))};
}

export function loadFeed(source, useRelay, signal, since) {
  return retrieveFeed(source, useRelay, signal, since);
}

export async function loadLatestPodcastEpisode(source, useRelay, signal) {
  try {
    return await retrieveFeed(source, useRelay, signal, undefined, true);
  } catch (error) {
    if (!source.appleId || signal.aborted) throw error;
  }
  const params = new URLSearchParams({id:source.appleId, country:podcastCountry(), entity:"podcastEpisode", limit:1, sort:"recent"});
  const response = await request(`https://itunes.apple.com/lookup?${params}`, signal);
  const {results} = await response.json();
  const episode = latestEpisode(results.filter((item) => item.kind === "podcast-episode"),
    (item) => item.trackName, (item) => item.releaseDate);
  if (!episode) throw new Error("No episode details are available");
  return episode;
}

async function indexFile(url, signal, allowMissing = false) {
  const cached = indexCache.get(url);
  if (cached && Date.now() - cached.time < 3600000) return cached.value;
  const response = await fetch(url, {credentials:"omit", signal:AbortSignal.any([signal, AbortSignal.timeout(7500)])});
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error("The online feed index is unavailable");
  const value = await response.text();
  if (value.length > 550000) throw new Error("The index response is too large");
  if (indexCache.size >= 42) indexCache.delete(indexCache.keys().next().value);
  indexCache.set(url, {time:Date.now(), value});
  return value;
}

function deltaIds(deltas) {
  let id = 0;
  return deltas.map((delta) => {
    id += delta;
    if (!Number.isInteger(delta) || delta < 0 || id > 999999) throw new Error("Invalid search index");
    return id;
  });
}

function shardNumber(starts, word) {
  let left = 0;
  let right = starts.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (starts[middle] <= word) left = middle + 1;
    else right = middle;
  }
  return left - 1;
}

export async function onlineFeeds(query, signal) {
  const words = [...new Set(query.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) || [])].slice(0, 10);
  if (!words.length) return [];
  const slug = words.join("-");
  if (/^[a-z0-9-]{1,100}$/.test(slug)) {
    const opml = await indexFile(`${topicOutput}topic/${slug}/feeds.opml`, signal, true);
    if (opml) {
      const doc = new DOMParser().parseFromString(opml, "application/xml");
      const feeds = [...doc.querySelectorAll("outline[xmlUrl]")].slice(0, 500).map((item) => ({
        title:item.getAttribute("title") || item.getAttribute("text"), url:safeUrl(item.getAttribute("xmlUrl")),
        site:safeUrl(item.getAttribute("htmlUrl")), topic:words.join(" "), kind:"feed",
      })).filter((item) => item.title && item.url);
      if (feeds.length) return feeds;
    }
  }
  const starts = JSON.parse(await indexFile(searchOutput + "shards.json", signal));
  let result = null;
  const subjects = new Map();
  for (const word of words) {
    const shard = shardNumber(starts, word);
    if (shard < 0) return [];
    const dictionary = JSON.parse(await indexFile(`${searchOutput}words/${shard}.json`, signal));
    const [about, mentions] = Object.hasOwn(dictionary, word) ? dictionary[word].map(deltaIds) : [[], []];
    for (const id of about) subjects.set(id, (subjects.get(id) || 0) + 1);
    const matches = new Set([...about, ...mentions]);
    result = result === null ? matches : new Set([...result].filter((id) => matches.has(id)));
    if (!result.size) return [];
  }
  const ids = [...result].sort((a, b) => (subjects.get(b) || 0) - (subjects.get(a) || 0) || a - b).slice(0, 24);
  const blocks = new Map();
  for (const group of new Set(ids.map((id) => Math.floor(id / 1000)))) {
    blocks.set(group, JSON.parse(await indexFile(`${searchOutput}ids/${group}.json`, signal)));
  }
  const output = [];
  for (let start = 0; start < ids.length; start += 6) {
    const batch = await Promise.all(ids.slice(start, start + 6).map(async (id) => {
      const hash = blocks.get(Math.floor(id / 1000))[id % 1000];
      if (!/^[a-f0-9]{64}$/.test(hash)) return null;
      const preview = await indexFile(`${topicOutput}previews/${hash.slice(0,2)}/${hash}.json`, signal, true);
      if (!preview) return null;
      const fact = JSON.parse(preview);
      const url = safeUrl(fact.url);
      if (!url || !fact.languages?.includes("en")) return null;
      return {title:fact.title || new URL(url).hostname, url, site:safeUrl(fact.site), kind:"feed",
        topic:(fact.topics || []).slice(0, 4).join(", ").replaceAll("-", " ")};
    }));
    output.push(...batch.filter(Boolean));
  }
  return output;
}
