import workletURL from "./capture-worklet.js?no-inline&url";
export async function captureMicrophone(
  deviceId: string,
  onFrame: (pcm: ArrayBuffer, rms: number) => void,
  onLost: () => void,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
  if (signal.aborted) {
    stream.getTracks().forEach((t) => t.stop());
    signal.throwIfAborted();
  }
  const context = new AudioContext();
  let stopped = false;
  const release = () => {
    if (stopped) return;
    stopped = true;
    stream.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    void context.close().catch(() => {});
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    await context.audioWorklet.addModule(workletURL);
    signal.throwIfAborted();
    const source = context.createMediaStreamSource(stream);
    const processor = new AudioWorkletNode(context, "ono-capture");
    const silence = context.createGain();
    silence.gain.value = 0;
    source.connect(processor);
    processor.connect(silence);
    silence.connect(context.destination);
    processor.port.onmessage = ({ data }) => onFrame(data.pcm, data.rms);
    for (const track of stream.getTracks()) track.onended = onLost;
    await context.resume();
    return () => {
      processor.port.onmessage = null;
      processor.disconnect();
      source.disconnect();
      silence.disconnect();
      signal.removeEventListener("abort", release);
      release();
    };
  } catch (error) {
    signal.removeEventListener("abort", release);
    release();
    throw error;
  }
}
/** Streaming PCM playback. Speaking state comes from the audio clock and analyzer. */
export class SpeechPlayback {
  private context?: AudioContext;
  private analyser?: AnalyserNode;
  private sources = new Set<AudioBufferSourceNode>();
  private next = 0;
  private odd?: number;
  private speechId = "";
  private frame = 0;
  constructor(private activity: (active: boolean, level: number) => void) {}
  async prepare() {
    if (!this.context || this.context.state === "closed") {
      this.context = new AudioContext();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.connect(this.context.destination);
    }
    await this.context.resume();
  }
  begin(id: string) {
    this.stop();
    this.speechId = id;
  }
  append(id: string, chunk: Uint8Array) {
    if (id !== this.speechId || !this.context || !this.analyser) return;
    let bytes = chunk;
    if (this.odd !== undefined) {
      bytes = new Uint8Array(chunk.length + 1);
      bytes[0] = this.odd;
      bytes.set(chunk, 1);
      this.odd = undefined;
    }
    if (bytes.length % 2) this.odd = bytes[bytes.length - 1];
    const length = Math.floor(bytes.length / 2);
    if (!length) return;
    const buffer = this.context.createBuffer(1, length, 24000),
      samples = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, length * 2);
    for (let i = 0; i < length; i++)
      samples[i] = view.getInt16(i * 2, true) / 32768;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
    };
    const at = Math.max(this.next, this.context.currentTime + 0.025);
    this.next = at + buffer.duration;
    source.start(at);
    if (!this.frame) this.meter();
  }
  private meter = () => {
    if (!this.sources.size || !this.analyser) {
      this.frame = 0;
      this.activity(false, 0);
      return;
    }
    const samples = new Float32Array(256);
    this.analyser.getFloatTimeDomainData(samples);
    this.activity(
      true,
      Math.sqrt(samples.reduce((a, b) => a + b * b, 0) / samples.length),
    );
    this.frame = requestAnimationFrame(this.meter);
  };
  stop() {
    this.speechId = "";
    this.odd = undefined;
    this.next = 0;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {}
      source.disconnect();
    }
    this.sources.clear();
    this.activity(false, 0);
  }
  close() {
    this.stop();
    void this.context?.close();
    this.context = undefined;
  }
}
