let audioContext;
let worklet;

export function prepareChipOutput() {
  if (!window.AudioContext || !window.AudioWorkletNode) return Promise.resolve(null);
  try {
    audioContext ??= new AudioContext({sampleRate:44100});
    if (audioContext.sampleRate !== 44100 || !audioContext.audioWorklet) return Promise.resolve(null);
    worklet ??= audioContext.audioWorklet.addModule(new URL("./chip-output.js?v=1", import.meta.url));
    // Resume during the Play gesture. Loading the module can continue asynchronously.
    void audioContext.resume().catch(() => {});
    return worklet.then(() => audioContext.state === "running" ? audioContext : null).catch(() => null);
  } catch { return Promise.resolve(null); }
}

export function connectChipOutput(context, stream, onPosition, onEnd, onError) {
  const node = new AudioWorkletNode(context, "antenna-chip-output", {outputChannelCount:[2]});
  const gain = context.createGain();
  node.connect(gain).connect(context.destination);
  const session = {duration:stream.duration, currentTime:0, playing:false, ended:false,
    volume(value) { gain.gain.value = value; },
    async play() {
      await context.resume();
      session.playing = true;
      node.port.postMessage({playing:true});
    },
    pause() {
      session.playing = false;
      node.port.postMessage({playing:false});
    },
    close() {
      session.pause();
      node.port.close();
      node.disconnect();
      gain.disconnect();
      stream.close();
    },
  };
  stream.listen((data) => {
    if (data.samples) node.port.postMessage(data, [data.samples.buffer]);
    else if (data.error) onError();
    else if (data.end) node.port.postMessage({end:true});
  });
  node.port.onmessage = ({data}) => {
    if (data.pull) stream.pull();
    if (data.position !== undefined) {
      session.currentTime = data.position;
      onPosition();
    }
    if (data.ended) {
      session.ended = true;
      session.playing = false;
      onEnd();
    }
  };
  for (let i = 0; i < 8; i++) stream.pull();
  return session;
}
