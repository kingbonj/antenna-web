import {hasStationGenre, safeUrl, stationGenres, stationStreams, stationWebsite} from "./sources.js?v=11";
import {element} from "./ui.js?v=10";

const node = (id) => document.getElementById(id);
const controls = [
  ["player-art", "cover-art"], ["station-website", "cover-link"], ["player-transport", "cover-controls"],
  ["player-favorite", "cover-actions"], ["player-tools", "cover-actions"], ["toast", "now-playing-cover"],
];

const audioFormats = {
  mp3:"MP3", mpga:"MP3", aac:"AAC", aacp:"AAC+", opus:"Opus", vorbis:"Vorbis", ogg:"Ogg", flac:"FLAC",
  wav:"WAV", wave:"WAV", m4a:"MP4 audio", mp4:"MP4 audio", webm:"WebM", m3u8:"HLS", "mpegurl":"HLS",
};
const mimeFormats = {"audio/mpeg":"MP3", "audio/mp4a-latm":"AAC", "application/vnd.apple.mpegurl":"HLS", "application/x-mpegurl":"HLS"};
const audioFormat = (value) => typeof value === "string" && Object.hasOwn(audioFormats, value.toLowerCase()) ? audioFormats[value.toLowerCase()] : "";
const number = new Intl.NumberFormat(undefined, {maximumFractionDigits:1});

function streamFacts(track, listed, live, address) {
  const {pathname, protocol} = new URL(address);
  const mime = live?.mimeType?.split(";")[0].trim().toLowerCase() || "";
  const mimeFormat = mime.startsWith("audio/") || mime === "application/ogg" ? audioFormat(mime.split("/")[1].replace(/^x-/, "")) : "";
  const catalogueBitrate = listed?.bitrate || Number(/(?:^| · )(\d+(?:\.\d+)?) kbps(?:$| · )/i.exec(listed?.detail || "")?.[1]);
  const format = audioFormat(live?.subtype) || (Object.hasOwn(mimeFormats, mime) && mimeFormats[mime]) || mimeFormat ||
    audioFormat(listed?.codec) || listed?.codec || audioFormat(/\.([a-z0-9]+)$/i.exec(pathname)?.[1]) || "Unreported";
  const tags = stationGenres.filter(({tags}) => hasStationGenre(track, tags)).slice(0, 4).map(({label}) => label);
  if (!tags.length) tags.push(...(track.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean).slice(0, 3));
  return [
    ["Format", format],
    ["Bitrate", live?.bitrate ? `${number.format(live.bitrate)} kbps` :
      catalogueBitrate ? `${number.format(catalogueBitrate)} kbps · Catalogue` : "Unreported"],
    ["Sample rate", live?.sampleRate && `${number.format(live.sampleRate / 1000)} kHz`],
    ["Channels", live?.channels === 1 ? "Mono" : live?.channels === 2 ? "Stereo" : live?.channels],
    ["Listeners", live?.listeners != null && number.format(live.listeners)],
    ["Protocol", protocol.slice(0, -1).toUpperCase()],
    ["Country", track.country],
    ["Language", track.language?.replace(/(^|, *)\p{L}/gu, (match) => match.toLocaleUpperCase())],
    ["Genre", live?.genre || tags.join(", ")],
  ].filter(([, value]) => value);
}

