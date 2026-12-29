import german from "./de.json";

export type Language = "en" | "de";

/** Respect preference order, including de-AT/de-CH; region alone is not language. */
export function resolveLanguage(preferences: readonly string[] = []): Language {
  for (const preference of preferences) {
    const language = preference
      .toLowerCase()
      .replaceAll("_", "-")
      .split("-")[0];
    if (language === "de" || language === "en") return language;
  }
  return "en";
}

let nativeLanguage: Language = "en";
export function setLanguage(language: Language) {
  nativeLanguage = language;
}
export function language(): Language {
  // The isolated shell preload supplies the native preference before modules run.
  // No page DOM, saved document, model response or browser profile is translated.
  return typeof window !== "undefined" && window.pagi?.language
    ? window.pagi.language
    : nativeLanguage;
}
export function locale() {
  return language() === "de" ? "de-DE" : "en-GB";
}

/** Source messages are English. Interpolated content stays literal, never HTML. */
export function t(source: string, ...values: unknown[]): string {
  const message =
    language() === "de"
      ? ((german as Record<string, string>)[source] ?? source)
      : source;
  return message.replace(/\{(\d+)\}/g, (token, index) =>
    Number(index) < values.length ? String(values[Number(index)] ?? "") : token,
  );
}
