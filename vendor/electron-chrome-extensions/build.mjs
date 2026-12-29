import { build } from "esbuild";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL(".", import.meta.url));
const check = process.argv.includes("--check");
const jobs = [
  ["src/index.ts", "dist/cjs/index.js", "node", "cjs"],
  ["src/index.ts", "dist/esm/index.mjs", "node", "esm"],
  ["src/preload.ts", "dist/chrome-extension-api.preload.js", "browser", "iife"],
  ["src/browser-action.ts", "dist/cjs/browser-action.js", "browser", "cjs"],
  ["src/browser-action.ts", "dist/esm/browser-action.mjs", "browser", "esm"],
];
for (const [entry, target, platform, format] of jobs) {
  const output = path.join(root, target);
  const result = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile: output,
    platform,
    format,
    bundle: true,
    write: false,
    target: "es2022",
    minify: false,
    sourcemap: false,
    external: ["electron", "debug", "@ono/electron-chrome-extensions/preload"],
    define: {
      "process.env.NODE_ENV": '"production"',
      ...(format === "esm" ? { __dirname: "import.meta.dirname" } : {}),
    },
  });
  const bytes = result.outputFiles[0].contents;
  if (check)
    assert.deepEqual(
      new Uint8Array(await readFile(output)),
      bytes,
      `Stale generated bridge: ${target}`,
    );
  else {
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, bytes);
  }
}
console.log(
  `Extension bridge ${check ? "source/build correspondence checked" : "built from preferred source"}`,
);
