import { t as uiText } from "./i18n";
import type { Workspace } from "./contracts";

export type VoicePurpose = "talk" | "dictate";
export type MediaDeviceKind = "microphone" | "camera";
export interface HandsFreeSettings {
  setupSeen: boolean;
  microphoneId: string;
  cameraId: string;
  hand: "Left" | "Right";
  spokenReplies: boolean;
  autoSend: boolean;
  sessionMinutes: number;
}
export const DEFAULT_HANDS_FREE: HandsFreeSettings = {
  setupSeen: false,
  microphoneId: "",
  cameraId: "",
  hand: "Left",
  spokenReplies: true,
  autoSend: true,
  sessionMinutes: 15,
};
export function handsFreeSettings(value: unknown): HandsFreeSettings {
  const v =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  return {
    setupSeen: v.setupSeen === true,
    microphoneId:
      typeof v.microphoneId === "string" ? v.microphoneId.slice(0, 256) : "",
    cameraId: typeof v.cameraId === "string" ? v.cameraId.slice(0, 256) : "",
    hand: v.hand === "Right" ? "Right" : "Left",
    spokenReplies: v.spokenReplies !== false,
    autoSend: v.autoSend !== false,
    sessionMinutes:
      typeof v.sessionMinutes === "number" && Number.isFinite(v.sessionMinutes)
        ? Math.max(1, Math.min(30, Math.round(v.sessionMinutes)))
        : 15,
  };
}
export interface VoiceTarget {
  workspaceId: string;
  windowId?: string;
  threadId?: string;
  url?: string;
  navigationRevision: number;
  pageRevision?: string;
  runId?: string;
}
export function voiceTarget(
  workspace: Workspace,
  revision: number,
): VoiceTarget {
  const item = workspace.windows[workspace.focusIndex];
  return {
    workspaceId: workspace.id,
    windowId: item?.id,
    threadId: item?.kind === "thread" ? item.refId : item?.browserThreadId,
    url: item?.kind === "web" ? item.url : undefined,
    pageRevision: item?.webNavigationId,
    navigationRevision: revision,
  };
}
export function sameVoiceTarget(a: VoiceTarget, b: VoiceTarget) {
  return (
    a.workspaceId === b.workspaceId &&
    a.windowId === b.windowId &&
    a.threadId === b.threadId &&
    a.url === b.url &&
    a.pageRevision === b.pageRevision &&
    a.navigationRevision === b.navigationRevision
  );
}
export type VoiceIntent =
  | { kind: "step-window" | "step-workspace"; direction: -1 | 1 }
  | { kind: "workspace" | "window"; name: string }
  | { kind: "new-browser"; url?: string }
  | {
      kind:
        | "settings"
        | "overview"
        | "new-agent"
        | "stop"
        | "stop-speaking"
        | "end-voice"
        | "stop-task"
        | "show-targets";
    }
  | { kind: "agent"; text: string };
const normalized = (text: string) =>
  text
    .trim()
    .toLocaleLowerCase()
    .replace(/[.!?]+$/, "")
    .trim();
