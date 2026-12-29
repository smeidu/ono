import { test } from "node:test";
import assert from "node:assert/strict";
import { geometry } from "../src/shared/geometry";
import {
  fromDOM,
  resolveKey,
  resolveGuestKey,
  type KeyInput,
} from "../src/shared/keymap";
const key = (key: string, rest: Partial<KeyInput> = {}): KeyInput => ({
  key,
  meta: false,
  alt: false,
  control: false,
  shift: false,
  repeat: false,
  composing: false,
  editable: false,
  type: "keydown",
  ...rest,
});
test("guest fullscreen keeps Escape and F in the website without losing app shortcuts", () => {
  for (const escapeOwned of [false, true]) {
    assert.equal(resolveGuestKey(key("Escape"), escapeOwned, true), null);
    assert.equal(resolveGuestKey(key("f"), escapeOwned, true), null);
    assert.equal(
      resolveGuestKey(key("r", { meta: true }), escapeOwned, true),
      "reload",
    );
    assert.equal(
      resolveGuestKey(key("w", { meta: true }), escapeOwned, true),
      "close",
    );
  }
  assert.equal(resolveGuestKey(key("Escape"), true, false), "escape");
  assert.equal(resolveGuestKey(key("Escape"), false, false), null);
});
test("final pair remains visible while focus reaches final right card", () => {
  const left = geometry(1512, 5, 3, false),
    right = geometry(1512, 5, 4, false);
  assert.equal(left.x(3), right.x(3));
  assert.equal(left.x(4), right.x(4));
  assert.ok(right.x(4) + right.card < 1512);
  assert.equal(right.anchor, 3);
});
test("one/two windows and narrow viewport do not hide active content", () => {
  assert.equal(
    geometry(1512, 1, 0, false).x(0),
    (1512 - geometry(1512, 1, 0, false).card) / 2,
  );
  const g = geometry(900, 2, 1, false);
  assert.ok(g.peek >= 24);
  assert.ok(g.x(1) + g.card <= 900);
  assert.equal(geometry(1512, 5, 4, true).x(4), 0);
});
test("text guards preserve native edits, Space, composition and repeats", () => {
  assert.equal(
    resolveKey(key("ArrowLeft", { meta: true, editable: true })),
    null,
  );
  assert.equal(resolveKey(key("[", { meta: true, editable: true })), "back");
  for (const k of [" ", "Enter", "Tab", "c", "v", "z"])
    assert.equal(resolveKey(key(k, { editable: true })), null);
  assert.equal(resolveKey(key("w", { meta: true, composing: true })), null);
  assert.equal(resolveKey(key("w", { meta: true, repeat: true })), null);
  assert.equal(resolveKey(key("w", { meta: true, type: "keyup" })), null);
});

test("native editing chords remain unclaimed by shell and guest keymaps", () => {
  const editChords: KeyInput[] = [
    key("z", { meta: true }),
    key("z", { meta: true, shift: true }),
    key("x", { meta: true }),
    key("c", { meta: true }),
    key("v", { meta: true }),
    key("v", { meta: true, alt: true, shift: true }),
    key("a", { meta: true }),
  ];
  for (const editable of [false, true])
    for (const chord of editChords)
      assert.equal(resolveKey({ ...chord, editable }), null);
  // These remain application tab actions, not native window menu commands.
  assert.equal(resolveKey(key("w", { meta: true })), "close");
  assert.equal(resolveKey(key("r", { meta: true })), "reload");
});

test("window navigation and workspace scope are distinct", () => {
  assert.equal(
    resolveKey(key("ArrowRight", { meta: true, alt: true })),
    "next",
  );
  assert.equal(resolveKey(key("1", { meta: true })), "tab:1");
  assert.equal(
    resolveKey(key("1", { meta: true, control: true })),
    "workspace:1",
  );
  assert.equal(resolveKey(key("e", { meta: true, shift: true })), "exit-kiosk");
});

