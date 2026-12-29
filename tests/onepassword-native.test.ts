import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { spawn } from "node:child_process";
import {
  connectOnePasswordNative,
  discoverOnePasswordNativeHost,
  encodeNativeMessage,
  onePasswordNativeRejection,
  NativeMessageDecoder,
  NATIVE_MESSAGE_LIMIT,
  ONEPASSWORD_APP,
  ONEPASSWORD_EXTENSION_ORIGIN,
  ONEPASSWORD_NATIVE_HOST,
  type NativeHostDiscovery,
  type NativeHostProcess,
  type OnePasswordNativeOptions,
} from "../src/main/onepassword-native";

const helper = `${ONEPASSWORD_APP}/Contents/MacOS/1Password-BrowserSupport`;

test("native rejection classification only returns fixed codes for host verification notifications", () => {
  for (const [reason, expected] of [
    ["UnknownBrowser", "unknown-browser"],
    ["BrowserSignatureInvalid", "signature-invalid"],
    ["unexpected private detail", "verification-failed"],
  ]) {
    const notification = { type: "BrowserVerificationFailed", content: reason };
    assert.equal(
      onePasswordNativeRejection({
        type: "Notification",
        content: notification,
      }),
      expected,
    );
    assert.equal(
      onePasswordNativeRejection({
        type: "NotificationModern",
        content: { content: notification },
      }),
      expected,
    );
  }
  for (const message of [
    null,
    undefined,
    "BrowserVerificationFailed",
    {},
    { type: "Success", content: { type: "BrowserVerificationFailed" } },
    { type: "NotificationModern", content: null },
    {
      type: "NotificationModern",
      content: {
        content: { type: "LockStateChanged", content: "private account state" },
      },
    },
  ])
    assert.equal(onePasswordNativeRejection(message), undefined);
});
const manifest = () => ({
  name: ONEPASSWORD_NATIVE_HOST,
  type: "stdio",
  path: helper,
  allowed_origins: [ONEPASSWORD_EXTENSION_ORIGIN],
});
const options = (
  overrides: Partial<OnePasswordNativeOptions> = {},
): OnePasswordNativeOptions => ({
  enabled: true,
  backgroundCheck: false,
  origin: ONEPASSWORD_EXTENSION_ORIGIN,
  host: ONEPASSWORD_NATIVE_HOST,
  onMessage() {},
  onDisconnect() {},
  ...overrides,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function fakeChild(blockWrites = false) {
  const emitter = new EventEmitter();
  const stdout = new PassThrough(),
    stderr = new PassThrough();
  const writes: Buffer[] = [];
  const stdin = new Writable({
    write(chunk, _encoding, callback) {
      writes.push(Buffer.from(chunk));
      if (!blockWrites) callback();
    },
  });
  let kills = 0;
  const child = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    kill() {
      kills++;
      return true;
    },
  }) as unknown as NativeHostProcess;
  return { child, emitter, stdout, stderr, stdin, writes, kills: () => kills };
}
const hostDependencies = {
  discoverHost: async () => helper,
  verifyHost: async () => {},
};

test("native framing uses UTF-8 byte lengths and handles every fragmentation boundary", () => {
  const value = {
    title: "Grüße 🔑 日本語",
    empty: "",
    nested: [1, true, null],
  };
  const frame = encodeNativeMessage(value);
  assert.equal(frame.readUInt32LE(0), Buffer.byteLength(JSON.stringify(value)));
  for (let split = 1; split < frame.length; split++) {
    const decoder = new NativeMessageDecoder(),
      values: unknown[] = [];
    decoder.push(frame.subarray(0, split), (message) => values.push(message));
    assert.equal(values.length, 0);
    decoder.push(frame.subarray(split), (message) => values.push(message));
    decoder.finish();
    assert.deepEqual(values, [value]);
  }
  const decoder = new NativeMessageDecoder(),
    values: unknown[] = [];
  const coalesced = Buffer.concat([
    frame,
    encodeNativeMessage({ next: 2 }),
    encodeNativeMessage(null),
  ]);
  for (const byte of coalesced)
    decoder.push(Buffer.from([byte]), (value) => values.push(value));
  decoder.finish();
  assert.deepEqual(values, [value, { next: 2 }, null]);
  const combined: unknown[] = [];
  new NativeMessageDecoder().push(coalesced, (value) => combined.push(value));
  assert.deepEqual(combined, values);
});

