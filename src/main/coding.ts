import { t as uiText } from "../shared/i18n";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  lstatSync,
  realpathSync,
  copyFileSync,
  chmodSync,
  unlinkSync,
  accessSync,
  constants,
} from "node:fs";
import { join, dirname, basename, relative, isAbsolute, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { ContentFolders, digest, validId } from "./content-folders";
import { WebsitePreview } from "./website-preview";
import type {
  CodingProcess,
  CodingSession,
  CodingReview,
} from "../shared/coding";
const exec = promisify(execFile);
let systemGitReady = false;
const gitOptions = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "commit.gpgSign=false",
];
async function git(cwd: string, args: string[], input?: string) {
  if (!systemGitReady && process.platform === "darwin") {
    try {
      await exec("/usr/bin/xcode-select", ["-p"], { timeout: 5000 });
      systemGitReady = true;
    } catch {
      throw Error(
        "Install the macOS command line developer tools before coding in a Git project.",
      );
    }
  }
  if (input !== undefined) {
    return new Promise<string>((resolve, reject) => {
      const child = spawn("/usr/bin/git", [...gitOptions, ...args], {
        cwd,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
        },
      });
      let output = "",
        error = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
      child.stdout.on("data", (d) => (output += d));
      child.stderr.on("data", (d) => (error += d));
      child.on("error", reject);
      child.on("close", (code, exitSignal) => {
        if (exitSignal) error += `\nCommand ended with ${exitSignal}.`;
        clearTimeout(timer);
        code === 0
          ? resolve(output)
          : reject(Error(error || "Git action failed"));
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  }
  const result = await exec("/usr/bin/git", [...gitOptions, ...args], {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  });
  return result.stdout;
}
function safeRelative(name: string) {
  if (
    !name ||
    isAbsolute(name) ||
    name
      .split("/")
      .some((p) => !p || p === "." || p === ".." || p === ".git") ||
    /[\\\x00-\x1f]/.test(name)
  )
    throw Error("Invalid coding file path");
  return name;
}
// Build a tree from literal file bytes. `git add` and checkout can execute
// repository clean/smudge filters, so the host never uses them for snapshots.
async function snapshotTree(copy: string) {
  const names = [
    ...new Set(
      (await git(copy, ["ls-files", "-c", "-o", "--exclude-standard", "-z"]))
        .split("\0")
        .filter(Boolean),
    ),
  ];
  const files: { path: string; mode: string }[] = [];
  let index = "";
  for (const name of names) {
    safeRelative(name);
    const path = join(copy, name);
    let st;
    try {
      st = lstatSync(path);
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!st) {
      index += `0 ${"0".repeat(40)}\t${name}\0`;
      continue;
    }
    if (!st.isFile() || st.isSymbolicLink() || realpathSync(path) !== path)
      throw Error(
        `Linked files and submodules need manual Git review: ${name}`,
      );
    files.push({ path: name, mode: st.mode & 0o111 ? "100755" : "100644" });
  }
  for (let i = 0; i < files.length; i += 100) {
    const batch = files.slice(i, i + 100);
    const hashes = (
      await git(copy, [
        "hash-object",
        "-w",
        "--no-filters",
        "--",
        ...batch.map((f) => f.path),
      ])
    )
      .trim()
      .split("\n");
    batch.forEach((f, j) => {
      index += `${f.mode} ${hashes[j]}\t${f.path}\0`;
    });
  }
  if (index) await git(copy, ["update-index", "-z", "--index-info"], index);
  return (await git(copy, ["write-tree"])).trim();
}
const quote = (value: string) => JSON.stringify(value);
export function commandApproval(program: string, args: string[]) {
  if (program === "git")
    return ["status", "diff", "log", "show", "ls-files", "rev-parse"].includes(
      args[0],
    )
      ? null
      : args.includes("push")
        ? "Push changes"
        : "Run Git action";
  if (
    ["npx", "pip", "pip3", "uv"].includes(program) ||
    args.some((a) => /^(install|add|update|upgrade|fetch|publish)$/.test(a))
  )
    return "Install or publish dependencies";
  if (["npm", "pnpm", "yarn", "bun"].includes(program))
    return ["test", "run", "run-script"].includes(args[0])
      ? null
      : "Run package manager";
  if (
    [
      "node",
      "python",
      "python3",
      "ls",
      "rg",
      "grep",
      "cat",
      "head",
      "tail",
      "wc",
      "find",
      "tsc",
      "vitest",
      "pytest",
    ].includes(program)
  )
    return null;
  return "Run command";
}
function executable(program: string) {
  if (!/^[a-zA-Z0-9._-]+$/.test(program))
    throw Error(
      "Use a program name and separate arguments; shell syntax is not accepted here.",
    );
  const paths = [
    ...new Set([
      ...(process.env.PATH ?? "").split(":"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
    ]),
  ];
  for (const base of paths) {
    if (!base || !isAbsolute(base)) continue;
    const path = join(base, program);
    try {
      accessSync(path, constants.X_OK);
      if (lstatSync(realpathSync(path)).isFile()) return realpathSync(path);
    } catch {}
  }
  throw Error(
    `${program} is not installed or is not in ONO’s PATH. Install its runtime on this Mac, then retry.`,
  );
}
function packageManagerReads(program: string, binary: string): string[] {
  // npm/npx launchers also require sibling lib/ and node_modules/ files. A
  // user-managed Node installation can live outside /usr or Homebrew, where
  // granting just the launcher's bin/ directory is insufficient. Grant only
  // this recognized package, never its installation prefix or the user's home.
  if (!["npm", "npx"].includes(program)) return [];
  const root = dirname(dirname(binary));
  if (
    basename(root) !== "npm" ||
    basename(dirname(root)) !== "node_modules" ||
    dirname(binary) !== join(root, "bin") ||
    !["npm-cli.js", "npx-cli.js"].includes(
      binary.slice(binary.lastIndexOf("/") + 1),
    )
  )
    return [];
  try {
    const file = join(root, "package.json");
    const descriptor = lstatSync(file);
    if (
      realpathSync(root) !== root ||
      !descriptor.isFile() ||
      descriptor.isSymbolicLink() ||
      descriptor.size > 1_000_000
    )
      return [];
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    if (
      pkg.name === "npm" &&
      pkg.bin?.npm === "bin/npm-cli.js" &&
      pkg.bin?.npx === "bin/npx-cli.js"
    )
      return [root];
  } catch {
    /* Unrecognized wrappers keep the narrower existing boundary. */
  }
  return [];
}
export class Coding {
  private sessions = new Map<string, CodingSession>();
  private pending = new Map<string, Promise<CodingSession>>();
  private records = new Map<string, CodingProcess[]>();
  private children = new Map<
    string,
    { thread: string; child: ChildProcess; stop: () => void }
  >();
  private reviews = new Map<
    string,
    { session: CodingSession; tree: string; value: CodingReview }
  >();
  private copies: ContentFolders;
  private previews: WebsitePreview;
  constructor(
    private internal: string,
    private folders: ContentFolders,
  ) {
    mkdirSync(join(internal, "coding"), { recursive: true });
    this.internal = realpathSync(internal);
    internal = this.internal;
    this.copies = new ContentFolders(
      join(internal, "coding-registry"),
      join(internal, "coding-copies"),
      () => true,
    );
    this.previews = new WebsitePreview(this.copies);
  }
  private recordPath(id: string) {
    if (!validId(id)) throw Error("Invalid thread");
    return join(this.internal, "coding", id + ".json");
  }
  private save(id: string) {
    const path = this.recordPath(id);
    writeFileSync(
      path + ".tmp",
      JSON.stringify({
        session: this.sessions.get(id),
        processes: this.records.get(id) ?? [],
      }),
      { mode: 0o600 },
    );
    renameSync(path + ".tmp", path);
  }
  status(ws: string, id: string) {
    if (!this.sessions.has(id) && existsSync(this.recordPath(id))) {
      const saved = JSON.parse(readFileSync(this.recordPath(id), "utf8"));
      if (saved.session?.threadId !== id || saved.session?.workspaceId !== ws)
        throw Error("Coding session ownership changed");
      this.sessions.set(id, saved.session);
      this.records.set(
        id,
        (saved.processes ?? []).map((p: CodingProcess) => ({
          ...p,
          state: p.state === "running" ? "interrupted" : p.state,
        })),
      );
    }
    const session = this.sessions.get(id);
    if (session && session.workspaceId !== ws)
      throw Error("Coding session ownership changed");
    return { session, processes: this.records.get(id) ?? [] };
  }
  scope(session: CodingSession) {
    this.folders.grant(session.workspaceId, session.token);
    if (!session.isolated)
      return {
        folders: this.folders,
        id: session.workspaceId,
        token: session.token,
        path: session.path,
      };
    if (
      session.copyRoot !==
        join(this.internal, "coding-copies", session.threadId) ||
      !session.gitPointerHash ||
      lstatSync(join(session.copyRoot, ".git")).isSymbolicLink() ||
      digest(readFileSync(join(session.copyRoot, ".git"))) !==
        session.gitPointerHash
    )
      throw Error(
        "Coding Git metadata changed. Saved work is preserved for recovery.",
      );
    const grant = this.copies.info(session.threadId);
    if (!grant || grant.path !== session.path)
      throw Error("Coding copy needs recovery. Saved work is preserved.");
    this.copies.grant(session.threadId, grant.token);
    return {
      folders: this.copies,
      id: session.threadId,
      token: grant.token,
      path: grant.path,
    };
  }
  async prepare(ws: string, id: string, alive: () => void) {
    const old = this.status(ws, id).session;
    if (old) {
      this.scope(old);
      return old;
    }
    const pending = this.pending.get(id);
    if (pending) return pending;
    const preparing = (async () => {
      const root = this.folders.info(ws);
      if (!root) throw Error("Connect a workspace folder first");
      this.folders.grant(ws, root.token);
      alive();
      let repository: string | undefined;
      let ancestor = root.path;
      while (
        ancestor !== dirname(ancestor) &&
        !existsSync(join(ancestor, ".git"))
      )
        ancestor = dirname(ancestor);
      if (existsSync(join(ancestor, ".git"))) {
        // A failed Git lookup must never silently downgrade to direct edits.
        repository = (
          await git(root.path, ["rev-parse", "--show-toplevel"])
        ).trim();
      }
      alive();
      const session: CodingSession = {
        workspaceId: ws,
        threadId: id,
        token: root.token,
        path: root.path,
        isolated: !!repository,
      };
      if (repository) {
        repository = realpathSync(repository);
        const prefix = relative(repository, root.path);
        if (prefix.startsWith(".."))
          throw Error("Workspace is outside its Git repository");
        const copy = join(this.internal, "coding-copies", id);
        mkdirSync(dirname(copy), { recursive: true });
        if (existsSync(copy))
          throw Error(
            "An earlier coding copy needs recovery. It has been preserved.",
          );
        let initial = "HEAD";
        try {
          await git(repository, ["rev-parse", "--verify", "HEAD"]);
        } catch {
          const empty = (
            await git(
              repository,
              ["hash-object", "-w", "-t", "tree", "--stdin"],
              "",
            )
          ).trim();
          initial = (
            await git(repository, [
              "-c",
              "user.name=ONO",
              "-c",
              "user.email=coding@ono.invalid",
              "commit-tree",
              empty,
              "-m",
              "ONO isolated starting point",
            ])
          ).trim();
        }
        await git(repository, [
          "worktree",
          "add",
          "--no-checkout",
          "--detach",
          copy,
          initial,
        ]);
        try {
          await git(copy, ["read-tree", "HEAD"]);
          // Carry the user's tracked edits and untracked, non-ignored files into the isolated snapshot.
          const names = (
            await git(repository, [
              "ls-files",
              "-c",
              "-o",
              "--exclude-standard",
              "-z",
            ])
          )
            .split("\0")
            .filter(Boolean);
          let size = 0;
          for (const name of new Set(names)) {
            alive();
            safeRelative(name);
            const source = join(repository, name),
              dest = join(copy, name);
            if (!existsSync(source)) {
              if (existsSync(dest)) unlinkSync(dest);
              continue;
            }
            const st = lstatSync(source);
            if (
              st.isSymbolicLink() ||
              !st.isFile() ||
              realpathSync(source) !== source
            )
              throw Error(
                `Coding snapshot does not support linked files or submodules: ${name}`,
              );
            size += st.size;
            if (size > 1024 * 1024 * 1024)
              throw Error(
                "Coding snapshot exceeds 1 GB. Connect a smaller project folder.",
              );
            if (existsSync(dest) && lstatSync(dest).isSymbolicLink())
              unlinkSync(dest);
            mkdirSync(dirname(dest), { recursive: true });
            if (realpathSync(dirname(dest)) !== dirname(dest))
              throw Error("Linked snapshot directory is not supported");
            copyFileSync(source, dest);
            chmodSync(dest, st.mode & 0o777);
          }
          const base = await snapshotTree(copy);
          const path = join(copy, prefix);
          mkdirSync(path, { recursive: true });
          alive();
          const gitDirectory = realpathSync(
            (await git(copy, ["rev-parse", "--absolute-git-dir"])).trim(),
          );
          const gitCommonDirectory = realpathSync(
            (
              await git(copy, [
                "rev-parse",
                "--path-format=absolute",
                "--git-common-dir",
              ])
            ).trim(),
          );
          // Keep the dirty starting tree reachable through a private baseline
          // reference, even after commands commit or stage a later version.
          await git(copy, ["update-ref", "refs/ono-baselines/" + id, base]);
          alive();
          this.copies.attach(id, path);
          Object.assign(session, {
            path,
            repository,
            prefix,
            base,
            copyRoot: copy,
            gitDirectory,
            gitCommonDirectory,
            gitPointerHash: digest(readFileSync(join(copy, ".git"))),
          });
        } catch (error) {
          // Only our just-created, unpublished snapshot is removed. No agent
          // edits can have started until prepare resolves.
          await git(repository, ["worktree", "remove", "--force", copy]).catch(
            () => {},
          );
          await git(repository, [
            "update-ref",
            "-d",
            "refs/ono-baselines/" + id,
          ]).catch(() => {});
          throw error;
        }
      }
      alive();
      this.sessions.set(id, session);
      this.records.set(id, []);
      this.save(id);
      return session;
    })();
    this.pending.set(id, preparing);
    try {
      return await preparing;
    } finally {
      this.pending.delete(id);
    }
  }
  async run(
    session: CodingSession,
    args: {
      program: string;
      args?: string[];
      directory?: string;
      background?: boolean;
    },
    signal: AbortSignal,
    alive: () => void,
    confirm: (text: string) => Promise<boolean>,
  ) {
    if (
      !args ||
      typeof args.program !== "string" ||
      !Array.isArray(args.args ?? []) ||
      (args.args ?? []).some(
        (a) => typeof a !== "string" || a.includes("\0") || a.length > 10000,
      ) ||
      (args.args?.length ?? 0) > 100
    )
      throw Error("Invalid command arguments");
    const argv = args.args ?? [],
      program = executable(args.program),
      scope = this.scope(session);
    const directory = scope.folders.path(
      scope.id,
      scope.token,
      args.directory ?? "",
    );
    if (!lstatSync(directory).isDirectory())
      throw Error("Command directory is not a folder");
    if (
      session.isolated &&
      args.program === "git" &&
      ![
        "status",
        "diff",
        "log",
        "show",
        "ls-files",
        "rev-parse",
        "add",
        "commit",
        "push",
      ].includes(argv[0])
    )
      throw Error(
        "In an isolated copy, use git status, diff, log, show, ls-files, rev-parse, add, commit or push. Other repository operations stay in your Git client.",
      );
    const approval = commandApproval(args.program, argv);
    const label = [
      args.program,
      ...argv.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)),
    ].join(" ");
    if (
      approval &&
      !(await confirm(
        uiText(
          "{0}?\n\n{1}\n\nFolder: {2}\nNetwork access will be available for this command.",
          uiText(approval),
          label,
          session.path,
        ),
      ))
    )
      return { denied: true };
    alive();
    this.scope(session);
    if (signal.aborted) throw Error("Cancelled");
    if (process.platform !== "darwin" || !existsSync("/usr/bin/sandbox-exec"))
      throw Error(
        "Workspace command protection is unavailable on this system. No command was started.",
      );
    const home = join(this.internal, "coding-home", session.threadId),
      temp = join(home, "tmp");
    mkdirSync(temp, { recursive: true });
    const rows = this.records.get(session.threadId) ?? [];
    if (rows.filter((p) => p.state === "running").length >= 3)
      throw Error("Stop an existing command before starting another");
    const processId = randomUUID();
    // Profiles must be outside every directory writable by the command.
    const profile = join(this.internal, "coding", processId + ".sb");
    const gitDir = session.gitCommonDirectory;
    const reads = [
      "/System",
      "/usr",
      "/bin",
      "/sbin",
      "/Library",
      "/private/etc",
      "/dev",
      "/opt/homebrew",
      scope.path,
      home,
      dirname(program),
      ...packageManagerReads(args.program, program),
      ...(gitDir ? [gitDir] : []),
    ];
    const gitWrites =
      session.isolated && args.program === "git" && approval
        ? [
            "index",
            "index.lock",
            "HEAD",
            "HEAD.lock",
            "COMMIT_EDITMSG",
            "logs/HEAD",
          ]
            .map(
              (name) => `(literal ${quote(join(session.gitDirectory!, name))})`,
            )
            .join(" ") +
          ` (subpath ${quote(join(gitDir!, "objects"))})` +
          (argv[0] === "push"
            ? ` (subpath ${quote(join(gitDir!, "refs/remotes"))}) (subpath ${quote(join(gitDir!, "logs/refs/remotes"))})`
            : "")
        : "";
    const policy = `(version 1)\n(deny default)\n(allow process*)\n(allow signal (target self))\n(allow signal (target children))\n(allow sysctl-read)\n(allow mach-lookup)\n(allow file-read* (literal "/"))\n(allow file-read-metadata)\n(allow file-map-executable)\n(allow file-read* ${reads.map((p) => `(subpath ${quote(p)})`).join(" ")}${session.copyRoot ? ` (literal ${quote(join(session.copyRoot, ".git"))})` : ""})\n(allow file-write* (subpath ${quote(scope.path)}) (subpath ${quote(home)}) (literal "/dev/null") ${gitWrites})\n${session.isolated ? `(deny file-write* (literal ${quote(join(session.copyRoot!, ".git"))}) (subpath ${quote(join(session.copyRoot!, ".git"))}))` : ""}\n(allow network-bind (local ip "localhost:*"))\n(allow network-inbound (local ip "localhost:*"))\n(allow network-outbound ${approval ? "" : '(remote ip "localhost:*")'})\n`;
    writeFileSync(profile, policy, { mode: 0o600 });
    const record: CodingProcess = {
      id: processId,
      command: label,
      state: "running",
      started: new Date().toISOString(),
      output: "",
    };
    this.records.set(session.threadId, [...rows.slice(-19), record]);
    const child = spawn(
      "/usr/bin/sandbox-exec",
      ["-f", profile, program, ...argv],
      {
        cwd: directory,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: [
            dirname(program),
            process.env.PATH ?? "",
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
          ].join(":"),
          HOME: home,
          TMPDIR: temp,
          LANG: "en_US.UTF-8",
          TERM: "dumb",
          NO_COLOR: "1",
          CI: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "core.hooksPath",
          GIT_CONFIG_VALUE_0: "/dev/null",
          GIT_CONFIG_KEY_1: "core.fsmonitor",
          GIT_CONFIG_VALUE_1: "false",
        },
      },
    );
    // A fixed, input-free guard watches this pipe. Parent crashes close it and
    // terminate only this command's process group, including server descendants.
    const guard = spawn(
      "/bin/sh",
      [
        "-c",
        'cat >/dev/null; kill -TERM -"$1" 2>/dev/null; sleep 1; kill -KILL -"$1" 2>/dev/null',
        "ono-command-guard",
        String(child.pid),
      ],
      { stdio: ["pipe", "ignore", "ignore"], detached: true },
    );
    guard.stdin?.on("error", () => {});
    guard.on("error", () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
    });
    guard.unref();
    const stop = () => {
      if (record.state !== "running") return;
      record.state = "stopped";
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {}
      const kill = setTimeout(() => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {}
      }, 1200);
      kill.unref();
      this.save(session.threadId);
    };
    this.children.set(processId, { thread: session.threadId, child, stop });
    const onAbort = () => stop();
    signal.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(stop, args.background ? 30 * 60_000 : 120_000);
    const output = (bytes: Buffer) => {
      record.output = (
        record.output + bytes.toString().replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
      ).slice(-64_000);
      const url = record.output.match(
        /https?:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}[^\s\x1b]*/,
      )?.[0];
      if (url) record.previewUrl = url.replace("localhost", "127.0.0.1");
    };
    child.stdout?.on("data", output);
    child.stderr?.on("data", output);
    child.on("error", (e) => {
      record.output += "\n" + e.message;
      record.state = "failed";
    });
    child.on("close", (code, exitSignal) => {
      if (exitSignal) record.output += `\nCommand ended with ${exitSignal}.`;
      guard.stdin?.end();
      clearTimeout(timeout);
      try {
        unlinkSync(profile);
      } catch {}
      signal.removeEventListener("abort", onAbort);
      record.finished = new Date().toISOString();
      record.exitCode = code;
      if (record.state === "running")
        record.state = code === 0 ? "done" : "failed";
      this.children.delete(processId);
      this.save(session.threadId);
    });
    this.save(session.threadId);
    await new Promise((resolve) => setTimeout(resolve, 350));
    alive();
    return { ...record };
  }
  async poll(session: CodingSession, id: string) {
    this.scope(session);
    const row = this.records.get(session.threadId)?.find((p) => p.id === id);
    if (!row) throw Error("Unknown command");
    if (row.state === "running")
      await new Promise((resolve) => setTimeout(resolve, 1000));
    return { ...row };
  }
  stop(threadId: string, processId?: string) {
    for (const [id, p] of this.children)
      if (p.thread === threadId && (!processId || processId === id)) p.stop();
  }
  close() {
    this.stopAll();
    this.previews.close();
  }
  stopAll() {
    for (const p of this.children.values()) p.stop();
  }
  hasActiveProcesses() {
    return this.children.size > 0 || this.pending.size > 0;
  }
  preview(session: CodingSession, path: string) {
    const s = this.scope(session);
    return this.previews.open(s.id, s.token, path);
  }
  async review(session: CodingSession): Promise<CodingReview> {
    this.scope(session);
    if (!session.isolated)
      return {
        token: "direct",
        isolated: false,
        files: [],
        diff: "Changes are made directly in this workspace folder. File edits retain ONO revisions.",
      };
    const copy = (
      await git(session.path, ["rev-parse", "--show-toplevel"])
    ).trim();
    const tree = await snapshotTree(copy);
    const paths = (
      await git(copy, ["diff", "--name-only", "-z", session.base!, tree])
    )
      .split("\0")
      .filter(Boolean);
    for (const path of paths) {
      safeRelative(path);
      const changedPath = join(copy, path);
      if (existsSync(changedPath) && lstatSync(changedPath).isSymbolicLink())
        throw Error("Review linked files in Git before applying them");
      if (session.prefix && !path.startsWith(session.prefix + "/"))
        throw Error("Changes outside the connected folder cannot be applied");
    }
    const diff = await git(copy, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--binary",
      session.base!,
      tree,
    ]);
    if (diff.length > 2_000_000)
      throw Error(
        "This review is too large. Review and apply a smaller set of changes in Git.",
      );
    const value = { token: randomUUID(), isolated: true, files: paths, diff };
    this.reviews.set(session.threadId, { session, tree, value });
    return value;
  }
  async apply(session: CodingSession, token: string) {
    this.scope(session);
    if ([...this.children.values()].some((p) => p.thread === session.threadId))
      throw Error("Stop running commands before applying changes");
    const review = this.reviews.get(session.threadId);
    if (!review || review.value.token !== token || review.session !== session)
      throw Error("Refresh the change review first");
    const copy = (
      await git(session.path, ["rev-parse", "--show-toplevel"])
    ).trim();
    if ((await snapshotTree(copy)) !== review.tree)
      throw Error("Changes were updated. Review the new diff before applying.");
    for (const path of review.value.files) {
      const local = session.prefix
        ? path.slice(session.prefix.length + 1)
        : path;
      let base: Buffer | undefined;
      try {
        const r = await exec(
          "/usr/bin/git",
          [...gitOptions, "show", `${session.base}:${path}`],
          { cwd: copy, encoding: "buffer", maxBuffer: 20 * 1024 * 1024 },
        );
        base = r.stdout;
      } catch {}
      const sourceRoot = this.folders.grant(
        session.workspaceId,
        session.token,
      ).path;
      safeRelative(local);
      const p = join(sourceRoot, local);
      // Check every existing ancestor, including when a new directory is in the patch.
      const parts = local.split("/");
      for (let i = 1; i <= parts.length; i++) {
        const current = join(sourceRoot, ...parts.slice(0, i));
        if (!existsSync(current)) break;
        if (lstatSync(current).isSymbolicLink())
          throw Error("Linked apply destination is not supported");
      }
      const actual = existsSync(p)
        ? this.folders.read(session.workspaceId, session.token, local).bytes
        : undefined;
      if ((base ? digest(base) : null) !== (actual ? digest(actual) : null))
        throw Error(
          `${local} changed in your workspace. Resolve that change before applying.`,
        );
    }
    if (!review.value.files.length) return { applied: 0 };
    await git(
      session.repository!,
      ["apply", "--check", "--binary", "-"],
      review.value.diff,
    );
    this.scope(session);
    await git(
      session.repository!,
      ["apply", "--binary", "-"],
      review.value.diff,
    );
    session.base = review.tree;
    await git(copy, [
      "update-ref",
      "refs/ono-baselines/" + session.threadId,
      review.tree,
    ]);
    this.reviews.delete(session.threadId);
    this.save(session.threadId);
    return { applied: review.value.files.length };
  }
}
