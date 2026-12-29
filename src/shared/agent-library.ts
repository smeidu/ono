export type LibraryScope = "global" | "workspace";
export type Skill = {
  id: string;
  name: string;
  description: string;
  content: string;
  scope: LibraryScope;
  overridesGlobal: boolean;
  pinned: boolean;
  disabled: boolean;
  path: string;
};
export type MemoryItem = {
  id: string;
  text: string;
  createdAt: string;
  updatedAt: string;
  sourceId: string;
  kind: "conversation" | "source" | "note";
  threadId?: string;
};
export type ConnectionProvider = "github" | "dropbox";
export type ConnectionGrant = {
  provider: ConnectionProvider;
  resource: string;
  write: boolean;
};
export type GithubWrite =
  | {
      kind: "file";
      repo: string;
      path: string;
      branch: string;
      message: string;
      content: string;
      sha?: string;
    }
  | {
      kind: "pull-request";
      repo: string;
      title: string;
      body: string;
      head: string;
      base: string;
    }
  | {
      kind: "delete-file";
      repo: string;
      path: string;
      branch: string;
      message: string;
      sha: string;
    }
  | {
      kind: "merge-pull-request";
      repo: string;
      pullNumber: number;
      sha: string;
      mergeMethod: "merge" | "squash" | "rebase";
    };
export type PendingWrite = {
  id: string;
  workspaceId: string;
  operation: GithubWrite;
  createdAt: string;
  status: "review" | "sending" | "complete" | "uncertain" | "rejected";
  result?: { url?: string; sha?: string; number?: number };
  reviewingInChat?: boolean;
};
export type SkillProposal = {
  id: string;
  name: string;
  description: string;
  content: string;
  scope: LibraryScope;
  createdAt: string;
};
export type UsageEntry = {
  workspaceId: string;
  threadId: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  cost: number | null;
  at: string;
};
export type UsageTotals = {
  inputTokens: number;
  outputTokens: number;
  cost: number;
  unpriced: number;
  byProvider: Record<string, { tokens: number; cost: number }>;
  byWorkspace: Record<string, { tokens: number; cost: number }>;
  warnings: string[];
};
export type LibrarySnapshot = {
  skills: Skill[];
  proposals: SkillProposal[];
  memories: MemoryItem[];
  preferences: MemoryItem[];
  connections: {
    provider: ConnectionProvider;
    configured: boolean;
    secureStorage: boolean;
  }[];
  grants: ConnectionGrant[];
  pendingWrites: PendingWrite[];
  budgets: { monthly: number | null; task: number | null };
  usage: UsageTotals;
};
