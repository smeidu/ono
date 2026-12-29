import { websiteURL } from "./persistence";

export type BrowserAction = {
  action: "navigate" | "back" | "forward";
  url?: string;
};

/** Explicit browser commands work without requiring a model call. */
export function browserCommand(text: string): BrowserAction | null {
  const command = text.trim().replace(/[.!]$/, "");
  if (/^(?:go |navigate )?back$/i.test(command) || /^zurück$/i.test(command))
    return { action: "back" };
  if (
    /^(?:go |navigate )?forward$/i.test(command) ||
    /^vorwärts$/i.test(command)
  )
    return { action: "forward" };
  const address = command.replace(
    /^(?:open|navigate to|go to|visit|öffne)\s+/i,
    "",
  );
  if (/\s/.test(address) || !/\.|localhost/.test(address)) return null;
  const url = address.includes("://") ? address : `https://${address}`;
  return websiteURL(url) && url !== "about:blank"
    ? { action: "navigate", url: new URL(url).href }
    : null;
}
