const rate = 44100;
const block = 4096;
const fileLimit = 16 * 1024 * 1024;
const waveMemoryLimit = 64 * 1024 * 1024;
const downloadLimit = 120 * 1024 * 1024;
const mp3Bitrate = 128;
const downloadLimitMessage = "This track exceeds the 120 MB offline limit";
const hvscDatabase = "https://hvsc.c64.org/download/C64Music/DOCUMENTS/Songlengths.md5";
const waveChunks = [[0, 0x52494646], [8, 0x57415645], [12, 0x666d7420], [36, 0x64617461]]; // RIFF, WAVE, fmt, data

async function readTune(url, signal) {
  const response = await fetch(url, {credentials:"omit", signal});
  const type = response.headers.get("content-type") || "";
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > fileLimit || /^(?:text\/html|application\/json)\b/i.test(type)) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Chiptune file unavailable");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > fileLimit) throw new Error("Chiptune file is too large");
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  if (!size) throw new Error("The chiptune file is empty");
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

function requirePlayback(ok) {
  if (!ok) throw new Error("The chiptune format could not be decoded");
}

function subtuneDuration(lengths, subtune) {
  const length = typeof lengths === "string" && lengths.trim().split(/\s+/)[subtune];
  const time = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(length || "");
  return time ? (Number(time[1]) * 60 + Number(time[2])) * 1000 : 0;
}

async function sidCatalogueLength(path, subtune) {
  const cache = await caches.open("antenna-web-sid-lengths-v1").catch(() => null);
  const saved = await cache?.match(hvscDatabase);
  const response = saved || await fetch(hvscDatabase, {credentials:"omit", signal:AbortSignal.timeout(12000)});
  if (!response.ok) return 0;
  const database = (await response.text()).replaceAll("\r\n", "\n");
  if (!database.startsWith("[Database]")) return 0;
  if (!saved) await cache?.put(hvscDatabase, new Response(database)).catch(() => {});
  // Chip Player JS uses the legacy SID hash. The current HVSC list also includes the catalogue path.
  const entry = `\n; /${path.toLowerCase()}\n`;
  const index = database.toLowerCase().indexOf(entry);
  if (index < 0) return 0;
  const row = database.slice(index + entry.length).split("\n", 1)[0];
  return subtuneDuration(row.split("=", 2)[1], subtune);
}

async function sidTiming(core, sidPath) {
  const hash = core.UTF8ToString(core._sid_get_song_md5());
  const subtune = core._sid_get_subtune();
  if (/^[a-f0-9]{32}$/i.test(hash)) {
    const url = new URL("https://chiptune.app/api/hvsc");
    url.searchParams.set("sidHash", hash);
    try {
      const response = await fetch(url, {credentials:"omit", signal:AbortSignal.timeout(4500)});
      if (response.ok) {
        const {lengths} = await response.json();
        const duration = subtuneDuration(lengths, subtune);
        if (Number.isFinite(duration) && duration > 0) return {duration};
      }
    } catch {} // The hosted app can still consult the public HVSC catalogue.
  }
  if (sidPath) {
    const duration = await sidCatalogueLength(sidPath, subtune).catch(() => 0);
    if (Number.isFinite(duration) && duration > 0) return {duration};
  }
  return {duration:core._sid_get_duration_ms(), estimated:true};
}