export function nowPlayingCover(player, {displayDate, copyLink, stationAt}) {
  const panel = node("now-playing-cover");
  const trigger = node("expand-player");
  const source = node("cover-source");
  const title = node("cover-title");
  const detail = node("cover-detail");
  const notice = node("cover-notice");
  const artwork = node("player-art");
  const artFrame = node("cover-art");
  const stream = node("cover-stream");
  const streamAddress = node("stream-address");
  const factsList = node("stream-facts");
  const siteLink = node("stream-website");
  let previousFacts = "";
  const fitArtwork = () => {
    const shortEdge = Math.min(artwork.naturalWidth, artwork.naturalHeight);
    artFrame.classList.toggle("cover-art-compact", shortEdge > 0 && shortEdge < 240);
  };
  artwork.addEventListener("load", fitArtwork);
  const mounts = controls.map(([id, destination]) => {
    const control = node(id);
    return {control, destination:node(destination), parent:control.parentNode, next:control.nextSibling};
  });

  function updateStream(track) {
    const primary = track?.kind === "radio" && stationStreams(track)[0];
    const address = primary && (safeUrl(player.audio.src) || primary);
    stream.hidden = !address;
    if (!address) return;
    if (streamAddress.textContent !== address) streamAddress.textContent = address;
    const known = stationAt(address);
    const listed = address === primary ? {
      bitrate:track.bitrate || known?.bitrate, detail:track.detail, codec:track.codec || known?.codec,
    } : known;
    const station = {...track, country:track.country || known?.country, language:track.language || known?.language,
      tags:track.tags || known?.tags, site:track.site || known?.site};
    const live = player.radioInfo?.address === address ? player.radioInfo : null;
    const facts = streamFacts(station, listed, player.audio.paused && live ? {...live, listeners:undefined} : live, address);
    const snapshot = JSON.stringify(facts);
    if (snapshot !== previousFacts) {
      factsList.replaceChildren(...facts.map(([label, value]) => {
        const field = element("div");
        field.append(element("dt", "", label), element("dd", "", value));
        return field;
      }));
      previousFacts = snapshot;
    }
    const website = stationWebsite(station);
    siteLink.hidden = !website;
    if (website) {
      siteLink.href = website.url;
      siteLink.textContent = website.label;
    }
  }

  function update() {
    if (!panel.open) return;
    const {track, currentSong, pendingChip, playing} = player;
    const kind = track?.otr ? "otr" : track?.kind || (pendingChip ? "chip" : "");
    panel.dataset.source = kind;
    source.textContent = {radio:"Live radio", otr:"Old Time Radio", episode:"Podcast", chip:"Chipplayer"}[kind] || "";
    source.hidden = !source.textContent;
    const playingTitle = currentSong?.title || track?.title || pendingChip?.track.title || "Nothing playing";
    if (title.textContent !== playingTitle) title.textContent = playingTitle;
    detail.textContent = track ? [
      ...(currentSong ? [currentSong.artist, track.title] : kind === "radio" ? [] : [track.detail]),
      track.episodeNumber > 0 && `Episode ${track.episodeNumber}`, displayDate(track.aired || track.date),
    ].filter(Boolean).join(" · ") : pendingChip?.track.detail || "Pick a station or episode";
    detail.hidden = !detail.textContent;

    const footerStatus = node("track-detail").textContent;
    const songLine = currentSong && [currentSong.artist, currentSong.title].filter(Boolean).join(" · ");
    const live = kind === "radio" && playing && ["Antenna", songLine, track?.detail].includes(footerStatus);
    const changing = footerStatus !== track?.detail && footerStatus !== songLine && footerStatus !== "Antenna";
    const status = pendingChip ? (track ? `Loading ${pendingChip.track.title}…` : "Loading track…") :
      track ? (changing ? footerStatus : live ? "On air" : !playing ? "Paused" : "") : "";
    if (notice.textContent !== status) notice.textContent = status;
    notice.dataset.live = String(live && !pendingChip);
    notice.hidden = !notice.textContent;
    updateStream(track);
  }

  function finishClose() {
    if (!panel.open) return;
    panel.close();
    delete panel.dataset.closing;
    for (const {control, parent, next} of mounts.toReversed()) parent.insertBefore(control, next);
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus({preventScroll:true});
  }

  function collapse(animate = true) {
    if (!panel.open) return;
    if (!animate) return finishClose();
    if (Object.hasOwn(panel.dataset, "closing")) return;
    panel.dataset.closing = "";
    const animation = panel.getAnimations()[0];
    const close = () => { if (panel.hasAttribute("data-closing")) finishClose(); };
    if (animation) void animation.finished.then(close, close);
    else finishClose();
  }

  function expand() {
    if (panel.open) return;
    for (const {control, destination} of mounts) destination.append(control);
    trigger.focus({preventScroll:true});
    panel.showModal();
    trigger.setAttribute("aria-expanded", "true");
    node("cover-scroll").scrollTop = 0;
    fitArtwork();
    update();
  }

  node("player").addEventListener("click", (event) => {
    const control = event.composedPath().find((target) => target instanceof Element && target.matches("button, a, input"));
    if (control && control !== trigger) return;
    expand();
  });
  node("collapse-player").addEventListener("click", () => collapse());
  node("copy-stream-address").addEventListener("click", () => copyLink(streamAddress.textContent));
  panel.addEventListener("cancel", (event) => {
    event.preventDefault();
    collapse();
  });
  return {get open() { return panel.open; }, collapse, update};
}
