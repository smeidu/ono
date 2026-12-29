import test from "node:test";
import assert from "node:assert/strict";
import {
  requirePublicSigning,
  publicMacReport,
} from "../scripts/public-macos.mjs";
const env = {
  APPLE_API_KEY: "/temporary/notary.p8",
  APPLE_API_KEY_ID: "KEYID",
  APPLE_API_ISSUER: "issuer",
  APPLE_TEAM_ID: "JF6BAV5NEF",
};
test("public release cannot use a local developer or ad-hoc signature", () => {
  for (const mode of ["apple-development", "ad-hoc"])
    assert.throws(() => requirePublicSigning({ mode }, env));
  assert.doesNotThrow(() =>
    requirePublicSigning({ mode: "developer-id" }, env),
  );
  assert.throws(() =>
    requirePublicSigning(
      { mode: "developer-id" },
      { ...env, APPLE_API_KEY: "" },
    ),
  );
});
test("local notarization can use the owner's Keychain profile without exporting keys", () => {
  const local = {
    APPLE_KEYCHAIN_PROFILE: "ONO-Notary",
    APPLE_TEAM_ID: env.APPLE_TEAM_ID,
  };
  const id = { mode: "developer-id" };
  assert.doesNotThrow(() => requirePublicSigning(id, local));
  for (const invalid of [
    { GITHUB_ACTIONS: "true" },
    { APPLE_TEAM_ID: "AAAAAAAAAA" },
    { APPLE_API_KEY: "key" },
    { APPLE_ID: "test" },
    { APPLE_KEYCHAIN_PROFILE: " " },
  ])
    assert.throws(() => requirePublicSigning(id, { ...local, ...invalid }));
});
test("public acceptance requires Developer ID, owner team, staple and Gatekeeper", () => {
  const value = {
    version: "1.2.3",
    arch: "arm64",
    sourceCommit: "a".repeat(40),
    signing: {
      verified: true,
      authority: "Developer ID Application: Example",
      teamIdentifier: "JF6BAV5NEF",
    },
    stapled: true,
    gatekeeper: true,
  };
  assert.equal(publicMacReport(value, "JF6BAV5NEF").verified, true);
  for (const change of [
    { arch: "x64" },
    { stapled: false },
    { gatekeeper: false },
    { sourceCommit: "unknown" },
  ])
    assert.throws(() => publicMacReport({ ...value, ...change }, "JF6BAV5NEF"));
  assert.throws(() => publicMacReport(value, "OTHERTEAM1"));
});
