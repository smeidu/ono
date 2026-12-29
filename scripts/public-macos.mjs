import assert from "node:assert/strict";

export function requirePublicSigning(signing, env = process.env) {
  assert.equal(
    signing.mode,
    "developer-id",
    "Public downloads require a Developer ID Application certificate; local development signing is not a public release",
  );
  assert.equal(env.APPLE_TEAM_ID, "JF6BAV5NEF", "Unexpected Developer ID team");
  if (env.APPLE_KEYCHAIN_PROFILE?.trim()) {
    assert.ok(!env.GITHUB_ACTIONS, "Use isolated API key signing in CI");
    for (const variable of [
      "APPLE_API_KEY",
      "APPLE_API_KEY_ID",
      "APPLE_API_ISSUER",
      "APPLE_ID",
      "APPLE_APP_SPECIFIC_PASSWORD",
    ])
      assert.ok(!env[variable], "Choose just one notarization method");
    return;
  }
  for (const name of ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"])
    assert.ok(env[name]?.trim(), `Public notarization requires ${name}`);
}

export function publicMacReport(
  { version, arch, signing, stapled, gatekeeper, sourceCommit },
  expectedTeam,
) {
  assert.equal(arch, "arm64");
  assert.equal(signing?.verified, true);
  assert.match(signing?.authority || "", /^Developer ID Application:/);
  assert.equal(signing?.teamIdentifier, expectedTeam);
  assert.match(sourceCommit || "", /^[a-f0-9]{40}$/);
  assert.equal(stapled, true, "A stapled notarization ticket is required");
  assert.equal(gatekeeper, true, "Gatekeeper assessment must pass");
  return {
    schema: 1,
    version,
    arch,
    sourceCommit,
    teamIdentifier: expectedTeam,
    developerId: true,
    stapled: true,
    gatekeeper: true,
    verified: true,
  };
}
