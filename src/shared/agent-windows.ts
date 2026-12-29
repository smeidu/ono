import { t as uiText } from "./i18n";
import { validPlacement, type CanvasRelationship } from "./canvas";
import { tripOptions, type TripOption } from "./trip";
import { websiteURL } from "./persistence";

export type WindowOperation =
  | {
      action: "canvas-branch";
      commandId: string;
      purpose: string;
      windowIds: string[];
    }
  | { action: "trip-read"; windowId: string }
  | { action: "trip-preferences"; commandId: string }
  | {
      action: "trip-comparison";
      commandId: string;
      windowId: string;
      revision: number;
      options: TripOption[];
    }
  | {
      action: "trip-summary";
      commandId: string;
      windowId: string;
      revision: number;
      text: string;
      unknowns: string;
    }
  | {
      action: "canvas-arrange";
      commandId: string;
      windowId: string;
      revision: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }
  | {
      action: "canvas-connect";
      commandId: string;
      windowId: string;
      targetId: string;
      kind: CanvasRelationship["kind"];
      label: string;
    }
  | { action: "canvas-disconnect"; commandId: string; connectionId: string }
  | { action: "list" }
  | { action: "open"; url: string; focus: boolean; commandId?: string }
  | { action: "focus" | "pin" | "unpin" | "close"; windowId: string };
export interface WindowScope {
  workspaceId: string;
  threadId: string;
  browserWindowId?: string;
  artifactId?: string;
}
export interface AgentWindowRequest extends WindowScope {
  requestId: string;
  operation: WindowOperation;
}
export type WindowHost = (
  scope: WindowScope,
  operation: WindowOperation,
  signal: AbortSignal,
) => Promise<any>;

/** Model arguments never supply workspace ownership or privileged commands. */
export function windowOperation(name: string, args: any): WindowOperation {
  if (!args || typeof args !== "object" || Array.isArray(args))
    throw new Error(uiText("Invalid window operation"));
  const exact = (keys: string[]) => {
    if (Object.keys(args).some((k) => !keys.includes(k)))
      throw new Error(uiText("Unexpected window argument"));
  };
  const identifier = (v: unknown): v is string =>
    typeof v === "string" && /^[-\w]{1,80}$/.test(v);
  if (name.startsWith("trip_")) {
    if (name === "trip_read") {
      exact(["windowId"]);
      if (!identifier(args.windowId))
        throw Error(uiText("Choose a trip window."));
      return { action: "trip-read", windowId: args.windowId };
    }
    if (!identifier(args.requestId))
      throw Error(uiText("Use a stable requestId for this trip edit."));
    if (name === "trip_preferences") {
      exact(["requestId"]);
      return { action: "trip-preferences", commandId: args.requestId };
    }
    if (
      !identifier(args.windowId) ||
      !Number.isSafeInteger(args.revision) ||
      args.revision < 0
    )
      throw Error(
        uiText(
          "Choose an input window and its current revision from trip_read.",
        ),
      );
    if (name === "trip_comparison") {
      exact(["requestId", "windowId", "revision", "options"]);
      if (JSON.stringify(args).length > 15000)
        throw Error(uiText("Keep the comparison below 15,000 characters."));
      return {
        action: "trip-comparison",
        commandId: args.requestId,
        windowId: args.windowId,
        revision: args.revision,
        options: tripOptions(args.options),
      };
    }
    if (name === "trip_summary") {
      exact(["requestId", "windowId", "revision", "text", "unknowns"]);
      if (
        typeof args.text !== "string" ||
        !args.text.trim() ||
        args.text.length > 6000 ||
        typeof args.unknowns !== "string" ||
        args.unknowns.length > 2000
      )
        throw Error(
          uiText("Provide a bounded summary and outstanding questions."),
        );
      return {
        action: "trip-summary",
        commandId: args.requestId,
        windowId: args.windowId,
        revision: args.revision,
        text: args.text,
        unknowns: args.unknowns,
      };
    }
    throw Error(uiText("Unknown trip tool."));
  }
  if (name.startsWith("canvas_")) {
    if (!identifier(args.requestId))
      throw new Error(uiText("Use a stable requestId for this Canvas edit."));
    if (name === "canvas_branch") {
      exact(["requestId", "purpose", "windowIds"]);
      if (
        typeof args.purpose !== "string" ||
        !args.purpose.trim() ||
        args.purpose.length > 1000 ||
        !Array.isArray(args.windowIds) ||
        args.windowIds.length < 1 ||
        args.windowIds.length > 8 ||
        !args.windowIds.every(identifier) ||
        new Set(args.windowIds).size !== args.windowIds.length
      )
        throw Error(
          uiText("Give one purpose and one to eight owned input window IDs."),
        );
      return {
        action: "canvas-branch",
        commandId: args.requestId,
        purpose: args.purpose,
        windowIds: args.windowIds,
      };
    }
    if (name === "canvas_arrange") {
      exact(["requestId", "windowId", "revision", "x", "y", "width", "height"]);
      if (
        !identifier(args.windowId) ||
        !validPlacement({ ...args, z: 0, userPositioned: false })
      )
        throw new Error(
          uiText(
            "Choose an owned window with its current layout revision and finite geometry.",
          ),
        );
      return {
        action: "canvas-arrange",
        commandId: args.requestId,
        windowId: args.windowId,
        revision: args.revision,
        x: args.x,
        y: args.y,
        width: args.width,
        height: args.height,
      };
    }
    if (name === "canvas_connect") {
      exact(["requestId", "windowId", "targetId", "kind", "label"]);
      if (
        !identifier(args.windowId) ||
        !identifier(args.targetId) ||
        args.windowId === args.targetId ||
        ![
          "source-for",
          "alternative-to",
          "compared-with",
          "summarizes",
        ].includes(args.kind) ||
        typeof args.label !== "string" ||
        args.label.length > 120
      )
        throw new Error(
          uiText(
            "Choose two different owned windows and a descriptive relationship.",
          ),
        );
      return {
        action: "canvas-connect",
        commandId: args.requestId,
        windowId: args.windowId,
        targetId: args.targetId,
        kind: args.kind,
        label: args.label,
      };
    }
    if (name === "canvas_disconnect") {
      exact(["requestId", "connectionId"]);
      if (!identifier(args.connectionId))
        throw new Error(uiText("Choose a connection from windows_list."));
      return {
        action: "canvas-disconnect",
        commandId: args.requestId,
        connectionId: args.connectionId,
      };
    }
  }
  if (name === "windows_list") {
    exact([]);
    return { action: "list" };
  }
  if (name === "window_open") {
    exact(["url", "focus", "requestId"]);
    if (args.requestId != null && !identifier(args.requestId))
      throw Error(uiText("Use a stable requestId for retries."));
    const url = args.url === null ? "about:blank" : args.url;
    if (!websiteURL(url) || typeof args.focus !== "boolean")
      throw new Error(
        uiText(
          "Use an HTTP(S) address or null for a blank browser window, and a boolean focus value.",
        ),
      );
    return {
      action: "open",
      url,
      focus: args.focus,
      ...(args.requestId ? { commandId: args.requestId } : {}),
    };
  }
  if (name === "window_control") {
    exact(["action", "windowId"]);
    if (
      !["focus", "pin", "unpin", "close"].includes(args.action) ||
      typeof args.windowId !== "string" ||
      !/^[-\w]{1,80}$/.test(args.windowId)
    )
      throw new Error(
        uiText("Choose a window from windows_list and a supported action."),
      );
    return { action: args.action, windowId: args.windowId };
  }
  throw new Error(uiText("Unknown window tool"));
}
