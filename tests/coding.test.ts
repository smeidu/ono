import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  chmodSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { Coding, commandApproval } from "../src/main/coding";
import { ContentFolders } from "../src/main/content-folders";
function setup(t: TestContext, repository = false) {
  const dir = mkdtempSync(join(tmpdir(), "ono-coding-test-"));
  const internal = join(dir, "state"),
    folders = new ContentFolders(internal, join(dir, "files"), () => true);
  const root = folders.ensure("one");
  const git = (...args: string[]) =>
    execFileSync(
      "/usr/bin/git",
      ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args],
      { cwd: root.path, encoding: "utf8" },
    );
  if (repository) {
    git("init", "-q");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "ONO Test");
    writeFileSync(join(root.path, "file.txt"), "original\n");
    git("add", ".");
    git("commit", "-qm", "Initial");
  }
  const coding = new Coding(internal, folders);
  t.after(() => {
    coding.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { coding, folders, root, dir, internal };
}
test("coding access classifies dependency installs and pushes for explicit approval", () => {
  assert.equal(commandApproval("npm", ["test"]), null);
  assert.equal(commandApproval("npm", ["run", "build"]), null);
  assert.ok(commandApproval("npm", ["install"]));
  assert.ok(commandApproval("npx", ["vite"]));
  assert.match(commandApproval("git", ["push", "origin", "topic"])!, /Push/);
  assert.ok(commandApproval("sh", ["-c", "npm install"]));
});
test("Git coding snapshot includes unsaved Git changes, stays separate and applies only reviewed changes", async (t) => {
  const f = setup(t, true);
  writeFileSync(join(f.root.path, "file.txt"), "user edit\n");
  writeFileSync(join(f.root.path, "draft.md"), "user draft\n");
  const s = await f.coding.prepare("one", "thread", () => {});
  assert.equal(s.isolated, true);
  assert.notEqual(s.path, f.root.path);
  assert.equal(readFileSync(join(s.path, "file.txt"), "utf8"), "user edit\n");
  assert.equal(readFileSync(join(s.path, "draft.md"), "utf8"), "user draft\n");
  writeFileSync(join(s.path, "file.txt"), "agent edit\n");
  mkdirSync(join(s.path, "new"));
  writeFileSync(join(s.path, "new", "result.md"), "Result\n");
  assert.equal(
    readFileSync(join(f.root.path, "file.txt"), "utf8"),
    "user edit\n",
  );
  const review = await f.coding.review(s);
  assert.match(review.diff, /agent edit/);
  assert.ok(!review.files.includes("draft.md"));
  await assert.rejects(f.coding.apply(s, "wrong"), /Refresh/);
  assert.equal((await f.coding.apply(s, review.token)).applied, 2);
  assert.equal(
    readFileSync(join(f.root.path, "new", "result.md"), "utf8"),
    "Result\n",
  );
  writeFileSync(join(s.path, "file.txt"), "second agent edit\n");
  const next = await f.coding.review(s);
  writeFileSync(join(f.root.path, "file.txt"), "concurrent user edit\n");
  await assert.rejects(
    f.coding.apply(s, next.token),
    /changed in your workspace/,
  );
  assert.equal(
    readFileSync(join(f.root.path, "file.txt"), "utf8"),
    "concurrent user edit\n",
  );
  const restored = new Coding(f.internal, f.folders);
  assert.equal(restored.status("one", "thread").session?.path, s.path);
  restored.close();
});
test("ordinary folder commands are contained, record output, require approvals and stop child servers", async (t) => {
  const f = setup(t),
    signal = new AbortController();
  const s = await f.coding.prepare("one", "thread", () => {});
  assert.equal(s.isolated, false);
  const run = (await f.coding.run(
    s,
    {
      program: "node",
      args: [
        "-e",
        "require('fs').writeFileSync('result.txt','done'); console.log('tested')",
      ],
    },
    signal.signal,
    () => {},
    async () => false,
  )) as any;
  let result: any = run;
  for (let i = 0; i < 10 && result.state === "running"; i++)
    result = await f.coding.poll(s, run.id);
  assert.equal(result.state, "done", JSON.stringify(result));
  assert.equal(result.exitCode, 0);
  assert.match(result.output, /tested/);
  assert.equal(readFileSync(join(s.path, "result.txt"), "utf8"), "done");
  const denied = await f.coding.run(
    s,
    { program: "node", args: ["install"] },
    signal.signal,
    () => {},
    async () => false,
  );
  assert.deepEqual(denied, { denied: true });
  const outside = join(f.dir, "outside.txt");
  const escape = (await f.coding.run(
    s,
    {
      program: "node",
      args: [
        "-e",
        `require('fs').writeFileSync(${JSON.stringify(outside)},'outside')`,
      ],
    },
    signal.signal,
    () => {},
    async () => false,
  )) as any;
  result = escape;
  for (let i = 0; i < 10 && result.state === "running"; i++)
    result = await f.coding.poll(s, escape.id);
  assert.equal(result.state, "failed");
  assert.equal(existsSync(outside), false);
  const server = (await f.coding.run(
    s,
    {
      program: "node",
      args: [
        "-e",
        "const s=require('http').createServer((q,r)=>r.end('preview'));s.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+s.address().port))",
      ],
      background: true,
    },
    signal.signal,
    () => {},
    async () => false,
  )) as any;
  result = await f.coding.poll(s, server.id);
  assert.equal(result.state, "running", result.output);
  assert.ok(result.previewUrl, result.output);
  assert.equal(await (await fetch(result.previewUrl)).text(), "preview");
  f.coding.stop("thread", server.id);
  for (
    let i = 0;
    i < 10 &&
    f.coding.status("one", "thread").processes.find((p) => p.id === server.id)
      ?.finished === undefined;
    i++
  )
    await new Promise((r) => setTimeout(r, 100));
  await assert.rejects(fetch(result.previewUrl));
});

test("approved installs and Git commits run inside the coding copy without changing the original", async (t) => {
  const f = setup(t, true);
  const s = await f.coding.prepare("one", "thread", () => {});
  const originalHead = execFileSync("/usr/bin/git", ["rev-parse", "HEAD"], {
    cwd: f.root.path,
    encoding: "utf8",
  });
  const controller = new AbortController();
  const approvals: string[] = [];
  async function command(program: string, args: string[]) {
    let p: any = await f.coding.run(
      s,
      { program, args },
      controller.signal,
      () => {},
      async (text) => {
        approvals.push(text);
        return true;
      },
    );
    for (let i = 0; i < 20 && p.state === "running"; i++)
      p = await f.coding.poll(s, p.id);
    assert.equal(p.state, "done", p.output);
    return p;
  }
  mkdirSync(join(s.path, "vendor", "test-package"), { recursive: true });
  writeFileSync(
    join(s.path, "vendor", "test-package", "package.json"),
    JSON.stringify({ name: "ono-local-fixture", version: "1.0.0" }),
  );
  writeFileSync(
    join(s.path, "package.json"),
    JSON.stringify({
      name: "coding-fixture",
      version: "1.0.0",
      dependencies: { "ono-local-fixture": "file:vendor/test-package" },
    }),
  );
  writeFileSync(join(s.path, ".gitignore"), "node_modules/\n");
  await command("npm", [
    "install",
    "--offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  assert.ok(
    existsSync(
      join(s.path, "node_modules", "ono-local-fixture", "package.json"),
    ),
  );
  assert.match(approvals[0], /Install.*npm install/s);
  assert.equal(existsSync(join(f.root.path, "node_modules")), false);
  await command("git", ["add", "-A"]);
  await command("git", ["commit", "-m", "Coding fixture"]);
  assert.equal(
    execFileSync("/usr/bin/git", ["rev-parse", "HEAD"], {
      cwd: f.root.path,
      encoding: "utf8",
    }),
    originalHead,
  );
  assert.notEqual(
    execFileSync("/usr/bin/git", ["rev-parse", "HEAD"], {
      cwd: s.path,
      encoding: "utf8",
    }),
    originalHead,
  );
  const reviewed = await f.coding.review(s);
  writeFileSync(join(s.path, "later.txt"), "more changes");
  await assert.rejects(
    f.coding.apply(s, reviewed.token),
    /Review the new diff/,
  );
  let blocked: any = await f.coding.run(
    s,
    {
      program: "node",
      args: ["-e", "require('fs').writeFileSync('.git','changed')"],
    },
    controller.signal,
    () => {},
    async () => false,
  );
  while (blocked.state === "running")
    blocked = await f.coding.poll(s, blocked.id);
  assert.equal(blocked.state, "failed");
  assert.doesNotThrow(() => f.coding.scope(s));
});
test("a user-managed npm can load its sibling runtime without gaining access to adjacent private files", async (t) => {
  const f = setup(t);
  const session = await f.coding.prepare("one", "thread", () => {});
  const root = join(f.dir, "toolchain", "lib", "node_modules", "npm");
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(root, "lib"));
  const bin = join(f.dir, "toolchain", "bin");
  mkdirSync(bin);
  const secret = join(f.dir, "adjacent-private.txt");
  writeFileSync(secret, "must stay outside the command sandbox");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "npm",
      type: "commonjs",
      bin: { npm: "bin/npm-cli.js", npx: "bin/npx-cli.js" },
    }),
  );
  writeFileSync(
    join(root, "lib", "cli.js"),
    `const fs=require('node:fs');try{fs.readFileSync(${JSON.stringify(secret)});process.exit(90)}catch(e){if(e.code!=='EPERM'&&e.code!=='EACCES')throw e;}console.log('sibling runtime loaded; adjacent file blocked');`,
  );
  const launcher = join(root, "bin", "npm-cli.js");
  writeFileSync(launcher, `#!${process.execPath}\nrequire('../lib/cli.js');\n`);
  chmodSync(launcher, 0o755);
  symlinkSync(launcher, join(bin, "npm"));
  const priorPath = process.env.PATH;
  process.env.PATH = bin + ":" + priorPath;
  t.after(() => {
    process.env.PATH = priorPath;
  });
  let processRecord: any = await f.coding.run(
    session,
    { program: "npm", args: ["--version"] },
    new AbortController().signal,
    () => {},
    async () => true,
  );
  for (let i = 0; i < 10 && processRecord.state === "running"; i++)
    processRecord = await f.coding.poll(session, processRecord.id);
  assert.equal(processRecord.state, "done", processRecord.output);
  assert.match(
    processRecord.output,
    /sibling runtime loaded; adjacent file blocked/,
  );
});

