const metadataTimeout = 3500;
const maxIcyInterval = 128 * 1024;
const maxIcyMetadata = 255 * 16;

function songText(value) {
  return typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").trim().slice(0, 220) : "";
}

function mountPath(value, base) {
  try { return decodeURIComponent(new URL(value, base).pathname).replace(/\/+$/, ""); }
  catch { return ""; }
}

async function icecastSong(stream, signal) {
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
  const title = songText(match.title);
  const artist = songText(match.artist);
  return title ? {title, artist} : null;
}

async function icySong(stream, signal) {
  const response = await fetch(stream, {headers:{"Icy-MetaData":"1"}, credentials:"omit", cache:"no-store", signal});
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

export function radioSongReader(stream) {
  let read;
  return async (signal) => {
    const withTimeout = () => AbortSignal.any([signal, AbortSignal.timeout(metadataTimeout)]);
    if (read) return read(stream, withTimeout());
    let icecastAvailable = false;
    try {
      const song = await icecastSong(stream, withTimeout());
      if (song) {
        read = icecastSong;
        return song;
      }
      icecastAvailable = true;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    try {
      const song = await icySong(stream, withTimeout());
      read = icySong;
      return song;
    } catch (error) {
      if (!icecastAvailable || signal.aborted) throw error;
      read = icecastSong;
      return null;
    }
  };
}
