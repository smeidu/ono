import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import sharp from "sharp";
import { BannerProcesses, type ImageProcess } from "../src/main/banner-process";
import { defaultOperations, composeBanner } from "../src/main/banner";

const until = async (predicate: () => boolean) => {
  const end = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("Worker condition timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const source = () =>
  sharp({
    create: { width: 5000, height: 4000, channels: 3, background: "#628da2" },
  })
    .png()
    .toBuffer();
function fixture(t: TestContext) {
  const children: ImageProcess[] = [];
  const stopped: number[] = [];
  let pause = false;
  const pool = new BannerProcesses(() => {
    const child = fork(resolve("src/main/banner-worker.ts"), [], {
      execArgv: ["--import", "tsx"],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const port = new EventEmitter() as ImageProcess;
    Object.defineProperty(port, "pid", {
      get: () =>
        child.exitCode === null && child.signalCode === null
          ? child.pid
          : undefined,
    });
    port.postMessage = (value) => {
      child.send(value as any);
    };
    child.on("spawn", () => port.emit("spawn"));
    child.on("message", (message: any) => {
      if (pause && message.type === "processing") {
        process.kill(child.pid!, "SIGSTOP");
        stopped.push(child.pid!);
      }
      port.emit("message", message);
    });
    child.on("error", (error) => port.emit("error", error));
    child.on("close", (code) => port.emit("exit", code));
    children.push(port);
    return port;
  });
  t.after(() => pool.dispose());
  return {
    pool,
    children,
    stopped,
    pause: (value: boolean) => {
      pause = value;
    },
  };
}

test("dedicated image process produces the same PNG and validated source metadata", async (t) => {
  const f = fixture(t),
    bytes = await source();
  const op = {
    ...defaultOperations,
    width: 480,
    height: 240,
    title: "Original & <title>",
  };
  const expected = await composeBanner(bytes, op);
  const result = await f.pool.compose(bytes, op, new AbortController().signal);
  assert.deepEqual(result.png, expected);
  assert.deepEqual(result.metadata, {
    width: 5000,
    height: 4000,
    format: "png",
  });
  assert.equal(
    f.children[0].pid,
    undefined,
    "success is released only after child exit",
  );
});

test("Stop terminates suspended native composition, cancels queued work, and permits fresh work", async (t) => {
  const f = fixture(t),
    bytes = await source();
  f.pause(true);
  const a = new AbortController(),
    b = new AbortController(),
    queued = new AbortController();
  const op = { ...defaultOperations, width: 4096, height: 4096 };
  const first = assert.rejects(f.pool.compose(bytes, op, a.signal), {
    name: "AbortError",
  });
  const second = assert.rejects(f.pool.compose(bytes, op, b.signal), {
    name: "AbortError",
  });
  await until(() => f.stopped.length === 2);
  const pending = assert.rejects(f.pool.compose(bytes, op, queued.signal), {
    name: "AbortError",
  });
  queued.abort();
  await pending;
  assert.equal(f.children.length, 2, "cancelled queue entry never spawns");
  const start = Date.now();
  a.abort();
  b.abort();
  await Promise.all([first, second]);
  assert.ok(
    Date.now() - start < 2000,
    "SIGKILL releases even suspended processes",
  );
  for (const pid of f.stopped) assert.throws(() => process.kill(pid, 0));
  f.pause(false);
  const result = await f.pool.compose(
    bytes,
    defaultOperations,
    new AbortController().signal,
  );
  assert.equal((await sharp(result.png).metadata()).width, 1600);
  assert.equal(f.children.length, 3);
});

test("decoder rejection and a killed worker cannot produce a successful image; retry works", async (t) => {
  const f = fixture(t),
    bytes = await source();
  await assert.rejects(
    f.pool.compose(
      Buffer.from("damaged image"),
      defaultOperations,
      new AbortController().signal,
    ),
    /Image processing failed/,
  );
  f.pause(true);
  const pending = assert.rejects(
    f.pool.compose(
      bytes,
      { ...defaultOperations, width: 4096, height: 4096 },
      new AbortController().signal,
    ),
    /Image processing failed/,
  );
  await until(() => f.stopped.length === 1);
  process.kill(f.stopped[0], "SIGKILL");
  await pending;
  f.pause(false);
  assert.ok(
    (
      await f.pool.compose(
        bytes,
        defaultOperations,
        new AbortController().signal,
      )
    ).png.length,
  );
});

test("abort before spawn does not create a process and dispose terminates owned work", async (t) => {
  const f = fixture(t),
    bytes = await source();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    f.pool.compose(bytes, defaultOperations, controller.signal),
    { name: "AbortError" },
  );
  assert.equal(f.children.length, 0);
  f.pause(true);
  const pending = assert.rejects(
    f.pool.compose(
      bytes,
      { ...defaultOperations, width: 4096, height: 4096 },
      new AbortController().signal,
    ),
    { name: "AbortError" },
  );
  await until(() => f.stopped.length === 1);
  f.pool.dispose();
  await pending;
  assert.throws(() => process.kill(f.stopped[0], 0));
  await assert.rejects(
    f.pool.compose(bytes, defaultOperations, new AbortController().signal),
    { name: "AbortError" },
  );
});
