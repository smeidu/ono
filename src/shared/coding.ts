export type CodingProcess = {
  id: string;
  command: string;
  state: "running" | "done" | "failed" | "stopped" | "interrupted";
  started: string;
  finished?: string;
  exitCode?: number | null;
  output: string;
  previewUrl?: string;
};
export type CodingSession = {
  workspaceId: string;
  threadId: string;
  token: string;
  path: string;
  isolated: boolean;
  base?: string;
  repository?: string;
  prefix?: string;
  copyRoot?: string;
  gitDirectory?: string;
  gitCommonDirectory?: string;
  gitPointerHash?: string;
};
export type CodingReview = {
  token: string;
  diff: string;
  files: string[];
  isolated: boolean;
};
