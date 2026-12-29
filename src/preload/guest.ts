import { ipcRenderer } from "electron";
import { fromDOM, resolveGuestKey } from "../shared/keymap";
const held = new Set<string>();
let escapeOwned = false;
let stripePan = false;
ipcRenderer.on("pagi:context", (_event, context) => {
  escapeOwned = context?.escapeOwned === true;
  stripePan = context?.stripePan === true;
});
addEventListener(
  "keydown",
  (e) => {
    if (!e.isTrusted) return;
    if (e.repeat && held.has(e.code)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (
      stripePan &&
      e.code === "Space" &&
      !fromDOM(e).editable &&
      !e.isComposing &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !document.fullscreenElement
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      held.add(e.code);
      ipcRenderer.sendToHost("pagi:stripe-pan", true);
      return;
    }
    const action = resolveGuestKey(
      fromDOM(e),
      escapeOwned,
      !!document.fullscreenElement,
    );
    if (!action) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    held.add(e.code);
    ipcRenderer.sendToHost("pagi:key", { action, phase: "keydown" });
  },
  true,
);
addEventListener(
  "keyup",
  (e) => {
    if (!e.isTrusted) return;
    if (held.delete(e.code)) {
      if (e.code === "Space") ipcRenderer.sendToHost("pagi:stripe-pan", false);
      e.preventDefault();
      e.stopImmediatePropagation();
      ipcRenderer.sendToHost("pagi:key", { phase: "keyup" });
    }
  },
  true,
);
addEventListener("blur", () => {
  held.clear();
  ipcRenderer.sendToHost("pagi:stripe-pan", false);
  ipcRenderer.sendToHost("pagi:key", { phase: "blur" });
});
addEventListener(
  "pointerdown",
  (e) => {
    if (e.isTrusted) ipcRenderer.sendToHost("pagi:focus");
  },
  true,
);
