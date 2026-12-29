import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { digest, validId } from "./content-folders";
import {
  validateSaved,
  SESSION_VERSION,
  type SavedState,
} from "../shared/persistence";
import type { StorageRecovery } from "../shared/workspace-management";
import { DEFAULT_THEME } from "../shared/appearance";

export type WorkspaceFileChange = {
  path: string;
  data?: Buffer;
  files?: Record<string, Buffer>;
};
type Journal = {
  version: 1;
  revision: string;
  entries: { path: string; existed: boolean }[];
};
const allowedPath = (p: unknown): p is string =>
  typeof p === "string" &&
  /^(threads\/[-\w]{1,80}\.json|contexts\/[-\w]{1,80}|artifacts\/[-\w]{1,80}|file-revisions\/[-\w]{1,80}|attachments\/[-\w]{1,80}|folders\.json|agent-permissions-v1\.json)$/.test(
    p,
  );
const atomic = (path: string, value: unknown) => {
  writeFileSync(path + ".tmp", JSON.stringify(value), { mode: 0o600 });
  renameSync(path + ".tmp", path);
};
const emptyState = (): SavedState =>
  validateSaved({
    version: 2,
    theme: DEFAULT_THEME,
    activeWorkspaceId: "hq",
    workspaces: [
      {
        id: "hq",
        title: "HQ",
        icon: "home",
        windows: [],
        focusIndex: -1,
        layoutMode: "half",
      },
    ],
  });

