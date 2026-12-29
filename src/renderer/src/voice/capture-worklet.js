// Bundled AudioWorklet: resample the actual device clock to mono 24 kHz PCM16.
class ONOCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = [];
    this.position = 0;
    this.output = [];
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) this.samples.push(sample);
    const ratio = sampleRate / 24000;
    while (this.position + 1 < this.samples.length) {
      const i = Math.floor(this.position),
        f = this.position - i;
      this.output.push(this.samples[i] * (1 - f) + this.samples[i + 1] * f);
      this.position += ratio;
      if (this.output.length === 2400) {
        const pcm = new Int16Array(2400);
        let energy = 0;
        for (let k = 0; k < 2400; k++) {
          const v = Math.max(-1, Math.min(1, this.output[k]));
          energy += v * v;
          pcm[k] = Math.round(v * (v < 0 ? 32768 : 32767));
        }
        this.port.postMessage(
          { pcm: pcm.buffer, rms: Math.sqrt(energy / 2400) },
          [pcm.buffer],
        );
        this.output = [];
      }
    }
    const consumed = Math.floor(this.position);
    this.samples.splice(0, consumed);
    this.position -= consumed;
    return true;
  }
}
registerProcessor("ono-capture", ONOCapture);