async function renderer(core, engine, tune, buffer, midi, sidPath) {
  if (midi) return midi.midiRenderer(core, tune, midi.bank, rate, buffer);
  const length = tune.byteLength;
  const data = core._malloc(length);
  requirePlayback(data);
  core.HEAPU8.set(tune, data);
  if (engine === "gme") {
    const reference = core._malloc(4);
    requirePlayback(core._gme_open_data(data, length, reference, rate) === 0);
    const emu = core.getValue(reference, "i32");
    requirePlayback(core._gme_start_track(emu, 0) === 0);
    const info = core._malloc(4);
    const duration = core._gme_track_info(emu, info, 0) === 0 ? core.getValue(core.getValue(info, "i32") + 12, "i32") : 0;
    return {duration, fade:true, render(frames) {
      if (core._gme_track_ended(emu)) return 0;
      requirePlayback(core._gme_play(emu, frames * 2, buffer) === 0);
      return frames;
    }};
  }
  if (engine === "xmp") {
    const ctx = core._xmp_create_context();
    requirePlayback(ctx && core._xmp_load_module_from_memory(ctx, data, length) === 0);
    requirePlayback(core._xmp_start_player(ctx, rate, 0) === 0);
    const info = core._malloc(2048);
    core._xmp_get_frame_info(ctx, info);
    return {duration:core.getValue(info + 32, "i32"), render(frames) {
      const status = core._xmp_play_buffer(ctx, buffer, frames * 4, 1);
      if (status === -1) return 0;
      requirePlayback(status === 0);
      return frames;
    }};
  }
  if (engine === "vgm") {
    const ctx = core._lvgm_init(rate);
    requirePlayback(ctx && core._lvgm_load_data(ctx, data, length) === 0);
    requirePlayback(core._lvgm_start(ctx) === 0);
    return {duration:core._lvgm_get_duration_ms(ctx), float:true, render(frames) {
      const written = core._lvgm_render(ctx, buffer, frames) / 8;
      const raw = new Int32Array(core.HEAPU8.buffer, buffer, written * 2);
      const samples = new Float32Array(core.HEAPU8.buffer, buffer, written * 2);
      for (let i = 0; i < raw.length; i++) samples[i] = raw[i] / 0x8000000;
      return written;
    }};
  }
  if (engine === "sid") {
    requirePlayback(core._sid_init(rate) === 0);
    requirePlayback(core._sid_load_data(data, length) === 0);
    const left = core._malloc(block * 4);
    const right = core._malloc(block * 4);
    return {...await sidTiming(core, sidPath), float:true, fade:true, render(frames) {
      const written = core._sid_render(left, right, frames) / 2;
      const l = new Float32Array(core.HEAPU8.buffer, left, written);
      const r = new Float32Array(core.HEAPU8.buffer, right, written);
      const samples = new Float32Array(core.HEAPU8.buffer, buffer, written * 2);
      for (let i = 0; i < written; i++) {
        samples[i * 2] = l[i];
        samples[i * 2 + 1] = r[i];
      }
      return written;
    }};
  }
  if (engine === "v2m") {
    requirePlayback(core._v2m_open(data, length, rate) === 0);
    return {duration:core._v2m_get_duration_ms(), float:true, render: (frames) => core._v2m_write_audio(buffer, frames)};
  }
  throw new Error("Unsupported chiptune format");
}

function waveHeader(buffer, size) {
  const view = new DataView(buffer);
  for (const [offset, value] of waveChunks) {
    view.setUint32(offset, value);
  }
  view.setUint32(4, size + 36, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, size, true);
}

function waveSamples(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength <= 44 || waveChunks.some(([offset, tag]) => view.getUint32(offset) !== tag) ||
      view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 2 ||
      view.getUint32(24, true) !== rate || view.getUint16(34, true) !== 16) {
    throw new Error("Unsupported Chipplayer WAV file");
  }
  const size = view.getUint32(40, true);
  if (size !== buffer.byteLength - 44 || size % 4 || size > downloadLimit) {
    throw new Error("Invalid Chipplayer WAV length");
  }
  return new Int16Array(buffer, 44);
}

async function encodeMp3(blocks, frames, onProgress) {
  if (frames * (mp3Bitrate * 1000 / 8) / rate > downloadLimit) throw new Error(downloadLimitMessage);
  const {Mp3Encoder} = await import("../../vendor/lamejs/lamejs.mjs");
  const frameSize = 1152;
  const left = new Int16Array(frameSize);
  const right = new Int16Array(frameSize);
  const encoder = new Mp3Encoder(2, rate, mp3Bitrate);
  const chunks = [];
  let size = 0;
  let encoded = 0;
  let lastProgress = 0;
  let lastUpdate = performance.now();
  onProgress?.(lastProgress);
  function append(chunk) {
    size += chunk.length;
    if (size > downloadLimit) throw new Error(downloadLimitMessage);
    if (chunk.length) chunks.push(chunk);
  }
  for (const pcm of blocks) {
    for (let start = 0; start < pcm.length; start += frameSize * 2) {
      const count = Math.min(frameSize, (pcm.length - start) / 2);
      for (let i = 0; i < count; i++) {
        left[i] = pcm[start + i * 2];
        right[i] = pcm[start + i * 2 + 1];
      }
      append(encoder.encodeBuffer(left.subarray(0, count), right.subarray(0, count)));
      encoded += count;
      const percent = frames ? Math.min(99, Math.floor(encoded * 100 / frames)) : 0;
      const now = performance.now();
      if (percent >= lastProgress + 5 || now - lastUpdate > 2000) {
        lastProgress = percent;
        lastUpdate = now;
        onProgress?.(percent);
      }
    }
  }
  if (!encoded) throw new Error("No audio was decoded");
  append(encoder.flush());
  return new Blob(chunks, {type:"audio/mpeg"}).arrayBuffer();
}