test("direct layout shortcuts work in shell and guest without taking Escape from websites", () => {
  for (const [digit, action] of [
    ["1", "layout:overview"],
    ["2", "layout:half"],
    ["3", "layout:full"],
  ]) {
    for (const editable of [false, true]) {
      const input = key(digit, { meta: true, alt: true, editable });
      assert.equal(resolveKey(input), action);
      assert.equal(resolveGuestKey(input, false, false), action);
      assert.equal(resolveKey({ ...input, composing: true }), null);
      assert.equal(resolveKey({ ...input, repeat: true }), null);
      assert.equal(resolveKey({ ...input, type: "keyup" }), null);
    }
  }
  // Existing explicit toggles remain available; Escape is only for transients.
  assert.equal(resolveKey(key("Enter", { meta: true })), "full");
  assert.equal(resolveKey(key("a", { meta: true, shift: true })), "overview");
  assert.equal(resolveGuestKey(key("Escape"), false, false), null);
  assert.equal(
    resolveGuestKey(key("Escape", { editable: true }), false, false),
    null,
  );
});

test("workspace digits leave macOS screenshot and zoom shortcuts available", () => {
  for (let n = 1; n <= 9; n++) {
    assert.equal(resolveKey(key(String(n), { meta: true })), `tab:${n}`);
    assert.equal(
      resolveKey(key(String(n), { meta: true, control: true })),
      `workspace:${n}`,
    );
    assert.equal(resolveKey(key(String(n), { meta: true, shift: true })), null);
    assert.equal(
      resolveKey(key(String(n), { meta: true, control: true, shift: true })),
      null,
    );
    if (n > 3)
      assert.equal(resolveKey(key(String(n), { meta: true, alt: true })), null);
  }
});

test("number-key layout labels still select the intended workspace", () => {
  const previousElement = Object.getOwnPropertyDescriptor(
    globalThis,
    "Element",
  );
  Object.defineProperty(globalThis, "Element", {
    configurable: true,
    value: class {},
  });
  try {
    for (const [index, symbol] of [..."&é\"'(-è_ç"].entries()) {
      const input = fromDOM({
        key: symbol,
        code: `Digit${index + 1}`,
        metaKey: true,
        altKey: false,
        ctrlKey: true,
        shiftKey: false,
        repeat: false,
        isComposing: false,
        type: "keydown",
        target: null,
        composedPath: () => [],
      } as unknown as KeyboardEvent);
      assert.equal(resolveKey(input), `workspace:${index + 1}`);
      if (index < 3)
        assert.equal(
          resolveKey({ ...input, control: false, alt: true }),
          ["layout:overview", "layout:half", "layout:full"][index],
        );
      assert.equal(resolveKey({ ...input, composing: true }), null);
      assert.equal(resolveKey({ ...input, repeat: true }), null);
      assert.equal(resolveKey({ ...input, type: "keyup" }), null);
    }
  } finally {
    if (previousElement)
      Object.defineProperty(globalThis, "Element", previousElement);
    else Reflect.deleteProperty(globalThis, "Element");
  }
});

test("macOS app switching stays native in shell and editable guests", () => {
  for (const editable of [false, true])
    for (const shift of [false, true])
      assert.equal(
        resolveKey(key("Tab", { meta: true, shift, editable })),
        null,
      );
  assert.equal(resolveKey(key("Tab", { control: true })), "next");
  assert.equal(
    resolveKey(key("Tab", { control: true, shift: true })),
    "previous",
  );
});

test("split windows fill wide displays and resize equally with bounded peeks", () => {
  for (const viewport of [900, 1512, 2048, 3840]) {
    const normal = geometry(viewport, 4, 1, false);
    assert.equal(normal.x(1), 40);
    assert.equal(normal.x(2) + normal.card, viewport - 40);
    const smaller = geometry(viewport, 4, 1, false, 0.4);
    assert.ok(smaller.card < normal.card);
    assert.ok(
      Math.abs(smaller.x(2) - smaller.x(1) - smaller.card - smaller.gap) <
        0.001,
    );
    const larger = geometry(viewport, 4, 2, false, 0.52);
    assert.ok(larger.card > normal.card);
    assert.ok(larger.x(2) >= 16);
    assert.ok(larger.x(2) + larger.card <= viewport - 16);
    assert.equal(geometry(viewport, 4, 1, true, 0.4).card, viewport);
  }
});
