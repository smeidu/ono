import test from "node:test";
import assert from "node:assert/strict";
import { passwordManagerDestination } from "../src/shared/password-managers";

test("password manager entry points use only fixed official destinations", () => {
  assert.equal(
    passwordManagerDestination("apple-app"),
    "/System/Applications/Passwords.app",
  );
  assert.equal(
    passwordManagerDestination("google-web"),
    "https://passwords.google.com/",
  );
  assert.equal(
    new URL(passwordManagerDestination("apple-help")).hostname,
    "support.apple.com",
  );
  for (const value of [
    "__proto__",
    "constructor",
    "file:///etc/passwd",
    "https://example.com",
    null,
    {},
  ])
    assert.throws(() => passwordManagerDestination(value), /Unknown/);
});
