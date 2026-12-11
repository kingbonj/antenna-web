import parseMidi from "./vendor/midi-file/parse.mjs";

const soundFont = new URL("./vendor/timgm6mb/TimGM6mb.sf2?v=1", import.meta.url);
const defaultTempo = 500000;
const channelEvents = new Set(["noteOn", "noteOff", "programChange", "controller", "pitchBend", "channelAftertouch"]);

export async function loadMidiSoundFont() {
  const response = await fetch(soundFont, {signal:AbortSignal.timeout(25000)});
  if (!response.ok) throw new Error("The MIDI SoundFont could not be loaded");
  return new Uint8Array(await response.arrayBuffer());
}

function standardMidi(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.byteLength < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x524d4944) return data;
  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (length > view.byteLength - start) break;
    if (view.getUint32(offset) === 0x64617461) return data.subarray(start, start + length);
    offset = start + length + (length % 2);
  }
  throw new Error("The RIFF MIDI file has no complete data chunk");
}

function resetMessage(event) {
  return event.type === "sysEx" && event.data[0] === 0x7e && event.data[2] === 9 &&
    (event.data[3] === 1 || event.data[3] === 3);
}

function scheduleMidi(data, rate, limit) {
  const {header, tracks} = parseMidi(standardMidi(data));
  const fps = header.framesPerSecond === 29 ? 30000 / 1001 : header.framesPerSecond;
  const ticksPerSecond = fps * header.ticksPerFrame;
  if (!tracks.length || header.format > 2 || !(header.ticksPerBeat > 0 || ticksPerSecond > 0)) {
    throw new Error("Unsupported MIDI timing or track layout");
  }
  const tail = Math.ceil(rate * 0.75);
  const maxFrames = Math.ceil(limit * rate / 1000);
  const scheduled = [];
  let start = 0;
  let hasNotes = false;
  for (const sequence of header.format === 2 ? tracks.map((track) => [track]) : [tracks]) {
    const events = [];
    let endTick = 0;
    for (const track of sequence) {
      let tick = 0;
      for (const event of track) {
        tick += event.deltaTime;
        if (channelEvents.has(event.type) || event.type === "setTempo" || resetMessage(event)) events.push({tick, event});
      }
      endTick = Math.max(endTick, tick);
    }
    if (!events.some(({event}) => event.type === "noteOn")) continue;
    hasNotes = true;
    events.sort((a, b) => a.tick - b.tick);
    let tempo = defaultTempo;
    let tick = 0;
    let frame = start;
    const framesPerTick = () => ticksPerSecond ? rate / ticksPerSecond : tempo * rate / (header.ticksPerBeat * 1000000);
    scheduled.push({frame:start, event:{type:"reset"}});
    for (const entry of events) {
      frame += (entry.tick - tick) * framesPerTick();
      tick = entry.tick;
      if (frame >= maxFrames) return {events:scheduled, duration:limit};
      const {event} = entry;
      if (event.type === "setTempo") tempo = event.microsecondsPerBeat || tempo;
      else scheduled.push({frame:Math.round(frame), event});
    }
    const endFrame = Math.ceil(frame + (endTick - tick) * framesPerTick());
    scheduled.push({frame:endFrame, event:{type:"release"}});
    start = endFrame + tail;
    if (start >= maxFrames) return {events:scheduled, duration:limit};
  }
  if (!hasNotes) throw new Error("The MIDI file contains no playable notes");
  return {events:scheduled, duration:start * 1000 / rate};
}

function sendEvent(core, event) {
  const channel = event.channel;
  switch (event.type) {
    case "noteOn": core._tp_note_on(channel, event.noteNumber, event.velocity); break;
    case "noteOff": core._tp_note_off(channel, event.noteNumber); break;
    case "programChange": core._tp_program_change(channel, event.programNumber); break;
    case "controller": core._tp_control_change(channel, event.controllerType, event.value); break;
    case "pitchBend": core._tp_pitch_bend(channel, event.value + 8192); break;
    case "channelAftertouch": core._tp_channel_pressure(channel, event.amount); break;
    case "release":
      for (let i = 0; i < 16; i++) {
        core._tp_control_change(i, 64, 0);
        core._tp_control_change(i, 66, 0);
      }
      core._tp_panic();
      break;
    case "reset":
    case "sysEx":
      core._tp_set_ch10_melodic(0);
      core._tp_reset();
      break;
  }
}

export function midiRenderer(core, data, bank, rate, buffer, limit) {
  const {events, duration} = scheduleMidi(data, rate, limit);
  core._tp_init(rate);
  const path = "/TimGM6mb.sf2";
  core.FS.writeFile(path, bank);
  if (core.ccall("tp_load_soundfont", "number", ["string"], [path]) < 0) throw new Error("The MIDI SoundFont is invalid");
  core.FS.unlink(path);
  let frame = 0;
  let index = 0;
  // Leave headroom for dense MIDI arrangements before writing 16-bit PCM.
  return {duration, float:true, gain:0.6, render(frames) {
    const start = frame;
    const end = start + frames;
    while (frame < end) {
      while (events[index]?.frame <= frame) sendEvent(core, events[index++].event);
      const next = Math.min(end, events[index]?.frame ?? end);
      core._tp_render(buffer + (frame - start) * 8, (next - frame) * 2);
      frame = next;
    }
    return frames;
  }};
}
