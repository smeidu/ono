import type { WebContents } from "electron";
import { validId } from "./content-folders";
import { websiteOrigin } from "../shared/website-style";
import { websiteStyleSample } from "./website-style-sample";
import type { WebsiteStyles } from "./website-styles";
import type { WebsiteStyleHost } from "./website-style-tools";

type Target = {
  wc: Pick<
    WebContents,
    | "getURL"
    | "isDestroyed"
    | "isLoadingMainFrame"
    | "executeJavaScriptInIsolatedWorld"
  >;
  state: { navigationId: string };
};
export function websiteStyleHost(
  styles: WebsiteStyles,
  target: (scope: { workspaceId: string; windowId: string }) => Target,
): WebsiteStyleHost {
  return {
    async inspect(workspaceId, token, windowId, expectedOrigin, signal) {
      if (
        !validId(windowId) ||
        typeof expectedOrigin !== "string" ||
        websiteOrigin(expectedOrigin) !== expectedOrigin
      )
        throw Error("Choose a website window and its exact origin.");
      signal.throwIfAborted();
      const scope = { workspaceId, windowId },
        { wc, state } = target(scope),
        navigationId = state.navigationId;
      if (
        wc.isLoadingMainFrame() ||
        websiteOrigin(wc.getURL()) !== expectedOrigin
      )
        throw Error(
          "The website changed or is still loading. Try again on the intended page.",
        );
      const file = styles.read(workspaceId, token, expectedOrigin);
      const sample = await wc.executeJavaScriptInIsolatedWorld(998, [
        { code: websiteStyleSample },
      ]);
      signal.throwIfAborted();
      if (
        target(scope).state !== state ||
        state.navigationId !== navigationId ||
        websiteOrigin(wc.getURL()) !== expectedOrigin
      )
        throw Error(
          "The website changed during style inspection. Inspect it again.",
        );
      return { file, windowId, navigationId, sample, currentCSS: file.css };
    },
    save(inspection, css, alive) {
      const { file, windowId, navigationId } = inspection;
      const guard = () => {
        alive();
        const { wc, state } = target({
          workspaceId: file.workspaceId,
          windowId,
        });
        if (
          wc.isDestroyed() ||
          wc.isLoadingMainFrame() ||
          state.navigationId !== navigationId ||
          websiteOrigin(wc.getURL()) !== file.origin
        )
          throw Error(
            "The source website changed or closed. Inspect it again before saving.",
          );
      };
      return styles.save(file, css, guard);
    },
  };
}
