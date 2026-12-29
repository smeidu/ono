import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { writeLibraryFile, boundedResponse } from "./agent-library-storage";
import type {
  ConnectionGrant,
  ConnectionProvider,
  GithubWrite,
  PendingWrite,
} from "../shared/agent-library";
export type SecretStorage = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};
export type ConnectorPorts = {
  storage: SecretStorage;
  fetch?: typeof fetch;
  onRevoke?(workspaceId: string, sourceId: string): void;
};
const provider = (value: unknown): ConnectionProvider => {
  if (value !== "github" && value !== "dropbox")
    throw new Error("Unknown connection");
  return value;
};
const id = (value: unknown) => {
  if (
    typeof value !== "string" ||
    !/^[-\w]{1,80}$/.test(value) ||
    ["__proto__", "constructor", "prototype"].includes(value)
  )
    throw new Error("Invalid identifier");
  return value;
};
const string = (v: unknown, max = 1000, empty = false): string => {
  if (
    typeof v !== "string" ||
    v.length > max ||
    (!empty && !v.trim()) ||
    /\0/.test(v)
  )
    throw new Error("Invalid connection field");
  return v;
};
const repo = (v: unknown) => {
  const s = string(v, 201);
  if (
    !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(s) ||
    s.split("/").some((x) => x === "." || x === "..")
  )
    throw new Error("Use owner/repository");
  return s.toLowerCase();
};
function filePath(v: unknown, root = false) {
  const s = string(v, 1000, root);
  if (
    s.startsWith("/") ||
    /[\\\x00-\x1f]/.test(s) ||
    s.split("/").some((x) => x === "." || x === ".." || (!x && s !== ""))
  )
    throw new Error("Invalid file path");
  return s;
}
function dropPath(v: unknown) {
  const s = string(v, 1000, true);
  if (s === "" || s === "/") return "";
  if (
    !s.startsWith("/") ||
    s.endsWith("/") ||
    /[\\\x00-\x1f]/.test(s) ||
    s
      .slice(1)
      .split("/")
      .some((x) => !x || x === "." || x === "..")
  )
    throw new Error("Use an absolute Dropbox folder path");
  return s;
}
function branch(v: unknown) {
  const s = string(v, 200);
  if (
    /[\s\\~^:?*\[\x00-\x1f]/.test(s) ||
    s.includes("..") ||
    s.includes("@{") ||
    s.startsWith("/") ||
    s.endsWith("/")
  )
    throw new Error("Invalid branch");
  return s;
}
export type ConnectorRunContext = {
  signal?: AbortSignal;
  alive?: () => boolean;
};
function live(context: ConnectorRunContext) {
  if (context.signal?.aborted || context.alive?.() === false)
    throw new Error("Task stopped; no further action was taken");
}
function requestSignal(context: ConnectorRunContext) {
  return context.signal
    ? AbortSignal.any([context.signal, AbortSignal.timeout(20000)])
    : AbortSignal.timeout(20000);
}
const revision = (v: unknown) => {
  if (typeof v !== "string" || !/^[a-f0-9]{40,64}$/.test(v))
    throw new Error("A valid expected revision is required");
  return v;
};
const pullNumber = (v: unknown) => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1)
    throw new Error("A valid pull request number is required");
  return v;
};
function operation(v: any): GithubWrite {
  if (!v || typeof v !== "object") throw new Error("Missing GitHub change");
  if (v.kind === "file")
    return {
      kind: "file",
      repo: repo(v.repo),
      path: filePath(v.path),
      branch: branch(v.branch),
      message: string(v.message, 1000),
      content: string(v.content, 100_000, true),
      ...(v.sha
        ? {
            sha: (() => {
              if (!/^[a-f0-9]{40,64}$/.test(v.sha))
                throw new Error("Invalid file revision");
              return v.sha;
            })(),
          }
        : {}),
    };
  if (v.kind === "pull-request")
    return {
      kind: "pull-request",
      repo: repo(v.repo),
      title: string(v.title, 300),
      body: string(v.body, 20000, true),
      head: branch(v.head),
      base: branch(v.base),
    };
  if (v.kind === "delete-file")
    return {
      kind: "delete-file",
      repo: repo(v.repo),
      path: filePath(v.path),
      branch: branch(v.branch),
      message: string(v.message, 1000),
      sha: revision(v.sha),
    };
  if (v.kind === "merge-pull-request") {
    if (!["merge", "squash", "rebase"].includes(v.mergeMethod))
      throw new Error("Choose an explicit merge method");
    return {
      kind: "merge-pull-request",
      repo: repo(v.repo),
      pullNumber: pullNumber(v.pullNumber),
      sha: revision(v.sha),
      mergeMethod: v.mergeMethod,
    };
  }
  throw new Error("Unsupported GitHub change");
}
export class AgentConnectors {
  private grants: Record<string, ConnectionGrant[]> = {};
  private pending: PendingWrite[] = [];
  private path: string;
  private activeRepositories = new Set<string>();
  constructor(
    private root: string,
    private ports: ConnectorPorts,
  ) {
    mkdirSync(root, { recursive: true });
    this.path = join(root, "connections.json");
    if (existsSync(this.path)) {
      const s = JSON.parse(readFileSync(this.path, "utf8"));
      if (s.version !== 1 || !s.grants || !Array.isArray(s.pending))
        throw new Error("Connection settings need recovery");
      if (typeof s.grants !== "object" || Array.isArray(s.grants))
        throw new Error("Connection settings need recovery");
      for (const [ws, grants] of Object.entries(s.grants)) {
        id(ws);
        if (!Array.isArray(grants))
          throw new Error("Invalid saved workspace access");
        for (const g of grants) {
          const p = provider(g?.provider);
          if (typeof g.write !== "boolean" || (p === "dropbox" && g.write))
            throw new Error("Invalid saved workspace access");
          if (
            (p === "github" ? repo(g.resource) : dropPath(g.resource)) !==
            g.resource
          )
            throw new Error("Invalid saved resource");
        }
      }
      for (const p of s.pending) {
        id(p?.id);
        id(p?.workspaceId);
        operation(p?.operation);
        if (
          !["review", "sending", "complete", "uncertain", "rejected"].includes(
            p.status,
          ) ||
          !Number.isFinite(Date.parse(p.createdAt))
        )
          throw new Error("Invalid saved change review");
      }
      this.grants = s.grants;
      this.pending = s.pending;
      for (const p of this.pending)
        if (p.status === "sending") p.status = "uncertain";
      this.save();
    }
  }
  private save() {
    writeLibraryFile(
      this.path,
      JSON.stringify({
        version: 1,
        grants: this.grants,
        pending: this.pending,
      }),
    );
  }
  private keyPath(p: ConnectionProvider) {
    return join(this.root, `connection-${p}.bin`);
  }
  status() {
    return (["github", "dropbox"] as const).map((p) => ({
      provider: p,
      configured: existsSync(this.keyPath(p)),
      secureStorage: this.ports.storage.isEncryptionAvailable(),
    }));
  }
  saveKey(p: unknown, v: unknown) {
    const name = provider(p),
      key = string(v, 4096);
    if (key.length < 12 || /\s/.test(key))
      throw new Error("Enter a valid access token");
    if (!this.ports.storage.isEncryptionAvailable())
      throw new Error(
        "Secure storage is unavailable. A connection token was not saved.",
      );
    const path = this.keyPath(name);
    if (existsSync(path) && lstatSync(path).isSymbolicLink())
      throw new Error("Unsafe credential path");
    const replacing = existsSync(path);
    writeLibraryFile(path, this.ports.storage.encryptString(key));
    if (replacing) {
      for (const [ws, grants] of Object.entries(this.grants))
        for (const g of grants.filter((g) => g.provider === name))
          this.ports.onRevoke?.(ws, `${name}:${g.resource}`);
      if (name === "github") {
        for (const change of this.pending)
          if (change.status === "review") change.status = "rejected";
        this.save();
      }
    }
    return this.status();
  }
  disconnect(p: unknown) {
    const name = provider(p);
    if (existsSync(this.keyPath(name))) unlinkSync(this.keyPath(name));
    for (const [ws, grants] of Object.entries(this.grants)) {
      for (const g of grants.filter((g) => g.provider === name))
        this.ports.onRevoke?.(ws, `${name}:${g.resource}`);
      this.grants[ws] = grants.filter((g) => g.provider !== name);
    }
    for (const p of this.pending)
      if (name === "github" && p.status === "review") p.status = "rejected";
    this.save();
  }
  forgetWorkspace(ws: string) {
    id(ws);
    delete this.grants[ws];
    this.pending = this.pending.filter((p) => p.workspaceId !== ws);
    this.save();
  }
  listGrants(ws: string) {
    return structuredClone(this.grants[id(ws)] ?? []);
  }
  grant(ws: string, input: any) {
    id(ws);
    const p = provider(input?.provider),
      resource =
        p === "github" ? repo(input.resource) : dropPath(input.resource);
    const g = {
      provider: p,
      resource,
      write: p === "github" && input.write === true,
    };
    const list = (this.grants[ws] ??= []);
    const prior = list.find((x) => x.provider === p && x.resource === resource);
    if (prior) prior.write = g.write;
    else list.push(g);
    this.save();
    return this.listGrants(ws);
  }
  revoke(ws: string, p: unknown, r: unknown) {
    id(ws);
    const name = provider(p),
      resource = name === "github" ? repo(r) : dropPath(r);
    this.grants[ws] = (this.grants[ws] ?? []).filter(
      (g) => g.provider !== name || g.resource !== resource,
    );
    this.ports.onRevoke?.(ws, `${name}:${resource}`);
    this.save();
  }
  private allowed(
    ws: string,
    p: ConnectionProvider,
    resource: string,
    write = false,
  ) {
    const grants = this.listGrants(ws);
    const grant = grants.find(
      (g) =>
        g.provider === p &&
        (p === "github"
          ? g.resource === resource
          : g.resource === "" ||
            resource.toLowerCase() === g.resource.toLowerCase() ||
            resource
              .toLowerCase()
              .startsWith(g.resource.toLowerCase() + "/")) &&
        (!write || g.write),
    );
    if (!grant)
      throw new Error("This resource is not granted to this workspace");
    return grant;
  }
  sourceAllowed(ws: string, sourceId: string) {
    try {
      const split = sourceId.indexOf(":");
      this.allowed(
        ws,
        provider(sourceId.slice(0, split)),
        sourceId.slice(split + 1),
      );
      return true;
    } catch {
      return false;
    }
  }
  private key(p: ConnectionProvider) {
    try {
      if (!this.ports.storage.isEncryptionAvailable()) throw 0;
      return this.ports.storage.decryptString(readFileSync(this.keyPath(p)));
    } catch {
      throw new Error(
        `Reconnect ${p === "github" ? "GitHub" : "Dropbox"} in Agent settings`,
      );
    }
  }
  private async request(
    p: ConnectionProvider,
    path: string,
    body?: unknown,
    method?: string,
    context: ConnectorRunContext = {},
  ) {
    live(context);
    const key = this.key(p);
    let response: Response;
    try {
      response = await (this.ports.fetch ?? fetch)(
        (p === "github"
          ? "https://api.github.com"
          : "https://api.dropboxapi.com") + path,
        {
          method: method ?? (body !== undefined ? "POST" : "GET"),
          redirect: "error",
          signal: requestSignal(context),
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            ...(p === "github"
              ? {
                  Accept: "application/vnd.github+json",
                  "X-GitHub-Api-Version": "2022-11-28",
                }
              : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
      );
    } catch {
      throw new Error(
        "Connection request did not complete. Check the service before retrying a write.",
      );
    }
    if (!response.ok)
      throw new Error(
        `Connection request rejected (${response.status}). Check access and the requested resource.`,
      );
    const text = await boundedResponse(response, 2_000_000);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Connection returned an unreadable response");
    }
  }
  async verify(p: unknown, context: ConnectorRunContext = {}) {
    const name = provider(p);
    const data = await this.request(
      name,
      name === "github" ? "/user" : "/2/users/get_current_account",
      name === "dropbox" ? null : undefined,
      name === "dropbox" ? "POST" : "GET",
      context,
    );
    return {
      provider: name,
      account: name === "github" ? data.login : data.name?.display_name,
    };
  }
  async read(ws: string, args: any, context: ConnectorRunContext = {}) {
    live(context);
    const name = provider(args?.provider);
    if (name === "github") {
      const r = repo(args.repo),
        path = filePath(args.path ?? "", true);
      this.allowed(ws, name, r);
      if (args.pullNumber !== undefined) {
        const number = pullNumber(args.pullNumber);
        const data = await this.request(
          name,
          `/repos/${r}/pulls/${number}`,
          undefined,
          "GET",
          context,
        );
        live(context);
        this.allowed(ws, name, r);
        return {
          sourceId: `github:${r}`,
          pullNumber: number,
          title: data.title,
          body: String(data.body ?? "").slice(0, 20000),
          state: data.state,
          head: data.head?.ref,
          headSha: data.head?.sha,
          base: data.base?.ref,
          mergeable: data.mergeable,
          url: data.html_url,
        };
      }
      const ref = args.ref ? branch(args.ref) : undefined;
      const data = await this.request(
        name,
        `/repos/${r}/contents/${path.split("/").map(encodeURIComponent).join("/")}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`,
        undefined,
        "GET",
        context,
      );
      live(context);
      this.allowed(ws, name, r);
      if (Array.isArray(data))
        return {
          sourceId: `github:${r}`,
          entries: data.slice(0, 200).map((x) => ({
            name: x.name,
            path: x.path,
            type: x.type,
            sha: x.sha,
          })),
          truncated: data.length > 200,
        };
      if (data.type !== "file" || data.encoding !== "base64")
        throw new Error("Only regular text files up to 1 MB can be read");
      const content = Buffer.from(data.content, "base64").toString("utf8");
      if (content.length > 100_000)
        throw new Error("File too large for agent context");
      return {
        sourceId: `github:${r}`,
        path: data.path,
        sha: data.sha,
        content,
      };
    }
    const path = dropPath(args.path ?? "");
    const grant = this.allowed(ws, name, path);
    if (args.download === true) {
      const key = this.key(name);
      let response;
      try {
        response = await (this.ports.fetch ?? fetch)(
          "https://content.dropboxapi.com/2/files/download",
          {
            method: "POST",
            redirect: "error",
            signal: requestSignal(context),
            headers: {
              Authorization: `Bearer ${key}`,
              "Dropbox-API-Arg": JSON.stringify({ path }),
            },
          },
        );
      } catch {
        throw new Error("Dropbox download did not complete");
      }
      if (!response.ok)
        throw new Error(`Dropbox download rejected (${response.status})`);
      const content = await boundedResponse(response, 100_000);
      live(context);
      this.allowed(ws, name, path);
      if (content.includes("\0")) throw new Error("Choose a text file");
      return { sourceId: `dropbox:${grant.resource}`, path, content };
    }
    const data = await this.request(
      name,
      "/2/files/list_folder",
      {
        path,
        recursive: false,
        limit: 100,
        include_deleted: false,
      },
      "POST",
      context,
    );
    live(context);
    this.allowed(ws, name, path);
    return {
      sourceId: `dropbox:${grant.resource}`,
      entries: (data.entries ?? []).map((e: any) => ({
        name: e.name,
        path: e.path_display,
        type: e[".tag"],
      })),
      hasMore: !!data.has_more,
    };
  }
  prepare(ws: string, args: unknown) {
    const op = operation(args);
    this.allowed(ws, "github", op.repo, true);
    const pending: PendingWrite = {
      id: randomUUID(),
      workspaceId: ws,
      operation: op,
      createdAt: new Date().toISOString(),
      status: "review",
    };
    this.pending.push(pending);
    this.save();
    return structuredClone(pending);
  }
  listPending(ws: string) {
    return structuredClone(
      this.pending.filter((p) => p.workspaceId === id(ws)).slice(-100),
    );
  }
  async confirm(
    ws: string,
    pendingId: unknown,
    context: ConnectorRunContext = {},
  ) {
    live(context);
    const p = this.pending.find(
      (p) => p.workspaceId === id(ws) && p.id === pendingId,
    );
    if (!p || p.status !== "review")
      throw new Error(
        "This change is no longer awaiting review; it cannot be sent again",
      );
    this.allowed(ws, "github", p.operation.repo, true);
    if (Date.now() - Date.parse(p.createdAt) > 86400000)
      throw new Error("This proposal expired. Prepare a fresh change.");
    if (this.activeRepositories.has(p.operation.repo))
      throw new Error(
        "Another change to this repository is still being sent. Review again when it completes.",
      );
    live(context);
    this.activeRepositories.add(p.operation.repo);
    p.status = "sending";
    try {
      this.save();
      const op = p.operation;
      let data: any;
      if (op.kind === "file")
        data = await this.request(
          "github",
          `/repos/${op.repo}/contents/${op.path.split("/").map(encodeURIComponent).join("/")}`,
          {
            message: op.message,
            branch: op.branch,
            content: Buffer.from(op.content).toString("base64"),
            ...(op.sha ? { sha: op.sha } : {}),
          },
          "PUT",
          context,
        );
      else if (op.kind === "pull-request")
        data = await this.request(
          "github",
          `/repos/${op.repo}/pulls`,
          { title: op.title, body: op.body, head: op.head, base: op.base },
          "POST",
          context,
        );
      else if (op.kind === "delete-file")
        data = await this.request(
          "github",
          `/repos/${op.repo}/contents/${op.path.split("/").map(encodeURIComponent).join("/")}`,
          { message: op.message, branch: op.branch, sha: op.sha },
          "DELETE",
          context,
        );
      else {
        data = await this.request(
          "github",
          `/repos/${op.repo}/pulls/${op.pullNumber}/merge`,
          { sha: op.sha, merge_method: op.mergeMethod },
          "PUT",
          context,
        );
        if (data.merged !== true)
          throw new Error(
            "GitHub did not confirm the merge. Check the pull request before retrying.",
          );
      }
      p.status = "complete";
      p.result =
        op.kind === "file" || op.kind === "delete-file"
          ? { url: data.content?.html_url, sha: data.commit?.sha }
          : op.kind === "pull-request"
            ? { url: data.html_url, number: data.number }
            : {
                url: `https://github.com/${op.repo}/pull/${op.pullNumber}`,
                number: op.pullNumber,
                sha: data.sha,
              };
      this.save();
      return structuredClone(p);
    } catch (e) {
      p.status = "uncertain";
      this.save();
      throw e;
    } finally {
      this.activeRepositories.delete(p.operation.repo);
    }
  }
  reject(ws: string, pendingId: unknown) {
    const p = this.pending.find(
      (p) => p.workspaceId === id(ws) && p.id === pendingId,
    );
    if (!p || p.status !== "review")
      throw new Error("Change no longer awaiting review");
    p.status = "rejected";
    this.save();
  }
}
