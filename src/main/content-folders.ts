import {
  type Stats,
  mkdirSync,
  rmdirSync,
  existsSync,
  lstatSync,
  realpathSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  constants,
  unlinkSync,
  copyFileSync,
} from "node:fs";
import { resolve, join, dirname, isAbsolute, relative, sep } from "node:path";
import { randomUUID, createHash } from "node:crypto";
export const digest = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
export const validId = (v: unknown): v is string =>
  typeof v === "string" && /^[-\w]{1,80}$/.test(v);
type Grant = {
  path: string;
  token: string;
  dev: number;
  ino: number;
  owned?: boolean;
  previousPath?: string;
};
export function workspaceFolderName(title: string) {
  return (
    title
      .normalize("NFC")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[. ]+|[. ]+$/g, "")
      .slice(0, 80)
      .trim() || "Workspace"
  );
}
// Include the folder grant and relative name so a stale row cannot authorize a
// different item, even if a path has been reused while a menu was open.
function entryIdentity(token: string, name: string, st: Stats) {
  return digest(
    JSON.stringify([token, name, st.dev, st.ino, st.birthtimeMs, st.ctimeMs]),
  );
}

export class ContentFolders {
  private roots: Record<string, Grant | null> = {};
  constructor(
    private internal: string,
    private base: string,
    private allowed: (id: string) => boolean,
    private title: (id: string) => string = (id) => id,
    private canRename: (id: string) => boolean = () => true,
    private onMoved: (id: string) => void = () => {},
  ) {
    mkdirSync(internal, { recursive: true });
    const p = join(internal, "folders.json");
    if (existsSync(p)) {
      const data = JSON.parse(readFileSync(p, "utf8"));
      if (data.version !== 1 || !data.roots || typeof data.roots !== "object")
        throw new Error("Folder registry needs recovery");
      for (const [id, g] of Object.entries(data.roots) as [string, any][]) {
        if (
          !validId(id) ||
          (g !== null &&
            (!g ||
              typeof g.path !== "string" ||
              !isAbsolute(g.path) ||
              !validId(g.token) ||
              !Number.isSafeInteger(g.dev) ||
              !Number.isSafeInteger(g.ino) ||
              (g.owned !== undefined && typeof g.owned !== "boolean") ||
              (g.previousPath !== undefined &&
                (typeof g.previousPath !== "string" ||
                  !isAbsolute(g.previousPath)))))
        )
          throw new Error("Invalid folder registry");
        this.roots[id] = g;
      }
      // The registry is written before moving a folder. Recover either side of
      // an interrupted rename by identity, never by trusting a path alone.
      let repaired = false;
      for (const g of Object.values(this.roots)) {
        if (!g?.previousPath) continue;
        const found = [g.path, g.previousPath].find((p) => {
          try {
            const st = lstatSync(p);
            return (
              st.isDirectory() &&
              !st.isSymbolicLink() &&
              st.dev === g.dev &&
              st.ino === g.ino &&
              realpathSync(p) === p
            );
          } catch {
            return false;
          }
        });
        if (!found) throw new Error("Workspace folder rename needs recovery");
        g.path = found;
        delete g.previousPath;
        repaired = true;
      }
      if (repaired) this.save();
    }
  }
  private save() {
    const p = join(this.internal, "folders.json");
    writeFileSync(
      p + ".tmp",
      JSON.stringify({ version: 1, roots: this.roots }),
      { mode: 0o600 },
    );
    renameSync(p + ".tmp", p);
  }
  private own(id: string) {
    if (!validId(id) || !this.allowed(id)) throw new Error("Unknown project");
  }
  info(id: string) {
    this.own(id);
    return this.roots[id] ?? null;
  }
  status(id: string) {
    const root = this.info(id);
    if (!root) return { path: null, issue: null };
    try {
      this.grant(id, root.token);
      return { path: root.path, issue: null };
    } catch (error: any) {
      return {
        path: root.path,
        issue: error.code === "ENOENT" ? "missing" : "unavailable",
      };
    }
  }
  ensure(id: string) {
    this.own(id);
    if (this.roots[id]) {
      if (this.canRename(id)) this.renameOwned(id);
      return this.roots[id]!;
    }
    if (this.roots[id] === null)
      throw new Error(
        "Project folder is disconnected. Choose or create a folder in Files.",
      );
    return this.create(id);
  }
  create(id: string) {
    this.own(id);
    mkdirSync(this.base, { recursive: true });
    const p = this.availablePath(this.title(id));
    mkdirSync(p);
    return this.attach(id, p, true);
  }
  private availablePath(title: string, current?: Grant) {
    const base = realpathSync(this.base),
      name = workspaceFolderName(title);
    for (let index = 1; index < 10000; index++) {
      const candidate = join(base, name + (index === 1 ? "" : ` (${index})`));
      try {
        const st = lstatSync(candidate);
        if (
          current &&
          !st.isSymbolicLink() &&
          st.dev === current.dev &&
          st.ino === current.ino
        )
          return candidate;
      } catch (error: any) {
        if (error.code === "ENOENT") return candidate;
        throw error;
      }
    }
    throw new Error("Too many folders with this workspace name");
  }
  private renameOwned(id: string) {
    const g = this.roots[id];
    if (!g || !existsSync(this.base)) return;
    const base = realpathSync(this.base);
    // Migrate only legacy folders whose exact UUID name was app-created.
    const owned =
      g.owned === true || (g.owned === undefined && g.path === join(base, id));
    if (!owned || dirname(g.path) !== base) return;
    this.grant(id, g.token);
    const next = this.availablePath(this.title(id), g);
    if (next === g.path) return;
    const old = g.path;
    this.roots[id] = { ...g, owned: true, path: next, previousPath: old };
    try {
      this.save();
      renameSync(old, next);
    } catch (error) {
      this.roots[id] = g;
      this.save();
      throw error;
    }
    delete this.roots[id]!.previousPath;
    this.save();
    this.onMoved(id);
  }
  attach(id: string, path: string, owned = false) {
    this.own(id);
    this.roots[id] = this.inspectFolder(path, owned, id);
    this.save();
    return this.roots[id]!;
  }
  inspectFolder(path: string, owned = false, id?: string): Grant {
    const p = realpathSync(path);
    if (
      !lstatSync(p).isDirectory() ||
      p === sep ||
      p === resolve(process.env.HOME ?? "/")
    )
      throw new Error("Choose a dedicated content folder");
    const inside = (a: string, b: string) => a === b || a.startsWith(b + sep);
    if (inside(this.internal, p) || inside(p, this.internal))
      throw new Error("App state cannot be a content folder");
    for (const [other, g] of Object.entries(this.roots))
      if (other !== id && g && (inside(p, g.path) || inside(g.path, p)))
        throw new Error("Project folders cannot overlap");
    const st = lstatSync(p);
    return {
      path: p,
      token: randomUUID(),
      dev: st.dev,
      ino: st.ino,
      owned,
    };
  }
  // The folder registry and project descriptor share a single journal commit.
  // Never accept a renderer-supplied path or remove a user-selected directory.
  addProject<T>(
    id: string,
    title: string,
    selection: Grant | undefined,
    commit: (change: { path: string; data: Buffer }) => T,
  ): T {
    if (!validId(id) || id in this.roots || this.allowed(id))
      throw Error("Invalid project ID");
    let created: string | undefined;
    try {
      if (!selection) {
        mkdirSync(this.base, { recursive: true });
        const path = this.availablePath(title);
        mkdirSync(path);
        created = path;
      }
      const root = this.inspectFolder(selection?.path ?? created!, !selection);
      if (
        selection &&
        (selection.path !== root.path ||
          selection.dev !== root.dev ||
          selection.ino !== root.ino)
      )
        throw Error("The selected folder changed. Choose it again.");
      const roots = { ...this.roots, [id]: root };
      const result = commit({
        path: "folders.json",
        data: Buffer.from(JSON.stringify({ version: 1, roots })),
      });
      this.roots = roots;
      return result;
    } catch (error) {
      if (created) {
        try {
          rmdirSync(created);
        } catch {
          /* Preserve any files added meanwhile. */
        }
      }
      throw error;
    }
  }
  disconnect(id: string) {
    this.own(id);
    this.roots[id] = null;
    this.save();
  }
  removal(id: string) {
    this.own(id);
    const roots = { ...this.roots };
    delete roots[id];
    return {
      path: "folders.json",
      data: Buffer.from(JSON.stringify({ version: 1, roots })),
    };
  }
  forgetSaved(id: string) {
    delete this.roots[id];
  }
  grant(id: string, token: string) {
    this.own(id);
    const g = this.roots[id];
    if (!g || g.token !== token)
      throw new Error("Folder access changed; refresh Files");
    const st = lstatSync(g.path);
    if (
      st.isSymbolicLink() ||
      !st.isDirectory() ||
      st.dev !== g.dev ||
      st.ino !== g.ino ||
      realpathSync(g.path) !== g.path
    )
      throw new Error("Workspace root moved or changed");
    return g;
  }
  path(id: string, token: string, name: string, missing = false) {
    const g = this.grant(id, token);
    if (
      typeof name !== "string" ||
      name.length > 1024 ||
      name.includes("\0") ||
      name.includes("\\") ||
      isAbsolute(name) ||
      name
        .split("/")
        .some((p) => p === ".." || p === "." || p.startsWith(".pagi-"))
    )
      throw new Error("Invalid relative path");
    const parts = name ? name.split("/") : [];
    if (parts.some((p) => !p)) throw new Error("Invalid path segment");
    let p = g.path;
    parts.forEach((part, i) => {
      p = join(p, part);
      if (!existsSync(p)) {
        // dangling symlinks must be rejected as well
        try {
          if (lstatSync(p).isSymbolicLink())
            throw new Error("Symbolic links are not supported");
        } catch (e: any) {
          if (e.code !== "ENOENT") throw e;
        }
        if (!(missing && i === parts.length - 1))
          throw new Error("Parent folder does not exist");
        return;
      }
      const st = lstatSync(p);
      if (st.isSymbolicLink())
        throw new Error("Symbolic links are not supported");
      if (i < parts.length - 1 && !st.isDirectory())
        throw new Error("Invalid parent folder");
    });
    if (relative(g.path, p).startsWith(".."))
      throw new Error("Path outside workspace");
    return p;
  }
  list(id: string, token: string, name = "", forFileView = false) {
    const p = this.path(id, token, name);
    if (!lstatSync(p).isDirectory()) throw new Error("Not a folder");
    return readdirSync(p, { withFileTypes: true })
      .filter((d) => !d.name.startsWith(".pagi-"))
      .map((d) => {
        const st = lstatSync(join(p, d.name));
        const path = [name, d.name].filter(Boolean).join("/");
        return {
          name: d.name,
          path,
          kind: st.isSymbolicLink()
            ? "link"
            : st.isDirectory()
              ? "directory"
              : "file",
          size: st.isFile() ? st.size : 0,
          modified: st.mtime.toISOString(),
          created: st.birthtime.toISOString(),
          ...(forFileView && (st.isFile() || st.isDirectory())
            ? { identity: entryIdentity(token, path, st) }
            : {}),
        };
      });
  }
  // Finder can navigate to an ancestor, but it never grants ONO access there.
  finderDirectory(id: string, token: string, name: string, levelsUp: number) {
    let path = this.path(id, token, name);
    if (
      !Number.isSafeInteger(levelsUp) ||
      levelsUp < 0 ||
      !lstatSync(path).isDirectory()
    )
      throw Error("Invalid folder");
    for (let i = 0; i < levelsUp; i++) {
      if (dirname(path) === path) throw Error("Invalid folder level");
      path = dirname(path);
    }
    return path;
  }
  checkedEntry(id: string, token: string, name: string, identity: string) {
    if (!name || !identity) throw Error("Select an item inside the project");
    const path = this.path(id, token, name);
    const st = lstatSync(path);
    if (
      (!st.isFile() && !st.isDirectory()) ||
      entryIdentity(token, name, st) !== identity
    )
      throw Error("File selection changed");
    return path;
  }
  move(
    id: string,
    token: string,
    name: string,
    identity: string,
    destination: string,
  ) {
    const source = this.checkedEntry(id, token, name, identity);
    if (
      typeof destination !== "string" ||
      !destination ||
      /[\x00-\x1f]/.test(destination) ||
      destination.startsWith(name + "/")
    )
      throw Error("Invalid destination");
    const target = this.path(id, token, destination, true);
    const directory = lstatSync(source).isDirectory();
    // rename() alone replaces files and empty folders. Reserve the destination
    // exclusively, including on case-insensitive volumes. Do not copy across devices.
    try {
      if (directory) mkdirSync(target, { mode: 0o700 });
      else closeSync(openSync(target, "wx", 0o600));
    } catch (error: any) {
      if (error.code === "EEXIST") return { conflict: true };
      throw error;
    }
    const reserved = lstatSync(target);
    try {
      renameSync(source, target);
    } catch (error) {
      const current = lstatSync(target, { throwIfNoEntry: false });
      if (
        current &&
        current.dev === reserved.dev &&
        current.ino === reserved.ino
      ) {
        if (directory) rmdirSync(target);
        else if (!current.size) unlinkSync(target);
      }
      throw error;
    }
    return {
      path: destination,
      history: this.relocateRevisions(id, name, destination),
    };
  }
  // Revisions are keyed by relative path. Keep them with moved documents,
  // including descendants of renamed folders, and detach histories on Trash.
  relocateRevisions(id: string, source: string, destination?: string) {
    // The disk operation is already complete. Report a separate warning if a
    // metadata update fails, so a user never has to repeat the operation.
    try {
      this.updateRevisionPaths(id, source, destination);
      return true;
    } catch {
      return false;
    }
  }
  private updateRevisionPaths(
    id: string,
    source: string,
    destination?: string,
  ) {
    this.own(id);
    const dir = join(this.internal, "file-revisions", id);
    if (!existsSync(dir)) return;
    for (const file of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
      const path = join(dir, file);
      const record = JSON.parse(readFileSync(path, "utf8"));
      if (typeof record.name !== "string") continue;
      const under = (prefix: string) =>
        record.name === prefix || record.name.startsWith(prefix + "/");
      if (under(source) && destination)
        record.name = destination + record.name.slice(source.length);
      else if (under(source) || (destination && under(destination)))
        record.name = null;
      else continue;
      const temp = path + "." + randomUUID() + ".tmp";
      writeFileSync(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
      renameSync(temp, path);
    }
  }
  mkdir(id: string, token: string, name: string, alive = () => {}) {
    if (!name) throw new Error("Choose a project folder name");
    const segments = name.split("/");
    if (
      name.length > 4096 ||
      segments.some(
        (s) => !s || s === "." || s === ".." || /[\\\x00-\x1f]/.test(s),
      )
    )
      throw Error("Invalid project folder path");
    for (let i = 1; i <= segments.length; i++) {
      const current = segments.slice(0, i).join("/");
      const path = this.path(id, token, current, true);
      alive();
      this.grant(id, token);
      if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
      if (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink())
        throw new Error("Project path is not a directory");
    }
    return { path: name };
  }
  read(id: string, token: string, name: string, max = 20 * 1024 * 1024) {
    const p = this.path(id, token, name);
    const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > max)
        throw new Error("File is unsupported or exceeds the read limit");
      const bytes = Buffer.alloc(st.size);
      let at = 0;
      while (at < bytes.length) {
        const n = readSync(fd, bytes, at, bytes.length - at, at);
        if (!n) throw new Error("File changed during read");
        at += n;
      }
      this.grant(id, token);
      return { bytes, hash: digest(bytes) };
    } finally {
      closeSync(fd);
    }
  }
  write(
    id: string,
    token: string,
    name: string,
    bytes: Buffer,
    expected: string | null,
    alive = () => {},
  ) {
    if (bytes.length > 20 * 1024 * 1024)
      throw new Error("Write exceeds 20 MiB limit");
    const p = this.path(id, token, name, true);
    if (!name) throw new Error("A filename is required");
    const current = existsSync(p) ? this.read(id, token, name) : null;
    if ((current?.hash ?? null) !== expected)
      throw new Error(
        "File changed or already exists. Refresh before overwriting.",
      );
    const staging = join(dirname(p), `.pagi-${randomUUID()}.tmp`);
    let backup: string | undefined;
    try {
      writeFileSync(staging, bytes, { flag: "wx", mode: 0o600 });
      alive();
      this.path(id, token, name, true);
      const latest = existsSync(p) ? this.read(id, token, name) : null;
      if ((latest?.hash ?? null) !== expected)
        throw new Error("File changed before commit");
      if (current) {
        const dir = join(this.internal, "file-revisions", id);
        mkdirSync(dir, { recursive: true });
        backup = randomUUID();
        writeFileSync(join(dir, backup + ".bin"), current.bytes, {
          flag: "wx",
          mode: 0o600,
        });
        writeFileSync(
          join(dir, backup + ".json"),
          JSON.stringify({
            version: 1,
            name,
            hash: current.hash,
            date: new Date().toISOString(),
          }),
          { flag: "wx", mode: 0o600 },
        );
      }
      alive();
      this.grant(id, token);
      renameSync(staging, p);
      return { hash: digest(bytes), revision: backup };
    } finally {
      if (existsSync(staging)) unlinkSync(staging);
    }
  }
  revisions(id: string, token: string, name: string) {
    this.path(id, token, name, true);
    const dir = join(this.internal, "file-revisions", id);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((n) => n.endsWith(".json"))
      .slice(-200)
      .map((n) => ({
        id: n.slice(0, -5),
        ...JSON.parse(readFileSync(join(dir, n), "utf8")),
      }))
      .filter((r) => r.name === name)
      .sort((a, b) => b.date.localeCompare(a.date));
  }
  restore(
    id: string,
    token: string,
    name: string,
    revision: string,
    expected: string,
  ) {
    if (!validId(revision)) throw new Error("Invalid revision");
    const record = this.revisions(id, token, name).find(
      (r) => r.id === revision,
    );
    if (!record) throw new Error("Revision does not belong to this file");
    const bytes = readFileSync(
      join(this.internal, "file-revisions", id, revision + ".bin"),
    );
    if (digest(bytes) !== record.hash) throw new Error("Revision is damaged");
    return this.write(id, token, name, bytes, expected);
  }
}
