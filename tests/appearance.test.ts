import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BrowserAppearance } from "../src/main/browser-appearance";
import {
  einkWebApp,
  einkWebApps,
  usesEinkWebApp,
  type Appearance,
} from "../src/shared/appearance";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState, validateSaved } from "../src/shared/persistence";
import { savedChange } from "../src/shared/workspace-management";

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
class Guest extends EventEmitter {
  url = "https://mail.google.com/mail/u/0/";
  dead = false;
  count = 0;
  styles = new Map<string, string>();
  held: (() => void)[] = [];
  hold = false;
  getURL() {
    return this.url;
  }
  isDestroyed() {
    return this.dead;
  }
  async insertCSS(css: string, options: { cssOrigin: string }) {
    assert.equal(options.cssOrigin, "author");
    if (this.hold)
      await new Promise<void>((resolve) => this.held.push(resolve));
    const key = String(++this.count);
    this.styles.set(key, css);
    return key;
  }
  async removeInsertedCSS(key: string) {
    this.styles.delete(key);
  }
}
function attach(g: Guest, prefs: () => Appearance) {
  const controller = new BrowserAppearance(prefs);
  controller.attach(g as unknown as Parameters<BrowserAppearance["attach"]>[0]);
  return controller;
}

test("e-ink web apps require the exact app origin and explicit opt-in", () => {
  const urls = [
    "https://mail.google.com/mail/u/1/#inbox",
    "https://calendar.google.com/calendar/u/0/r",
    "https://tasks.google.com/tasks/",
    "https://web.whatsapp.com/",
  ];
  assert.deepEqual(urls.map(einkWebApp), [
    "gmail",
    "calendar",
    "tasks",
    "whatsapp",
  ]);
  for (const url of [
    "http://mail.google.com/mail/",
    "https://accounts.google.com/",
    "https://mail.google.com.evil.test/mail/",
    "https://mail.google.com:444/mail/",
    "https://user@mail.google.com/mail/",
    "https://mail.google.com/mailbox",
    "https://calendar.google.com/other",
    "not a url",
  ])
    assert.equal(einkWebApp(url), undefined);
  assert.equal(usesEinkWebApp(urls[0], { theme: "eink" }), false);
  assert.equal(
    usesEinkWebApp(urls[0], { theme: "neutral", einkWebApps: ["gmail"] }),
    false,
  );
  assert.equal(
    usesEinkWebApp(urls[0], { theme: "eink", einkWebApps: ["gmail"] }),
    true,
  );
  assert.deepEqual(einkWebApps(["gmail", "gmail", "unknown", "whatsapp"]), [
    "gmail",
    "whatsapp",
  ]);
});
test("theme and selected apps survive serialization, hydration and workspace changes; old saves opt out", () => {
  const initial = useOS.getState();
  try {
    initial.setTheme("eink");
    initial.setEinkWebApp("gmail", true);
    initial.setEinkWebApp("tasks", true);
    initial.newWorkspace();
    const saved = serializeState(useOS.getState());
    initial.setTheme("neutral");
    initial.setEinkWebApp("gmail", false);
    initial.hydrate(saved);
    assert.equal(useOS.getState().theme, "eink");
    assert.deepEqual(useOS.getState().einkWebApps, ["gmail", "tasks"]);
    const changed = savedChange(saved, {
      action: "delete",
      workspaceId: "hq",
      confirmationId: "fixture",
    });
    assert.deepEqual(changed.einkWebApps, ["gmail", "tasks"]);
    const old = { ...saved, theme: "neutral", einkWebApps: undefined };
    assert.deepEqual(validateSaved(old).einkWebApps, []);
  } finally {
    useOS.setState(initial, true);
  }
});
test("page styles are removed on opt-out, theme exit, navigation and reapplied after reload", async () => {
  let prefs: Appearance = { theme: "eink", einkWebApps: ["gmail"] };
  const g = new Guest(),
    controller = attach(g, () => prefs);
  g.emit("dom-ready");
  await flush();
  assert.equal(g.styles.size, 1);
  controller.refresh();
  await flush();
  assert.equal(g.count, 1);
  prefs = { ...prefs, einkWebApps: [] };
  controller.refresh();
  await flush();
  assert.equal(g.styles.size, 0);
  prefs = { ...prefs, einkWebApps: ["gmail"] };
  controller.refresh();
  await flush();
  assert.equal(g.styles.size, 1);
  prefs = { ...prefs, theme: "daylight" };
  controller.refresh();
  await flush();
  assert.equal(g.styles.size, 0);
  prefs = { ...prefs, theme: "eink" };
  controller.refresh();
  await flush();
  g.emit("did-start-navigation", {}, g.url, false, true);
  await flush();
  assert.equal(g.styles.size, 0);
  g.emit("dom-ready");
  await flush();
  assert.equal(g.styles.size, 1);
  g.url = "https://example.com/";
  g.emit("did-start-navigation", {}, g.url, false, true);
  g.emit("dom-ready");
  await flush();
  assert.equal(g.styles.size, 0);
});
test("late CSS insertions cannot revive disabled styles or leak into the next page", async () => {
  let prefs: Appearance = { theme: "eink", einkWebApps: ["gmail"] };
  const g = new Guest();
  g.hold = true;
  const controller = attach(g, () => prefs);
  g.emit("dom-ready");
  await flush();
  prefs = { ...prefs, einkWebApps: [] };
  controller.refresh();
  await flush();
  g.held.shift()!();
  await flush();
  assert.equal(g.styles.size, 0);
  prefs = { ...prefs, einkWebApps: ["gmail"] };
  controller.refresh();
  await flush();
  g.emit("did-start-navigation", {}, "https://example.com/", false, true);
  g.url = "https://example.com/";
  g.emit("dom-ready");
  g.held.shift()!();
  await flush();
  assert.equal(g.styles.size, 0);
  g.dead = true;
  g.emit("destroyed");
  controller.refresh();
  await flush();
});
test("workspace CSS updates on the same URL and overrides built-in styles reversibly", async () => {
  let prefs: Appearance = { theme: "eink", einkWebApps: ["gmail"] };
  let css: string | undefined = "body{color:#111!important}";
  const g = new Guest(),
    controller = new BrowserAppearance(() => prefs);
  controller.attach(g as any, () => css);
  g.emit("dom-ready");
  await flush();
  assert.equal(g.styles.size, 1);
  css = "body{color:#444!important}";
  controller.refresh(true);
  await flush();
  assert.equal(g.styles.size, 1);
  assert.equal(g.count, 2);
  css = "";
  controller.refresh(true);
  await flush();
  assert.equal(g.styles.size, 0);
  css = undefined;
  controller.refresh(true);
  await flush();
  assert.equal(g.styles.size, 1);
  prefs = { theme: "neutral" };
  controller.refresh();
  await flush();
  assert.equal(g.styles.size, 0);
});
