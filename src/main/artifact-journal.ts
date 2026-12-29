import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ContentFolders, digest, validId } from "./content-folders";
import { operations, type BannerOperations } from "./banner";

type Pending = {
  version: 1;
  threadId: string;
  previousHash: string | null;
  manifest: any;
};
const hash = (value: unknown) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function atomic(path: string, value: unknown) {
  writeFileSync(path + ".tmp", JSON.stringify(value), { mode: 0o600 });
  renameSync(path + ".tmp", path);
}
function comparable(a: any) {
  return JSON.stringify({
    ...a,
    revisions: a.revisions.map(({ exported: _exported, ...r }: any) => r),
  });
}

/** A local journal bridges the exported PNG, manifest and conversation saves. */
export class ArtifactJournal {
  constructor(
    private internal: string,
    private folders: ContentFolders,
  ) {}
  commit(input: {
    manifest: any;
    threadId: string;
    runId: string;
    token: string;
    source: Buffer;
    png: Buffer;
    op: BannerOperations;
    alive: () => void;
    attach: (artifactId: string) => void;
  }) {
    const { manifest: prior, source, png, op } = input;
    const dir = join(this.internal, "artifacts", prior.id);
    const manifestPath = join(dir, "manifest.json"),
      pendingPath = join(dir, "pending.json");
    const current = existsSync(manifestPath)
      ? readFileSync(manifestPath, "utf8")
      : null;
    if (existsSync(pendingPath))
      throw new Error(
        "A previous banner save needs recovery. Reopen the app before making another revision.",
      );
    if (
      (current === null && prior.revisions.length) ||
      (current !== null &&
        JSON.stringify(JSON.parse(current)) !== JSON.stringify(prior))
    )
      throw new Error(
        "This banner changed during editing. Try again with its current revision.",
      );
    const id = randomUUID(),
      filename = `banner-${prior.id.slice(0, 8)}-r${prior.revisions.length + 1}.png`;
    const manifest = {
      ...prior,
      currentRevisionId: id,
      revisions: [
        ...prior.revisions,
        {
          id,
          filename,
          operations: op,
          runId: input.runId,
          sha256: digest(png),
          createdAt: new Date().toISOString(),
          exported: false,
        },
      ],
    };
    const pending: Pending = {
      version: 1,
      threadId: input.threadId,
      previousHash: current === null ? null : digest(current),
      manifest,
    };
    input.alive();
    mkdirSync(dir, { recursive: true });
    const staged: string[] = [];
    try {
      writeFileSync(pendingPath, JSON.stringify(pending), {
        flag: "wx",
        mode: 0o600,
      });
      staged.push(pendingPath);
      if (!existsSync(join(dir, "source.bin"))) {
        writeFileSync(join(dir, "source.bin"), source, {
          flag: "wx",
          mode: 0o600,
        });
        staged.push(join(dir, "source.bin"));
      }
      writeFileSync(join(dir, id + ".png"), png, { flag: "wx", mode: 0o600 });
      staged.push(join(dir, id + ".png"));
      this.folders.write(
        prior.workspaceId,
        input.token,
        filename,
        png,
        null,
        input.alive,
      );
    } catch (e) {
      for (const file of staged.reverse()) unlinkSync(file);
      if (!prior.revisions.length && !readdirSync(dir).length) rmdirSync(dir);
      throw e;
    }
    // From here onward the exported file must survive any error. The journal
    // remains until both the manifest and its conversation link are durable.
    try {
      manifest.revisions.at(-1)!.exported = true;
      atomic(manifestPath, manifest);
      input.attach(prior.id);
      unlinkSync(pendingPath);
    } catch {
      throw new Error(
        "The PNG was saved, but its history needs recovery. Reopen the app to reconnect the saved revision; do not repeat the export.",
      );
    }
    return {
      artifactId: prior.id,
      filename,
      width: op.width,
      height: op.height,
      revision: manifest.revisions.length,
    };
  }

