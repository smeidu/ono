/** Browser-readable notification signals; never inspect message content. */
export function unreadTitle(title: string, url: string): number {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return 0;
  }
  const prefix = title.match(/^\s*[([](\d{1,7})[)\]]\s*/);
  const inbox =
    host === "mail.google.com"
      ? title.match(/^[^(]{0,100}\((\d{1,7})\)/)
      : null;
  return Number((prefix ?? inbox)?.[1] ?? 0);
}