/** One commit point for session ownership plus all internal content changes. */
export class WorkspaceSession {
  private file: string;
  private transaction: string;
  private current: SavedState | null = null;
  private deleted = new Set<string>();
  private movedOwners = new Map<string, string>();
  private revision = randomUUID();
  private originalHash?: string;
  private warning?: string;
  private transactionWarning = false;
  private newerVersion = false;
  constructor(private internal: string) {
    this.file = join(internal, "workspaces-v1.json");
    this.transaction = join(internal, "workspace-transaction");
    mkdirSync(internal, { recursive: true });
    try {
      this.recoverTransaction();
    } catch {
      this.transactionWarning = true;
      this.warning =
        "A project change needs storage recovery. Its saved data is preserved. Restore access to the app storage and reopen the app before changing projects.";
    }
    if (!existsSync(this.file)) return;
    let parsed: any;
    try {
      const raw = readFileSync(this.file);
      this.originalHash = digest(raw);
      if (raw.length > 2_000_000) throw new Error("Oversized state");
      parsed = JSON.parse(raw.toString("utf8"));
      if (
        Number.isInteger(parsed?.version) &&
        parsed.version > SESSION_VERSION
      ) {
        this.newerVersion = true;
        this.warning =
          "These projects were saved by a newer version of ONO. Open the latest app to continue. Your saved data has not been changed.";
        return;
      }
      this.current = validateSaved(parsed);
      if (parsed.workspaceMutation !== undefined) {
        const m = parsed.workspaceMutation;
        if (
          m?.version !== 1 ||
          !validId(m.revision) ||
          !Array.isArray(m.deleted) ||
          !m.deleted.every(validId) ||
          m.deleted.length > 10000
        )
          throw new Error("Invalid mutation metadata");
        this.revision = m.revision;
        this.deleted = new Set(m.deleted);
        if (m.moved !== undefined) {
          if (
            !m.moved ||
            typeof m.moved !== "object" ||
            Array.isArray(m.moved) ||
            Object.entries(m.moved).length > 10000 ||
            !Object.entries(m.moved).every(
              ([id, ws]) => validId(id) && validId(ws),
            )
          )
            throw new Error("Invalid moved-window ownership");
          this.movedOwners = new Map(
            Object.entries(m.moved) as [string, string][],
          );
        }
        if (this.current.workspaces.some((w) => this.deleted.has(w.id)))
          throw new Error("Deleted workspace in session");
      }
    } catch {
      this.current = this.salvage(parsed);
      this.warning =
        "Saved project data needs recovery. The original file is preserved. Valid projects can be viewed, but changes are not being saved.";
    }
  }
  private salvage(raw: any): SavedState | null {
    if (
      ![1, 2, 3, SESSION_VERSION].includes(raw?.version) ||
      !Array.isArray(raw.workspaces) ||
      raw.workspaces.length > 32
    )
      return null;
    // Navigation damage must not prevent recovery of intact workspace content.
    const candidateState =
      raw.version >= 3
        ? {
            ...raw,
            navigationMode:
              raw.navigationMode === "sidebar" ? "sidebar" : "workspace",
            sidebarWidth:
              typeof raw.sidebarWidth === "number" ? raw.sidebarWidth : 280,
            expandedWorkspaceIds: Array.isArray(raw.expandedWorkspaceIds)
              ? raw.expandedWorkspaceIds.filter(validId).slice(0, 32)
              : [],
          }
        : raw;
    const workspaces: SavedState["workspaces"] = [];
    for (const workspace of raw.workspaces) {
      try {
        if (this.deleted.has(workspace?.id)) continue;
        const candidate = validateSaved({
          ...candidateState,
          workspaces: [workspace],
          activeWorkspaceId: workspace.id,
        }).workspaces[0];
        validateSaved({
          ...candidateState,
          workspaces: [...workspaces, candidate],
          activeWorkspaceId: workspaces[0]?.id ?? candidate.id,
        });
        workspaces.push(candidate);
      } catch {
        /* Preserve invalid records in the original; keep other workspaces visible. */
      }
    }
    if (!workspaces.length) return null;
    return validateSaved({
      ...candidateState,
      workspaces,
      activeWorkspaceId: workspaces.some((w) => w.id === raw.activeWorkspaceId)
        ? raw.activeWorkspaceId
        : workspaces[0].id,
    });
  }
  load() {
    return {
      state: this.current ? structuredClone(this.current) : null,
      revision: this.revision,
      ...(this.warning
        ? { warning: this.warning, recovery: this.recovery() }
        : {}),
    };
  }
  recovery(): StorageRecovery | null {
    return this.warning
      ? {
          warning: this.warning,
          recoverable: !this.transactionWarning && !this.newerVersion,
          workspaceCount: this.current?.workspaces.length ?? 0,
        }
      : null;
  }
  ids() {
    if (this.warning && !this.current) return new Set<string>();
    return new Set((this.current ?? emptyState()).workspaces.map((w) => w.id));
  }
  check(revision: unknown) {
    if (this.warning) throw new Error(this.warning);
    if (revision !== this.revision)
      throw new Error("Workspaces changed. Reopen this control and try again.");
  }
  private write(
    state: SavedState,
    revision: string,
    deleted: Set<string>,
    movedOwners = this.movedOwners,
  ) {
    const before = existsSync(this.file) ? readFileSync(this.file) : null;
    let version: unknown;
    try {
      version = before && JSON.parse(before.toString()).version;
    } catch {
      /* Explicit recovery already preserved the unreadable original. */
    }
    const backup = this.file + `.v${version}-backup`;
    if (before && [1, 2, 3].includes(version as number) && !existsSync(backup))
      writeFileSync(backup, before, {
        flag: "wx",
        mode: 0o600,
      });
    atomic(this.file, {
      ...state,
      workspaceMutation: {
        version: 1,
        revision,
        deleted: [...deleted],
        moved: Object.fromEntries(movedOwners),
      },
    });
  }
  save(value: unknown, revision: unknown) {
    this.check(revision);
    const state = validateSaved(value);
    if (
      this.current?.workspaces.some(
        (w) => !state.workspaces.some((n) => n.id === w.id),
      )
    )
      throw new Error("Use Delete workspace to remove a workspace.");
    if (state.workspaces.some((w) => this.deleted.has(w.id)))
      throw new Error(
        "A deleted workspace cannot be restored by a stale save.",
      );
    this.assertWindowOwners(state);
    this.write(state, this.revision, this.deleted);
    this.current = state;
  }
  assertWindowOwners(state: SavedState) {
    const owners = new Map(
      this.current?.workspaces.flatMap((w) =>
        w.windows.map((x) => [x.id, w.id] as const),
      ),
    );
    for (const [id, ws] of this.movedOwners) owners.set(id, ws);
    if (
      state.workspaces.some((w) =>
        w.windows.some((x) => owners.has(x.id) && owners.get(x.id) !== w.id),
      )
    )
      throw new Error("Use Move to workspace to change window ownership.");
  }
  private target(path: string) {
    if (!allowedPath(path)) throw new Error("Invalid internal workspace path");
    let at = this.internal;
    for (const part of path.split("/")) {
      at = join(at, part);
      if (existsSync(at) && lstatSync(at).isSymbolicLink())
        throw new Error("Linked app storage cannot be changed");
    }
    return at;
  }
  commit(
    state: SavedState,
    changes: WorkspaceFileChange[],
    revision: unknown,
    deletedId?: string,
    moved?: { id: string; workspaceId: string },
  ) {
    this.check(revision);
    const next = validateSaved(state),
      nextRevision = randomUUID();
    if (
      changes.length > 4000 ||
      new Set(changes.map((c) => c.path)).size !== changes.length
    )
      throw new Error("Workspace change exceeds the storage limit");
    const entries = changes.map((c) => ({
      path: c.path,
      existed: existsSync(this.target(c.path)),
    }));
    mkdirSync(this.transaction, { recursive: false });
    try {
      for (const [i, change] of changes.entries()) {
        const stage = join(this.transaction, "new", String(i));
        if (change.data) {
          mkdirSync(dirname(stage), { recursive: true });
          writeFileSync(stage, change.data, { mode: 0o600 });
        } else if (change.files) {
          mkdirSync(stage, { recursive: true });
          for (const [name, bytes] of Object.entries(change.files)) {
            if (!/^[-\w]+\.(json|png|bin)$/.test(name))
              throw new Error("Invalid copied asset name");
            writeFileSync(join(stage, name), bytes, { mode: 0o600 });
          }
        }
      }
      atomic(join(this.transaction, "journal.json"), {
        version: 1,
        revision: nextRevision,
        entries,
      } satisfies Journal);
      mkdirSync(join(this.transaction, "old"), { recursive: true });
      for (const [i, entry] of entries.entries()) {
        const target = this.target(entry.path),
          stage = join(this.transaction, "new", String(i));
        if (entry.existed)
          renameSync(target, join(this.transaction, "old", String(i)));
        if (existsSync(stage)) {
          mkdirSync(dirname(target), { recursive: true });
          renameSync(stage, target);
        }
      }
      const deleted = new Set(this.deleted);
      if (deletedId) deleted.add(deletedId);
      const movedOwners = new Map(this.movedOwners);
      if (moved) movedOwners.set(moved.id, moved.workspaceId);
      this.write(next, nextRevision, deleted, movedOwners);
      this.current = next;
      this.revision = nextRevision;
      this.deleted = deleted;
      this.movedOwners = movedOwners;
    } catch (error) {
      try {
        this.recoverTransaction();
      } catch {
        this.transactionWarning = true;
        this.warning =
          "Project storage needs recovery. Keep its original data and reopen the app after restoring storage access.";
      }
      throw error;
    }
    try {
      this.recoverTransaction();
    } catch {
      this.transactionWarning = true;
      this.warning =
        "The project change was saved, but temporary storage cleanup needs recovery. Reopen the app after restoring storage access.";
    }
    return this.load();
  }
  private recoverTransaction() {
    if (!existsSync(this.transaction)) return;
    if (lstatSync(this.transaction).isSymbolicLink())
      throw new Error("Linked transaction");
    const path = join(this.transaction, "journal.json");
    if (!existsSync(path)) {
      rmSync(this.transaction, { recursive: true });
      return;
    }
    const raw = readFileSync(path);
    if (raw.length > 1_000_000) throw new Error("Oversized transaction");
    const j: Journal = JSON.parse(raw.toString());
    if (
      j.version !== 1 ||
      !validId(j.revision) ||
      !Array.isArray(j.entries) ||
      j.entries.length > 4000 ||
      !j.entries.every(
        (e) => allowedPath(e.path) && typeof e.existed === "boolean",
      ) ||
      new Set(j.entries.map((e) => e.path)).size !== j.entries.length
    )
      throw new Error("Unknown workspace transaction");
    let committed = false;
    if (existsSync(this.file))
      committed =
        JSON.parse(readFileSync(this.file, "utf8")).workspaceMutation
          ?.revision === j.revision;
    if (!committed) {
      for (let i = j.entries.length - 1; i >= 0; i--) {
        const entry = j.entries[i],
          target = this.target(entry.path),
          backup = join(this.transaction, "old", String(i));
        if (existsSync(backup)) {
          rmSync(target, { recursive: true, force: true });
          mkdirSync(dirname(target), { recursive: true });
          renameSync(backup, target);
        } else if (!entry.existed)
          rmSync(target, { recursive: true, force: true });
      }
    }
    rmSync(this.transaction, { recursive: true });
  }
  recover(revision: unknown) {
    if (
      !this.warning ||
      this.transactionWarning ||
      this.newerVersion ||
      revision !== this.revision
    )
      throw new Error("Review the current workspace recovery status first.");
    if (
      !existsSync(this.file) ||
      digest(readFileSync(this.file)) !== this.originalHash
    )
      throw new Error(
        "Saved data changed. Reopen the app to inspect it before recovery.",
      );
    const backupName = `workspaces-backup-${randomUUID()}.json`;
    copyFileSync(
      this.file,
      join(this.internal, backupName),
      constants.COPYFILE_EXCL,
    );
    const state = this.current ?? emptyState();
    if (!this.current) {
      const id = randomUUID();
      state.activeWorkspaceId = id;
      state.workspaces[0].id = id;
    }
    const revisionNext = randomUUID();
    this.write(state, revisionNext, this.deleted);
    this.current = state;
    this.revision = revisionNext;
    this.warning = undefined;
    return { ...this.load(), backupName };
  }
}
