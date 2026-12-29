// ONO GPL-3.0-only addition, 2026-10-04. Real memory-only Chrome storage.session.
import { EventEmitter } from "node:events";

export class MemorySessionStorage extends EventEmitter {
  readonly quotaBytes = 10 * 1024 * 1024;
  accessLevel = "TRUSTED_CONTEXTS";
  private values = new Map<string, unknown>();

  private clone<T>(value: T): T {
    return structuredClone(value);
  }
  private size(values: Map<string, unknown>) {
    let bytes = 0;
    for (const [key, value] of values)
      bytes +=
        Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
    return bytes;
  }
  private changed(
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  ) {
    if (!Object.keys(changes).length) return;
    setImmediate(() => this.emit("changed", this.clone(changes)));
  }
  get(keys?: string | string[] | Record<string, unknown> | null) {
    if (
      keys !== undefined &&
      keys !== null &&
      typeof keys !== "string" &&
      !Array.isArray(keys) &&
      typeof keys !== "object"
    )
      throw new TypeError("Invalid storage keys");
    const selected =
      keys == null
        ? [...this.values.keys()]
        : typeof keys === "string"
          ? [keys]
          : Array.isArray(keys)
            ? keys
            : Object.keys(keys);
    const result: Record<string, unknown> = Object.create(null);
    for (const key of selected) {
      if (typeof key !== "string")
        throw new TypeError("Storage keys must be strings");
      if (this.values.has(key)) result[key] = this.clone(this.values.get(key));
      else if (keys && !Array.isArray(keys) && typeof keys === "object")
        result[key] = this.clone(keys[key]);
    }
    return result;
  }
  getKeys() {
    return [...this.values.keys()];
  }
  getBytesInUse(keys?: string | string[] | null) {
    return this.size(new Map(Object.entries(this.get(keys))));
  }
  set(items: Record<string, unknown>) {
    if (!items || typeof items !== "object" || Array.isArray(items))
      throw new TypeError("Storage set requires an object");
    const next = new Map(this.values);
    const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> =
      Object.create(null);
    for (const [key, value] of Object.entries(items)) {
      const serialized = JSON.stringify(value);
      if (serialized === undefined)
        throw new TypeError("Storage values must be JSON serializable");
      const copied = JSON.parse(serialized);
      const old = this.values.get(key);
      next.set(key, copied);
      if (JSON.stringify(old) !== serialized)
        changes[key] = {
          ...(this.values.has(key) ? { oldValue: old } : {}),
          newValue: copied,
        };
    }
    if (this.size(next) > this.quotaBytes)
      throw new Error("storage.session QUOTA_BYTES exceeded");
    this.values = next;
    this.changed(changes);
  }
  remove(keys: string | string[]) {
    const selected = typeof keys === "string" ? [keys] : keys;
    if (
      !Array.isArray(selected) ||
      selected.some((key) => typeof key !== "string")
    )
      throw new TypeError("Invalid storage keys");
    const changes: Record<string, { oldValue?: unknown }> = Object.create(null);
    for (const key of selected)
      if (this.values.has(key)) {
        changes[key] = { oldValue: this.values.get(key) };
        this.values.delete(key);
      }
    this.changed(changes);
  }
  clear() {
    this.remove([...this.values.keys()]);
  }
  setAccessLevel(options: { accessLevel: string }) {
    if (
      !["TRUSTED_CONTEXTS", "TRUSTED_AND_UNTRUSTED_CONTEXTS"].includes(
        options?.accessLevel,
      )
    )
      throw new TypeError("Invalid storage access level");
    this.accessLevel = options.accessLevel;
  }
  reset() {
    this.values.clear();
    this.removeAllListeners();
  }
}
