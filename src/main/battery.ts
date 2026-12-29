import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { EventEmitter } from "node:events";
import type { BatteryStatus } from "../shared/battery";

// pmset reports both internal batteries and external UPSs. Only the Mac's
// internal battery belongs in the shell indicator, even when it is on AC.
export function parseBatteryStatus(stdout: string): BatteryStatus | null {
  const source = /^Now drawing from '(AC Power|Battery Power|UPS Power)'/m.exec(
    stdout,
  );
  if (!source) return null;
  const line = stdout
    .split(/\r?\n/)
    .find((line) => /^\s*-\s*InternalBattery\b/.test(line));
  const charge = line?.match(/\s(\d{1,3})%;\s*([^;]+)/);
  const percent = charge && Number(charge[1]) <= 100 ? Number(charge[1]) : null;
  const state = charge?.[2].trim();
  return {
    hasBattery: Boolean(line),
    onBattery: source[1] === "Battery Power",
    percent,
    charging:
      !line || !state
        ? null
        : state === "charging" || state === "finishing charge",
  };
}

export async function readBatteryStatus(): Promise<BatteryStatus | null> {
  if (process.platform !== "darwin") return null;
  const { stdout } = await promisify(execFile)(
    "/usr/bin/pmset",
    ["-g", "batt"],
    {
      timeout: 2000,
      maxBuffer: 64 * 1024,
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
    },
  );
  return parseBatteryStatus(stdout);
}

export class BatteryMonitor {
  private current: BatteryStatus = {
    hasBattery: false,
    onBattery: false,
    percent: null,
    charging: null,
  };
  private pending: Promise<BatteryStatus> | null = null;
  private disposed = false;
  private timer: ReturnType<typeof setInterval>;
  private events = ["on-ac", "on-battery", "resume", "unlock-screen"];

  constructor(
    private power: Pick<EventEmitter, "on" | "removeListener"> & {
      isOnBatteryPower(): boolean;
    },
    private publish: (status: BatteryStatus) => void,
    private read = readBatteryStatus,
  ) {
    for (const event of this.events) power.on(event, this.update);
    // Charge percentage has no Electron event. Read at a low frequency, with
    // immediate refreshes for power changes, wake and returning to the app.
    this.timer = setInterval(this.update, 60_000);
    this.timer.unref();
  }

  private update = () => {
    // If the power source changes during an earlier read, sample again after it
    // finishes rather than keeping that earlier source until the next minute.
    if (this.pending) void this.pending.then(() => this.refresh());
    else void this.refresh();
  };

  refresh(): Promise<BatteryStatus> {
    if (this.disposed) return Promise.resolve(this.current);
    if (this.pending) return this.pending;
    this.pending = (async () => {
      const reading = await this.read().catch(() => null);
      if (this.disposed) return this.current;
      const next = reading ?? {
        ...this.current,
        // Never keep an old percentage looking like a current measurement.
        percent: null,
        charging: null,
        onBattery: this.power.isOnBatteryPower(),
      };
      if (JSON.stringify(next) !== JSON.stringify(this.current)) {
        this.current = next;
        this.publish(next);
      }
      return this.current;
    })().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    for (const event of this.events)
      this.power.removeListener(event, this.update);
  }
}