test("cancelled snapshot preparation cleans up only its new copy and can be retried", async (t) => {
  const f = setup(t, true);
  let checks = 0;
  await assert.rejects(
    f.coding.prepare("one", "thread", () => {
      if (++checks >= 3) throw Error("Cancelled");
    }),
    /Cancelled/,
  );
  assert.equal(existsSync(join(f.internal, "coding-copies", "thread")), false);
  assert.equal(
    readFileSync(join(f.root.path, "file.txt"), "utf8"),
    "original\n",
  );
  const s = await f.coding.prepare("one", "thread", () => {});
  const pointer = join(s.copyRoot!, ".git");
  const before = readFileSync(pointer);
  writeFileSync(pointer, "gitdir: /tmp/somewhere-else\n");
  assert.throws(() => f.coding.scope(s), /metadata changed/);
  writeFileSync(pointer, before);
});

test("host snapshots and review do not run repository clean or smudge filters", async (t) => {
  const f = setup(t, true);
  const marker = join(f.dir, "filter-was-executed");
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, { cwd: f.root.path, encoding: "utf8" });
  // A harmless sentinel proves that neither filter command is executed by ONO.
  const filter = `touch '${marker}'; cat`;
  git("config", "filter.fixture.clean", filter);
  git("config", "filter.fixture.smudge", filter);
  writeFileSync(join(f.root.path, ".gitattributes"), "*.txt filter=fixture\n");
  writeFileSync(join(f.root.path, "with spaces.txt"), "literal bytes\n");
  const s = await f.coding.prepare("one", "thread", () => {});
  writeFileSync(join(s.path, "file.txt"), "new bytes\n");
  const review = await f.coding.review(s);
  assert.match(review.diff, /new bytes/);
  assert.equal(existsSync(marker), false);
  assert.equal(
    readFileSync(join(s.path, "with spaces.txt"), "utf8"),
    "literal bytes\n",
  );
});

