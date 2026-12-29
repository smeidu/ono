import { t as uiText } from "./i18n";
/** 100 ms PCM frames, with an adaptive noise floor, pre-roll and bounded turns. */
export class VoiceEndpoint {
  private noise = 0.003;
  private pre: ArrayBuffer[] = [];
  private onset = 0;
  private silence = 0;
  private frames = 0;
  active = false;
  reset() {
    this.pre = [];
    this.onset = 0;
    this.silence = 0;
    this.frames = 0;
    this.active = false;
  }
  frame(pcm: ArrayBuffer, rms: number) {
    const speech = rms > Math.max(0.012, this.noise * 3.5);
    if (!this.active) {
      this.pre.push(pcm);
      if (this.pre.length > 4) this.pre.shift();
      this.onset = speech ? this.onset + 1 : 0;
      if (!speech) this.noise = this.noise * 0.97 + Math.min(rms, 0.025) * 0.03;
      if (this.onset < 2)
        return { start: false, end: false, audio: [] as ArrayBuffer[] };
      this.active = true;
      this.frames = this.pre.length;
      this.silence = 0;
      const audio = this.pre;
      this.pre = [];
      return { start: true, end: false, audio };
    }
    this.frames++;
    this.silence = speech ? 0 : this.silence + 1;
    const end = this.silence >= 7 || this.frames >= 220;
    if (end) this.reset();
    return { start: false, end, audio: [pcm] };
  }
}
export function conciseSpeech(text: string) {
  return text
    .replace(/```[\s\S]*?```/g, uiText(" Code is in the conversation. "))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, uiText("the linked page"))
    .replace(/[#*_`>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1100);
}
