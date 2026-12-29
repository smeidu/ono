import { t as uiText } from "./i18n";
export const SEARCH_ENGINES = {
  google: { label: "Google", url: "https://www.google.com/search" },
  duckduckgo: { label: "DuckDuckGo", url: "https://duckduckgo.com/" },
} as const;
export type SearchEngine = keyof typeof SEARCH_ENGINES;
export const DEFAULT_SEARCH_ENGINE: SearchEngine = "google";

export function searchEngine(value: unknown): SearchEngine {
  return value === "duckduckgo" ? value : DEFAULT_SEARCH_ENGINE;
}

/** Resolve address-bar input locally. Search only after the user submits it. */
export function browserAddress(
  input: string,
  engine: SearchEngine = DEFAULT_SEARCH_ENGINE,
): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) {
    const url = new URL(text);
    if (url.username || url.password)
      throw new Error(
        uiText("Enter a web address without a username or password."),
      );
    return url.href;
  }
  // Keep executable, local-file and other explicit protocols out of navigation
  // and search requests. Search operators such as site: and ordinary colons work.
  if (
    /^[a-z][a-z\d+.-]*:\/\//i.test(text) ||
    /^(?:https?|javascript|data|file|vbscript|about|blob|chrome|chrome-extension|devtools):/i.test(
      text,
    )
  )
    throw new Error(
      uiText("Enter an HTTP or HTTPS address, or a search query."),
    );
  try {
    const url = new URL(`https://${text}`);
    if (
      !/[\r\n\t]/.test(text) &&
      !url.username &&
      !url.password &&
      (url.hostname.includes(".") ||
        url.hostname === "localhost" ||
        url.hostname.startsWith("["))
    )
      return url.href;
  } catch {
    // Plain text, including punctuation and spaces, becomes a search query.
  }
  const url = new URL(SEARCH_ENGINES[engine].url);
  url.searchParams.set("q", text);
  return url.href;
}
