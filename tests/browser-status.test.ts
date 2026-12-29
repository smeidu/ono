import { test } from "node:test";
import assert from "node:assert/strict";
import { unreadTitle } from "../src/shared/browser-status";
import { popupKind } from "../src/main/browser-popups";
test("Unread title counts recognize notification prefixes and Gmail inbox counts without treating ordinary dates as unread", () => {
  assert.equal(unreadTitle("(12) WhatsApp", "https://web.whatsapp.com/"), 12);
  assert.equal(
    unreadTitle("Inbox (4) - user - Gmail", "https://mail.google.com/"),
    4,
  );
  assert.equal(unreadTitle("Year (2026)", "https://example.com"), 0);
  assert.equal(unreadTitle("WhatsApp", "https://web.whatsapp.com/"), 0);
});
test("Popup policy preserves blank, named, OAuth and POST children while ordinary links stay tabs", () => {
  const d = {
    url: "https://example.com/",
    frameName: "_blank",
    features: "",
    disposition: "foreground-tab",
  };
  assert.equal(popupKind(d), "tab");
  assert.equal(popupKind({ ...d, url: "about:blank" }), "popup");
  assert.equal(popupKind({ ...d, frameName: "login" }), "popup");
  assert.equal(popupKind({ ...d, postBody: { data: [] } }), "popup");
  assert.equal(
    popupKind({ ...d, url: "https://accounts.google.com/" }),
    "popup",
  );
  assert.equal(popupKind({ ...d, url: "file:///tmp/secret" }), "deny");
  assert.equal(popupKind({ ...d, url: "javascript:alert(1)" }), "deny");
});
