import { t as uiText } from "./i18n";
export const UPDATE_ORIGIN = "https://ono.smeidu.com";
export const UPDATE_FEED = UPDATE_ORIGIN + "/downloads/mac/update.json";
export const UPDATE_TEAM = "JF6BAV5NEF";
export const UPDATE_BUNDLE = "local.pagi.os";

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export function validUpdateVersion(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const parts = versionPattern.exec(value);
  return (
    !!parts &&
    (!parts[4] || parts[4].split(".").every((p) => !/^0\d+$/.test(p)))
  );
}
export function compareUpdateVersions(a: string, b: string) {
  if (!validUpdateVersion(a) || !validUpdateVersion(b))
    throw Error(uiText("Invalid update version"));
  const aa = versionPattern.exec(a)!,
    bb = versionPattern.exec(b)!;
  for (let i = 1; i <= 3; i++) {
    if (BigInt(aa[i]) !== BigInt(bb[i]))
      return BigInt(aa[i]) > BigInt(bb[i]) ? 1 : -1;
  }
  if (!aa[4] || !bb[4]) return aa[4] === bb[4] ? 0 : aa[4] ? -1 : 1;
  const ap = aa[4].split("."),
    bp = bb[4].split(".");
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    if (ap[i] === undefined) return -1;
    if (bp[i] === undefined) return 1;
    if (ap[i] === bp[i]) continue;
    const an = /^\d+$/.test(ap[i]),
      bn = /^\d+$/.test(bp[i]);
    if (an && bn) return BigInt(ap[i]) > BigInt(bp[i]) ? 1 : -1;
    if (an !== bn) return an ? -1 : 1;
    return ap[i] > bp[i] ? 1 : -1;
  }
  return 0;
}
export interface AppUpdateRelease {
  schema: 1;
  channel: "stable";
  platform: "mac";
  arch: "arm64";
  bundleId: typeof UPDATE_BUNDLE;
  teamIdentifier: typeof UPDATE_TEAM;
  minimumMacOS: "26.0";
  version: string;
  url: string;
  sha256: string;
  bytes: number;
  sourceCommit: string;
  releasedAt: string;
}
export function appUpdateRelease(value: unknown): AppUpdateRelease {
  const v = value as Partial<AppUpdateRelease> | null;
  if (
    !v ||
    v.schema !== 1 ||
    v.channel !== "stable" ||
    v.platform !== "mac" ||
    v.arch !== "arm64" ||
    v.bundleId !== UPDATE_BUNDLE ||
    v.teamIdentifier !== UPDATE_TEAM ||
    v.minimumMacOS !== "26.0" ||
    !validUpdateVersion(v.version) ||
    v.version.includes("-") ||
    v.url !== `/downloads/mac/ONO-${v.version}-mac-arm64.zip` ||
    typeof v.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(v.sha256) ||
    !Number.isSafeInteger(v.bytes) ||
    v.bytes! <= 0 ||
    v.bytes! > 2_000_000_000 ||
    typeof v.sourceCommit !== "string" ||
    !/^[a-f0-9]{40}$/.test(v.sourceCommit) ||
    typeof v.releasedAt !== "string" ||
    !Number.isFinite(Date.parse(v.releasedAt))
  )
    throw Error(uiText("The update information could not be verified."));
  return {
    schema: 1,
    channel: "stable",
    platform: "mac",
    arch: "arm64",
    bundleId: UPDATE_BUNDLE,
    teamIdentifier: UPDATE_TEAM,
    minimumMacOS: "26.0",
    version: v.version,
    url: v.url,
    sha256: v.sha256,
    bytes: v.bytes!,
    sourceCommit: v.sourceCommit,
    releasedAt: v.releasedAt,
  };
}
export interface AppUpdatePreferences {
  autoCheck: boolean;
  autoDownload: boolean;
}
export type AppUpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "verifying"
  | "ready"
  | "restarting"
  | "error";
export interface AppUpdateSnapshot {
  revision: number;
  currentVersion: string;
  phase: AppUpdatePhase;
  preferences: AppUpdatePreferences;
  canCheck: boolean;
  canInstall: boolean;
  installationNote?: string;
  release?: AppUpdateRelease;
  lastChecked?: number;
  progress?: { transferred: number; total: number; percent: number };
  message?: string;
}
export type AppUpdateCommand =
  | { action: "status" | "check" | "download" | "cancel" | "open-download" }
  | { action: "preferences"; autoCheck: boolean; autoDownload: boolean }
  | { action: "restart"; state: unknown };
