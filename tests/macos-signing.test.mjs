import assert from "node:assert/strict";
import test from "node:test";
import { selectMacSigning } from "../scripts/macos-signing.mjs";

const development = "A".repeat(40);
const distribution = "B".repeat(40);
const available = `  1) ${development} "Apple Development: Test (TEAM)"\n  2) ${distribution} "Developer ID Application: Test (TEAM)"\n     2 valid identities found\n`;

test("test builds retain the pinned developer even when a distribution certificate is added", () => {
  assert.deepEqual(selectMacSigning(development.toLowerCase(), available), {
    identity: development,
    type: "development",
    mode: "apple-development",
  });
  assert.equal(selectMacSigning(distribution, available).type, "distribution");
});

test("missing, expired and ambiguous signing selection cannot silently become ad-hoc", () => {
  for (const identity of [undefined, "", "-", "Test", "C".repeat(40)]) {
    assert.throws(() => selectMacSigning(identity, available));
  }
  assert.throws(() =>
    selectMacSigning(development, "0 valid identities found"),
  );
  assert.throws(() =>
    selectMacSigning(
      development,
      `1) ${development} "Developer ID Installer: Test (TEAM)"`,
    ),
  );
});

test("disposable compatibility packages require explicit ad-hoc selection", () => {
  assert.equal(selectMacSigning(undefined, "", true).identity, "-");
  assert.throws(() => selectMacSigning(development, available, true));
});
