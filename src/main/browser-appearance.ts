import type { WebContents } from "electron";
import {
  einkWebApp,
  usesEinkWebApp,
  type Appearance,
} from "../shared/appearance";
import { einkAppCSS } from "./eink-web-apps";

/** Removable local styles; custom CSS is validated by the workspace resolver. */
export class BrowserAppearance {
  private signature = "";
  private refreshers = new Set<() => void>();
  constructor(private appearance: () => Appearance) {}
  refresh(force = false) {
    const prefs = this.appearance();
    const signature = JSON.stringify([prefs.theme, prefs.einkWebApps ?? []]);
    if (!force && signature === this.signature) return;
    this.signature = signature;
    for (const refresh of this.refreshers) refresh();
  }
  attach(
    guest: Pick<
      WebContents,
      | "on"
      | "once"
      | "getURL"
      | "isDestroyed"
      | "insertCSS"
      | "removeInsertedCSS"
    >,
    customStyle: (url: string) => string | undefined = () => undefined,
  ) {
    let generation = 0,
      key: string | undefined,
      appliedURL = "",
      pendingURL = "",
      ready = false;
    const remove = async (id?: string) => {
      if (id && !guest.isDestroyed())
        await guest.removeInsertedCSS(id).catch(() => {});
    };
    const update = async () => {
      if (guest.isDestroyed()) return;
      const url = guest.getURL();
      const appearance = this.appearance();
      const custom =
        ready && appearance.theme === "eink" ? customStyle(url) : undefined;
      const css =
        ready && appearance.theme === "eink"
          ? (custom ??
            (usesEinkWebApp(url, appearance)
              ? einkAppCSS(einkWebApp(url)!)
              : ""))
          : "";
      const wanted = css ? url + "\n" + css : "";
      if (wanted && (wanted === appliedURL || wanted === pendingURL)) return;
      const revision = ++generation;
      const previous = key;
      key = undefined;
      appliedURL = "";
      pendingURL = wanted;
      await remove(previous);
      if (!wanted || revision !== generation || guest.isDestroyed()) return;
      try {
        // Author-origin !important rules are removable in Electron 44.2.0.
        // User-origin rules remained applied after removeInsertedCSS in the
        // native regression fixture; reversibility takes precedence.
        const inserted = await guest.insertCSS(css, { cssOrigin: "author" });
        if (
          revision !== generation ||
          guest.isDestroyed() ||
          guest.getURL() !== url
        ) {
          await remove(inserted);
        } else {
          key = inserted;
          appliedURL = wanted;
          pendingURL = "";
        }
      } catch {
        if (revision === generation) pendingURL = "";
      }
    };
    const refresh = () => {
      void update();
    };
    this.refreshers.add(refresh);
    guest.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) {
        ready = false;
        void update();
      }
    });
    guest.on("dom-ready", () => {
      ready = true;
      void update();
    });
    guest.on("did-navigate-in-page", (_event, _url, mainFrame) => {
      if (mainFrame) void update();
    });
    guest.once("destroyed", () => {
      ++generation;
      this.refreshers.delete(refresh);
    });
  }
}