  recover(
    attach: (threadId: string, manifest: any, checkOnly: boolean) => boolean,
  ) {
    const base = join(this.internal, "artifacts");
    if (!existsSync(base)) return;
    for (const id of readdirSync(base).filter(validId).slice(0, 1000)) {
      const dir = join(base, id),
        pendingPath = join(dir, "pending.json");
      if (!existsSync(pendingPath)) continue;
      try {
        const raw = readFileSync(pendingPath);
        if (raw.length > 2_000_000) continue;
        const pending: Pending = JSON.parse(raw.toString("utf8"));
        const a = pending.manifest,
          revision = a?.revisions?.at(-1);
        if (
          pending.version !== 1 ||
          !validId(pending.threadId) ||
          !(pending.previousHash === null || hash(pending.previousHash)) ||
          a?.version !== 1 ||
          a.id !== id ||
          !validId(a.workspaceId) ||
          !hash(a.source?.sha256) ||
          !Array.isArray(a.revisions) ||
          !a.revisions.length ||
          a.revisions.length > 1000 ||
          a.currentRevisionId !== revision?.id ||
          !a.revisions.every(
            (r: any) =>
              validId(r.id) &&
              validId(r.runId) &&
              hash(r.sha256) &&
              typeof r.filename === "string" &&
              /^banner-[-\w]+\.png$/.test(r.filename),
          )
        )
          continue;
        for (const r of a.revisions) operations(r.operations);
        if (
          digest(readFileSync(join(dir, "source.bin"))) !== a.source.sha256 ||
          digest(readFileSync(join(dir, revision.id + ".png"))) !==
            revision.sha256
        )
          continue;
        const manifestPath = join(dir, "manifest.json");
        const current = existsSync(manifestPath)
          ? readFileSync(manifestPath, "utf8")
          : null;
        if (
          (current === null ? null : digest(current)) !==
            pending.previousHash &&
          (current === null ||
            comparable(JSON.parse(current)) !== comparable(a))
        )
          continue;
        revision.exported = false;
        const root = this.folders.info(a.workspaceId);
        if (root) {
          try {
            revision.exported =
              this.folders.read(
                a.workspaceId,
                root.token,
                revision.filename,
                25_000_000,
              ).hash === revision.sha256;
          } catch {
            /* Recovery never recreates files in a changed/disconnected folder. */
          }
        }
        // The callback validates thread ownership before writing the manifest.
        if (!attach(pending.threadId, a, true)) continue;
        atomic(manifestPath, a);
        if (!attach(pending.threadId, a, false)) continue;
        unlinkSync(pendingPath);
      } catch {
        /* Preserve incomplete, damaged or future journals and all original bytes. */
      }
    }
  }

  export(ws: string, artifact: any) {
    const root = this.folders.info(ws);
    if (!root)
      throw new Error("Connect a folder in Files before saving this PNG.");
    const revision = artifact.revisions.at(-1);
    const bytes = readFileSync(
      join(this.internal, "artifacts", artifact.id, revision.id + ".png"),
    );
    if (digest(bytes) !== revision.sha256)
      throw new Error(
        "Saved image is damaged. Original bytes and history have been preserved.",
      );
    let existing: string | null = null;
    try {
      existing = this.folders.read(
        ws,
        root.token,
        revision.filename,
        25_000_000,
      ).hash;
    } catch {
      /* A failed lookup still goes through the create-only write below. */
    }
    if (existing !== revision.sha256) {
      // A recovered name may now belong to another user file. Keep that file.
      const filename =
        existing === null
          ? revision.filename
          : `banner-${artifact.id.slice(0, 8)}-${revision.id}.png`;
      let alreadySaved = false;
      if (filename !== revision.filename) {
        try {
          alreadySaved =
            this.folders.read(ws, root.token, filename, 25_000_000).hash ===
            revision.sha256;
        } catch {}
      }
      if (!alreadySaved)
        this.folders.write(ws, root.token, filename, bytes, null);
      revision.filename = filename;
    }
    revision.exported = true;
    atomic(
      join(this.internal, "artifacts", artifact.id, "manifest.json"),
      artifact,
    );
    return { filename: revision.filename };
  }
}
