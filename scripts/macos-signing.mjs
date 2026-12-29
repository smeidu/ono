import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export function selectMacSigning(identity, available, allowAdHoc = false) {
  if (allowAdHoc) {
    assert.ok(
      !identity,
      "Choose certificate signing or explicit ad-hoc signing, not both",
    );
    return { identity: "-", type: "development", mode: "ad-hoc" };
  }
  assert.match(
    identity || "",
    /^[A-Fa-f0-9]{40}$/,
    "Configure a certificate SHA-1 in .ono-signing.json (identity) or ONO_MAC_SIGN_IDENTITY; local test builds require a stable signer",
  );
  const match = [
    ...available.matchAll(/^\s*\d+\) ([A-Fa-f0-9]{40}) "([^"]+)"\s*$/gm),
  ].find((entry) => entry[1].toUpperCase() === identity.toUpperCase());
  assert.ok(
    match,
    "The configured signing certificate is unavailable or expired; refusing an ad-hoc fallback",
  );
  const developerId = match[2].startsWith("Developer ID Application:");
  assert.ok(
    developerId || /^(Apple Development|Mac Developer):/.test(match[2]),
    "Use an Apple Development or Developer ID Application certificate",
  );
  return {
    identity: match[1].toUpperCase(),
    type: developerId ? "distribution" : "development",
    mode: developerId ? "developer-id" : "apple-development",
  };
}

export async function loadMacSigning(root, env = process.env) {
  const allowAdHoc = env.ONO_ALLOW_ADHOC_SIGNING === "1";
  let identity = env.ONO_MAC_SIGN_IDENTITY;
  if (!identity && !allowAdHoc) {
    try {
      identity = JSON.parse(
        await readFile(path.join(root, ".ono-signing.json"), "utf8"),
      ).identity;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const available = allowAdHoc
    ? ""
    : execFileSync(
        "/usr/bin/security",
        ["find-identity", "-v", "-p", "codesigning"],
        { encoding: "utf8" },
      );
  return selectMacSigning(identity, available, allowAdHoc);
}

export async function inspectMacSignature(app, expectedIdentity) {
  const display = (args) => {
    const result = spawnSync("/usr/bin/codesign", ["-d", ...args, app], {
      encoding: "utf8",
    });
    assert.equal(
      result.status,
      0,
      result.stderr || "Cannot inspect app signature",
    );
    return result.stdout + result.stderr;
  };
  const details = display(["--verbose=4"]);
  const requirement = display(["-r-"]).match(/^designated => (.+)$/m)?.[1];
  const adHoc = /^Signature=adhoc$/m.test(details);
  let certificateSha1;
  if (!adHoc) {
    const temporary = await mkdtemp(path.join(tmpdir(), "ono-signer-"));
    try {
      const prefix = path.join(temporary, "certificate-");
      display([`--extract-certificates=${prefix}`]);
      certificateSha1 = createHash("sha1")
        .update(await readFile(prefix + "0"))
        .digest("hex")
        .toUpperCase();
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  if (expectedIdentity && expectedIdentity !== "-") {
    assert.equal(
      certificateSha1,
      expectedIdentity.toUpperCase(),
      "Package signer differs from the configured certificate",
    );
    assert.ok(
      requirement && !/\bcdhash\b/.test(requirement),
      "Certificate-signed updates need a stable designated requirement",
    );
  } else if (expectedIdentity === "-") {
    assert.equal(adHoc, true);
  }
  return {
    mode: adHoc ? "ad-hoc" : "certificate",
    hardenedRuntime: /^CodeDirectory .*flags=.*\bruntime\b/m.test(details),
    authority: details.match(/^Authority=(.+)$/m)?.[1],
    teamIdentifier: details.match(/^TeamIdentifier=(.+)$/m)?.[1],
    certificateSha1,
    designatedRequirement: requirement,
    // Notarization is a separate verification; certificate signing alone does not prove it.
    verified: true,
  };
}
