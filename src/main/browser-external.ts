import {
  externalBrowserURL,
  type BrowserExternalPage,
} from "../shared/browser-external";

type Guest = {
  wc: { getURL(): string; isDestroyed(): boolean };
  state: { navigationId: string };
};

/** User-initiated shell command; websites never receive this bridge. */
export async function browserExternal(
  event: unknown,
  input: unknown,
  options: {
    verify(event: any): void;
    target(input: any): Guest;
    background: boolean;
    open(url: string): Promise<void>;
  },
): Promise<BrowserExternalPage> {
  options.verify(event);
  const command = input as Record<string, unknown> | null;
  if (
    !command ||
    !["inspect", "open"].includes(command.action as string) ||
    typeof command.expectedURL !== "string"
  )
    throw Error("Invalid browser operation.");
  const { wc, state } = options.target(command);
  if (wc.isDestroyed()) throw Error("This page is no longer available.");
  const url = externalBrowserURL(wc.getURL());
  if (
    url !== command.expectedURL ||
    typeof state.navigationId !== "string" ||
    !state.navigationId ||
    (command.action === "open" && command.navigationId !== state.navigationId)
  )
    throw Error("The page changed. Open its view controls and try again.");
  const page = { url, navigationId: state.navigationId };
  if (command.action === "open") {
    if (options.background)
      throw Error("Background checks cannot open external websites.");
    await options.open(url);
  }
  return page;
}
