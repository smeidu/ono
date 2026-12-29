import type { Theme } from "./contracts";
import { t } from "./i18n";

export function themeLabel(theme: Theme) {
  return t(
    {
      neutral: "Neutral",
      terminal: "Terminal",
      daylight: "Daylight",
      aurora: "Aurora",
      eink: "E-ink",
      dropbox: "smeidu’s choice",
    }[theme],
  );
}

export const DEFAULT_THEME: Theme = "dropbox";

export const THEMES: Theme[] = [
  "neutral",
  "terminal",
  "daylight",
  "aurora",
  "eink",
  "dropbox",
];
export const EINK_WEB_APPS = [
  { id: "gmail", label: "Gmail", host: "mail.google.com", path: "/mail" },
  {
    id: "calendar",
    label: "Google Calendar",
    host: "calendar.google.com",
    path: "/calendar",
  },
  { id: "tasks", label: "Google Tasks", host: "tasks.google.com", path: "/" },
  { id: "whatsapp", label: "WhatsApp", host: "web.whatsapp.com", path: "/" },
] as const;
export type EinkWebApp = (typeof EINK_WEB_APPS)[number]["id"];
export type Appearance = { theme: Theme; einkWebApps?: EinkWebApp[] };
export function einkWebApps(value: unknown): EinkWebApp[] {
  return EINK_WEB_APPS.filter(
    (app) => Array.isArray(value) && value.includes(app.id),
  ).map((app) => app.id);
}
/** Exact HTTPS app origins only; never authentication, lookalike or arbitrary sites. */
export function einkWebApp(url: string): EinkWebApp | undefined {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.port || u.username || u.password) return;
    return EINK_WEB_APPS.find(
      (app) =>
        u.hostname === app.host &&
        (app.path === "/" ||
          u.pathname === app.path ||
          u.pathname.startsWith(app.path + "/")),
    )?.id;
  } catch {
    return;
  }
}
export function usesEinkWebApp(url: string, appearance: Appearance): boolean {
  const id = einkWebApp(url);
  return (
    appearance.theme === "eink" &&
    !!id &&
    !!appearance.einkWebApps?.includes(id)
  );
}
export function themeBackground(theme: Theme): string {
  return theme === "dropbox"
    ? "#f7f5f2"
    : theme === "eink"
      ? "#f5f5f3"
      : theme === "daylight"
        ? "#f4f3f0"
        : "#17191c";
}
