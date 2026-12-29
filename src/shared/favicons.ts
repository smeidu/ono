export function faviconOrigin(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (
      ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url.origin;
  } catch {}
}
export function faviconURLs(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return [
    ...new Set(
      values.filter((value): value is string => {
        if (typeof value !== "string" || value.length > 8192) return false;
        if (
          /^data:image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)(?:;[^,]{0,80})?,/i.test(
            value,
          )
        )
          return true;
        return !!faviconOrigin(value);
      }),
    ),
  ].slice(0, 5);
}
/** Persist a bounded PNG or web fallback tied to the page that produced it. */
export function savedFavicon(value: {
  url?: unknown;
  faviconOrigin?: unknown;
  faviconURL?: unknown;
}): { faviconOrigin?: string; faviconURL?: string } {
  const origin = faviconOrigin(value.url),
    icon = value.faviconURL;
  if (
    origin &&
    origin === value.faviconOrigin &&
    typeof icon === "string" &&
    ((icon.length <= 4096 &&
      /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(icon)) ||
      (icon.length <= 2048 && !!faviconOrigin(icon)))
  )
    return { faviconOrigin: origin, faviconURL: icon };
  return {};
}