test("native decoder rejects zero/oversized frames, malformed JSON/UTF-8 and truncation without echoing input", () => {
  const malformed = [
    Buffer.from([0, 0, 0, 0]),
    Buffer.from([1, 0, 16, 0]),
    Buffer.from([1, 0, 0, 0, 255]),
    Buffer.from([3, 0, 0, 0, 123, 110, 111]),
  ];
  for (const bytes of malformed) {
    const decoder = new NativeMessageDecoder();
    assert.throws(
      () => decoder.push(bytes, () => assert.fail("No invalid message")),
      /Invalid 1Password native message/,
    );
    assert.throws(() =>
      decoder.push(encodeNativeMessage({ valid: true }), () => {}),
    );
  }
  for (const bytes of [Buffer.from([2]), Buffer.from([9, 0, 0, 0, 123])]) {
    const decoder = new NativeMessageDecoder();
    decoder.push(bytes, () => assert.fail("No partial message"));
    assert.throws(() => decoder.finish(), /Invalid/);
  }
  assert.throws(
    () => encodeNativeMessage("x".repeat(NATIVE_MESSAGE_LIMIT)),
    /Invalid/,
  );
  assert.throws(() => encodeNativeMessage(undefined), /Invalid/);
  assert.throws(() => encodeNativeMessage(1n), /Invalid/);
  const cyclic: any = {};
  cyclic.self = cyclic;
  assert.throws(() => encodeNativeMessage(cyclic), /Invalid/);
});

test("discovery reads only the two Chrome manifests and validates origin, type, paths and executable", async () => {
  const read: string[] = [];
  const deps: NativeHostDiscovery = {
    home: "/Users/fixture",
    platform: "darwin",
    readManifest: async (path) => {
      read.push(path);
      return JSON.stringify(manifest());
    },
    realpath: async (path) => path,
    stat: async () => ({ isFile: () => true, mode: 0o755 }),
  };
  assert.equal(await discoverOnePasswordNativeHost(deps), helper);
  assert.deepEqual(read, [
    `/Library/Google/Chrome/NativeMessagingHosts/${ONEPASSWORD_NATIVE_HOST}.json`,
  ]);
  read.length = 0;
  assert.equal(
    await discoverOnePasswordNativeHost({
      ...deps,
      readManifest: async (path) => {
        read.push(path);
        if (path.startsWith("/Library")) throw Error("stale");
        return JSON.stringify(manifest());
      },
    }),
    helper,
  );
  assert.deepEqual(read, [
    `/Library/Google/Chrome/NativeMessagingHosts/${ONEPASSWORD_NATIVE_HOST}.json`,
    `/Users/fixture/Library/Application Support/Google/Chrome/NativeMessagingHosts/${ONEPASSWORD_NATIVE_HOST}.json`,
  ]);
  for (const patch of [
    { name: "other.host" },
    { type: "socket" },
    { allowed_origins: ["*"] },
    { allowed_origins: [ONEPASSWORD_EXTENSION_ORIGIN + "spoof"] },
    { path: "/tmp/helper" },
    { path: "relative/helper" },
    { path: `${ONEPASSWORD_APP}/../helper` },
    { path: `${ONEPASSWORD_APP}.evil/helper` },
  ]) {
    await assert.rejects(
      discoverOnePasswordNativeHost({
        ...deps,
        readManifest: async () => JSON.stringify({ ...manifest(), ...patch }),
      }),
      /Install 1Password/,
    );
  }
  await assert.rejects(
    discoverOnePasswordNativeHost({
      ...deps,
      realpath: async () => "/tmp/helper",
    }),
  );
  await assert.rejects(
    discoverOnePasswordNativeHost({
      ...deps,
      stat: async () => ({ isFile: () => true, mode: 0o644 }),
    }),
  );
  await assert.rejects(
    discoverOnePasswordNativeHost({
      ...deps,
      stat: async () => ({ isFile: () => false, mode: 0o755 }),
    }),
  );
  await assert.rejects(
    discoverOnePasswordNativeHost({ ...deps, platform: "win32" }),
    /macOS/,
  );
});

