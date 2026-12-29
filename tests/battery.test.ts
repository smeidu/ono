import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BatteryMonitor, parseBatteryStatus } from "../src/main/battery";
import { batteryLabel, type BatteryStatus } from "../src/shared/battery";

const sample = (
  percent: number,
  state = "discharging",
  source = "Battery Power",
) =>
  `Now drawing from '${source}'\n -InternalBattery-0 (id=1234567)\t${percent}%; ${state}; 4:30 remaining present: true\n`;
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("Mac charge reading distinguishes discharging, charging, full and charging paused", () => {
  assert.deepEqual(parseBatteryStatus(sample(53)), {
    hasBattery: true,
    onBattery: true,
    percent: 53,
    charging: false,
  });
  assert.deepEqual(parseBatteryStatus(sample(82, "charging", "AC Power")), {
    hasBattery: true,
    onBattery: false,
    percent: 82,
    charging: true,
  });
  const full = parseBatteryStatus(sample(100, "charged", "AC Power"))!;
  assert.equal(full.charging, false);
  assert.equal(batteryLabel(full), "Battery 100% · Fully charged");
  const paused = parseBatteryStatus(
    sample(80, "AC attached; not charging", "AC Power"),
  )!;
  assert.equal(paused.charging, false);
  assert.equal(batteryLabel(paused), "Battery 80% · Connected to power");
  assert.equal(
    parseBatteryStatus(sample(99, "finishing charge", "AC Power"))!.charging,
    true,
  );
});

test("desktop AC and UPS readings never masquerade as an internal battery", () => {
  for (const text of [
    "Now drawing from 'AC Power'\n",
    "Now drawing from 'UPS Power'\n -UPS-0\t50%; discharging\n",
  ]) {
    assert.equal(parseBatteryStatus(text)!.hasBattery, false);
    assert.equal(parseBatteryStatus(text)!.percent, null);
  }
});

test("missing or invalid battery readings cannot produce a fake charge percentage", () => {
  for (const text of ["", "pmset failed", "unexpected output"])
    assert.equal(parseBatteryStatus(text), null);
  assert.equal(parseBatteryStatus(sample(101))!.percent, null);
  assert.equal(parseBatteryStatus(sample(-1))!.percent, null);
  assert.equal(parseBatteryStatus(sample(0))!.percent, 0);
  const unknown = parseBatteryStatus(
    "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123) (no estimate)",
  )!;
  assert.equal(unknown.hasBattery, true);
  assert.equal(unknown.percent, null);
  assert.match(batteryLabel(unknown), /level unavailable/);
});

class Power extends EventEmitter {
  onBattery = true;
  isOnBatteryPower() {
    return this.onBattery;
  }
}

test("battery updates during use, on charger changes and after wake, then stops cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const power = new Power();
  const published: BatteryStatus[] = [];
  let value = parseBatteryStatus(sample(90))!;
  let reads = 0;
  const monitor = new BatteryMonitor(
    power,
    (status) => published.push(status),
    async () => {
      reads++;
      return value;
    },
  );
  t.after(() => monitor.dispose());
  await monitor.refresh();
  value = parseBatteryStatus(sample(79))!;
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(published.at(-1)!.percent, 79);
  for (const [event, state] of [
    ["on-ac", sample(80, "charging", "AC Power")],
    ["on-battery", sample(78)],
    ["resume", sample(20)],
    ["unlock-screen", sample(19)],
  ]) {
    value = parseBatteryStatus(state)!;
    power.emit(event);
    await flush();
    assert.deepEqual(published.at(-1), value);
  }
  const count = published.length;
  await monitor.refresh();
  assert.equal(
    published.length,
    count,
    "unchanged readings do not send redundant events",
  );
  monitor.dispose();
  const before = reads;
  t.mock.timers.tick(120_000);
  power.emit("on-ac");
  await flush();
  assert.equal(reads, before);
  assert.equal(power.listenerCount("resume"), 0);
});

test("failed readings clear stale levels and recover on the next refresh", async (t) => {
  const power = new Power();
  let failed = false;
  const monitor = new BatteryMonitor(
    power,
    () => {},
    async () => {
      if (failed) throw new Error("pmset timed out");
      return parseBatteryStatus(sample(52));
    },
  );
  t.after(() => monitor.dispose());
  assert.equal((await monitor.refresh()).percent, 52);
  failed = true;
  const unknown = await monitor.refresh();
  assert.equal(unknown.hasBattery, true);
  assert.equal(unknown.percent, null);
  assert.equal(unknown.charging, null);
  failed = false;
  assert.equal((await monitor.refresh()).percent, 52);
});

test("a power change during a pending read triggers a fresh sample", async (t) => {
  const power = new Power();
  let resolve!: (value: BatteryStatus) => void;
  let reads = 0;
  const published: BatteryStatus[] = [];
  const monitor = new BatteryMonitor(
    power,
    (value) => published.push(value),
    async () => {
      if (++reads === 1)
        return new Promise<BatteryStatus>((done) => {
          resolve = done;
        });
      return parseBatteryStatus(sample(60, "charging", "AC Power"));
    },
  );
  t.after(() => monitor.dispose());
  const first = monitor.refresh();
  power.emit("on-ac");
  resolve(parseBatteryStatus(sample(60))!);
  await first;
  await flush();
  assert.equal(reads, 2);
  assert.equal(published.at(-1)!.charging, true);
});

test("overlapping reads share one process and disposal ignores its late result", async () => {
  let resolve!: (value: BatteryStatus) => void;
  const published: BatteryStatus[] = [];
  const monitor = new BatteryMonitor(
    new Power(),
    (value) => published.push(value),
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const first = monitor.refresh();
  assert.equal(monitor.refresh(), first);
  monitor.dispose();
  resolve(parseBatteryStatus(sample(60))!);
  await first;
  assert.deepEqual(published, []);
});
