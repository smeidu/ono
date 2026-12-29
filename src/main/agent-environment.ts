import type { PiBrowserHost } from "./pi-browser-tools";
import type { BannerComposer } from "./banner";
import type { AgentLibrary } from "./agent-library";
export type AgentEnvironment = {
  projectInstructions?: (workspaceId: string) => string | undefined;
  websiteStyles?: import("./website-style-tools").WebsiteStyleHost;
  browser?: Pick<
    PiBrowserHost,
    | "readPage"
    | "inspectPage"
    | "pageTargets"
    | "pageAction"
    | "navigate"
    | "windowRequest"
    | "awaitPage"
    | "owns"
    | "publicRead"
    | "weather"
  >;
  readImage?: (scope: any, signal: AbortSignal) => Promise<{ bytes: Buffer }>;
  compose?: BannerComposer;
  library?: AgentLibrary;
};