/** Only complete, unambiguous local commands bypass Pi. Quoted/delegated text never matches. */
export function voiceIntent(text: string): VoiceIntent {
  const n = normalized(text);
  const commands: [RegExp, VoiceIntent][] = [
    [/^(?:stop|stopp)$/, { kind: "stop" }],
    [
      /^(?:next window|next tab|nächstes fenster|nächster tab)$/,
      { kind: "step-window", direction: 1 },
    ],
    [
      /^(?:previous window|previous tab|vorheriges fenster|vorheriger tab)$/,
      { kind: "step-window", direction: -1 },
    ],
    [
      /^(?:next project|nächstes projekt|next workspace|nächster workspace|nächster arbeitsbereich)$/,
      { kind: "step-workspace", direction: 1 },
    ],
    [
      /^(?:previous project|vorheriges projekt|previous workspace|vorheriger workspace|vorheriger arbeitsbereich)$/,
      { kind: "step-workspace", direction: -1 },
    ],
    [
      /^(?:open settings|einstellungen öffnen|öffne die einstellungen)$/,
      { kind: "settings" },
    ],
    [
      /^(?:show overview|show windows|übersicht zeigen|zeige die übersicht)$/,
      { kind: "overview" },
    ],
    [
      /^(?:new browser(?: window)?|open a new browser(?: window)?|neues browserfenster)$/,
      { kind: "new-browser" },
    ],
    [
      /^(?:new agent(?: window)?|open a new agent|neues agentenfenster)$/,
      { kind: "new-agent" },
    ],
    [
      /^(?:stop speaking|be quiet|nicht mehr sprechen|sprache stoppen)$/,
      { kind: "stop-speaking" },
    ],
    [
      /^(?:stop listening|end voice|nicht mehr zuhören|sprachmodus beenden)$/,
      { kind: "end-voice" },
    ],
    [
      /^(?:stop (?:this |the )?task|stop this agent|aufgabe stoppen|stoppe diese aufgabe)$/,
      { kind: "stop-task" },
    ],
    [
      /^(?:show targets|zeige die ziele|ziele anzeigen)$/,
      { kind: "show-targets" },
    ],
  ];
  for (const [pattern, command] of commands)
    if (pattern.test(n)) return command;
  const workspace =
    /^(?:switch to project|open project|wechsle (?:zum|zu) projekt|öffne projekt|switch to workspace|open workspace|wechsle (?:zum|zu) workspace|öffne workspace) (.+)$/i.exec(
      text.trim(),
    );
  if (workspace)
    return {
      kind: "workspace",
      name: workspace[1].trim().replace(/[.!?]+$/, ""),
    };
  const window =
    /^(?:switch to window|select window|wechsle zum fenster|öffne fenster) (.+)$/i.exec(
      text.trim(),
    );
  if (window)
    return { kind: "window", name: window[1].trim().replace(/[.!?]+$/, "") };
  const url =
    /^(?:open|öffne) (https?:\/\/\S+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?)$/i.exec(
      text.trim(),
    );
  if (url)
    return {
      kind: "new-browser",
      url: /^https?:/i.test(url[1]) ? url[1] : `https://${url[1]}`,
    };
  return { kind: "agent", text: text.trim() };
}
export function namedTarget<T extends { id: string; title: string }>(
  items: T[],
  name: string,
): T {
  const matches = items.filter(
    (item) => normalized(item.title) === normalized(name),
  );
  if (matches.length !== 1)
    throw Error(
      matches.length
        ? uiText("Several items have that name. Select one in the switcher.")
        : uiText("That name was not found. Select a target in the switcher."),
    );
  return matches[0];
}
export function stepTarget<T>(
  items: T[],
  index: number,
  direction: -1 | 1,
): T | undefined {
  const next = index + direction;
  return next >= 0 && next < items.length ? items[next] : undefined;
}
/** Per-session ledger: mark before awaiting work; cancellation/retry cannot submit a turn twice. */
export class VoiceTurns {
  private seen = new Set<string>();
  claim(id: string) {
    if (!id || this.seen.has(id) || this.seen.size >= 1000) return false;
    this.seen.add(id);
    return true;
  }
}
export interface HandPoint {
  x: number;
  y: number;
  z?: number;
}
export interface TrackedHand {
  hand: "Left" | "Right";
  score: number;
  points: HandPoint[];
}
export type GestureState =
  "ready" | "candidate" | "neutral" | "active" | "lost";
export interface GestureResult {
  state: GestureState;
  progress: number;
  preview?: { axis: "window" | "workspace"; direction: -1 | 1 };
  command?: { axis: "window" | "workspace"; direction: -1 | 1 };
  points?: HandPoint[];
}
const distance = (a: HandPoint, b: HandPoint) =>
  Math.hypot(a.x - b.x, a.y - b.y);
