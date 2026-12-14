class ChipOutput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.frames = 0;
    this.reported = 0;
    this.playing = false;
    this.ended = false;
    this.port.onmessage = ({data}) => {
      if (data.samples) this.queue.push(data.samples);
      else if (data.end) this.ended = true;
      else if (typeof data.playing === "boolean") this.playing = data.playing;
    };
  }

  process(_inputs, [output]) {
    if (!this.playing) return true;
    const [left, right] = output;
    for (let index = 0; index < left.length && this.queue.length; index++) {
      const current = this.queue[0];
      left[index] = current[this.offset++] / 32768;
      right[index] = current[this.offset++] / 32768;
      this.frames++;
      if (this.offset === current.length) {
        this.offset = 0;
        this.queue.shift();
        if (!this.ended) this.port.postMessage({pull:true});
      }
    }
    if (this.frames - this.reported > sampleRate / 5) {
      this.reported = this.frames;
      this.port.postMessage({position:this.frames / sampleRate});
    }
    if (this.ended && !this.queue.length) {
      this.playing = false;
      this.port.postMessage({ended:true, position:this.frames / sampleRate});
    }
    return true;
  }
}

registerProcessor("antenna-chip-output", ChipOutput);
