import { t as uiText } from "./i18n";
export type BrowserExternalPage = { url: string; navigationId: string };
type Target = { workspaceId: string; windowId: string; expectedURL: string };
export type BrowserExternalCommand = Target &
  ({ action: "inspect" } | { action: "open"; navigationId: string });

/** Validation only: the destination itself must come from the owned guest. */
export function externalBrowserURL(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    /[\u0000-\u0020\u007f]/.test(value)
  )
    throw Error(uiText("This page cannot be opened in another browser."));
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw Error(uiText("This page cannot be opened in another browser."));
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw Error(
      uiText("Only web pages without embedded credentials can be opened."),
    );
  return value;
}

/** A contextual explanation, not a claim that every ORF video requires DRM. */
export function orfProtectedVideo(value: string) {
  try {
    const url = new URL(externalBrowserURL(value));
    return (
      url.protocol === "https:" &&
      url.hostname === "on.orf.at" &&
      !url.port &&
      /^\/(?:livestream|video)\/\d+(?:\/|$)/.test(url.pathname)
    );
  } catch {
    return false;
  }
}
