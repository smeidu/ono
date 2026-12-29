import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  language,
  locale,
  resolveLanguage,
  setLanguage,
  t,
} from "../src/shared/i18n";
import german from "../src/shared/i18n/de.json";
import {
  handsFreeSettings,
  DEFAULT_HANDS_FREE,
} from "../src/shared/hands-free";
import { themeLabel } from "../src/shared/appearance";
import { localizedNativeMenu } from "../src/main/native-menu";
import { translatedChoices } from "../src/shared/i18n/choices";
afterEach(() => setLanguage("en"));

test("choice presentation preserves stable approval values and explicitly untranslatable user names", () => {
  setLanguage("de");
  assert.deepEqual(
    translatedChoices(["Approve", "Open", "Cancel"], [true, false, true]),
    [
      { value: "Approve", label: "Genehmigen" },
      { value: "Open", label: "Open" },
      { value: "Cancel", label: "Abbrechen" },
    ],
  );
});

test("standard native commands keep their roles when their labels are German", () => {
  setLanguage("de");
  const item = {
    label: "Edit",
    role: "editMenu",
    submenu: {
      items: [
        { label: "Undo", role: "undo" },
        { label: "Copy", role: "copy" },
      ],
    },
  };
  localizedNativeMenu({ items: [item] } as any);
  assert.equal(item.label, "Bearbeiten");
  assert.deepEqual(item.submenu.items, [
    { label: "Rückgängig", role: "undo" },
    { label: "Kopieren", role: "copy" },
  ]);
  assert.equal(item.role, "editMenu");
});

test("language follows ordered language preferences, including German regions, with English fallback", () => {
  for (const tag of ["de", "de-DE", "de-AT", "de-CH", "DE_at"])
    assert.equal(resolveLanguage([tag]), "de");
  assert.equal(resolveLanguage(["en-AT", "de-DE"]), "en");
  assert.equal(resolveLanguage(["fr-FR", "de-CH", "en"]), "de");
  assert.equal(resolveLanguage(["fr", "en-GB", "de"]), "en");
  assert.equal(resolveLanguage(["fr-AT"]), "en");
  assert.equal(resolveLanguage([]), "en");
});

test("German copy preserves literal interpolated names and supports English without migrating saved data", () => {
  setLanguage("de");
  assert.equal(language(), "de");
  assert.equal(locale(), "de-DE");
  const name = "<img onerror=bad> {1}";
  assert.equal(t("Close {0}", name), name + " schließen");
  assert.equal(t("Settings"), "Einstellungen");
  assert.equal(
    t("Unknown external provider text"),
    "Unknown external provider text",
  );
  assert.equal(themeLabel("daylight"), "Tageslicht");
  assert.equal(DEFAULT_HANDS_FREE.hand, "Left");
  assert.equal(handsFreeSettings({ hand: "Right" }).hand, "Right");
  setLanguage("en");
  assert.equal(t("Settings"), "Settings");
  assert.equal(themeLabel("daylight"), "Daylight");
});

test("every German message is nonempty and retains all numbered interpolation slots", () => {
  const slots = (value: string) => (value.match(/\{\d+\}/g) || []).sort();
  for (const [source, translation] of Object.entries(german)) {
    assert.ok(translation.trim(), source);
    assert.deepEqual(slots(translation), slots(source), source);
  }
  assert.ok(Object.keys(german).length > 1400);
});