test("disabled, background or spoofed connections cannot discover, verify or spawn a helper", async () => {
  const unexpected = () => {
    assert.fail("No native work before authorization");
  };
  for (const patch of [
    { enabled: false },
    { backgroundCheck: true },
    { host: "evil.host" },
    { origin: "https://1password.com/" },
    { origin: ONEPASSWORD_EXTENSION_ORIGIN + "page.html" },
    { origin: "chrome-extension://other/" },
    { signal: AbortSignal.abort() },
  ]) {
    await assert.rejects(
      connectOnePasswordNative(options(patch), {
        discoverHost: unexpected,
        verifyHost: unexpected,
        spawnHost: unexpected,
      }),
    );
  }
});

test("verification precedes spawn; signature failures are sanitized and aborted setup never spawns", async () => {
  let spawned = false;
  await assert.rejects(
    connectOnePasswordNative(options(), {
      discoverHost: async () => helper,
      verifyHost: async () => {
        throw Error("secret path or output");
      },
      spawnHost: () => {
        spawned = true;
        throw Error();
      },
    }),
    (error: Error) => !error.message.includes("secret"),
  );
  assert.equal(spawned, false);
  const pending = deferred<void>(),
    controller = new AbortController();
  const connection = connectOnePasswordNative(
    options({ signal: controller.signal }),
    {
      discoverHost: async () => helper,
      verifyHost: () => pending.promise,
      spawnHost: () => {
        spawned = true;
        throw Error();
      },
    },
  );
  controller.abort();
  await assert.rejects(connection);
  pending.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(spawned, false);
  await assert.rejects(
    connectOnePasswordNative(options(), {
      ...hostDependencies,
      discoverHost: () => new Promise(() => {}),
      setupTimeoutMs: 5,
      spawnHost: () => assert.fail("Setup timed out"),
    }),
  );
});

test("native transport fixes argv, cleans the environment, drains stderr and disconnects once", async () => {
  const fixture = fakeChild(),
    received: unknown[] = [],
    disconnected: unknown[] = [];
  let verified = false;
  const connection = await connectOnePasswordNative(
    options({
      onMessage: (message) => received.push(message),
      onDisconnect: (reason) => disconnected.push(reason),
    }),
    {
      ...hostDependencies,
      verifyHost: async () => {
        verified = true;
      },
      spawnHost: (file, args, settings) => {
        assert.ok(verified);
        assert.equal(file, helper);
        assert.deepEqual(args, [ONEPASSWORD_EXTENSION_ORIGIN]);
        assert.equal(settings.shell, false);
        assert.deepEqual(Object.keys(settings.env).sort(), [
          "HOME",
          "LANG",
          "PATH",
          "TMPDIR",
        ]);
        assert.equal(settings.env.PATH, "/usr/bin:/bin:/usr/sbin:/sbin");
        return fixture.child;
      },
    },
  );
  connection.postMessage({ value: "🔑" });
  fixture.stdout.write(
    Buffer.concat([
      encodeNativeMessage({ ok: 1 }),
      encodeNativeMessage({ ok: 2 }),
    ]),
  );
  fixture.stderr.write("Never log a secret from stderr");
  assert.deepEqual(received, [{ ok: 1 }, { ok: 2 }]);
  assert.equal(
    fixture.writes[0].readUInt32LE(0),
    Buffer.byteLength(JSON.stringify({ value: "🔑" })),
  );
  connection.disconnect();
  connection.disconnect();
  fixture.emitter.emit("exit", 0);
  assert.equal(connection.connected, false);
  assert.deepEqual(disconnected, [undefined]);
  assert.equal(fixture.kills(), 1);
  assert.throws(() => connection.postMessage({ after: "close" }), /closed/);
});

