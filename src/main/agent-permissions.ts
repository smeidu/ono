import {
  constants,
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { validId } from "./content-folders";
import {
  DEFAULT_PERMISSIONS,
  NO_PERMISSIONS,
  permissionValues,
  type PermissionStatus,
} from "../shared/agent-permissions";

export class PermissionStore {
  private records = new Map<string, PermissionStatus>();
  private warning?: string;
  private defaults: PermissionStatus = {
    values: DEFAULT_PERMISSIONS,
    revision: "initial",
  };
  private path: string;
  constructor(
    internal: string,
    private own: (ws: string) => boolean,
  ) {
    this.path = join(internal, "agent-permissions-v1.json");
    if (!existsSync(this.path)) return;
    try {
      const raw = readFileSync(this.path, "utf8");
      if (raw.length > 256000) throw new Error("Oversized permissions");
      const saved = JSON.parse(raw);
      if (
        saved?.version !== 1 ||
        !saved.workspaces ||
        typeof saved.workspaces !== "object" ||
        Array.isArray(saved.workspaces)
      )
        throw new Error("Unknown permission format");
      if (saved.defaults !== undefined) {
        if (!validId(saved.defaults?.revision))
          throw new Error("Invalid permission defaults");
        this.defaults = {
          values: permissionValues(saved.defaults.values),
          revision: saved.defaults.revision,
        };
      }
      for (const [ws, value] of Object.entries(saved.workspaces) as [
        string,
        any,
      ][]) {
        if (!validId(ws) || !validId(value?.revision))
          throw new Error("Invalid permission record");
        this.records.set(ws, {
          values: permissionValues(value.values),
          revision: value.revision,
        });
      }
    } catch {
      this.records.clear();
      this.warning =
        "Agent permission settings need recovery. The original file is preserved and agent tools are off. Chat and your manual browser/Files controls remain available.";
    }
  }
  get(ws: string): PermissionStatus {
    if (!validId(ws) || !this.own(ws)) throw new Error("Unknown project");
    return structuredClone(
      this.warning
        ? {
            values: NO_PERMISSIONS,
            revision: "unavailable",
            warning: this.warning,
          }
        : (this.records.get(ws) ?? this.defaults),
    );
  }
  set(ws: string, values: unknown, expectedRevision: unknown) {
    const current = this.get(ws);
    if (current.warning) throw new Error(current.warning);
    if (expectedRevision !== current.revision)
      throw new Error(
        "Agent access changed in another window. Review the refreshed controls and try again.",
      );
    const next = permissionValues(values);
    if (JSON.stringify(next) === JSON.stringify(current.values)) return current;
    const status = { values: next, revision: randomUUID() };
    const records = new Map(this.records).set(ws, status);
    // Complete a synchronous atomic save before publishing the new revision.
    // No pending asynchronous agent continuation can run between these steps.
    writeFileSync(
      this.path + ".tmp",
      JSON.stringify({
        version: 1,
        defaults: this.defaults,
        workspaces: Object.fromEntries(records),
      }),
      { mode: 0o600 },
    );
    renameSync(this.path + ".tmp", this.path);
    this.records = records;
    return structuredClone(status);
  }
  recover(ws: string, expectedRevision: unknown) {
    const current = this.get(ws);
    if (!current.warning || expectedRevision !== current.revision)
      throw new Error(
        "Agent access changed. Review the current controls before resetting.",
      );
    const backupName = `agent-permissions-backup-${randomUUID()}.json`;
    const backupPath = join(dirname(this.path), backupName);
    // A user-requested recovery preserves the unreadable original first.
    // All existing and future workspaces remain denied until explicitly granted.
    copyFileSync(this.path, backupPath, constants.COPYFILE_EXCL);
    const defaults = { values: NO_PERMISSIONS, revision: randomUUID() };
    writeFileSync(
      this.path + ".tmp",
      JSON.stringify({ version: 1, defaults, workspaces: {} }),
      { mode: 0o600 },
    );
    renameSync(this.path + ".tmp", this.path);
    this.defaults = defaults;
    this.records.clear();
    this.warning = undefined;
    return { status: this.get(ws), backupName };
  }
  projectFileAccess() {
    return this.warning ? "none" : this.defaults.values.files;
  }
  prepareProject(ws: string, files: unknown) {
    if (files === undefined || files === this.projectFileAccess()) return;
    if (
      this.warning ||
      !validId(ws) ||
      this.records.has(ws) ||
      !["none", "read", "write"].includes(String(files))
    )
      throw Error("Invalid agent permissions");
    const values = permissionValues({ ...this.defaults.values, files });
    const status = { values, revision: randomUUID() };
    const records = new Map(this.records).set(ws, status);
    return {
      change: {
        path: "agent-permissions-v1.json",
        data: Buffer.from(
          JSON.stringify({
            version: 1,
            defaults: this.defaults,
            workspaces: Object.fromEntries(records),
          }),
        ),
      },
      accept: () => {
        this.records = records;
      },
    };
  }
  removal(ws: string) {
    this.get(ws);
    if (this.warning || !this.records.has(ws)) return [];
    const records = new Map(this.records);
    records.delete(ws);
    return [
      {
        path: "agent-permissions-v1.json",
        data: Buffer.from(
          JSON.stringify({
            version: 1,
            defaults: this.defaults,
            workspaces: Object.fromEntries(records),
          }),
        ),
      },
    ];
  }
  forgetSaved(ws: string) {
    this.records.delete(ws);
  }
}