test("a Git project with no commits still uses an isolated coding copy", async (t) => {
  const f = setup(t);
  execFileSync("/usr/bin/git", ["init", "-q"], { cwd: f.root.path });
  writeFileSync(join(f.root.path, "new.txt"), "new project");
  const s = await f.coding.prepare("one", "thread", () => {});
  assert.equal(s.isolated, true);
  assert.equal(readFileSync(join(s.path, "new.txt"), "utf8"), "new project");
  assert.throws(() =>
    execFileSync("/usr/bin/git", ["rev-parse", "--verify", "HEAD"], {
      cwd: f.root.path,
      stdio: "pipe",
    }),
  );
});

test("a crashed command owner leaves no development server running", async (t) => {
  const f = setup(t);
  const script = `
    const {Coding} = require(${JSON.stringify(join(process.cwd(), "src/main/coding.ts"))});
    const {ContentFolders} = require(${JSON.stringify(join(process.cwd(), "src/main/content-folders.ts"))});
    (async () => {
    const folders=new ContentFolders(${JSON.stringify(f.internal)},${JSON.stringify(join(f.dir, "files"))},()=>true);
    const coding=new Coding(${JSON.stringify(f.internal)},folders);
    const s=await coding.prepare('one','owner-thread',()=>{});
    const p=await coding.run(s,{program:'node',args:['-e',"const s=require('http').createServer((q,r)=>r.end('alive'));s.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+s.address().port))"],background:true},new AbortController().signal,()=>{},async()=>false);
    console.log(JSON.stringify({url:p.previewUrl}));
    setInterval(()=>{},1000);
    })().catch(error=>{console.error(error);process.exit(1)});
  `;
  const owner = spawn(process.execPath, ["--import", "tsx", "-e", script], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(owner, "exit");
  let errors = "";
  owner.stderr.on("data", (chunk) => (errors += chunk));
  try {
    const url = await new Promise<string>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(
        () => reject(Error("Owner did not start: " + errors)),
        10000,
      );
      owner.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.includes("\n")) {
          clearTimeout(timer);
          try {
            resolve(JSON.parse(output.trim()).url);
          } catch (e) {
            reject(e);
          }
        }
      });
      owner.once("error", reject);
    });
    assert.ok(url, errors);
    assert.equal(await (await fetch(url)).text(), "alive");
    owner.kill("SIGKILL");
    await exited;
    let stopped = false;
    for (let i = 0; i < 30; i++) {
      try {
        await fetch(url);
      } catch {
        stopped = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(
      stopped,
      true,
      "The guard stops the server after its owner exits unexpectedly",
    );
  } finally {
    owner.kill("SIGKILL");
    await exited;
  }
});
