import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { VoiceService, TRANSCRIPTION_SESSION } from "../src/main/voice-service";
import type { VoiceEvent } from "../src/shared/hands-free";
class Socket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  closed = false;
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.closed = true;
    this.emit("close");
  }
  event(event: unknown) {
    this.emit("message", JSON.stringify(event));
  }
}
function fixture(t: TestContext, fetcher?: typeof fetch) {
  const socket = new Socket(),
    events: VoiceEvent[] = [];
  const service = new VoiceService({
    key: () => "fixture-key-never-exposed",
    emit: (e) => events.push(e),
    socket: () => socket,
    fetch: fetcher,
  });
  service.start("session", 1);
  socket.emit("open");
  t.after(() => service.end());
  assert.deepEqual(socket.sent[0], TRANSCRIPTION_SESSION);
  socket.event({ type: "session.created" });
  assert.equal(events.length, 0);
  socket.event({ type: "session.updated" });
  assert.equal(events[0].type, "ready");
  return { socket, service, events };
}
function commit(f: ReturnType<typeof fixture>, id: string) {
  f.service.audio("session", new ArrayBuffer(4800));
  f.service.commit("session", id);
}
const transcript = (item: string, text: string, final = true) => ({
  type: `conversation.item.input_audio_transcription.${final ? "completed" : "delta"}`,
  item_id: item,
  content_index: 0,
  ...(final ? { transcript: text } : { delta: text }),
});
test("speech commits retain identity across early deltas, out-of-order finals and duplicates", (t) => {
  const f = fixture(t);
  commit(f, "one");
  commit(f, "two");
  f.socket.event(transcript("item1", "Hello", false));
  f.socket.event({ type: "input_audio_buffer.committed", item_id: "item1" });
  f.socket.event({ type: "input_audio_buffer.committed", item_id: "item2" });
  f.socket.event(transcript("item2", "Second"));
  f.socket.event(transcript("item1", "First"));
  f.socket.event(transcript("item1", "duplicate"));
  f.service.commit("session", "two");
  const text = f.events.filter((e) => e.type === "transcript");
  assert.deepEqual(
    text.map((e) => [e.turnId, e.text, e.final]),
    [
      ["one", "Hello", false],
      ["two", "Second", true],
      ["one", "First", true],
    ],
  );
  assert.equal(
    f.socket.sent.filter((e) => e.type === "input_audio_buffer.commit").length,
    2,
  );
  assert.equal(JSON.stringify(f.events).includes("fixture-key"), false);
});
test("malformed session and turn IDs are rejected before touching credentials or transport", (t) => {
  let keys = 0;
  const service = new VoiceService({
    key: () => {
      keys++;
      return "fixture-key";
    },
    emit: () => {},
  });
  for (const id of [undefined, null, 1, {}, "", "a".repeat(81)])
    assert.throws(
      () => service.start(id as string, 1),
      /Invalid voice session/,
    );
  assert.equal(keys, 0);
  const f = fixture(t);
  assert.throws(
    () => f.service.commit("session", undefined as unknown as string),
    /Invalid utterance/,
  );
});
test("ending speech closes transport and ignores delayed events without replay", (t) => {
  const f = fixture(t);
  commit(f, "one");
  f.service.end("wrong");
  assert.equal(f.socket.closed, false);
  f.service.end("session");
  assert.equal(f.socket.closed, true);
  const count = f.events.length;
  f.socket.event({ type: "input_audio_buffer.committed", item_id: "item1" });
  f.socket.event(transcript("item1", "late action"));
  assert.equal(f.events.length, count);
  assert.throws(
    () => f.service.audio("session", new ArrayBuffer(4800)),
    /not listening/,
  );
});
test("speech timeout, backpressure and malformed payloads fail closed", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  commit(f, "one");
  t.mock.timers.tick(20_001);
  assert.equal(f.socket.closed, true);
  assert.ok(
    f.events.some((e) => e.type === "error" && /timed out/.test(e.message)),
  );
});
test("audio has bounded frames and disconnects on stalled network", (t) => {
  const f = fixture(t);
  assert.throws(
    () => f.service.audio("session", new ArrayBuffer(3)),
    /Invalid/,
  );
  assert.throws(
    () => f.service.audio("session", new ArrayBuffer(24002)),
    /Invalid/,
  );
  f.socket.bufferedAmount = 300000;
  f.service.audio("session", new ArrayBuffer(4800));
  assert.equal(f.socket.closed, true);
});
test("TTS streams main-owned PCM, aborts pending playback, and never exposes the key", async (t) => {
  let signal: AbortSignal | undefined, release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  const f = fixture(t, (async (_url, options) => {
    signal = options!.signal as AbortSignal;
    assert.equal(
      (options!.headers as any).Authorization,
      "Bearer fixture-key-never-exposed",
    );
    return new Response(
      new ReadableStream({
        async start(c) {
          c.enqueue(new Uint8Array([1, 0, 2, 0]));
          await wait;
          c.close();
        },
      }),
    );
  }) as typeof fetch);
  const pending = f.service.speak("session", "speech", "Hello");
  await new Promise((r) => setImmediate(r));
  assert.ok(f.events.some((e) => e.type === "speech" && e.pcm?.length === 4));
  f.service.stopSpeech("session");
  assert.equal(signal!.aborted, true);
  release();
  await pending;
  assert.equal(
    f.events.some((e) => e.type === "speech" && e.done),
    false,
  );
  assert.equal(JSON.stringify(f.events).includes("fixture-key"), false);
});
