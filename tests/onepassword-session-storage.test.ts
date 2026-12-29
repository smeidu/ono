import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { MemorySessionStorage } from "../vendor/electron-chrome-extensions/src/browser/api/lib/session-storage";

test("extension session storage keeps independent copies and emits actual changes", async () => {
  const area = new MemorySessionStorage();
  const changes: unknown[] = [];
  area.on("changed", (change) => changes.push(change));
  const first = { nested: { n: 1 } };
  area.set({ first });
  first.nested.n = 9;
  assert.deepEqual(area.get("first").first, { nested: { n: 1 } });
  (area.get("first").first as typeof first).nested.n = 3;
  assert.deepEqual(area.get("first").first, { nested: { n: 1 } });
  area.set({ first: { nested: { n: 1 } } });
  await setImmediate();
  assert.equal(
    changes.length,
    1,
    "unchanged values do not manufacture changes",
  );
  area.set({ first: 2 });
  area.remove("first");
  await setImmediate();
  assert.deepEqual(changes[1], {
    first: { oldValue: { nested: { n: 1 } }, newValue: 2 },
  });
  assert.deepEqual(changes[2], { first: { oldValue: 2 } });
  assert.deepEqual(area.getKeys(), []);
});

test("extension session storage enforces quota atomically, preserves defaults and clears without disk", () => {
  const first = new MemorySessionStorage();
  const second = new MemorySessionStorage();
  first.set({ value: "retained" });
  assert.deepEqual(
    { ...first.get({ value: "default", other: 12 }) },
    { value: "retained", other: 12 },
  );
  assert.deepEqual({ ...first.get([]) }, {});
  assert.equal(first.getBytesInUse(), Buffer.byteLength('value"retained"'));
  assert.throws(
    () =>
      first.set({ oversized: "x".repeat(first.quotaBytes), value: "replaced" }),
    /QUOTA_BYTES/,
  );
  assert.equal(first.get("value").value, "retained");
  assert.deepEqual(
    second.getKeys(),
    [],
    "different extensions do not share a store",
  );
  assert.equal(first.accessLevel, "TRUSTED_CONTEXTS");
  first.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" });
  assert.throws(
    () => first.setAccessLevel({ accessLevel: "everyone" }),
    /access level/,
  );
  first.clear();
  assert.deepEqual(first.getKeys(), []);
  first.set({ pending: true });
  first.reset();
  assert.deepEqual(first.getKeys(), []);
  assert.equal(first.listenerCount("changed"), 0);
});
