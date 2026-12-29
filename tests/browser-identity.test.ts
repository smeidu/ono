import { test } from "node:test";
import assert from "node:assert/strict";
import { chromeUserAgent } from "../src/main/browser-identity";

test("browser identity preserves the runtime platform and Chromium version through upgrades", () => {
  for (const [platform, chrome, app, token] of [
    ["Macintosh; Intel Mac OS X 10_15_7", "152.0.7977.76", "ONO", "ONO"],
    [
      "Macintosh; Intel Mac OS X 10_15_7",
      "153.0.8000.1",
      "SmeidaiOS",
      "SmeidaiOS",
    ],
    ["Windows NT 10.0; Win64; x64", "150.0.1.2", "ONO Test", "ONOTest"],
    ["X11; Linux x86_64", "151.0.2.3", "Electron", "Electron"],
  ]) {
    const prefix = `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko)`;
    const expected = `${prefix} Chrome/${chrome} Safari/537.36`;
    const original = `${prefix} ${token}/0.1.9-test.3 Chrome/${chrome} Electron/44.2.0 Safari/537.36`;
    assert.equal(chromeUserAgent(original, app), expected);
    assert.equal(chromeUserAgent(expected, app), expected);
  }
});
