import { test } from "node:test";
import assert from "node:assert/strict";
import { browserExternal } from "../src/main/browser-external";
import {
  externalBrowserURL,
  orfProtectedVideo,
} from "../src/shared/browser-external";

function fixture() {
  let url = "https://example.com/video?id=2#play";
  let destroyed = false;
  let navigationId = "first-navigation";
  const opened: string[] = [];
  const trusted = {};
  const wc = {
    getURL: () => url,
    isDestroyed: () => destroyed,
  };
  const state = {
    get navigationId() {
      return navigationId;
    },
  };
  const options = {
    verify: (event: unknown) => {
      assert.equal(event, trusted, "Untrusted sender");
    },
    target: (input: any) => {
      assert.equal(input.workspaceId, "hq", "Foreign workspace");
      assert.equal(input.windowId, "page", "Missing guest");
      return { wc, state };
    },
    background: false,
    open: async (value: string) => {
      opened.push(value);
    },
  };
  const input = { workspaceId: "hq", windowId: "page", expectedURL: url };
  return {
    options,
    trusted,
    input,
    opened,
    changeURL(value: string) {
      url = value;
    },
    reload() {
      navigationId = "next-navigation";
    },
    destroy() {
      destroyed = true;
    },
  };
}

test("external browser opening uses the authoritative owned page after a current navigation inspection", async () => {
  const f = fixture();
  const page = await browserExternal(
    f.trusted,
    { ...f.input, action: "inspect" },
    f.options,
  );
  assert.deepEqual(f.opened, []);
  await browserExternal(
    f.trusted,
    { ...f.input, action: "open", navigationId: page.navigationId },
    f.options,
  );
  assert.deepEqual(f.opened, [f.input.expectedURL]);
});

test("external browser commands authenticate before resolving a guest and reject foreign or gone pages", async () => {
  const f = fixture();
  let resolved = false;
  await assert.rejects(
    browserExternal(
      {},
      { ...f.input, action: "inspect" },
      {
        ...f.options,
        target: () => {
          resolved = true;
          throw Error("Resolved");
        },
      },
    ),
    /Untrusted sender/,
  );
  assert.equal(resolved, false);
  for (const input of [
    { ...f.input, workspaceId: "other" },
    { ...f.input, windowId: "missing" },
  ])
    await assert.rejects(
      browserExternal(
        f.trusted,
        { ...input, action: "open", navigationId: "first-navigation" },
        f.options,
      ),
    );
  f.destroy();
  await assert.rejects(
    browserExternal(f.trusted, { ...f.input, action: "inspect" }, f.options),
    /no longer available/,
  );
  assert.deepEqual(f.opened, []);
});

test("inspection becomes invalid after navigation or a same-URL reload", async () => {
  for (const change of ["url", "reload"]) {
    const f = fixture();
    const page = await browserExternal(
      f.trusted,
      { ...f.input, action: "inspect" },
      f.options,
    );
    if (change === "url") f.changeURL("https://example.com/another");
    else f.reload();
    await assert.rejects(
      browserExternal(
        f.trusted,
        { ...f.input, action: "open", navigationId: page.navigationId },
        f.options,
      ),
      /page changed/,
    );
    assert.deepEqual(f.opened, []);
  }
});

test("renderer URLs and navigation values cannot redirect an external open", async () => {
  const f = fixture();
  await assert.rejects(
    browserExternal(
      f.trusted,
      {
        ...f.input,
        action: "open",
        expectedURL: "https://unrelated.test/",
        navigationId: "first-navigation",
      },
      f.options,
    ),
    /page changed/,
  );
  await assert.rejects(
    browserExternal(
      f.trusted,
      { ...f.input, action: "open", navigationId: "forged" },
      f.options,
    ),
    /page changed/,
  );
  for (const input of [
    null,
    {},
    { ...f.input, action: "launch", program: "Chrome" },
  ])
    await assert.rejects(
      browserExternal(f.trusted, input, f.options),
      /Invalid browser/,
    );
  assert.deepEqual(f.opened, []);
});

test("external targets exclude non-web schemes, credentials, controls and oversized addresses", async () => {
  for (const url of [
    "about:blank",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,test",
    "https://name:secret@example.com/",
    "https://example.com/\n",
    "https://example.com/ ",
    "https://example.com/\u007f",
    "not a URL",
    "https://example.com/" + "x".repeat(8192),
  ]) {
    const f = fixture();
    f.changeURL(url);
    await assert.rejects(
      browserExternal(
        f.trusted,
        {
          ...f.input,
          expectedURL: url,
          action: "open",
          navigationId: "first-navigation",
        },
        f.options,
      ),
    );
    assert.deepEqual(f.opened, []);
  }
  assert.equal(
    externalBrowserURL("http://127.0.0.1:8080/test"),
    "http://127.0.0.1:8080/test",
  );
});

test("background checks never launch external apps and opener failures remain actionable", async () => {
  const f = fixture();
  await assert.rejects(
    browserExternal(
      f.trusted,
      { ...f.input, action: "open", navigationId: "first-navigation" },
      { ...f.options, background: true },
    ),
    /Background checks/,
  );
  assert.deepEqual(f.opened, []);
  await assert.rejects(
    browserExternal(
      f.trusted,
      { ...f.input, action: "open", navigationId: "first-navigation" },
      {
        ...f.options,
        open: async () => {
          throw Error("System browser unavailable");
        },
      },
    ),
    /System browser unavailable/,
  );
});

test("protected-video explanation is scoped to actual ORF video pages", () => {
  for (const url of [
    "https://on.orf.at/livestream/14562828/rede-des-bundespraesidenten",
    "https://on.orf.at/video/12345/story",
  ])
    assert.equal(orfProtectedVideo(url), true, url);
  for (const url of [
    "https://on.orf.at/",
    "https://on.orf.at/hilfe",
    "https://on.orf.at.evil.test/video/123",
    "https://evil.test/?url=https://on.orf.at/video/123",
    "https://name@on.orf.at/video/123",
    "http://on.orf.at/video/123",
    "https://on.orf.at:444/video/123",
    "about:blank",
  ])
    assert.equal(orfProtectedVideo(url), false, url);
});
