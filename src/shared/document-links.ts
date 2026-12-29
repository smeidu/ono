/** Resolve a document-relative URL without granting access outside its workspace. */
export function documentLink(
  source: string,
  href: string,
): { path: string; hash: string } | null {
  if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return null;
  const [raw, fragment = ""] = href.split("#", 2);
  try {
    const path = decodeURIComponent(raw.split("?")[0]);
    if (path.startsWith("/") || /[\\\x00-\x1f]/.test(path)) return null;
    const parts = raw ? source.split("/").slice(0, -1) : [];
    for (const part of (raw ? path : source).split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!parts.length) return null;
        parts.pop();
      } else parts.push(part);
    }
    return parts.length
      ? { path: parts.join("/"), hash: decodeURIComponent(fragment) }
      : null;
  } catch {
    return null;
  }
}