/** Time-based gesture recognizer, independent of the camera/model. Input is unmirrored. */
export class HandNavigation {
  state: GestureState = "ready";
  private since = 0;
  private last = 0;
  private lastSeen = 0;
  private activity = 0;
  private neutralSince: number | undefined;
  private drag?: {
    x: number;
    y: number;
    axis?: "window" | "workspace";
    direction?: -1 | 1;
  };
  constructor(public hand: "Left" | "Right" = "Left") {}
  reset() {
    this.state = "ready";
    this.drag = undefined;
    this.neutralSince = undefined;
    this.since = 0;
  }
  frame(hands: TrackedHand[], at: number): GestureResult {
    if (!Number.isFinite(at) || at <= this.last)
      return { state: this.state, progress: 0 };
    const gap = at - this.last;
    this.last = at;
    if (gap > 700 && this.lastSeen) this.reset();
    const h = hands.length === 1 ? hands[0] : undefined;
    if (
      !h ||
      h.hand !== this.hand ||
      h.score < 0.75 ||
      h.points.length !== 21 ||
      h.points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))
    ) {
      this.drag = undefined;
      this.neutralSince = undefined;
      if (this.state === "candidate") this.reset();
      else if (this.state !== "ready") {
        if (at - this.lastSeen > 3000) this.reset();
        else this.state = "lost";
      }
      return { state: this.state, progress: 0 };
    }
    this.lastSeen = at;
    const p = h.points,
      scale = distance(p[0], p[9]);
    if (scale < 0.035) {
      this.reset();
      return { state: "ready", progress: 0 };
    }
    const pinch = distance(p[4], p[8]) / scale < 0.28;
    const extended = [12, 16, 20].every(
      (tip) => distance(p[tip], p[0]) > distance(p[tip - 2], p[0]) * 1.15,
    );
    const ring = pinch && extended && distance(p[5], p[8]) / scale > 0.22;
    if (this.state === "ready" || this.state === "candidate") {
      if (!ring) this.reset();
      else if (this.state === "ready") {
        this.state = "candidate";
        this.since = at;
      } else if (at - this.since >= 500) {
        this.state = "neutral";
        this.activity = at;
      }
      return {
        state: this.state,
        progress:
          this.state === "candidate" ? Math.min(1, (at - this.since) / 500) : 0,
        ...(this.state === "neutral" ? { points: p } : {}),
      };
    }
    if (at - this.activity > 15000) {
      this.reset();
      return { state: "ready", progress: 0 };
    }
    if (this.state === "lost") {
      this.state = "neutral";
      this.neutralSince = undefined;
    }
    if (this.state === "neutral") {
      if (pinch) this.neutralSince = undefined;
      else if (this.neutralSince === undefined) this.neutralSince = at;
      else if (at - this.neutralSince >= 250) {
        this.state = "active";
        this.activity = at;
      }
      return { state: this.state, progress: 0, points: p };
    }
    const x = (p[4].x + p[8].x) / 2,
      y = (p[4].y + p[8].y) / 2;
    if (pinch && !this.drag) {
      this.drag = { x, y };
      this.activity = at;
    }
    if (pinch && this.drag) {
      const dx = x - this.drag.x,
        dy = y - this.drag.y;
      if (!this.drag.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 0.12) {
        if (Math.abs(dx) > Math.abs(dy) * 1.6) {
          this.drag.axis = "window";
          this.drag.direction = dx < 0 ? 1 : -1;
        } else if (Math.abs(dy) > Math.abs(dx) * 1.6) {
          this.drag.axis = "workspace";
          this.drag.direction = dy < 0 ? 1 : -1;
        } else {
          this.state = "neutral";
          this.drag = undefined;
          this.neutralSince = undefined;
        }
      }
      return {
        state: this.state,
        progress: 0,
        points: p,
        ...(this.drag?.axis
          ? {
              preview: {
                axis: this.drag.axis,
                direction: this.drag.direction!,
              },
            }
          : {}),
      };
    }
    const command = this.drag?.axis
      ? { axis: this.drag.axis, direction: this.drag.direction! }
      : undefined;
    if (this.drag) {
      this.drag = undefined;
      this.state = "neutral";
      this.neutralSince = at;
      this.activity = at;
    }
    return { state: this.state, progress: 0, points: p, command };
  }
}

export type VoiceEvent =
  | { sessionId: string; type: "ready" | "ended"; reason?: string }
  | {
      sessionId: string;
      type: "transcript";
      turnId: string;
      text: string;
      final: boolean;
    }
  | { sessionId: string; type: "error"; message: string }
  | {
      sessionId: string;
      type: "speech";
      speechId: string;
      pcm?: Uint8Array;
      done: boolean;
      error?: string;
    };
export type VoiceCommand =
  | { action: "status" }
  | { action: "settings"; settings: HandsFreeSettings }
  | {
      action: "permission" | "device-off" | "device-on";
      device: MediaDeviceKind;
    }
  | { action: "privacy"; device: MediaDeviceKind }
  | { action: "start"; sessionId: string }
  | { action: "audio"; sessionId: string; pcm: ArrayBuffer }
  | { action: "commit"; sessionId: string; turnId: string }
  | { action: "end"; sessionId: string }
  | { action: "speak"; sessionId: string; speechId: string; text: string }
  | { action: "stop-speech"; sessionId: string };
export interface VoiceStatus {
  settings: HandsFreeSettings;
  microphone: string;
  camera: string;
  configured: boolean;
}
