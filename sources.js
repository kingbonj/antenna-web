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

export function normalizeStation(data) {
  const stream = httpsUrl(data.url_resolved) || httpsUrl(data.url);
  if (!stream || typeof data.name !== "string" || !data.name.trim()) return null;
  const name = data.name.trim().slice(0, 160);
  const tags = String(data.tags || "").slice(0, 500);
  const key = Object.keys(artwork).find((kind) => artwork[kind].test(tags + " " + name)) || "radio";
  return {
    id: data.stationuuid || stream, kind: "radio", title: name, url: stream,
    site: safeUrl(data.homepage), image: httpsUrl(data.favicon), art: `./assets/${key}.webp`,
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

async function request(url, signal) {
  const timeout = AbortSignal.timeout(9500);
  const response = await fetch(url, {signal: signal ? AbortSignal.any([timeout, signal]) : timeout, credentials: "omit"});
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response;
}

export async function radioSearch(query, genre, signal) {
  const params = new URLSearchParams({hidebroken:"true", is_https:"true", order:"clickcount", reverse:"true", limit:"100"});
  if (query) params.set("name", query);
  if (genre) params.set("tag", genre);
  for (const server of radioServers) {
    try {
      const response = await request(`${server}/json/stations/search?${params}`, signal);
      return (await response.json()).filter((item) => !item.hls).map(normalizeStation).filter(Boolean);
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  throw new Error("Radio Browser is unavailable");
}

export async function podcastSearch(query, signal) {
  const region = navigator.language.split("-").at(-1);
  const country = /^[A-Z]{2}$/.test(region) ? region : "GB";
  const params = new URLSearchParams({term:query, country, media:"podcast", entity:"podcast", limit:"35"});
  const response = await request(`https://itunes.apple.com/search?${params}`, signal);
  return (await response.json()).results.map((item) => ({
    title: String(item.collectionName || item.trackName || "Podcast"), url: safeUrl(item.feedUrl),
    site: safeUrl(item.collectionViewUrl), image: httpsUrl(item.artworkUrl600 || item.artworkUrl100),
    detail: String(item.artistName || ""), kind: "podcast",
  })).filter((item) => item.url);
}

function feedElements(node, names) {
  return [...node.children].filter((child) => names.has(child.localName.toLowerCase()));
}

function child(node, name) {
  return [...node.children].find((item) => item.localName.toLowerCase() === name);
}

function findLink(node, base) {
  const link = [...node.children].find((item) => item.localName === "link" &&
    (!item.hasAttribute("rel") || item.getAttribute("rel") === "alternate"));
  return safeUrl(link?.getAttribute("href") || link?.textContent, base);
}

export function readableText(html) {
  const template = document.createElement("template");
  template.innerHTML = html || "";
  const fragment = template.content;
  fragment.querySelectorAll("script,style,iframe,template,noscript").forEach((node) => node.remove());
  fragment.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  fragment.querySelectorAll("p,li,h1,h2,h3,h4,blockquote,div,section,figure").forEach((node) => node.append("\n\n"));
  return fragment.textContent.replace(/\r\n?/g, "\n").replace(/[\t ]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 160000);
}

function article(item, feedUrl, feedTitle) {
  const link = safeUrl(item.link, feedUrl);
  const url = httpsUrl(item.media, feedUrl);
  const title = String(item.title || "Untitled").trim().slice(0, 220);
  return {
    id: feedUrl + "!" + (item.id || link || title), title, link, url, publisher: feedTitle,
    text: readableText(item.content), date: item.date || "", image: httpsUrl(item.image, feedUrl),
    art: "./assets/general_headphones.webp", detail: feedTitle, kind: "episode",
  };
}

function parseFeed(payload, address) {
  if (payload.trimStart().startsWith("{")) {
    const feed = JSON.parse(payload);
    if (!String(feed.version).startsWith("https://jsonfeed.org/version/")) throw new Error("Unsupported JSON feed");
    const title = feed.title || new URL(address).hostname;
    return {title, items: (feed.items || []).slice(0, 125).map((item) => article({
      id:item.id, title:item.title, link:item.url || item.external_url, date:item.date_published,
      content:item.content_html || (item.content_text || "").replaceAll("&","&amp;").replaceAll("<","&lt;"),
      image:item.image || item.banner_image, media:item.attachments?.find((file) => file.mime_type?.startsWith("audio/"))?.url,
    }, address, title))};
  }
  const document = new DOMParser().parseFromString(payload, "application/xml");
  const kind = document.documentElement.localName.toLowerCase();
  if (!["rss", "feed", "rdf"].includes(kind)) throw new Error("Unsupported feed");
  const root = document.documentElement;
  const channel = kind === "feed" ? root : child(root, "channel");
  if (!channel) throw new Error("Missing feed channel");
  const title = child(channel, "title")?.textContent?.trim() || new URL(address).hostname;
  const nodes = feedElements(kind === "rdf" ? root : channel, new Set([kind === "feed" ? "entry" : "item"]));
  return {title, items: nodes.slice(0, 125).map((node) => {
    const enclosure = [...node.children].find((item) =>
      (item.localName === "enclosure" || item.getAttribute("rel") === "enclosure") &&
      (/^audio\//i.test(item.getAttribute("type") || "") || /\.(mp3|m4a|aac|ogg)(?:$|[?#])/i.test(item.getAttribute("url") || item.getAttribute("href") || "")));
    const body = feedElements(node, syndicationTags).sort((a, b) =>
      Number(["encoded", "content"].includes(b.localName)) - Number(["encoded", "content"].includes(a.localName)))[0];
    return article({
      id: child(node, "guid")?.textContent || child(node, "id")?.textContent, title:child(node, "title")?.textContent,
      link:findLink(node, address), media:enclosure?.getAttribute("url") || enclosure?.getAttribute("href"),
      content: body?.children.length ? new XMLSerializer().serializeToString(body) : body?.textContent,
      date:(child(node, "pubdate") || child(node, "published") || child(node, "updated") || child(node, "date"))?.textContent,
      image:child(node, "thumbnail")?.getAttribute("url") || child(node, "image")?.getAttribute("href"),
    }, address, title);
  })};
}

export async function loadFeed(source, useRelay, signal) {
  const direct = httpsUrl(source.url) || httpsUrl(source.url.replace(/^http:/, "https:"));
  try {
    if (!direct) throw new Error("Missing HTTPS endpoint");
    const response = await request(direct, signal);
    return parseFeed(await response.text(), response.url || direct);
  } catch (error) {
    if (!useRelay || signal?.aborted) throw error;
  }
  const params = new URLSearchParams({rss_url:source.url});
  const response = await request(`https://api.rss2json.com/v1/api.json?${params}`, signal);
  const feed = await response.json();
  if (feed.status !== "ok") throw new Error("The feed relay is unavailable");
  const title = feed.feed?.title || source.title;
  return {title, items: (feed.items || []).map((item) => article({
    id:item.guid, title:item.title, link:item.link, date:item.pubDate, content:item.content || item.description,
    media:item.enclosure?.type?.startsWith("audio/") || /\.(mp3|m4a|aac)(?:$|[?#])/i.test(item.enclosure?.link || "") ? item.enclosure.link : "",
    image:item.thumbnail,
  }, source.url, title))};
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
