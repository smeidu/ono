import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Rectangle } from "electron";

export type NativeWindowState = {
  version: 1;
  bounds: Rectangle;
  maximized: boolean;
  fullscreen: boolean;
};

export function nativeWindowState(value: unknown): NativeWindowState | null {
  const v = value as NativeWindowState | null;
  if (
    !v ||
    v.version !== 1 ||
    typeof v.maximized !== "boolean" ||
    typeof v.fullscreen !== "boolean" ||
    !v.bounds ||
    ![v.bounds.x, v.bounds.y, v.bounds.width, v.bounds.height].every(
      Number.isSafeInteger,
    ) ||
    Math.abs(v.bounds.x) > 1e6 ||
    Math.abs(v.bounds.y) > 1e6 ||
    v.bounds.width < 320 ||
    v.bounds.width > 32000 ||
    v.bounds.height < 220 ||
    v.bounds.height > 32000
  )
    return null;
  return {
    version: 1,
    bounds: {
      x: v.bounds.x,
      y: v.bounds.y,
      width: v.bounds.width,
      height: v.bounds.height,
    },
    maximized: v.maximized,
    fullscreen: v.fullscreen,
  };
}

export function readWindowState(runtime: string) {
  try {
    const raw = readFileSync(join(runtime, "main-window-v1.json"));
    return raw.length <= 2048
      ? nativeWindowState(JSON.parse(raw.toString()))
      : null;
  } catch {
    return null;
  }
}

/** Window preferences cannot block workspace saving or quitting. */
export function writeWindowState(runtime: string, value: NativeWindowState) {
  const state = nativeWindowState(value);
  if (!state) return false;
  const file = join(runtime, "main-window-v1.json"),
    temporary = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(state), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temporary, file);
    return true;
  } catch {
    return false;
  } finally {
    try {
      rmSync(temporary, { force: true });
    } catch {}
  }
}
