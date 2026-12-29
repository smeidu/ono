import { WebSocket } from "ws";
import type { VoiceEvent } from "../shared/hands-free";

export const TRANSCRIPTION_SESSION = {
  type: "session.update",
  session: {
    type: "transcription",
    audio: {
      input: {
        format: { type: "audio/pcm", rate: 24000 },
        transcription: { model: "gpt-live-transcribe", delay: "low" },
        turn_detection: null,
      },
    },
  },
};
interface Socket {
  readyState: number;
  bufferedAmount: number;
  on(name: string, callback: (...args: any[]) => void): unknown;
  send(value: string): void;
  close(): void;
}
type Pending = { id: string; timer: ReturnType<typeof setTimeout> };
type Session = {
  id: string;
  socket: Socket;
  ready: boolean;
  bytes: number;
  pending: Pending[];
  items: Map<string, Pending>;
  early: Map<string, any[]>;
  transcripts: Map<string, string>;
  done: Set<string>;
  commits: Set<string>;
  timer: ReturnType<typeof setTimeout>;
  startup: ReturnType<typeof setTimeout>;
  speech?: AbortController;
};
/** Main-owned credentials and transport. No audio is written to disk or replayed. */
export class VoiceService {
  private session?: Session;
  constructor(
    private options: {
      key(): string;
      emit(event: VoiceEvent): void;
      socket?: (key: string) => Socket;
      fetch?: typeof fetch;
    },
  ) {}
  private emit(
    session: Session,
    event: Omit<VoiceEvent, "sessionId"> | Record<string, unknown>,
  ) {
    if (this.session === session)
      this.options.emit({ sessionId: session.id, ...event } as VoiceEvent);
  }
  private fail(session: Session, message: string) {
    if (this.session !== session) return;
    this.emit(session, { type: "error", message });
    this.end(session.id, message);
  }
  start(id: string, minutes: number) {
    if (typeof id !== "string" || !/^[-\w]{1,80}$/.test(id))
      throw Error("Invalid voice session");
    if (this.session?.id === id) return;
    this.end();
    const key = this.options.key();
    const socket =
      this.options.socket?.(key) ??
      new WebSocket("wss://api.openai.com/v1/realtime?intent=transcription", {
        headers: { Authorization: `Bearer ${key}` },
        handshakeTimeout: 12000,
        maxPayload: 512_000,
      });
    const s: Session = {
      id,
      socket,
      ready: false,
      bytes: 0,
      pending: [],
      items: new Map(),
      early: new Map(),
      transcripts: new Map(),
      done: new Set(),
      commits: new Set(),
      timer: setTimeout(
        () =>
          this.end(id, "Session time limit reached. Start again when ready."),
        Math.max(1, Math.min(30, minutes)) * 60000,
      ),
      startup: setTimeout(
        () =>
          this.fail(
            s,
            "Speech connection timed out. Check your connection and start again.",
          ),
        15000,
      ),
    };
    this.session = s;
    socket.on("open", () => {
      if (this.session === s)
        socket.send(JSON.stringify(TRANSCRIPTION_SESSION));
    });
    socket.on("message", (data) => {
      if (this.session !== s) return;
      try {
        this.event(s, JSON.parse(String(data)));
      } catch {
        this.fail(
          s,
          "The speech service sent an invalid response. Start a new session.",
        );
      }
    });
    socket.on("error", () =>
      this.fail(
        s,
        "Could not connect to OpenAI speech. Check the API key, model access and network.",
      ),
    );
    socket.on("close", () =>
      this.fail(
        s,
        "Speech connection closed. Your submitted tasks continue; restart voice when ready.",
      ),
    );
  }
  private event(s: Session, e: any) {
    if (
      e.type === "session.updated" ||
      e.type === "transcription_session.updated"
    ) {
      if (!s.ready) {
        s.ready = true;
        clearTimeout(s.startup);
        this.emit(s, { type: "ready" });
      }
      return;
    }
    if (
      e.type === "error" ||
      e.type === "conversation.item.input_audio_transcription.failed"
    ) {
      this.fail(
        s,
        "Speech recognition failed. Check OpenAI speech access and retry the unsent request.",
      );
      return;
    }
    if (e.type === "input_audio_buffer.committed") {
      if (
        typeof e.item_id !== "string" ||
        s.items.has(e.item_id) ||
        s.done.has(e.item_id)
      )
        return;
      const pending = s.pending.shift();
      if (!pending)
        return this.fail(
          s,
          "Speech turn order changed. Please start a fresh session.",
        );
      s.items.set(e.item_id, pending);
      const early = s.early.get(e.item_id) ?? [];
      s.early.delete(e.item_id);
      for (const event of early) this.event(s, event);
      return;
    }
    if (
      ![
        "conversation.item.input_audio_transcription.delta",
        "conversation.item.input_audio_transcription.completed",
      ].includes(e.type) ||
      typeof e.item_id !== "string" ||
      e.content_index !== 0 ||
      s.done.has(e.item_id)
    )
      return;
    const pending = s.items.get(e.item_id);
    if (!pending) {
      // Deltas may precede the commit acknowledgment. Never assign them by completion order.
      if (!s.early.has(e.item_id) && s.early.size >= 4)
        return this.fail(
          s,
          "Too many unconfirmed speech turns. Start a fresh session.",
        );
      const events = s.early.get(e.item_id) ?? [];
      if (events.length >= 200)
        return this.fail(s, "Speech turn exceeded the caption limit.");
      events.push(e);
      s.early.set(e.item_id, events);
      return;
    }
    const final = e.type.endsWith(".completed");
    const text = final
      ? e.transcript
      : (s.transcripts.get(e.item_id) ?? "") + String(e.delta ?? "");
    if (typeof text !== "string" || text.length > 12000)
      return this.fail(s, "Speech turn is too long. Try a shorter request.");
    s.transcripts.set(e.item_id, text);
    this.emit(s, { type: "transcript", turnId: pending.id, text, final });
    if (final) {
      clearTimeout(pending.timer);
      s.items.delete(e.item_id);
      s.transcripts.delete(e.item_id);
      s.done.add(e.item_id);
    }
  }
  audio(id: string, value: unknown) {
    const s = this.session;
    if (!s || s.id !== id || !s.ready)
      throw Error("Voice session is not listening");
    if (
      !(value instanceof ArrayBuffer) ||
      value.byteLength > 24000 ||
      value.byteLength % 2
    )
      throw Error("Invalid microphone frame");
    if (s.socket.bufferedAmount > 256000) {
      this.fail(s, "The speech connection is too slow. Capture stopped.");
      return;
    }
    s.bytes += value.byteLength;
    if (s.bytes > 48000 * 30) {
      this.fail(s, "Please use speech turns shorter than 30 seconds.");
      return;
    }
    s.socket.send(
      JSON.stringify({
        type: "input_audio_buffer.append",
        audio: Buffer.from(value).toString("base64"),
      }),
    );
  }
  commit(id: string, turnId: string) {
    const s = this.session;
    if (!s || s.id !== id || !s.ready)
      throw Error("Voice session is not listening");
    if (typeof turnId !== "string" || !/^[-\w]{1,80}$/.test(turnId))
      throw Error("Invalid utterance");
    if (s.commits.has(turnId)) return;
    if (s.bytes < 4800) throw Error("The utterance was too short");
    if (s.pending.length + s.items.size >= 4 || s.commits.size >= 1000) {
      this.fail(s, "Speech is still being transcribed. Start a fresh session.");
      return;
    }
    s.commits.add(turnId);
    s.bytes = 0;
    s.pending.push({
      id: turnId,
      timer: setTimeout(
        () =>
          this.fail(
            s,
            "Transcription timed out. The request was not sent automatically.",
          ),
        20000,
      ),
    });
    s.socket.send(
      JSON.stringify({ type: "input_audio_buffer.commit", event_id: turnId }),
    );
  }
  async speak(id: string, speechId: string, text: string) {
    const s = this.session;
    if (!s || s.id !== id || !s.ready) return;
    if (
      typeof speechId !== "string" ||
      !/^[-\w]{1,80}$/.test(speechId) ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 1600
    )
      throw Error("Invalid spoken response");
    s.speech?.abort();
    const controller = new AbortController();
    s.speech = controller;
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await (this.options.fetch ?? fetch)(
        "https://api.openai.com/v1/audio/speech",
        {
          method: "POST",
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${this.options.key()}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-4o-mini-tts",
            voice: "marin",
            input: text,
            response_format: "pcm",
            instructions:
              "Speak naturally and calmly, in the language of the supplied text.",
          }),
        },
      );
      if (!response.ok || !response.body)
        throw Error(
          "Speech playback is unavailable. The written answer is still here.",
        );
      const reader = response.body.getReader();
      let bytes = 0;
      try {
        while (true) {
          const result = await reader.read();
          if (controller.signal.aborted || this.session !== s) break;
          if (result.done) break;
          bytes += result.value.byteLength;
          if (bytes > 6_000_000)
            throw Error("Spoken answer exceeded the audio limit.");
          this.emit(s, {
            type: "speech",
            speechId,
            pcm: result.value,
            done: false,
          });
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      if (!controller.signal.aborted)
        this.emit(s, { type: "speech", speechId, done: true });
    } catch {
      if (!controller.signal.aborted)
        this.emit(s, {
          type: "speech",
          speechId,
          done: true,
          error:
            "Speech playback is unavailable. Read the answer in the conversation.",
        });
    } finally {
      clearTimeout(timer);
      if (s.speech === controller) s.speech = undefined;
    }
  }
  stopSpeech(id: string) {
    if (this.session?.id === id) {
      this.session.speech?.abort();
      this.session.speech = undefined;
    }
  }
  end(id?: string, reason = "Voice ended") {
    const s = this.session;
    if (!s || (id && id !== s.id)) return;
    this.emit(s, { type: "ended", reason });
    this.session = undefined;
    clearTimeout(s.timer);
    clearTimeout(s.startup);
    s.speech?.abort();
    for (const p of [...s.pending, ...s.items.values()]) clearTimeout(p.timer);
    s.socket.close();
    s.early.clear();
    s.transcripts.clear();
  }
}