test("transport bounds backpressure and closes on invalid messages, errors, timeout and cancellation", async () => {
  const fixture = fakeChild(true);
  const connection = await connectOnePasswordNative(options(), {
    ...hostDependencies,
    spawnHost: () => fixture.child,
    maxPendingBytes: 24,
  });
  connection.postMessage("abcdefghij");
  assert.throws(() => connection.postMessage("abcdefghij"), /queue is full/);
  assert.equal(connection.connected, false);
  for (const trigger of [
    "malformed",
    "truncated",
    "process-error",
    "stream-error",
    "timeout",
    "abort",
    "lifetime",
  ] as const) {
    const fixture = fakeChild(),
      done = deferred<string | undefined>(),
      controller = new AbortController();
    const connection = await connectOnePasswordNative(
      options({ signal: controller.signal, onDisconnect: done.resolve }),
      {
        ...hostDependencies,
        spawnHost: () => fixture.child,
        handshakeTimeoutMs: trigger === "timeout" ? 5 : 1000,
        lifetimeMs: trigger === "lifetime" ? 5 : 1000,
      },
    );
    if (trigger === "malformed")
      fixture.stdout.write(Buffer.from([255, 255, 255, 255]));
    if (trigger === "truncated") {
      fixture.stdout.write(Buffer.from([9, 0, 0, 0, 123]));
      fixture.stdout.end();
    }
    if (trigger === "process-error")
      fixture.emitter.emit("error", Error("do not expose this"));
    if (trigger === "stream-error")
      fixture.stdin.emit("error", Error("do not expose this"));
    if (trigger === "abort") controller.abort();
    // Keep a test timer alive while the production timeout correctly uses unref().
    const guard = setTimeout(
      () => assert.fail("Native connection never closed"),
      1000,
    );
    const reason = await done.promise;
    clearTimeout(guard);
    assert.ok(reason && !reason.includes("do not expose"));
    assert.equal(connection.connected, false);
    assert.equal(fixture.kills(), 1);
  }
});

test(
  "fixture subprocess round-trips Unicode and fragmented/coalesced responses without touching 1Password",
  { timeout: 5000 },
  async () => {
    const done = deferred<unknown[]>(),
      received: unknown[] = [];
    const fixtureCode = `let input=Buffer.alloc(0);process.stdin.on('data',chunk=>{input=Buffer.concat([input,chunk]);if(input.length<4||input.length<4+input.readUInt32LE(0))return;const value=JSON.parse(input.subarray(4).toString());const encode=value=>{const body=Buffer.from(JSON.stringify(value));const header=Buffer.alloc(4);header.writeUInt32LE(body.length);return Buffer.concat([header,body]);};const frames=Buffer.concat([encode(value),encode({second:true})]);process.stdout.write(frames.subarray(0,2));setTimeout(()=>process.stdout.write(frames.subarray(2,7)),5);setTimeout(()=>process.stdout.write(frames.subarray(7)),10);});`;
    const connection = await connectOnePasswordNative(
      options({
        onMessage: (message) => {
          received.push(message);
          if (received.length === 2) done.resolve(received);
        },
      }),
      {
        ...hostDependencies,
        spawnHost: (_file, _args, settings) =>
          spawn(process.execPath, ["-e", fixtureCode], settings),
      },
    );
    try {
      const value = { username: "dummy-🔑-日本語", password: "dummy-only" };
      connection.postMessage(value);
      assert.deepEqual(await done.promise, [value, { second: true }]);
    } finally {
      connection.disconnect();
    }
  },
);
