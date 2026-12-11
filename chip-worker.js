const rate = 44100;
const block = 4096;
const trackLimit = 360000;
const unknownLength = 150000;
const fileLimit = 16 * 1024 * 1024;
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

function renderer(core, engine, tune, buffer, midi) {
  if (midi) return midi.midiRenderer(core, tune, midi.bank, rate, buffer, trackLimit);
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
    return {duration:core._sid_get_duration_ms(), float:true, fade:true, render(frames) {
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
  if (size !== buffer.byteLength - 44 || size % 4 || size > trackLimit * rate / 1000 * 4) {
    throw new Error("Invalid Chipplayer WAV length");
  }
  return new Int16Array(buffer, 44);
}

async function encodeMp3(pcm, onProgress) {
  const {Mp3Encoder} = await import("./vendor/lamejs/lamejs.mjs");
  const frameSize = 1152;
  const left = new Int16Array(frameSize);
  const right = new Int16Array(frameSize);
  const encoder = new Mp3Encoder(2, rate, 128);
  const chunks = [];
  let lastProgress = 0;
  onProgress?.(lastProgress);
  for (let start = 0; start < pcm.length; start += frameSize * 2) {
    const count = Math.min(frameSize, (pcm.length - start) / 2);
    for (let i = 0; i < count; i++) {
      left[i] = pcm[start + i * 2];
      right[i] = pcm[start + i * 2 + 1];
    }
    const chunk = encoder.encodeBuffer(left.subarray(0, count), right.subarray(0, count));
    if (chunk.length) chunks.push(chunk);
    if (onProgress) {
      const percent = Math.floor((start + count * 2) * 100 / pcm.length);
      if (percent < 100 && percent >= lastProgress + 5) {
        lastProgress = percent;
        onProgress(percent);
      }
    }
  }
  chunks.push(encoder.flush());
  return new Blob(chunks).arrayBuffer();
}

function renderTune(core, tune, engine, midi) {
  const blockBuffer = core._malloc(block * 8);
  requirePlayback(blockBuffer);
  const source = renderer(core, engine, tune, blockBuffer, midi);
  const sampleScale = (source.gain ?? 1) * 32768;
  const duration = Math.min(source.duration > 0 ? source.duration : unknownLength, trackLimit);
  const frames = Math.ceil(duration * rate / 1000);
  const buffer = new ArrayBuffer(44 + frames * 4);
  const pcm = new Int16Array(buffer, 44);
  let offset = 0;
  while (offset < frames) {
    const length = Math.min(block, frames - offset);
    const rendered = source.render(length);
    if (!rendered) break;
    requirePlayback(rendered > 0 && rendered <= length);
    if (source.float) {
      const floats = new Float32Array(core.HEAPU8.buffer, blockBuffer, rendered * 2);
      for (let i = 0; i < floats.length; i++) pcm[offset * 2 + i] = Math.max(-32768, Math.min(32767, floats[i] * sampleScale));
    } else {
      pcm.set(new Int16Array(core.HEAPU8.buffer, blockBuffer, rendered * 2), offset * 2);
    }
    offset += rendered;
  }
  if (!offset) throw new Error("No audio was decoded");
  if (source.fade || duration === trackLimit) {
    const samples = offset * 2;
    const fadeSamples = Math.min(samples, rate * 3);
    for (let i = 0; i < fadeSamples; i++) pcm[samples - fadeSamples + i] *= (fadeSamples - i - 1) / fadeSamples;
  }
  return {buffer, pcm:pcm.subarray(0, offset * 2), limited:duration === trackLimit && offset === frames};
}

async function decodeTune(urls, engine) {
  const signal = AbortSignal.timeout(16000);
  const {default:createCore} = await import("./vendor/chip-player-js/chip-core.js");
  const midi = engine === "midi" ? import("./midi-renderer.js?v=1").then(async (module) => ({
    midiRenderer:module.midiRenderer, bank:await module.loadMidiSoundFont(),
  })) : null;
  let core;
  let lastError;
  for (const url of urls) {
    try {
      core ??= createCore();
      const [tune, decoder, instruments] = await Promise.all([readTune(url, signal), core, midi]);
      core = null;
      return renderTune(decoder, tune, engine, instruments);
    } catch (error) {
      signal.throwIfAborted();
      lastError = error;
    }
  }
  throw lastError || new Error("Chiptune file unavailable");
}

self.onmessage = async ({data:{urls, engine, format, wav}}) => {
  try {
    if (wav) {
      const buffer = await encodeMp3(waveSamples(wav), (progress) => self.postMessage({progress}));
      self.postMessage({buffer, size:buffer.byteLength, type:"audio/mpeg"}, [buffer]);
      return;
    }
    const {buffer, pcm, limited} = await decodeTune(urls, engine);
    if (format === "mp3") {
      const mp3 = await encodeMp3(pcm);
      self.postMessage({buffer:mp3, size:mp3.byteLength, type:"audio/mpeg", limited}, [mp3]);
    } else {
      waveHeader(buffer, pcm.byteLength);
      self.postMessage({buffer, size:44 + pcm.byteLength, type:"audio/wav", limited}, [buffer]);
    }
  } catch (error) {
    self.postMessage({error:error?.message || String(error)});
  }
};
