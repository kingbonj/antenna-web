const metadataTimeout = 3500;
const maxIcyInterval = 128 * 1024;
const maxIcyMetadata = 255 * 16;
const rainwaveStations = new Map([["game", 1], ["ocremix", 2], ["covers", 3], ["chiptune", 4], ["all", 5], ["chill", 6]]);

function streamNumber(...values) {
  return values.filter((value) => typeof value === "number" || typeof value === "string" && value.trim())
    .map(Number).find((value) => Number.isFinite(value) && value > 0);
}

function songText(value) {
  return typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").trim().slice(0, 220) : "";
}

function mountPath(value, base) {
  try { return decodeURIComponent(new URL(value, base).pathname).replace(/\/+$/, ""); }
  catch { return ""; }
}

function rainwaveChannel(stream) {
  const url = URL.parse(stream);
  if (!url || !/(^|\.)rainwave\.cc$/.test(url.hostname)) return undefined;
  const mount = /^\/([a-z]+)(?:\.(?:mp3|ogg|opus|aac))?\/?$/.exec(url.pathname)?.[1];
  return rainwaveStations.has(mount) ? mount : undefined;
}

export function officialRainwaveStream(...addresses) {
  const channel = addresses.map(rainwaveChannel).find(Boolean);
  return channel && `https://relay.rainwave.cc/${channel}.mp3`;
}

async function rainwaveSong(sid, signal) {
  const response = await fetch("https://rainwave.cc/api4/info", {method:"POST", body:new URLSearchParams({sid}),
    credentials:"omit", cache:"no-store", signal});
  if (!response.ok) throw new Error("Rainwave track metadata is unavailable");
  const {sched_current:event} = await response.json();
  const song = event?.sid === sid && event.songs?.[0];
  const title = songText(song?.title);
  const artists = Array.isArray(song?.artists) ? song.artists.map((artist) => songText(artist?.name)).filter(Boolean) : [];
  return title ? {title, artist:songText(artists.join(", "))} : null;
}

async function icecastSong(stream, signal, reportStream) {
  const endpoint = new URL("/status-json.xsl", stream);
  const response = await fetch(endpoint, {credentials:"omit", cache:"no-store", signal});
  if (!response.ok || !/^(?:application\/(?:[\w.+-]*\+)?json|text\/plain)\b/i.test(response.headers.get("content-type") || "")) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Radio song metadata is unavailable");
  }
  const {icestats} = await response.json();
  const sources = Array.isArray(icestats?.source) ? icestats.source : [icestats?.source];
  const mount = mountPath(stream);
  const match = sources.find((source) => {
    const address = source?.listenurl || source?.mount;
    return typeof address === "string" && mountPath(address, endpoint) === mount;
  });
  if (!match) throw new Error("No metadata for this radio stream");
  if (reportStream) {
    const audio = new URLSearchParams(String(match.audio_info || "").replaceAll(";", "&"));
    const bits = streamNumber(match.audio_bitrate);
    const listeners = match.listeners === 0 || match.listeners === "0" ? 0 : streamNumber(match.listeners);
    reportStream({
      bitrate: bits ? bits / 1000 : streamNumber(match.bitrate, match["ice-bitrate"], audio.get("bitrate"), audio.get("ice-bitrate")),
      sampleRate: streamNumber(match.audio_samplerate, match.samplerate, match["ice-samplerate"], audio.get("samplerate"), audio.get("ice-samplerate")),
      channels: streamNumber(match.audio_channels, match.channels, match["ice-channels"], audio.get("channels"), audio.get("ice-channels")),
      mimeType: songText(match.server_type), subtype: songText(match.subtype), genre: songText(match.genre), listeners,
    });
  }
  const title = songText(match.title);
  const artist = songText(match.artist);
  return title ? {title, artist} : null;
}

async function icySong(stream, signal, reportStream) {
  const response = await fetch(stream, {headers:{"Icy-MetaData":"1"}, credentials:"omit", cache:"no-store", signal});
  if (response.ok && reportStream) reportStream({bitrate:streamNumber(response.headers.get("icy-br")),
    mimeType:songText(response.headers.get("content-type")), genre:songText(response.headers.get("icy-genre"))});
  let skip = Number(response.headers.get("icy-metaint"));
  if (!response.ok || !response.body || !Number.isInteger(skip) || skip < 1 || skip > maxIcyInterval) {
    void response.body?.cancel().catch(() => {});
    throw new Error("ICY metadata is unavailable");
  }
  const reader = response.body.getReader();
  const metadata = new Uint8Array(maxIcyMetadata);
  let length = -1;
  let written = 0;
  try {
    while (written !== length) {
      const {value, done} = await reader.read();
      if (done) return null;
      if (skip >= value.length) {
        skip -= value.length;
        continue;
      }
      let offset = skip;
      skip = 0;
      if (length === -1) length = value[offset++] * 16;
      const block = value.subarray(offset, offset + length - written);
      metadata.set(block, written);
      written += block.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const decoded = new TextDecoder().decode(metadata.subarray(0, length));
  const title = songText(/(?:^|;)\s*StreamTitle='(.*?)';/is.exec(decoded)?.[1]);
  return title ? {title, artist:""} : null;
}

export function radioSongReader(stream, reportStream) {
  const sid = rainwaveStations.get(rainwaveChannel(stream));
  let read;
  return async (signal) => {
    const withTimeout = () => AbortSignal.any([signal, AbortSignal.timeout(metadataTimeout)]);
    if (sid) {
      try {
        const song = await rainwaveSong(sid, withTimeout());
        if (song) return song;
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
    if (read) return read(stream, withTimeout(), reportStream);
    let icecastAvailable = false;
    try {
      const song = await icecastSong(stream, withTimeout(), reportStream);
      if (song) {
        read = icecastSong;
        return song;
      }
      icecastAvailable = true;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    try {
      const song = await icySong(stream, withTimeout(), reportStream);
      read = icySong;
      return song;
    } catch (error) {
      if (!icecastAvailable || signal.aborted) throw error;
      read = icecastSong;
      return null;
    }
  };
}