function* renderSamples(core, source, blockBuffer, frames) {
  const sampleScale = (source.gain ?? 1) * 32768;
  const pcm = new Int16Array(block * 2);
  const end = frames || Infinity;
  const fade = source.fade && frames ? Math.min(frames * 2, rate * 3) : 0;
  const fadeStart = frames * 2 - fade;
  let offset = 0;
  while (offset < end) {
    const length = Math.min(block, end - offset);
    const rendered = source.render(length);
    if (!rendered) break;
    requirePlayback(Number.isInteger(rendered) && rendered > 0 && rendered <= length);
    if (source.float) {
      const floats = new Float32Array(core.HEAPU8.buffer, blockBuffer, rendered * 2);
      for (let i = 0; i < floats.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, floats[i] * sampleScale));
    } else {
      pcm.set(new Int16Array(core.HEAPU8.buffer, blockBuffer, rendered * 2));
    }
    if (fade) {
      for (let i = Math.max(0, fadeStart - offset * 2); i < rendered * 2; i++) {
        pcm[i] *= (frames * 2 - (offset * 2 + i) - 1) / fade;
      }
    }
    yield pcm.subarray(0, rendered * 2);
    offset += rendered;
  }
}

let playbackSamples;
async function renderTune(core, tune, engine, midi, sidPath, format, onProgress, progressive) {
  const blockBuffer = core._malloc(block * 8);
  requirePlayback(blockBuffer);
  const source = await renderer(core, engine, tune, blockBuffer, midi, sidPath);
  const frames = Number.isFinite(source.duration) && source.duration > 0 ? Math.ceil(source.duration * rate / 1000) : 0;
  const samples = renderSamples(core, source, blockBuffer, frames);
  if (progressive && frames >= rate * 180) {
    playbackSamples = samples;
    return {stream:true, duration:frames / rate};
  }
  // Keep long renders from allocating a full uncompressed track in memory.
  if (format === "mp3" || !frames || frames * 4 > waveMemoryLimit) {
    const buffer = await encodeMp3(samples, frames, onProgress);
    return {buffer, size:buffer.byteLength, type:"audio/mpeg", estimated:source.estimated};
  }
  const buffer = new ArrayBuffer(44 + frames * 4);
  const pcm = new Int16Array(buffer, 44);
  let size = 0;
  for (const samplesBlock of samples) {
    pcm.set(samplesBlock, size);
    size += samplesBlock.length;
  }
  if (!size) throw new Error("No audio was decoded");
  waveHeader(buffer, size * 2);
  return {buffer, size:44 + size * 2, type:"audio/wav"};
}

async function decodeTune({urls, engine, sidPath, format, progressive}, onProgress) {
  const signal = AbortSignal.timeout(16000);
  const {default:createCore} = await import("../../vendor/chip-player-js/chip-core.js");
  const midi = engine === "midi" ? import("./midi-renderer.js?v=2").then(async (module) => ({
    midiRenderer:module.midiRenderer, bank:await module.loadMidiSoundFont(),
  })) : null;
  let core;
  let lastError;
  for (const url of urls) {
    try {
      core ??= createCore();
      const [tune, decoder, instruments] = await Promise.all([readTune(url, signal), core, midi]);
      core = null;
      return await renderTune(decoder, tune, engine, instruments, sidPath, format, onProgress, progressive);
    } catch (error) {
      if (error.message === downloadLimitMessage) throw error;
      signal.throwIfAborted();
      lastError = error;
    }
  }
  throw lastError || new Error("Chiptune file unavailable");
}

self.onmessage = async ({data}) => {
  try {
    if (data.pull) {
      if (!playbackSamples) return;
      const {value, done} = playbackSamples.next();
      if (done) {
        playbackSamples = null;
        self.postMessage({end:true});
      } else {
        const samples = value.slice();
        self.postMessage({samples}, [samples.buffer]);
      }
      return;
    }
    const onProgress = (progress) => self.postMessage({progress});
    if (data.wav) {
      const pcm = waveSamples(data.wav);
      const buffer = await encodeMp3([pcm], pcm.length / 2, onProgress);
      self.postMessage({buffer, size:buffer.byteLength, type:"audio/mpeg"}, [buffer]);
      return;
    }
    const result = await decodeTune(data, onProgress);
    self.postMessage(result, result.buffer ? [result.buffer] : []);
  } catch (error) {
    self.postMessage({error:error?.message || String(error)});
  }
};
