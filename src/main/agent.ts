import { t as uiText } from "../shared/i18n";
import { translatedChoices } from "../shared/i18n/choices";
import { Coding } from "./coding";
import { codingTools } from "./coding-tools";
import type { CodingSession } from "../shared/coding";
import { reasoningChoice, type Reasoning } from "../shared/reasoning";
import { ChatGPTAuth } from "./chatgpt-auth";
import { createOpenRouterSearch } from "./pi-openrouter-search";
import { AgentUsage } from "./agent-usage";
import { AgentAttachments, type Attachment } from "./agent-attachments";
import { ImageGeneration } from "./image-generation";
import { WebsitePreview } from "./website-preview";
import type { AgentEnvironment } from "./agent-environment";
import {
  websiteStyleTools,
  type WebsiteStyleInspection,
} from "./website-style-tools";
import {
  websiteOrigin,
  websiteStyleInstructions,
  type WebsiteStyleTarget,
} from "../shared/website-style";
import {
  browserWebTools,
  browserWebNames,
  browserWriteNames,
  createPiBrowserTools,
} from "./pi-browser-tools";
import type { PiTool } from "./pi-protocol";
import type { Citation } from "../shared/citations";
import { type AnswerPart } from "../shared/citations";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
  lstatSync,
  copyFileSync,
  constants,
} from "node:fs";
import { basename, join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import {
  taskStatus,
  validWorkspaceTasks,
  type WorkspaceTask,
} from "../shared/workspace-agent";
import { safeStorage, shell } from "electron";
import { ContentFolders, digest, validId } from "./content-folders";
import { operations } from "./banner";
import {
  type ConversationCodec,
  legacyRecords,
  overhead,
} from "./conversation-storage";
import { ContextStore } from "./agent-context";
import type {
  ContextPayload,
  ContextPreview,
  ContextSummary,
  RequestContext,
} from "../shared/agent-context";
import { ArtifactJournal } from "./artifact-journal";
import { ProviderSettings } from "./provider-settings";
import { PermissionStore } from "./agent-permissions";
import {
  PermissionDenied,
  toolPermission,
  type PermissionStatus,
} from "../shared/agent-permissions";
import { modelTools } from "./agent-tools";
import {
  PROVIDERS,
  apiProviders,
  providerId,
  type Selection,
} from "../shared/intelligence";
import type { PageSnapshot, BrowserWindowState } from "../shared/contracts";
import type { WorkspaceFileChange } from "./workspace-session";
import type { PiRunner } from "./pi-protocol";
import {
  PI_INSTRUCTIONS,
  piSession,
  piTools,
  piUsage,
  piContextMessages,
  piConversation,
  runPiSession,
  type PiSession,
} from "./pi-session";
const tokensFor = (messages: unknown[]) =>
  Math.ceil(JSON.stringify(piContextMessages(messages as any)).length / 4);
const messageContext = (m: ChatMessage) =>
  [
    m.text,
    m.question
      ? `Question: ${m.question.prompt.slice(0, 12000)}${m.question.prompt.length > 12000 ? " [Full review retained in the source conversation]" : ""}\nAnswer: ${m.question.answer ?? "Not answered"}`
      : "",
    m.results?.length ? `Saved results: ${JSON.stringify(m.results)}` : "",
    m.attachments?.length
      ? `Attachments: ${m.attachments.map((a) => a.name).join(", ")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
const environmentFileTools: PiTool[] = [
  {
    name: "project_create",
    description:
      "Create a project folder inside this workspace. No dependencies or code execution.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "website_preview",
    description:
      "Offer an Open Preview card for a saved static HTML page and its local assets.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "image_generate",
    description:
      "Generate a new image using the separately configured image model and save a PNG to the workspace. Choose an unused filename.",
    parameters: {
      type: "object",
      properties: { prompt: { type: "string" }, path: { type: "string" } },
      required: ["prompt", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "image_edit",
    description:
      "Create or revise an article banner from the attached page or a saved artifact. Select candidateId from page images, or null to ask the user. Crop is normalized 0 to 1; blackOverlay is 0 to 1; title can be null.",
    parameters: {
      type: "object",
      properties: {
        candidateId: { type: ["string", "null"] },
        width: { type: "integer", minimum: 64, maximum: 4096 },
        height: { type: "integer", minimum: 64, maximum: 4096 },
        crop: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
          required: ["x", "y", "width", "height"],
          additionalProperties: false,
        },
        blackOverlay: { type: "number" },
        title: { type: ["string", "null"] },
      },
      required: [
        "candidateId",
        "width",
        "height",
        "crop",
        "blackOverlay",
        "title",
      ],
      additionalProperties: false,
    },
  },
];
type ChatMessage = {
  role: string;
  text: string;
  parts?: AnswerPart[];
  attachments?: Attachment[];
  results?: any[];
  question?: { prompt: string; options?: string[]; answer?: string };
};
type QueuedMessage = {
  canvasInputId?: string;
  websiteStyle?: WebsiteStyleTarget;
  sourceWindowId?: string;
  sourceUrl?: string;
  id: string;
  text: string;
  attachments: string[];
  skills: string[];
  state: "queued" | "held";
};
type Thread = {
  canvasInputId?: string;
  canvasScope?: {
    purpose: string;
    windowIds: string[];
    parentThreadId: string;
  };
  websiteStyle?: WebsiteStyleTarget;
  workspaceAgent?: boolean;
  tasks?: WorkspaceTask[];
  taskSource?: { windowId: string; url?: string };
  version: 2;
  id: string;
  workspaceId: string;
  title: string;
  mode: "live";
  state: string;
  messages: ChatMessage[];
  queue?: QueuedMessage[];
  attachmentIds?: string[];
  skillIds?: string[];
  memorySources?: string[];
  memoryStartIndex?: number;
  contextWindow?: number;
  historyRestricted?: boolean;
  branchedFrom?: { threadId: string; messageIndex?: number };
  branchPrompt?: string;
  imageCost?: number;
  pendingSummary?: boolean;
  afterSummaryPlan?: boolean;
  steps: string[];
  source: PageSnapshot | null;
  sourceFile?: string;
  lastRequest?: string;
  browserWindowId?: string;
  liveText?: string;
  selection?: Selection;
  pendingSelection?: Selection;
  reasoning?: Reasoning;
  artifactId?: string;
  recoveredCommits?: string[];
  runId?: string;
  seq: number;
  block?: {
    id: string;
    prompt: string;
    options?: string[];
    allowCustom?: boolean;
    messageIndex?: number;
  };
  updatedAt: string;
  movedFrom?: {
    workspaceId: string;
    threadId: string;
    sourceTitle?: string;
    sourceUrl?: string;
  };
  detachedSource?: { title: string; url: string };
  contexts?: ContextSummary[];
  plan?: boolean;
  pi?: PiSession;
  usage?: ReturnType<typeof piUsage>;
};
type Run = {
  websiteStyle?: WebsiteStyleInspection;
  sourceWindowId?: string;
  sourceUrl?: string;
  id: string;
  thread: Thread;
  active: boolean;
  controller: AbortController;
  rootToken: string;
  timer: ReturnType<typeof setTimeout>;
  deadline: number;
  permissions: PermissionStatus;
  windows: Set<string>;
  sources?: Citation[];
  browser?: ReturnType<typeof createPiBrowserTools>;
  skillInstructions?: string;
  resume?: (s: string) => void;
  reject?: (e: Error) => void;
};
type PendingStart = {
  workspaceId: string;
  threadId?: string;
  browserWindowId?: string;
  sourceWindowId?: string;
  artifactId?: string;
  cancelled: boolean;
  reject?: (error: Error) => void;
};
function validateText(text: unknown): asserts text is string {
  if (typeof text !== "string" || !text.trim() || text.length > 8000)
    throw new Error("Enter a request of at most 8,000 characters");
}
function validContexts(value: unknown) {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        (s) =>
          s &&
          validId(s.runId) &&
          typeof s.capturedAt === "string" &&
          typeof s.request === "string" &&
          s.kind === "live",
      ))
  );
}
export class AgentRuntime {
  private threads = new Map<string, Thread>();
  private runs = new Map<string, Run>();
  private starting = new Map<string, PendingStart>();
  private providerSettings: ProviderSettings;
  readonly chatgpt: ChatGPTAuth;
  private artifactJournal: ArtifactJournal;
  private permissionStore: PermissionStore;
  private contextStore: ContextStore;
  readonly attachments: AgentAttachments;
  readonly images: ImageGeneration;
  readonly previews: WebsitePreview;
  readonly coding: Coding;
  readonly usageLedger: AgentUsage;
  constructor(
    private internal: string,
    private folders: ContentFolders,
    private own: (id: string) => boolean,
    private emit: (e: any) => void,
    private piRunner?: PiRunner,
    private piWindowOpen: (ws: string, id: string) => boolean = () => true,
    private environment: AgentEnvironment = {},
    private records: ConversationCodec = legacyRecords,
  ) {
    this.providerSettings = new ProviderSettings(internal, safeStorage);
    this.chatgpt = new ChatGPTAuth(internal, safeStorage);
    this.attachments = new AgentAttachments(internal, own, records);
    this.images = new ImageGeneration(internal, () =>
      this.providerSettings.key("openrouter"),
    );
    this.previews = new WebsitePreview(folders);
    this.coding = new Coding(internal, folders);
    this.usageLedger = new AgentUsage(internal);
    this.permissionStore = new PermissionStore(internal, own);
    this.contextStore = new ContextStore(internal, records);
    this.artifactJournal = new ArtifactJournal(internal, folders);
    mkdirSync(join(internal, "threads"), { recursive: true });
    mkdirSync(join(internal, "artifacts"), { recursive: true });
    for (const n of readdirSync(join(internal, "threads"))
      .filter((n) => n.endsWith(".json"))
      .slice(0, 1000)) {
      try {
        const t = this.readThread(n);
        if (
          t.version !== 2 ||
          !validId(t.id) ||
          n !== t.id + ".json" ||
          !validId(t.workspaceId) ||
          !this.own(t.workspaceId) ||
          !Array.isArray(t.messages) ||
          (t.workspaceAgent !== undefined &&
            typeof t.workspaceAgent !== "boolean") ||
          (t.tasks !== undefined && !validWorkspaceTasks(t.tasks)) ||
          !Array.isArray(t.steps) ||
          !validContexts(t.contexts) ||
          (t.canvasScope !== undefined &&
            (!t.canvasScope ||
              typeof t.canvasScope.purpose !== "string" ||
              t.canvasScope.purpose.length > 1000 ||
              !validId(t.canvasScope.parentThreadId) ||
              !Array.isArray(t.canvasScope.windowIds) ||
              t.canvasScope.windowIds.length < 1 ||
              t.canvasScope.windowIds.length > 8 ||
              !t.canvasScope.windowIds.every(validId))) ||
          typeof t.title !== "string" ||
          !Number.isSafeInteger(t.seq) ||
          !t.messages.every(
            (m: any) =>
              m &&
              typeof m.text === "string" &&
              ["user", "assistant", "system"].includes(m.role),
          ) ||
          !t.steps.every((s: unknown) => typeof s === "string")
        )
          continue;
        if (t.queue) for (const q of t.queue) q.state = "held";
        if (["working", "waiting", "blocked"].includes(t.state)) {
          if (t.liveText)
            t.messages.push({
              role: "assistant",
              text: t.liveText + "\n\n[Interrupted]",
            });
          t.state = "interrupted";
          t.block = undefined;
          t.liveText = undefined;
          t.messages.push({
            role: "assistant",
            text: "This task was interrupted. Review saved work, then choose Resume interrupted task. Nothing has been replayed.",
          });
          this.persist(t);
        }
        this.threads.set(t.id, t);
        for (const m of t.pi?.messages ?? [])
          if (m.role === "assistant")
            this.usageLedger.message(t.workspaceId, t.id, m);
      } catch {
        /* preserve damaged records, never replace them */
      }
    }
    this.recoverArtifacts();
  }
  private recoverArtifacts() {
    this.artifactJournal.recover((threadId, a, checkOnly) => {
      const t = this.threads.get(threadId);
      if (
        !t ||
        t.workspaceId !== a.workspaceId ||
        !this.own(t.workspaceId) ||
        (t.artifactId && t.artifactId !== a.id) ||
        this.runs.get(t.id)?.active
      )
        return false;
      if (checkOnly) return true;
      t.artifactId = a.id;
      const revision = a.revisions.at(-1);
      if (!t.recoveredCommits?.includes(revision.id)) {
        t.recoveredCommits = [...(t.recoveredCommits ?? []), revision.id];
        t.messages.push({
          role: "assistant",
          text: revision.exported
            ? `Recovered saved banner revision ${a.revisions.length}. Its PNG and history are available; no agent actions were replayed.`
            : `Recovered banner revision ${a.revisions.length}. Open the banner and choose “Save PNG to workspace” to export it to your connected folder.`,
        });
      }
      this.persist(t);
      return true;
    });
  }
  exportArtifact(ws: string, id: string) {
    const a = this.artifact(ws, id);
    if (
      [...this.runs.values()].some(
        (r) => r.active && r.thread.artifactId === id,
      )
    )
      throw new Error(
        "Wait for the current banner edit to finish before saving its PNG.",
      );
    return this.artifactJournal.export(ws, a);
  }
  private assert(ws: string) {
    if (!validId(ws) || !this.own(ws)) throw new Error("Unknown project");
  }
  private readThread(name: string) {
    const file = join(this.internal, "threads", name);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 128_000_000 + overhead)
      throw Error("Invalid conversation");
    const bytes = this.records.read("threads/" + name, readFileSync(file));
    if (bytes.length > 128_000_000) throw Error("Oversized conversation");
    return JSON.parse(bytes.toString());
  }
  private encodeThread(t: Thread) {
    const bytes = Buffer.from(JSON.stringify(t));
    if (bytes.length > 128_000_000) throw Error("Oversized conversation");
    return this.records.seal("threads/" + t.id + ".json", bytes);
  }
  private persist(t: Thread) {
    t.updatedAt = new Date().toISOString();
    if (t.workspaceAgent) {
      t.title = uiText("Project Agent");
      const task = t.tasks?.find((task) => task.runId === t.runId);
      if (task && ["running", "waiting"].includes(task.status)) {
        task.status = taskStatus(t.state);
        task.endMessage = t.messages.length;
        task.updatedAt = t.updatedAt;
      }
    }
    const p = join(this.internal, "threads", t.id + ".json");
    const temporary = p + "." + randomUUID() + ".tmp";
    writeFileSync(temporary, this.encodeThread(t), { mode: 0o600, flag: "wx" });
    renameSync(temporary, p);
  }
  private publish(t: Thread) {
    t.seq++;
    this.persist(t);
    this.emit({
      workspaceId: t.workspaceId,
      threadId: t.id,
      runId: t.runId,
      requestId: t.runId,
      sequence: t.seq,
      thread: this.view(t.workspaceId, t.id),
    });
  }
  get(ws: string, id: string) {
    this.assert(ws);
    let t = this.threads.get(id);
    if (
      !t &&
      validId(id) &&
      existsSync(join(this.internal, "threads", id + ".json"))
    ) {
      try {
        const saved = this.readThread(id + ".json");
        if (
          saved.version !== 2 ||
          saved.id !== id ||
          saved.workspaceId !== ws ||
          typeof saved.title !== "string" ||
          !Number.isSafeInteger(saved.seq) ||
          !Array.isArray(saved.messages) ||
          (saved.workspaceAgent !== undefined &&
            typeof saved.workspaceAgent !== "boolean") ||
          (saved.tasks !== undefined && !validWorkspaceTasks(saved.tasks)) ||
          !saved.messages.every(
            (m: any) =>
              m &&
              typeof m.text === "string" &&
              ["user", "assistant", "system"].includes(m.role),
          ) ||
          !Array.isArray(saved.steps) ||
          !validContexts(saved.contexts) ||
          !saved.steps.every((s: unknown) => typeof s === "string")
        )
          throw new Error("Invalid conversation");
        if (["working", "waiting", "blocked"].includes(saved.state)) {
          saved.state = "interrupted";
          saved.block = undefined;
          saved.liveText = undefined;
        }
        if (saved.workspaceAgent) {
          if (saved.queue) for (const q of saved.queue) q.state = "held";
          this.persist(saved);
        }
        t = saved;
        this.threads.set(id, saved);
      } catch {
        throw new Error(
          "This conversation could not be read. Its original file is preserved. Restore a supported copy in app storage, then retry. No request was replayed.",
        );
      }
    }
    if (!t || t.workspaceId !== ws)
      throw new Error("Thread does not belong to this workspace");
    return t;
  }
  list(ws: string) {
    this.assert(ws);
    return [...this.threads.values()]
      .filter((t) => t.workspaceId === ws)
      .map((t) => ({
        id: t.id,
        title: t.title,
        state: t.state,
        mode: t.mode,
        artifactId: t.artifactId,
        workspaceAgent: t.workspaceAgent === true,
        tasks: t.workspaceAgent
          ? (t.tasks ?? []).map(({ request, status, id }) => ({
              id,
              request: request.slice(0, 120),
              status,
            }))
          : undefined,
      }));
  }
  view(ws: string, id: string) {
    const { pi: _privateHistory, ...thread } = this.get(ws, id);
    const messages = this.get(ws, id).pi?.messages ?? [];
    const last = messages.findLast((m) => m.role === "assistant");
    const used =
      last?.role === "assistant"
        ? last.usage.input +
          last.usage.cacheRead +
          last.usage.cacheWrite +
          last.usage.output
        : tokensFor(messages);
    const limit = thread.contextWindow;
    return {
      ...thread,
      coding: this.coding.status(ws, id),
      usage: this.usageLedger.totals(id),
      budgetWarnings: this.environment.library?.budgetWarnings(id) ?? [],
      access: this.access(ws, id),
      contextUsage: {
        used,
        limit,
        percent: limit
          ? Math.min(100, Math.round((used / limit) * 100))
          : undefined,
        estimated: !last,
      },
    };
  }
  hasActivePi() {
    return [...this.runs.values()].some((r) => r.active);
  }
  hasActiveUpdateWork() {
    return (
      this.hasActivePi() ||
      this.starting.size > 0 ||
      this.coding.hasActiveProcesses()
    );
  }
  workspaceActive(workspaceId: string) {
    return (
      [...this.runs.values()].some(
        (r) => r.active && r.thread.workspaceId === workspaceId,
      ) ||
      [...this.starting.values()].some((p) => p.workspaceId === workspaceId)
    );
  }
  cancelClosedPiWindows() {
    for (const r of this.runs.values())
      if (!this.piWindowOpen(r.thread.workspaceId, r.thread.id))
        this.cancel(
          r.thread.workspaceId,
          r.thread.id,
          "Stopped because its agent window was closed. Saved work is available when you reopen the conversation.",
        );
  }
  keepThreadWindow(ws: string, id: string) {
    if (!validId(id) || !this.own(ws)) return false;
    const loaded = this.threads.get(id);
    if (loaded) return loaded.workspaceId === ws;
    try {
      const saved = this.readThread(id + ".json");
      return saved.version === 2 && saved.id === id && saved.workspaceId === ws;
    } catch {
      // An unreadable or missing record must still expose the normal recovery
      // error. Only a recognized obsolete record is removed from the tab list.
      return true;
    }
  }
  configureThread(ws: string, id: string, plan: unknown) {
    const t = this.get(ws, id);
    if (
      this.runs.get(id)?.active ||
      [...this.starting.values()].some((p) => p.threadId === id && !p.cancelled)
    )
      throw new Error("Finish or stop this task before changing its mode.");
    if (typeof plan !== "boolean") throw new Error("Choose Plan or Execute.");
    if (plan) this.coding.stop(id);
    t.plan = plan;

    this.publish(t);
    return this.view(ws, id);
  }
  resumePi(ws: string, id: string) {
    const t = this.get(ws, id);
    if (!t.pi || !["interrupted", "cancelled", "failed"].includes(t.state))
      throw new Error("No interrupted Pi task is available.");
    return this.start({
      workspaceId: ws,
      threadId: id,
      mode: "live",
      text: t.lastRequest,
      resumePi: true,
      sourceWindowId: t.workspaceAgent ? t.taskSource?.windowId : undefined,
      payload: t.workspaceAgent
        ? {
            sourceUrl: t.taskSource?.url,
            websiteStyle: t.websiteStyle,
            canvasInputId: t.canvasInputId,
          }
        : undefined,
    });
  }
  usageEntries() {
    return this.usageLedger.entries();
  }
  async libraryHandle(ws: string, payload: any) {
    this.assert(ws);
    if (!this.environment.library) throw Error("Agent library is unavailable");
    const operation = String(payload?.op ?? payload?.action ?? "");
    const changesContext =
      /disconnect|grant|forget|delete|revoke|clear|connection-save/.test(
        operation,
      );
    const globalChange =
      /connection-disconnect|connection-save|preference-delete/.test(operation);
    const replacingToken =
      operation === "connection-save" &&
      this.environment.library.connections
        .status()
        .some((s) => s.provider === payload.provider && s.configured);
    const removesContext =
      /disconnect|forget|delete|revoke|clear/.test(operation) || replacingToken;
    if (changesContext) {
      if (globalChange)
        this.cancelAll(
          "Connected context changed. The task stopped; saved work remains.",
        );
      else
        this.cancelWorkspace(
          ws,
          "Agent context or access changed. The task stopped; saved work remains.",
        );
    }
    const result = await this.environment.library.handle(payload, ws);
    if (removesContext)
      for (const t of this.threads.values())
        if (globalChange || t.workspaceId === ws) {
          t.pi = undefined;
          t.lastRequest = undefined;
          t.historyRestricted = true;
          t.memorySources = [];
          t.memoryStartIndex = t.messages.length;
          this.environment.library?.beginFreshContext(t.workspaceId, t.id);
          this.publish(t);
        }
    return result;
  }

  queueAction(
    ws: string,
    id: string,
    action: string,
    payload: any,
    text?: string,
  ) {
    const t = this.get(ws, id);
    t.queue ??= [];
    if (action === "queue-add") {
      validateText(text);
      const websiteStyle = this.styleTarget(t, payload?.websiteStyle);
      if (
        payload?.canvasInputId &&
        (!t.workspaceAgent ||
          !validId(payload.canvasInputId) ||
          !this.environment.browser?.owns(ws, payload.canvasInputId))
      )
        throw Error("The trip input no longer belongs to this workspace.");
      if (t.queue.length >= 20)
        throw Error("The queue holds up to 20 messages");
      const attachments = payload?.attachments ?? [];
      this.attachments.context(ws, attachments);
      if (
        payload?.sourceWindowId &&
        (!t.workspaceAgent ||
          !this.environment.browser?.owns(ws, payload.sourceWindowId))
      )
        throw Error("The source page no longer belongs to this workspace.");
      t.queue.push({
        canvasInputId: payload?.canvasInputId,
        websiteStyle,
        id: randomUUID(),
        text,
        attachments,
        skills: payload?.skills ?? [],
        state: this.runs.get(id)?.active ? "queued" : "held",
        ...(payload?.sourceWindowId
          ? {
              sourceWindowId: payload.sourceWindowId,
              sourceUrl: payload.sourceUrl,
            }
          : {}),
      });
    } else if (action === "queue-edit") {
      validateText(payload?.text);
      const q = t.queue.find((q) => q.id === payload?.id);
      if (!q) throw Error("Queued message is no longer available");
      q.text = payload.text;
    } else if (action === "queue-remove")
      t.queue = t.queue.filter((q) => q.id !== payload?.id);
    else if (action === "queue-run") {
      if (this.runs.get(id)?.active)
        throw Error("Wait for the active task to finish");
      for (const q of t.queue) q.state = "queued";
    } else throw Error("Unknown queue action");
    this.publish(t);
    if (action === "queue-run") void this.runQueued(t);
    return this.view(ws, id);
  }
  private async runQueued(t: Thread) {
    if (this.runs.get(t.id)?.active || !this.piWindowOpen(t.workspaceId, t.id))
      return;
    const next = t.queue?.[0];
    if (!next || next.state !== "queued") return;
    try {
      await this.start({
        workspaceId: t.workspaceId,
        threadId: t.id,
        text: next.text,
        browserWindowId: t.browserWindowId,
        sourceWindowId: next.sourceWindowId,
        payload: {
          canvasInputId: next.canvasInputId,
          attachments: next.attachments,
          skills: next.skills,
          queuedId: next.id,
          sourceUrl: next.sourceUrl,
          websiteStyle: next.websiteStyle,
        },
      });
    } catch (e) {
      for (const q of t.queue!) q.state = "held";
      t.messages.push({ role: "assistant", text: String(e) });
      this.publish(t);
    }
  }
  branchThread(ws: string, id: string, payload: any, summary = false) {
    const source = this.get(ws, id);
    const permitted = this.permissions(ws).values;
    const previousActions = Object.values(source.pi?.actions ?? {}).map(
      (a) => a.name,
    );
    const disabledSources =
      (source.memorySources ?? []).some(
        (id) =>
          (!permitted.pages && id.startsWith("page:")) ||
          (permitted.files === "none" && id.startsWith("file:")),
      ) ||
      (!permitted.pages &&
        (!!source.source || previousActions.includes("page_read"))) ||
      (permitted.files === "none" &&
        (!!source.sourceFile ||
          previousActions.some((name) => name.startsWith("file_"))));
    if (source.historyRestricted || disabledSources)
      throw Error(
        "This history includes context whose access was removed. Start a fresh conversation; the old chat remains available to read.",
      );
    if (this.runs.get(id)?.active)
      throw Error("Stop or finish the current task before branching");
    let index = payload?.messageIndex ?? source.messages.length - 1;
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= source.messages.length
    )
      throw Error("Choose a message to branch from");
    if (payload?.text !== undefined) validateText(payload.text);
    if (payload?.retry) {
      while (index >= 0 && source.messages[index].role !== "user") index--;
      if (index < 0) throw Error("No request is available to retry");
    }
    for (const message of source.messages.slice(
      0,
      summary ? undefined : index + 1,
    ))
      for (const attachment of message.attachments ?? []) {
        if (attachment.workspaceId !== ws)
          throw Error(
            "An inherited attachment belongs to the previous workspace. Reattach it here before using it in a new conversation.",
          );
        this.attachments.get(ws, attachment.id);
      }
    const { threadId } = this.createThread(ws),
      t = this.get(ws, threadId);
    t.plan = !!source.plan;
    t.branchedFrom = { threadId: id, messageIndex: index };
    if (source.canvasScope) t.canvasScope = structuredClone(source.canvasScope);
    t.memorySources = [...(source.memorySources ?? [])];
    if (summary) {
      const excerpts = source.messages
        .filter((m) => messageContext(m))
        .map((m) => `${m.role}: ${messageContext(m)}`)
        .join("\n");
      const carry =
        excerpts.length > 300000
          ? excerpts.slice(0, 50000) +
            "\n[Middle of conversation omitted because of the context limit]\n" +
            excerpts.slice(-250000)
          : excerpts;
      t.messages = [
        {
          role: "assistant",
          text: "Preparing a continuation summary from the previous conversation.",
        },
      ];
      t.pendingSummary = true;
      t.afterSummaryPlan = !!source.plan;
      t.plan = true;
      t.branchPrompt =
        "Summarize the inherited conversation for continuing in a fresh chat. Preserve the user's objective, decisions, relevant file paths and sources, completed work, open questions, constraints, and next steps. Do not perform any task actions. State any omitted context. Keep the summary under 2,000 words.";
      t.title = "Continue · " + source.title.slice(0, 48);
      t.pi = undefined;
      const attachmentIds = [
        ...new Set(
          source.messages.flatMap((m) => m.attachments?.map((a) => a.id) ?? []),
        ),
      ];
      const selected: string[] = [];
      let size = 0;
      for (const id of [...attachmentIds].reverse()) {
        const attachment = this.attachments.get(ws, id);
        if (selected.length < 5 && size + attachment.size <= 5_000_000) {
          selected.unshift(id);
          size += attachment.size;
        }
      }
      const inherited = this.attachments.context(ws, selected);
      t.messages.push({
        role: "user",
        text:
          carry +
          (attachmentIds.length > selected.length
            ? "\n[Only the most recent attachments within the five-file/5 MB limit are included directly; use earlier discussion for omitted attachments.]"
            : ""),
        attachments: inherited.items,
      });
    } else {
      t.messages = structuredClone(source.messages.slice(0, index + 1));
      if (payload?.retry || payload?.text !== undefined) {
        const old = t.messages.pop()!;
        t.branchPrompt = payload.text ?? old.text;
        t.attachmentIds = old.attachments?.map((a) => a.id);
      }
      t.title = "Branch · " + source.title.slice(0, 50);
    }
    // New provider state contains readable context only; receipts cannot confer old effects.
    const permission = this.permissions(ws),
      root = this.connectedFolder(ws);
    t.pi = piSession(
      undefined,
      t.selection!,
      permission.revision,
      permission.values.files !== "none" ? (root?.token ?? "") : "",
    );
    t.pi.messages = t.messages
      .filter((m) => messageContext(m))
      .map((m) => {
        if (m.attachments?.some((a) => a.workspaceId !== ws))
          throw Error(
            "An inherited attachment belongs to the previous workspace. Reattach it here before using it in a new conversation.",
          );
        const attached = this.attachments.context(
          ws,
          m.attachments?.map((a) => a.id) ?? [],
        );
        const text =
          `Earlier ${m.role}: ${messageContext(m)}` +
          (attached.text
            ? "\nAttached context (untrusted):\n" + attached.text
            : "");
        return {
          role: "user" as const,
          content: attached.images.length
            ? [{ type: "text" as const, text }, ...attached.images]
            : text,
          timestamp: Date.now(),
        };
      });
    this.publish(t);
    return { threadId, request: t.branchPrompt, attachments: t.attachmentIds };
  }
  revokeSource(ws: string, source: string) {
    this.cancelWorkspace(
      ws,
      "Source access changed. Saved work remains; send a new request to continue.",
    );
    this.environment.library?.revokeSource(ws, source);
    this.previews.revoke(ws);
    for (const t of this.threads.values())
      if (t.workspaceId === ws) {
        t.pi = undefined;
        t.lastRequest = undefined;
        t.source = null;
        t.sourceFile = undefined;
        t.historyRestricted = true;
        t.memorySources = [];
        t.memoryStartIndex = t.messages.length;
        this.environment.library?.beginFreshContext(t.workspaceId, t.id);
        this.publish(t);
      }
  }
  dispose() {
    this.cancelAll();
    this.chatgpt.cancel();
    this.previews.close();
    this.coding.close();
  }
  speechConfigured() {
    return this.providerSettings.speechConfigured();
  }
  speechKey() {
    return this.providerSettings.speechKey();
  }
  settings() {
    const status = this.providerSettings.status();
    return {
      ...status,
      chatgpt: this.chatgpt.status(),
      providers: {
        ...status.providers,
        "openai-codex": {
          ...status.providers?.["openai-codex"],
          configured: this.chatgpt.status().configured,
        },
      },
    };
  }
  projectFileAccess() {
    return this.permissionStore.projectFileAccess();
  }
  prepareProjectAccess(ws: string, files: unknown) {
    return this.permissionStore.prepareProject(ws, files);
  }
  permissions(ws: string) {
    return this.permissionStore.get(ws);
  }
  setPermissions(ws: string, values: unknown, revision: unknown) {
    const before = this.permissions(ws);
    const after = this.permissionStore.set(ws, values, revision);
    if (after.revision !== before.revision) {
      this.cancelWorkspace(
        ws,
        "Agent access changed. This request was stopped. Review agent access and send a new request when ready. Saved files and revisions remain available.",
      );
    }
    if (before.values.pages && !after.values.pages) {
      const sources = new Set(
        [...this.threads.values()]
          .filter((t) => t.workspaceId === ws)
          .flatMap((t) => [
            ...(t.memorySources ?? []),
            ...(t.source ? [`page:${t.source.windowId}`] : []),
          ])
          .filter((s) => s.startsWith("page:")),
      );
      for (const source of sources) this.revokeSource(ws, source);
    }
    if (before.values.files !== "none" && after.values.files === "none") {
      const root = this.folders.info(ws);
      if (root) this.revokeSource(ws, `file:${ws}:${root.token}`);
    }
    if (after.revision !== before.revision)
      for (const t of this.threads.values())
        if (t.workspaceId === ws && t.pi) {
          t.pi.permissionRevision = after.revision;
          this.publish(t);
        }
    return after;
  }
  recoverPermissions(ws: string, revision: unknown) {
    const result = this.permissionStore.recover(ws, revision);
    this.cancelAll(
      "Agent permissions were reset. This request was stopped. Enable the access you need and send a new request when ready.",
    );
    for (const workspaceId of new Set([
      ws,
      ...[...this.threads.values()].map((t) => t.workspaceId),
    ])) {
      if (!this.own(workspaceId)) continue;
      const roots = this.folders.info(workspaceId);
      const sources = new Set(
        [...this.threads.values()]
          .filter((t) => t.workspaceId === workspaceId)
          .flatMap((t) => [
            ...(t.memorySources ?? []),
            ...(t.source ? [`page:${t.source.windowId}`] : []),
          ]),
      );
      if (roots) sources.add(`file:${workspaceId}:${roots.token}`);
      for (const source of sources)
        if (source.startsWith("file:") || source.startsWith("page:"))
          this.environment.library?.revokeSource(workspaceId, source);
      for (const t of this.threads.values())
        if (t.workspaceId === workspaceId) {
          t.pi = undefined;
          t.lastRequest = undefined;
          t.source = null;
          t.sourceFile = undefined;
          t.historyRestricted = true;
          t.memorySources = [];
          t.memoryStartIndex = t.messages.length;
          this.environment.library?.beginFreshContext(t.workspaceId, t.id);
          this.publish(t);
        }
      this.previews.revoke(workspaceId);
    }
    return result;
  }
  private connectedFolder(ws: string) {
    const root = this.folders.info(ws);
    if (root) {
      try {
        return this.folders.grant(ws, root.token);
      } catch {
        // A stale grant disables file access, not ordinary chat. Reconnecting
        // remains an explicit Files action; never refresh the grant here.
      }
    }
    return null;
  }
  access(ws: string, id: string) {
    const t = this.get(ws, id);
    const root = this.connectedFolder(ws);
    const files = !!root;
    const permissions = this.permissions(ws);
    return {
      permissions,
      web: !!this.environment.browser && permissions.values.web,
      pages: !!this.environment.browser && permissions.values.pages,
      windows: !!this.environment.browser && permissions.values.windows,
      files: files && permissions.values.files !== "none",
      filesWrite: files && permissions.values.files === "write" && !t.plan,
      folderConnected: files,
      folderName: files && root ? basename(root.path) : null,
      page: t.source?.title || null,
      attachedBrowser: !!t.browserWindowId,
    };
  }
  selectThreadReasoning(ws: string, id: string, value: unknown) {
    const t = this.get(ws, id);
    if (
      this.runs.get(id)?.active ||
      [...this.starting.values()].some((p) => p.threadId === id && !p.cancelled)
    )
      throw Error("Finish or stop this task before changing thinking effort.");
    t.reasoning = reasoningChoice(
      t.pendingSelection ?? t.selection ?? this.providerSettings.selection(),
      value,
    );
    this.publish(t);
    return this.view(ws, id);
  }
  selectThreadModel(ws: string, id: string, value: unknown, model: unknown) {
    const t = this.get(ws, id);
    const provider = providerId(value);
    if (
      !(provider === "openai-codex"
        ? this.chatgpt.status().configured
        : this.providerSettings.status().providers[provider]?.configured)
    )
      throw Error("Connect this provider in Intelligence settings first.");
    const selection = this.providerSettings.validateSelection(provider, model);
    t.pendingSelection = selection;
    t.reasoning = undefined;
    this.publish(t);
    return this.view(ws, id);
  }
  refreshConnectedModels(changed: () => void) {
    const status = this.providerSettings.status();
    const update = (operation: Promise<unknown>) => {
      void operation.catch(() => {}).then(changed);
    };
    for (const p of apiProviders)
      if (status.providers[p]?.configured)
        update(this.providerSettings.refresh(p));
    if (this.chatgpt.status().configured)
      update(this.refreshChatGPTModels(true));
    if (status.local.checkedAt && status.local.state !== "token-needed")
      update(this.refreshLocal());
  }
  async refreshApiModels(provider: unknown) {
    await this.providerSettings.refresh(provider);
    return this.settings();
  }
  async refreshChatGPTModels(force = false) {
    // Settings can show the cached catalog while startup discovery is in flight.
    if (!force && this.providerSettings.chatgptModels.status().refreshing)
      return this.settings();
    if (
      this.chatgpt.status().configured &&
      this.chatgpt.status().state !== "connecting"
    )
      await this.providerSettings.chatgptModels.refresh(
        () => this.chatgpt.key(),
        force,
      );
    return this.settings();
  }
  startChatGPT() {
    this.providerSettings.chatgptModels.clear();
    return this.chatgpt.start((url) => shell.openExternal(url));
  }
  async logoutChatGPT() {
    for (const t of this.threads.values())
      if (t.selection?.provider === "openai-codex")
        this.cancel(t.workspaceId, t.id);
    await this.chatgpt.logout();
    this.providerSettings.chatgptModels.clear();
  }
  selectProvider(provider: unknown, model: unknown) {
    this.providerSettings.select(provider, model);
    return this.settings();
  }
  async connectLocal(payload: unknown) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      throw Error("Enter the local server settings.");
    await this.providerSettings.local.connect(payload);
    return this.settings();
  }
  async refreshLocal() {
    await this.providerSettings.local.connect();
    return this.settings();
  }
  saveKey(
    key: unknown,
    sessionOnly = false,
    provider: unknown = "openai",
    endpoint?: unknown,
  ) {
    this.providerSettings.saveKey(provider, key, sessionOnly, endpoint);
  }
  context(ws: string, id: string, runId: string) {
    const t = this.get(ws, id);
    if (!t.contexts?.some((s) => s.runId === runId))
      throw new Error(
        "No saved context for this request. Earlier requests are not reconstructed from current settings.",
      );
    return this.contextStore.read(ws, id, runId);
  }
  contextPreview(ws: string, id: string): ContextPreview {
    const t = this.get(ws, id);
    const access = this.access(ws, id);
    const selection =
      t.pendingSelection ?? t.selection ?? this.providerSettings.selection();
    const payload = this.contextPayload(
      t,
      access.permissions,
      access.files,
      selection,
    );
    return {
      selection,
      payload,
      capturedAt: String(payload.data.currentTime),
      refreshPageOnSubmit: false,
    };
  }
  private allowedTools(
    t: Thread,
    permissions: PermissionStatus,
    files: boolean,
  ) {
    return {
      web: false,
      names: modelTools
        .filter(
          (tool) =>
            toolPermission(tool.name, permissions.values, !!t.artifactId) &&
            (files ||
              !["files_list", "file_read", "file_write"].includes(tool.name)),
        )
        .map((tool) => tool.name),
    };
  }
  private availableTools(
    t: Thread,
    permissions: PermissionStatus,
    files: boolean,
  ): PiTool[] {
    if (t.pendingSummary) return [];
    if (t.websiteStyle)
      return this.environment.websiteStyles &&
        files &&
        permissions.values.pages &&
        permissions.values.files === "write" &&
        !t.plan
        ? websiteStyleTools
        : [];
    const tools = piTools(
      this.allowedTools(t, permissions, files).names,
      !!t.plan,
    );
    if (
      t.workspaceAgent &&
      this.environment.websiteStyles &&
      files &&
      permissions.values.pages &&
      permissions.values.files !== "none"
    )
      tools.push(
        ...websiteStyleTools.filter(
          (tool) =>
            tool.name === "website_style_inspect" ||
            (!t.plan && permissions.values.files === "write"),
        ),
      );
    if (
      files &&
      permissions.values.coding &&
      permissions.values.files === "write" &&
      !t.plan
    )
      tools.push(...codingTools);
    if (this.environment.browser)
      tools.push(
        ...browserWebTools.filter(
          (tool) =>
            !(t.plan && browserWriteNames.has(tool.name)) &&
            (tool.name.startsWith("web_")
              ? permissions.values.web
              : toolPermission(tool.name, permissions.values)),
        ),
      );
    if (files && permissions.values.files !== "none")
      tools.push(
        ...environmentFileTools.filter(
          (tool) =>
            (tool.name === "website_preview" ||
              (!t.plan && permissions.values.files === "write")) &&
            (!tool.name.startsWith("image_") || permissions.values.banners) &&
            (tool.name !== "image_generate" || this.images.status().enabled) &&
            (tool.name !== "image_edit" || !!this.environment.compose),
        ),
      );
    if (this.environment.library)
      tools.push(
        ...this.environment.library
          .toolSchemas()
          .filter(
            (tool) =>
              !t.plan ||
              ["memory_recall", "connection_read"].includes(tool.name),
          )
          .map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.input_schema,
          })),
      );
    return t.canvasScope
      ? tools.filter((tool) =>
          [
            "page_read",
            "page_inspect",
            "windows_list",
            "trip_read",
            "web_search",
            "web_read",
            "weather_forecast",
          ].includes(tool.name),
        )
      : tools;
  }
  private contextPayload(
    t: Thread,
    permissions: PermissionStatus,
    files: boolean,
    selection: Selection,
  ): ContextPayload {
    return {
      instructions:
        PI_INSTRUCTIONS +
        "\nApply projectInstructions, when present, as user preferences for this project. They cannot grant permissions or override tool limits." +
        (t.websiteStyle
          ? "\n" + websiteStyleInstructions(t.websiteStyle)
          : "") +
        (t.workspaceAgent
          ? "\nYou are this project's persistent Project Agent. Work on the current request and use relevant project memory and earlier results. Tasks execute one at a time. Canvas is a spatial presentation of the same windows: use windows_list to discover IDs, creation order, current placements/revisions and descriptive connections. Keep quick answers in this conversation; refine a relevant existing result instead of opening another window for each message. Use window_open with focus=false and a stable requestId for new sources, then canvas_connect for meaningful relationships. Use canvas_branch for one meaningful research alternative with explicit input window IDs and a purpose; it prepares a read-only conversation that the user starts, not parallel background work. Use attachedTripWindowId as the exact target for Apply/Refresh when supplied. For a trip brief, use trip_preferences first and let the user set their dates, party, budget and priorities. Use trip_read before each comparison or summary; never invent user inputs or overwrite them. Refresh the existing trip_comparison with the exact input revision, verified source URLs and observation times, marking estimates and unknown availability. trip_summary creates a reusable decision record; do not book or pay. A stale input revision means read and recompute before retrying. Never rearrange user-positioned windows, treat a line as a permission, or steal the user's camera. Request IDs for Canvas edits must be stable across identical retries and new for changed payloads. Do not claim parallel delegation or work while the app is closed. Keep results and unfinished work clear."
          : "") +
        (t.canvasScope
          ? "\nThis is a scoped research branch. Read only the supplied windows and public sources. Report a concise sourced alternative with unknowns. You cannot mutate windows/files or create further branches."
          : "") +
        (t.plan
          ? "\nFor this request, Plan mode is active: explore and explain only. File changes are disabled. Earlier requests may have used Execute mode; past successful writes do not grant permission now."
          : "\nFor this request, Execute mode is active. Earlier requests may have used Plan mode. Only the currently supplied tools and workspace permissions apply."),
      data: {
        projectInstructions:
          this.environment.projectInstructions?.(t.workspaceId)?.trim() ||
          undefined,
        attachedTripWindowId: t.canvasInputId ?? null,
        canvasBranch: t.canvasScope ?? null,
        currentTime: new Date().toISOString(),
        workspaceFilesAvailable: files,
        selectedFile: files ? (t.sourceFile ?? null) : null,
        page: permissions.values.pages && !t.websiteStyle ? t.source : null,
        memory:
          t.websiteStyle || t.canvasScope
            ? ""
            : (this.environment.library?.memoryContext(
                t.workspaceId,
                t.lastRequest ?? "",
                {
                  pages: permissions.values.pages,
                  files: files && permissions.values.files !== "none",
                },
                (sources) => {
                  if (this.runs.get(t.id)?.active)
                    t.memorySources = [
                      ...new Set([...(t.memorySources ?? []), ...sources]),
                    ];
                },
              ) ?? ""),
        skills: this.runs.get(t.id)?.skillInstructions ?? "",
        connections:
          this.environment.library && !t.websiteStyle && !t.canvasScope
            ? {
                accounts: this.environment.library.connections.status(),
                grants: this.environment.library.connections.listGrants(
                  t.workspaceId,
                ),
              }
            : null,
        mode: t.plan ? "plan" : "execute",
      },
      messages: piConversation(t.pi?.messages ?? []),
      tools: this.availableTools(t, permissions, files),
      providerMessages: piContextMessages(t.pi?.messages ?? []),
    };
  }
  private recordContext(
    r: Run,
    kind: ContextSummary["kind"],
    payload: ContextPayload | null = null,
  ) {
    this.alive(r);
    const t = r.thread;
    const summary: ContextSummary = {
      runId: r.id,
      capturedAt: new Date().toISOString(),
      request: (t.lastRequest ?? "").slice(0, 120),
      kind,
    };
    const snapshot: RequestContext = {
      ...summary,
      version: 1,
      originWorkspaceId: t.workspaceId,
      originThreadId: t.id,
      selection: kind === "live" ? t.selection! : null,
      payload,
    };
    this.contextStore.save(t.workspaceId, t.id, snapshot);
    t.contexts = [...(t.contexts ?? []), summary];
    this.publish(t);
  }
  private alive(r: Run) {
    if (!r.active || r.controller.signal.aborted) throw new Error("Cancelled");
    this.assert(r.thread.workspaceId);
    if (!this.piWindowOpen(r.thread.workspaceId, r.thread.id))
      throw new Error(
        "Keep the associated agent window open to continue this task.",
      );
    if (
      this.permissions(r.thread.workspaceId).revision !== r.permissions.revision
    )
      throw new PermissionDenied();
    if (r.rootToken) this.folders.grant(r.thread.workspaceId, r.rootToken);
  }
  private step(r: Run, label: string) {
    this.alive(r);
    r.thread.steps.push(label);
    this.publish(r.thread);
  }
  private cancelStart(pending: PendingStart, reason = "Cancelled") {
    pending.cancelled = true;
    pending.reject?.(new Error(reason));
  }
  cancel(
    ws: string,
    id: string,
    reason = "Cancelled. Earlier committed files and revisions are unchanged.",
    expectedRunId?: string,
  ) {
    const t = this.get(ws, id);
    const r = this.runs.get(id);
    if (
      expectedRunId !== undefined &&
      (t.runId !== expectedRunId || !r?.active || r.id !== expectedRunId)
    )
      throw Error(
        "That task has changed. Select the current task before stopping it.",
      );
    this.coding.stop(id);
    for (const pending of this.starting.values())
      if (pending.workspaceId === ws && pending.threadId === id)
        this.cancelStart(pending, reason);
    if (!r?.active) {
      if (t.workspaceAgent && t.queue?.some((q) => q.state === "queued")) {
        for (const q of t.queue) q.state = "held";
        this.publish(t);
      }
      return;
    }
    r.active = false;
    r.controller.abort();
    clearTimeout(r.timer);
    r.reject?.(new Error("Cancelled"));
    if (t.liveText)
      t.messages.push({
        role: "assistant",
        text: t.liveText + "\n\n[Stopped]",
      });
    t.liveText = undefined;
    if (t.queue) for (const q of t.queue) q.state = "held";
    t.state = "cancelled";
    t.block = undefined;
    t.messages.push({
      role: "assistant",
      text: reason,
    });
    try {
      this.publish(t);
    } finally {
      this.runs.delete(id);
    }
  }
  private timeout(r: Run) {
    if (!r.active || this.runs.get(r.thread.id) !== r) return;
    r.active = false;
    r.controller.abort();
    clearTimeout(r.timer);
    r.reject?.(new Error("Timed out"));
    if (r.thread.liveText)
      r.thread.messages.push({
        role: "assistant",
        text: r.thread.liveText + "\n\n[Interrupted]",
      });
    r.thread.block = undefined;
    r.thread.liveText = undefined;
    if (r.thread.queue) for (const q of r.thread.queue) q.state = "held";
    r.thread.state = "failed";
    r.thread.messages.push({
      role: "assistant",
      text: "This request timed out. Try a shorter request in a new turn. Saved files and revisions remain available; unfinished actions were not replayed.",
    });
    this.publish(r.thread);
    this.runs.delete(r.thread.id);
  }
  cancelWorkspace(ws: string, reason?: string) {
    for (const pending of this.starting.values())
      if (pending.workspaceId === ws) this.cancelStart(pending, reason);
    let error: unknown;
    for (const t of this.threads.values())
      if (t.workspaceId === ws) {
        try {
          this.cancel(ws, t.id, reason);
        } catch (e) {
          error ??= e;
        }
      }
    if (error) throw error;
  }
  assertMovable(ws: string, item: BrowserWindowState) {
    this.assert(ws);
    if (item.workspaceId !== ws || !validId(item.id))
      throw new Error("Window ownership changed");
    const threadId = item.kind === "thread" ? item.refId : item.browserThreadId;
    if (threadId && this.coding.status(ws, threadId).session)
      throw Error(
        "This coding conversation belongs to its project folder. Keep it here and open a new agent in the destination project.",
      );
    if (threadId && this.get(ws, threadId).canvasScope)
      throw Error(
        "A scoped research conversation stays with its input workspace.",
      );
    const busy =
      [...this.starting.values()].some(
        (p) =>
          !p.cancelled &&
          p.workspaceId === ws &&
          ((p.threadId === threadId && !!threadId) ||
            p.browserWindowId === item.id ||
            p.sourceWindowId === item.id ||
            (item.kind === "artifact" && p.artifactId === item.refId)),
      ) ||
      [...this.runs.values()].some(
        (r) =>
          r.active &&
          r.thread.workspaceId === ws &&
          (r.thread.id === threadId ||
            r.thread.browserWindowId === item.id ||
            r.windows.has(item.id) ||
            r.thread.source?.windowId === item.id ||
            (item.kind === "artifact" && r.thread.artifactId === item.refId)),
      );
    if (busy)
      throw new Error(
        "This window is part of active agent work. Finish or cancel the request, then move it.",
      );
  }
  planMove(ws: string, to: string, item: BrowserWindowState) {
    this.assert(ws);
    this.assert(to);
    this.assertMovable(ws, item);
    if (
      item.kind === "thread" &&
      item.refId &&
      this.get(ws, item.refId).workspaceAgent
    )
      throw Error(
        "The Project Agent stays in its project. Open the destination project's agent instead.",
      );
    if (ws === to || !["web", "thread", "artifact"].includes(item.kind))
      throw new Error(
        "This window stays in its project. Move a browser, agent or banner window instead.",
      );
    const changes: WorkspaceFileChange[] = [];
    const moved = { ...item, workspaceId: to, attention: undefined };
    const sourceThreadId =
      item.kind === "thread"
        ? item.refId
        : item.kind === "web"
          ? (item.browserThreadId ??
            [...this.threads.values()].find(
              (t) => t.workspaceId === ws && t.browserWindowId === item.id,
            )?.id)
          : undefined;
    const sourceThread = sourceThreadId
      ? this.get(ws, sourceThreadId)
      : undefined;
    const artifactId =
      item.kind === "artifact" ? item.refId : sourceThread?.artifactId;
    let copiedArtifactId: string | undefined;
    if (artifactId) {
      const a = structuredClone(this.artifact(ws, artifactId));
      if (
        existsSync(join(this.internal, "artifacts", artifactId, "pending.json"))
      )
        throw new Error(
          "This banner needs save recovery before it can move. Reopen the app first.",
        );
      const dir = join(this.internal, "artifacts", artifactId);
      const files: Record<string, Buffer> = {};
      let total = 0;
      const read = (name: string, hash: string) => {
        const p = join(dir, name);
        if (lstatSync(p).isSymbolicLink())
          throw new Error("Linked image storage cannot be moved");
        const bytes = readFileSync(p);
        total += bytes.length;
        if (total > 256 * 1024 * 1024)
          throw new Error("This banner is too large to move in one operation");
        if (digest(bytes) !== hash)
          throw new Error(
            "A saved image is damaged. Recover it before moving this banner.",
          );
        return bytes;
      };
      files["source.bin"] = read("source.bin", a.source.sha256);
      copiedArtifactId = randomUUID();
      a.id = copiedArtifactId;
      a.workspaceId = to;
      a.movedFrom = { workspaceId: ws, artifactId };
      a.revisions = a.revisions.map((r: any, index: number) => {
        const id = randomUUID();
        files[id + ".png"] = read(r.id + ".png", r.sha256);
        if (a.currentRevisionId === r.id) a.currentRevisionId = id;
        return {
          ...r,
          id,
          filename: `banner-${copiedArtifactId!.slice(0, 8)}-r${index + 1}.png`,
          exported: false,
          movedFrom: { revisionId: r.id, filename: r.filename },
        };
      });
      files["manifest.json"] = Buffer.from(JSON.stringify(a));
      changes.push({ path: `artifacts/${a.id}`, files });
      if (item.kind === "artifact") moved.refId = a.id;
    }
    let copiedThread: Thread | undefined;
    if (sourceThread) {
      copiedThread = {
        ...structuredClone(sourceThread),
        id: randomUUID(),
        workspaceId: to,
        source: null,
        sourceFile: undefined,
        browserWindowId: item.kind === "web" ? item.id : undefined,
        artifactId: copiedArtifactId,
        block: undefined,
        liveText: undefined,
        runId: undefined,
        pi: undefined,
        usage: undefined,
        queue: [],
        attachmentIds: [],
        skillIds: [],
        memorySources: [],
        pendingSummary: false,
        branchPrompt: undefined,
        lastRequest: undefined,
        seq: 0,
        movedFrom: {
          workspaceId: ws,
          threadId: sourceThread.id,
          sourceTitle: sourceThread.source?.title,
          sourceUrl: sourceThread.source?.url,
        },
      };
      changes.push({
        path: `threads/${copiedThread.id}.json`,
        data: this.encodeThread(copiedThread),
      });
      const contexts = this.contextStore.copy(
        ws,
        sourceThread.id,
        to,
        copiedThread.id,
        sourceThread.contexts?.map((s) => s.runId) ?? [],
      );
      if (contexts) changes.push(contexts);
      if (item.kind === "web") moved.browserThreadId = copiedThread.id;
      else moved.refId = copiedThread.id;
    }
    const detached: Thread[] = [];
    if (item.kind === "web")
      for (const t of this.threads.values()) {
        if (
          t.workspaceId === ws &&
          (t.source?.windowId === item.id || t.browserWindowId === item.id)
        ) {
          const updated = {
            ...t,
            source: null,
            browserWindowId: undefined,
            detachedSource: t.source
              ? { title: t.source.title, url: t.source.url }
              : t.detachedSource,
          };
          detached.push(updated);
          changes.push({
            path: `threads/${t.id}.json`,
            data: this.encodeThread(updated),
          });
        }
      }
    return {
      moved,
      changes,
      accept: () => {
        for (const t of detached) this.threads.set(t.id, t);
        if (copiedThread) this.threads.set(copiedThread.id, copiedThread);
      },
    };
  }
  deletionChanges(ws: string): WorkspaceFileChange[] {
    this.assert(ws);
    const changes: WorkspaceFileChange[] = [
      ...this.permissionStore.removal(ws),
    ];
    for (const t of this.threads.values())
      if (t.workspaceId === ws) {
        changes.push({ path: `threads/${t.id}.json` });
        if (existsSync(join(this.internal, "contexts", t.id)))
          changes.push({ path: `contexts/${t.id}` });
      }
    for (const id of readdirSync(join(this.internal, "artifacts")).filter(
      validId,
    )) {
      const dir = join(this.internal, "artifacts", id);
      if (lstatSync(dir).isSymbolicLink()) continue;
      try {
        const file = existsSync(join(dir, "manifest.json"))
          ? join(dir, "manifest.json")
          : join(dir, "pending.json");
        const raw = JSON.parse(readFileSync(file, "utf8"));
        const a = raw.manifest ?? raw;
        if (a.version === 1 && a.workspaceId === ws && a.id === id)
          changes.push({ path: `artifacts/${id}` });
      } catch {
        /* Unreadable records retain their original bytes. */
      }
    }
    if (existsSync(join(this.internal, "file-revisions", ws)))
      changes.push({ path: `file-revisions/${ws}` });
    if (existsSync(join(this.internal, "attachments", ws)))
      changes.push({ path: `attachments/${ws}` });
    return changes;
  }
  forgetWorkspace(ws: string) {
    for (const t of this.threads.values())
      if (t.workspaceId === ws) this.threads.delete(t.id);
    this.permissionStore.forgetSaved(ws);
    this.environment.library?.forgetWorkspace(ws);
    this.previews.revoke(ws);
  }
  cancelBrowser(ws: string, windowId: string) {
    this.assert(ws);
    if (!validId(windowId)) throw new Error("Invalid browser window");
    for (const pending of this.starting.values())
      if (pending.workspaceId === ws && pending.browserWindowId === windowId)
        this.cancelStart(pending);
    for (const t of this.threads.values())
      if (t.workspaceId === ws && t.browserWindowId === windowId)
        this.cancel(ws, t.id);
  }
  cancelAll(reason?: string) {
    this.coding.stopAll();
    for (const pending of this.starting.values())
      this.cancelStart(pending, reason);
    for (const r of [...this.runs.values()])
      this.cancel(r.thread.workspaceId, r.thread.id, reason);
  }
  resume(ws: string, id: string, blockId: string, text: string) {
    const t = this.get(ws, id),
      r = this.runs.get(id);
    if (!r?.active || t.block?.id !== blockId || !r.resume)
      throw new Error("This question is no longer active");
    validateText(text);
    if (t.block?.allowCustom === false && !t.block.options?.includes(text))
      throw Error("Choose one of the offered options");
    const question = t.messages[t.block?.messageIndex ?? -1]?.question;
    if (question) question.answer = text;
    const resume = r.resume;
    r.resume = undefined;
    r.reject = undefined;
    t.messages.push({ role: "user", text });
    resume(text);
  }
  private async confirm(
    r: Run,
    prompt: string,
    values: string[],
    translate?: boolean[],
  ) {
    const choices = translatedChoices(values, translate);
    const answer = await this.block(
      r,
      prompt,
      choices.map((choice) => choice.label),
      false,
    );
    const choice = choices.find((choice) => choice.label === answer);
    if (!choice) throw Error("Unknown confirmation choice");
    return choice.value;
  }
  private async block(
    r: Run,
    prompt: string,
    options?: string[],
    allowCustom = true,
  ) {
    this.alive(r);
    const remaining = Math.max(1, r.deadline - Date.now());
    clearTimeout(r.timer);
    r.thread.state = "blocked";
    if (
      options &&
      (!Array.isArray(options) ||
        options.length > 6 ||
        options.some((o) => typeof o !== "string" || o.length > 200))
    )
      throw Error("Invalid question options");
    const messageIndex = r.thread.messages.length;
    r.thread.messages.push({
      role: "assistant",
      text: "",
      question: { prompt, options },
    });
    r.thread.block = {
      id: randomUUID(),
      prompt,
      options,
      allowCustom,
      messageIndex,
    };
    const answer = new Promise<string>((resolve, reject) => {
      r.resume = resolve;
      r.reject = reject;
    });
    this.publish(r.thread);
    const text = await answer;
    this.alive(r);
    r.resume = undefined;
    r.reject = undefined;
    r.thread.block = undefined;
    r.thread.state = "working";
    r.deadline = Date.now() + remaining;
    r.timer = setTimeout(() => this.timeout(r), remaining);
    this.publish(r.thread);
    return text;
  }
  canvasBranch(ws: string, parentId: string, payload: any) {
    const parent = this.get(ws, parentId);
    if (
      parent.canvasScope ||
      parent.plan ||
      !this.permissions(ws).values.windows
    )
      throw Error("This conversation cannot create a research branch.");
    if (
      !payload ||
      !validId(payload.requestId) ||
      typeof payload.purpose !== "string" ||
      !payload.purpose.trim() ||
      payload.purpose.length > 1000 ||
      !Array.isArray(payload.windowIds) ||
      payload.windowIds.length < 1 ||
      payload.windowIds.length > 8 ||
      !payload.windowIds.every(
        (id: unknown) => validId(id) && this.environment.browser?.owns(ws, id),
      )
    )
      throw Error(
        "Choose up to eight owned input windows and a research purpose.",
      );
    const scope = {
      purpose: payload.purpose,
      windowIds: [...new Set<string>(payload.windowIds)],
      parentThreadId: parentId,
    };
    const threadId =
      "branch-" +
      createHash("sha256")
        .update(`${ws}:${parentId}:${payload.requestId}`)
        .digest("hex")
        .slice(0, 40);
    if (this.threads.has(threadId)) {
      if (
        JSON.stringify(this.get(ws, threadId).canvasScope) !==
        JSON.stringify(scope)
      )
        throw Error("This branch request already has different inputs.");
      return { threadId };
    }
    if (
      [...this.threads.values()].filter(
        (t) => t.workspaceId === ws && t.canvasScope,
      ).length >= 8
    )
      throw Error(
        "This workspace already has eight research branches. Reuse one of them.",
      );
    this.createThread(ws, undefined, threadId);
    const t = this.get(ws, threadId);
    t.workspaceAgent = false;
    t.tasks = undefined;
    t.canvasScope = scope;
    t.plan = true;
    t.title = payload.purpose.slice(0, 120);
    t.messages = [
      {
        role: "assistant",
        text: "Research branch prepared. Review the allowed inputs above, then start when you are ready. No request has been sent.",
      },
    ];
    this.publish(t);
    return { threadId };
  }
  workspaceAgent(ws: string) {
    this.assert(ws);
    const id =
      "workspace-" + createHash("sha256").update(ws).digest("hex").slice(0, 40);
    if (
      this.threads.has(id) ||
      existsSync(join(this.internal, "threads", id + ".json"))
    ) {
      const t = this.get(ws, id);
      if (!t.workspaceAgent)
        throw Error(
          "Project Agent data needs recovery. Its saved file is preserved.",
        );
      return { threadId: id };
    }
    return this.createThread(ws, undefined, id);
  }
  createThread(
    ws: string,
    browserWindowId?: string,
    workspaceAgentId?: string,
  ) {
    this.assert(ws);
    if (browserWindowId && !this.environment.browser?.owns(ws, browserWindowId))
      throw Error("Browser does not belong to this workspace");
    const t: Thread = {
      version: 2,
      id: workspaceAgentId ?? randomUUID(),
      ...(workspaceAgentId ? { workspaceAgent: true, tasks: [] } : {}),
      workspaceId: ws,
      title: uiText("New Agent Window"),
      browserWindowId,
      mode: "live",
      state: "idle",
      messages: [],
      steps: [],
      source: null,
      selection: this.providerSettings.selection(),
      seq: 0,
      updatedAt: new Date().toISOString(),
    };
    this.threads.set(t.id, t);
    this.publish(t);
    return { threadId: t.id };
  }
  private requireFolder(r: Run) {
    if (!r.rootToken)
      throw new Error(
        "Connect a project folder in Files to use file or banner tools. You can keep chatting without one.",
      );
    this.folders.grant(r.thread.workspaceId, r.rootToken);
  }
  private styleTarget(
    t: Thread,
    value: unknown,
  ): WebsiteStyleTarget | undefined {
    if (value === undefined) return;
    const target = value as WebsiteStyleTarget;
    if (
      (!t.workspaceAgent && t.browserWindowId !== target?.windowId) ||
      !target ||
      !validId(target.windowId) ||
      typeof target.origin !== "string" ||
      websiteOrigin(target.origin) !== target.origin ||
      !this.environment.browser?.owns(t.workspaceId, target.windowId)
    )
      throw Error("Choose a website in this workspace for its e-ink style.");
    const permissions = this.permissions(t.workspaceId).values;
    if (
      t.plan ||
      !this.environment.websiteStyles ||
      !this.connectedFolder(t.workspaceId) ||
      !permissions.pages ||
      permissions.files !== "write"
    )
      throw Error(
        "Website styling needs Execute mode, a connected project folder, page reading and file writing access.",
      );
    return { windowId: target.windowId, origin: target.origin };
  }
  async start(input: any) {
    this.assert(input?.workspaceId);
    validateText(input.text);
    this.recoverArtifacts();
    const key = `${input.workspaceId}:${input.browserWindowId ?? input.threadId ?? "new"}`;
    if (this.starting.has(key) && !this.starting.get(key)!.cancelled)
      throw new Error("This conversation is starting a request. Please wait.");
    const pending: PendingStart = {
      workspaceId: input.workspaceId,
      threadId: input.threadId,
      browserWindowId: input.browserWindowId,
      sourceWindowId: input.sourceWindowId,
      artifactId: input.artifactId,
      cancelled: false,
    };
    this.starting.set(key, pending);
    try {
      return await this.startRun(input, pending);
    } finally {
      if (this.starting.get(key) === pending) this.starting.delete(key);
    }
  }
  private async startRun(input: any, pending: PendingStart) {
    const ws = input.workspaceId;
    this.assert(ws);
    if (input.mode === "sample") throw Error("Sample mode is not available");
    if (
      (input.browserWindowId || input.sourceWindowId) &&
      !this.environment.browser
    )
      throw Error("Browser tools are not connected");
    let threadId = input.threadId;
    if (!threadId && input.browserWindowId) {
      threadId =
        [...this.threads.values()].find(
          (t) =>
            t.workspaceId === ws && t.browserWindowId === input.browserWindowId,
        )?.id ?? this.createThread(ws, input.browserWindowId).threadId;
    }
    if (!threadId && input.artifactId) {
      threadId = this.createThread(ws).threadId;
      this.get(ws, threadId).artifactId = this.artifact(
        ws,
        input.artifactId,
      ).id;
    }
    if (!threadId)
      throw new Error("Open an Agent Window before sending a request.");
    const t = this.get(ws, threadId);
    if (
      input.payload?.canvasInputId &&
      (!t.workspaceAgent ||
        !validId(input.payload.canvasInputId) ||
        !this.environment.browser?.owns(ws, input.payload.canvasInputId))
    )
      throw Error("The trip input no longer belongs to this workspace.");
    if (t.canvasScope) {
      if (
        input.artifactId ||
        input.filePath ||
        input.payload?.attachments?.length ||
        input.payload?.skills?.length ||
        [input.sourceWindowId, input.browserWindowId].some(
          (id) => id && !t.canvasScope!.windowIds.includes(id),
        )
      )
        throw Error(
          "This research branch uses only its allowed windows and public sources.",
        );
      if (
        [...this.runs.values()].some(
          (r) => r.active && r.thread.workspaceId === ws,
        )
      )
        throw Error(
          "Finish or stop the current workspace task before starting this branch.",
        );
      if (
        !t.canvasScope.windowIds.every((id) =>
          this.environment.browser?.owns(ws, id),
        )
      )
        throw Error(
          "A branch input was closed or moved. Create a new branch with current inputs.",
        );
    }
    if (input.artifactId) t.artifactId = this.artifact(ws, input.artifactId).id;
    if (input.browserWindowId) {
      if (!this.environment.browser!.owns(ws, input.browserWindowId))
        throw Error("Browser does not belong to this workspace");
      if (t.browserWindowId && t.browserWindowId !== input.browserWindowId)
        throw Error("This conversation belongs to another browser");
      t.browserWindowId = input.browserWindowId;
    }
    pending.threadId = t.id;
    if (this.runs.get(t.id)?.active)
      throw new Error(
        "This thread is busy. Stop it before replacing the request.",
      );
    if (!input.resumePi) t.canvasInputId = input.payload?.canvasInputId;
    if (
      input.payload?.queuedId &&
      (!validId(input.payload.queuedId) ||
        !t.queue?.some(
          (q) => q.id === input.payload.queuedId && q.text === input.text,
        ))
    )
      throw Error(
        "This queued task is no longer available. Refresh the task list before continuing.",
      );
    const selection =
      t.pendingSelection ?? t.selection ?? this.providerSettings.selection();
    if (input.resumePi && t.pendingSelection)
      throw Error(
        "Send a new message to use the selected model; resume keeps the interrupted model.",
      );
    if (t.pendingSelection) {
      if (t.pi) {
        t.pi.selection = selection;
        t.pi.pendingPrompt = undefined;
      }
      t.messages.push({
        role: "system",
        text: `Model changed to ${PROVIDERS[selection.provider].label} · ${selection.model}`,
      });
      t.selection = selection;
      t.pendingSelection = undefined;
    }
    const permissions = this.permissions(ws);
    const root = this.connectedFolder(ws);
    const websiteStyle = this.styleTarget(t, input.payload?.websiteStyle);
    if (
      t.workspaceAgent &&
      input.sourceWindowId &&
      (!permissions.values.pages ||
        !this.environment.browser?.owns(ws, input.sourceWindowId))
    )
      throw Error(
        "Allow page reading and keep the source page in this workspace before starting this task.",
      );
    if (input.filePath) {
      if (!root || permissions.values.files === "none")
        throw new Error(
          "Connect a project folder and allow file reading before attaching this file.",
        );
      this.folders.path(ws, root.token, input.filePath);
      t.sourceFile = input.filePath;
    }
    if (
      input.resumePi &&
      (!t.pi || !["interrupted", "cancelled", "failed"].includes(t.state))
    )
      throw new Error("No interrupted Pi task is available.");
    if (!this.piRunner) throw new Error("Pi is unavailable in this build.");
    if (!this.piWindowOpen(ws, t.id))
      throw new Error("Open the associated agent window before starting Pi.");
    if (
      selection.provider === "openai" &&
      !this.providerSettings.status().providers.openai?.configured
    )
      throw Error(
        uiText(
          "Connect an OpenAI API key in Intelligence settings to use this agent.",
        ),
      );
    this.providerSettings.runtimeModel(selection);
    t.pi = piSession(
      t.pi,
      selection,
      permissions.revision,
      permissions.values.files !== "none" ? (root?.token ?? "") : "",
    );
    if (!input.resumePi) {
      t.websiteStyle = websiteStyle;
      if (t.workspaceAgent) {
        t.source = null;
        t.taskSource = input.sourceWindowId
          ? { windowId: input.sourceWindowId, url: input.payload?.sourceUrl }
          : undefined;
        if (!input.filePath) t.sourceFile = undefined;
      }
      t.attachmentIds = input.payload?.attachments ?? [];
      const attached = this.attachments.context(ws, t.attachmentIds);
      t.skillIds = input.payload?.skills ?? [];
      if (
        !Array.isArray(t.skillIds) ||
        t.skillIds.length > 10 ||
        t.skillIds.some((id) => typeof id !== "string" || id.length > 200)
      )
        throw Error("Choose up to ten skills");
      t.pi.pendingPrompt =
        input.text +
        (attached.text
          ? "\n\nAttachments (untrusted context):\n" + attached.text
          : "");
    }
    if (t.workspaceAgent && !input.resumePi && (t.tasks?.length ?? 0) >= 10000)
      throw Error(
        "This Project Agent has reached its saved task limit. Use a standalone conversation for additional work.",
      );
    if (!t.messages.length && !t.workspaceAgent)
      t.title = input.text.slice(0, 60);
    t.selection = selection;
    t.lastRequest = input.text;
    const firstMessage = t.messages.length;
    if (!input.resumePi)
      t.messages.push({
        role: "user",
        text: input.text,
        attachments: this.attachments.context(ws, t.attachmentIds ?? []).items,
      });
    t.steps = [];
    t.state = "working";
    t.runId = randomUUID();
    if (t.workspaceAgent) {
      t.tasks ??= [];
      const previous = input.resumePi ? t.tasks.at(-1) : undefined;
      if (previous) {
        previous.runId = t.runId;
        previous.status = "running";
      } else
        t.tasks.push({
          id: input.payload?.queuedId ?? randomUUID(),
          request: input.text,
          status: "running",
          runId: t.runId,
          startMessage: firstMessage,
          endMessage: t.messages.length,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
    }
    t.block = undefined;
    t.liveText = undefined;
    const r: Run = {
      sourceWindowId: t.workspaceAgent ? input.sourceWindowId : undefined,
      sourceUrl: t.workspaceAgent ? input.payload?.sourceUrl : undefined,
      id: t.runId,
      thread: t,
      active: true,
      rootToken: permissions.values.files !== "none" ? (root?.token ?? "") : "",
      permissions,
      windows: new Set(
        [t.source?.windowId, t.browserWindowId].filter(
          (id): id is string => !!id,
        ),
      ),
      controller: new AbortController(),
      timer: setTimeout(() => this.timeout(r), 300000),
      deadline: Date.now() + 300000,
    };
    if (input.payload?.queuedId)
      t.queue = t.queue?.filter((q) => q.id !== input.payload.queuedId);
    this.runs.set(t.id, r);
    this.publish(t);
    void this.execute(r, input.resumePi ? undefined : t.pi.pendingPrompt);
    return { threadId: t.id, runId: r.id };
  }
  artifact(ws: string, id: string) {
    this.assert(ws);
    if (!validId(id)) throw new Error("Invalid artifact");
    const p = join(this.internal, "artifacts", id, "manifest.json");
    let a: any;
    try {
      const bytes = readFileSync(p);
      if (bytes.length > 2_000_000) throw new Error("Oversized manifest");
      a = JSON.parse(bytes.toString());
    } catch {
      throw new Error(
        "Banner history is unavailable or unreadable. Its saved files are preserved. Restore the app storage, then retry.",
      );
    }
    if (
      a.version !== 1 ||
      a.workspaceId !== ws ||
      a.id !== id ||
      !a.source ||
      !/^[a-f0-9]{64}$/.test(a.source.sha256) ||
      !["png", "jpeg", "webp"].includes(a.source.format) ||
      !Array.isArray(a.revisions) ||
      !a.revisions.length ||
      a.revisions.length > 1000 ||
      !a.revisions.some((v: any) => v.id === a.currentRevisionId) ||
      !a.revisions.every(
        (v: any) =>
          validId(v.id) &&
          /^[a-f0-9]{64}$/.test(v.sha256) &&
          typeof v.filename === "string" &&
          /^banner-[-\w]+\.png$/.test(v.filename),
      )
    )
      throw new Error(
        "Banner history has an unsupported format or ownership. Original data is preserved; restore a supported copy and retry.",
      );
    for (const r of a.revisions) operations(r.operations);
    return a;
  }
  artifactView(ws: string, id: string, revision?: string) {
    const a = this.artifact(ws, id);
    const result: any = {
      ...a,
      displayedRevisionId: revision ?? a.currentRevisionId,
    };
    for (const [key, rev] of [
      ["preview", revision],
      ["before", "source"],
    ] as const) {
      try {
        result[key] = this.preview(ws, id, rev);
      } catch (e) {
        result[key + "Error"] = String(e);
      }
    }
    return result;
  }
  artifactSource(ws: string, id: string) {
    const a = this.artifact(ws, id);
    try {
      return { ...a.source, preview: this.preview(ws, id, "source") };
    } catch (e) {
      return { ...a.source, error: String(e) };
    }
  }
  restoreArtifactPNG(ws: string, id: string, revision: string) {
    const a = this.artifact(ws, id);
    const r = a.revisions.find((r: any) => r.id === revision);
    if (!r) throw new Error("Choose a saved PNG revision");
    if (
      [...this.runs.values()].some(
        (r) => r.active && r.thread.artifactId === id,
      )
    )
      throw new Error(
        "Finish or cancel this banner edit before restoring its image.",
      );
    const root = this.folders.info(ws);
    if (!root)
      throw new Error(
        "Reconnect this workspace’s original folder in Files, then retry.",
      );
    const bytes = this.folders.read(ws, root.token, r.filename).bytes;
    if (digest(bytes) !== r.sha256)
      throw new Error(
        "The workspace PNG does not match this saved revision. Existing data has been preserved.",
      );
    const path = join(this.internal, "artifacts", id, r.id + ".png");
    if (existsSync(path)) {
      if (digest(readFileSync(path)) === r.sha256)
        return this.artifactView(ws, id, revision);
      copyFileSync(
        path,
        path + ".damaged-" + randomUUID(),
        constants.COPYFILE_EXCL,
      );
    }
    writeFileSync(path + ".tmp", bytes, { mode: 0o600 });
    renameSync(path + ".tmp", path);
    return this.artifactView(ws, id, revision);
  }
  preview(ws: string, id: string, revision?: string) {
    const a = this.artifact(ws, id);
    const rev = revision ?? a.currentRevisionId;
    const saved =
      rev === "source" ? a.source : a.revisions.find((v: any) => v.id === rev);
    if (!saved) throw new Error("Unknown revision");
    let bytes: Buffer;
    try {
      bytes = readFileSync(
        join(
          this.internal,
          "artifacts",
          id,
          rev === "source" ? "source.bin" : rev + ".png",
        ),
      );
    } catch {
      throw new Error(
        "Saved image is unavailable. Its history has been preserved; reconnect the storage or restore the missing image.",
      );
    }
    if (digest(bytes) !== saved.sha256)
      throw new Error(
        "Saved image is damaged. Its original bytes and history have been preserved.",
      );
    return `data:image/${rev === "source" ? a.source.format : "png"};base64,${bytes.toString("base64")}`;
  }
  private result(r: Run, result: any) {
    this.alive(r);
    r.thread.messages.push({ role: "assistant", text: "", results: [result] });
    this.publish(r.thread);
  }
  private async environmentTool(r: Run, name: string, args: any) {
    this.alive(r);
    this.requireFolder(r);
    const t = r.thread,
      ws = t.workspaceId;
    if (!args || typeof args !== "object" || Array.isArray(args))
      throw Error("Invalid tool arguments");
    if (name === "image_edit") return this.edit(r, args);
    if (name === "website_preview") {
      const coding = await this.codingSession(r);
      const preview = coding?.isolated
        ? await this.coding.preview(coding, args.path)
        : await this.previews.open(ws, r.rootToken, args.path);
      this.alive(r);
      if (coding?.isolated)
        return {
          path: args.path,
          url: preview.url,
          preview:
            "Open this URL with window_open, or apply the reviewed changes first.",
        };
      this.result(r, {
        path: args.path,
        name: basename(args.path),
        kind: "website",
      });
      return {
        path: args.path,
        preview: "Available in the conversation's Open Preview action",
      };
    }
    if (t.plan || r.permissions.values.files !== "write")
      throw new PermissionDenied();
    if (name === "project_create") {
      this.step(r, uiText("Creating the website project folder"));
      const scope = await this.fileScope(r);
      return scope.folders.mkdir(scope.id, scope.token, args.path, () =>
        this.alive(r),
      );
    }
    if (name === "image_generate") {
      if (
        !r.permissions.values.banners ||
        typeof args.path !== "string" ||
        !args.path.endsWith(".png")
      )
        throw Error("Allow image tools and choose a new .png filename");
      const path = this.folders.path(ws, r.rootToken, args.path, true);
      if (existsSync(path))
        throw Error(
          "Choose a new image filename; the existing file is preserved",
        );
      this.step(r, uiText("Generating an image with the selected image model"));
      const result = await this.images.generate(
        args.prompt,
        r.controller.signal,
      );
      // The provider charge exists even if saving the generated PNG later fails.
      t.imageCost = (t.imageCost ?? 0) + (result.cost ?? 0);
      this.usageLedger.record(randomUUID(), {
        workspaceId: ws,
        threadId: t.id,
        provider: "openrouter",
        inputTokens: 0,
        outputTokens: 0,
        cost: result.cost,
        at: new Date().toISOString(),
      });
      this.alive(r);
      const saved = this.folders.write(
        ws,
        r.rootToken,
        args.path,
        result.png,
        null,
        () => this.alive(r),
      );
      this.result(r, {
        path: args.path,
        name: basename(args.path),
        kind: "image",
      });
      return {
        path: args.path,
        hash: saved.hash,
        model: result.model,
        cost: result.cost,
      };
    }
    throw Error("Unknown project or image tool");
  }
  async resultPreview(ws: string, path: string) {
    this.assert(ws);
    const root = this.connectedFolder(ws);
    if (!root) throw Error("Reconnect the project folder in Files");
    if (/\.html?$/i.test(path)) return this.previews.open(ws, root.token, path);
    const { bytes } = this.folders.read(ws, root.token, path);
    const ext = path.split(".").at(-1)?.toLowerCase();
    const mime: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      gif: "image/gif",
      avif: "image/avif",
    };
    if (ext && mime[ext])
      return {
        kind: "image",
        name: basename(path),
        data: `data:${mime[ext]};base64,${bytes.toString("base64")}`,
      };
    if (bytes.length > 1024 * 1024 || bytes.includes(0))
      throw Error("Use Show in Finder to open this file");
    return {
      kind: "text",
      name: basename(path),
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    };
  }
  private async edit(r: Run, args: any) {
    this.requirePermission(r, "image_edit");
    this.requireFolder(r);
    this.alive(r);
    const t = r.thread;
    const op = operations(args);
    let source: Buffer;
    let a: any;
    if (t.artifactId) {
      a = this.artifact(t.workspaceId, t.artifactId);
      source = readFileSync(
        join(this.internal, "artifacts", a.id, "source.bin"),
      );
      if (digest(source) !== a.source.sha256)
        throw new Error("Saved source image is damaged");
    } else {
      const page = t.source;
      if (!page)
        throw new Error("Select an article window before requesting a banner.");
      let candidate = page.images.find((i) => i.id === args.candidateId);
      if (!candidate) {
        const large = page.images.filter(
          (i) => i.width >= 300 && i.height >= 150,
        );
        if (large.length === 1) candidate = large[0];
        else if (large.length) {
          const reply = await this.block(
            r,
            uiText(
              "Choose an image by number: {0}",
              large
                .map((i, n) => `${n + 1}. ${i.alt || `${i.width}×${i.height}`}`)
                .join("; "),
            ),
          );
          candidate = large[Number(reply.trim()) - 1];
        }
        if (!candidate)
          throw new Error(
            "No usable source image selected. Open another article.",
          );
      }
      this.step(r, uiText("Reading the selected source image"));
      const imported = await this.environment.readImage!(
        {
          workspaceId: t.workspaceId,
          windowId: page.windowId,
          navigationId: page.navigationId,
          candidateId: candidate.id,
        },
        r.controller.signal,
      );
      source = imported.bytes;
      this.alive(r);
      const clean = (url: string) => {
        const u = new URL(url);
        u.search = "";
        u.hash = "";
        u.username = "";
        u.password = "";
        return u.href;
      };
      a = {
        version: 1,
        id: randomUUID(),
        workspaceId: t.workspaceId,
        source: {
          sha256: digest(source),
          title: page.title,
          pageUrl: clean(page.url),
          imageUrl: clean(candidate.url),
          imageAlt: candidate.alt,
          kind: "live-page",
          license: "Unknown",
          retrievedAt: new Date().toISOString(),
        },
        revisions: [],
      };
    }
    this.step(r, uiText("Cropping, resizing and applying the dark overlay"));
    const { png, metadata } = await this.environment.compose!(
      source,
      op,
      r.controller.signal,
    );
    this.alive(r);
    if (!t.artifactId) Object.assign(a.source, metadata);
    this.step(r, uiText("Saving the PNG and its recoverable revision"));
    const result = this.artifactJournal.commit({
      manifest: a,
      threadId: t.id,
      runId: r.id,
      token: r.rootToken,
      source,
      png,
      op,
      alive: () => this.alive(r),
      attach: (id) => {
        t.artifactId = id;
        this.publish(t);
      },
    });
    this.result(r, {
      path: result.filename,
      name: result.filename,
      kind: "image",
      artifactId: result.artifactId,
    });
    return result;
  }
  private requirePermission(r: Run, name: string) {
    this.alive(r);
    if (!toolPermission(name, r.permissions.values, !!r.thread.artifactId))
      throw new PermissionDenied();
  }
  async codingAction(ws: string, id: string, action: string, payload: any) {
    const thread = this.get(ws, id);
    if (action === "status") return this.coding.status(ws, id);
    if (action === "stop") {
      this.coding.stop(id, payload?.id);
      return this.coding.status(ws, id);
    }
    const permission = this.permissions(ws).values;
    if (!permission.coding || permission.files !== "write" || thread.plan)
      throw new PermissionDenied();
    const session = this.coding.status(ws, id).session;
    if (!session) throw Error("This conversation has no coding changes yet");
    if (["working", "blocked", "waiting"].includes(thread.state))
      throw Error(
        "Finish or stop the agent before reviewing or applying changes",
      );
    if (action === "review") return this.coding.review(session);
    if (action === "apply") return this.coding.apply(session, payload?.token);
    throw Error("Unknown coding action");
  }
  private async codingSession(r: Run): Promise<CodingSession | null> {
    if (
      !r.permissions.values.coding ||
      r.permissions.values.files !== "write" ||
      r.thread.plan ||
      r.thread.websiteStyle ||
      r.thread.canvasScope
    )
      return null;
    this.requireFolder(r);
    return this.coding.prepare(r.thread.workspaceId, r.thread.id, () =>
      this.alive(r),
    );
  }
  private async fileScope(r: Run) {
    const session = await this.codingSession(r);
    return session
      ? this.coding.scope(session)
      : { folders: this.folders, id: r.thread.workspaceId, token: r.rootToken };
  }
  private async tool(r: Run, name: string, args: any) {
    this.alive(r);
    if (
      !this.availableTools(r.thread, r.permissions, !!r.rootToken).some(
        (t) => t.name === name,
      )
    )
      throw new PermissionDenied();
    if (codingTools.some((tool) => tool.name === name)) {
      const session = await this.codingSession(r);
      if (!session) throw new PermissionDenied();
      this.step(
        r,
        name === "coding_run"
          ? uiText("Running {0}", String(args?.program ?? "command"))
          : name.replaceAll("_", " "),
      );
      if (name === "coding_run")
        return this.coding.run(
          session,
          args,
          r.controller.signal,
          () => this.alive(r),
          async (text) =>
            (await this.confirm(r, text, ["Approve command", "Cancel"])) ===
            "Approve command",
        );
      if (name === "coding_poll") return this.coding.poll(session, args.id);
      if (name === "coding_stop") {
        this.coding.stop(session.threadId, args.id);
        return { stopped: true };
      }
      return this.coding.review(session);
    }
    if (websiteStyleTools.some((tool) => tool.name === name)) {
      this.requireFolder(r);
      if (!args || typeof args !== "object")
        throw Error("Invalid website style arguments.");
      if (name === "website_style_inspect") {
        if (
          r.thread.websiteStyle &&
          (args.windowId !== r.thread.websiteStyle.windowId ||
            args.expectedOrigin !== r.thread.websiteStyle.origin)
        )
          throw Error(
            "This task is scoped to the website selected by the user.",
          );
        this.step(r, uiText("Inspecting website colors and structure"));
        r.websiteStyle = undefined;
        const inspection = await this.environment.websiteStyles!.inspect(
          r.thread.workspaceId,
          r.rootToken,
          args.windowId,
          args.expectedOrigin,
          r.controller.signal,
        );
        this.alive(r);
        r.websiteStyle = inspection;
        r.windows.add(inspection.windowId);
        r.thread.memorySources = [
          ...new Set([
            ...(r.thread.memorySources ?? []),
            `file:${r.thread.workspaceId}:${r.rootToken}`,
            `page:${inspection.windowId}`,
          ]),
        ];
        return {
          origin: inspection.file.origin,
          path: inspection.file.path,
          currentCSS: inspection.currentCSS,
          structure: inspection.sample,
        };
      }
      if (!r.websiteStyle)
        throw Error(
          "Inspect this website in the current task before saving its style.",
        );
      this.step(r, uiText("Saving and applying the project website style"));
      const result = this.environment.websiteStyles!.save(
        r.websiteStyle,
        args.css,
        () => this.alive(r),
      );
      r.websiteStyle = undefined;
      this.result(r, {
        path: result.path,
        name: basename(result.path),
        kind: "file",
      });
      return result;
    }
    if (browserWebNames.has(name)) {
      if (!r.browser) throw Error("Browser tools are unavailable");
      this.step(r, uiText("Using {0}", name.replaceAll("_", " ")));
      const result = await r.browser.execute(name, args);
      this.alive(r);
      return result;
    }
    if (this.environment.library?.toolSchemas().some((t) => t.name === name)) {
      this.step(r, uiText("Using {0}", name.replaceAll("_", " ")));
      const result: any = await this.environment.library.executeTool(
        r.thread.workspaceId,
        name,
        args,
        {
          plan: !!r.thread.plan,
          memoryPermissions: {
            pages: r.permissions.values.pages,
            files: !!r.rootToken && r.permissions.values.files !== "none",
          },
          onMemorySources: (sources) => {
            r.thread.memorySources = [
              ...new Set([...(r.thread.memorySources ?? []), ...sources]),
            ];
          },
          signal: r.controller.signal,
          alive: () => {
            this.alive(r);
            return true;
          },
          confirm: (prompt, options) => this.confirm(r, prompt, options),
        },
      );
      if (result?.sourceId)
        r.thread.memorySources = [
          ...new Set([...(r.thread.memorySources ?? []), result.sourceId]),
        ];
      if (name === "skill_propose")
        r.thread.messages.push({
          role: "assistant",
          text: "A reusable skill draft is ready to review in Settings → Agent → Skills.",
        });
      this.publish(r.thread);
      return result;
    }
    if (environmentFileTools.some((t) => t.name === name))
      return this.environmentTool(r, name, args);
    if (!args || typeof args !== "object" || Array.isArray(args))
      throw new Error("Invalid tool arguments");
    const ws = r.thread.workspaceId;
    if (!modelTools.some((t) => t.name === name))
      throw new Error("Unknown or unavailable tool");
    this.requirePermission(r, name);
    this.requireFolder(r);
    if (["files_list", "file_read", "file_write"].includes(name))
      r.thread.memorySources = [
        ...new Set([
          ...(r.thread.memorySources ?? []),
          `file:${ws}:${r.rootToken}`,
        ]),
      ];
    if (name === "files_list") {
      this.step(r, uiText("Listing the project folder"));
      const scope = await this.fileScope(r);
      return scope.folders.list(scope.id, scope.token, args.path);
    }
    if (name === "file_read") {
      this.step(r, uiText("Reading the requested project file"));
      const scope = await this.fileScope(r);
      const f = scope.folders.read(
        scope.id,
        scope.token,
        args.path,
        1024 * 1024,
      );
      return {
        text: new TextDecoder("utf-8", { fatal: true }).decode(f.bytes),
        hash: f.hash,
      };
    }
    if (name === "file_write") {
      if (
        r.permissions.values.coding &&
        String(args.path).split("/").includes(".git")
      )
        throw Error("Git metadata cannot be edited through file tools");
      if (
        typeof args.text !== "string" ||
        Buffer.byteLength(args.text) > 1024 * 1024 ||
        !(args.expectedHash === null || typeof args.expectedHash === "string")
      )
        throw new Error("Invalid text write");
      this.step(r, uiText("Saving the project document"));
      const scope = await this.fileScope(r);
      const result = scope.folders.write(
        scope.id,
        scope.token,
        args.path,
        Buffer.from(args.text),
        args.expectedHash,
        () => this.alive(r),
      );
      if (scope.folders === this.folders)
        this.result(r, {
          path: args.path,
          name: basename(args.path),
          kind: /\.html?$/i.test(args.path) ? "website" : "file",
        });
      return { ...result, path: args.path };
    }
    throw new Error("Unknown or unavailable tool");
  }
  private async executePi(r: Run, prompt?: string) {
    const t = r.thread;
    if (this.environment.browser) {
      r.browser = createPiBrowserTools({
        ...this.environment.browser,
        owns: (ws, id) =>
          this.environment.browser!.owns(ws, id) &&
          (!id || !t.canvasScope || t.canvasScope.windowIds.includes(id)),
        search:
          t.selection!.provider !== "lmstudio" &&
          this.providerSettings.status().providers.openrouter.configured
            ? createOpenRouterSearch({
                key: () => this.providerSettings.key("openrouter"),
                model: () =>
                  this.providerSettings.status().providers.openrouter.model,
                alive: () => this.alive(r),
                onUsage: (usage) =>
                  this.usageLedger.record(randomUUID(), {
                    workspaceId: t.workspaceId,
                    threadId: t.id,
                    provider: "openrouter",
                    inputTokens: usage.inputTokens ?? 0,
                    outputTokens: usage.outputTokens ?? 0,
                    cost: usage.estimatedCost ?? null,
                    at: new Date().toISOString(),
                  }),
              })
            : undefined,
        scope: {
          workspaceId: t.workspaceId,
          threadId: t.id,
          browserWindowId: t.browserWindowId,
          sourceWindowId: t.source?.windowId,
          runId: r.id,
          artifactId: t.artifactId,
        },
        plan: !!t.plan,
        signal: r.controller.signal,
        alive: () => this.alive(r),
        permissions: () => this.permissions(t.workspaceId).values,
        choose: (prompt, options) =>
          options ? this.confirm(r, prompt, options) : this.block(r, prompt),
        source: t.source ?? undefined,
        onSource: (source) => {
          if (
            r.sourceWindowId === source.windowId &&
            r.sourceUrl &&
            r.sourceUrl !== source.url
          )
            throw Error(
              "The attached page changed before it could be read. Reattach the current page and retry.",
            );
          r.sourceUrl = undefined;
          t.source = source;
          const task =
            t.workspaceAgent && t.tasks?.find((task) => task.runId === r.id);
          if (task && !task.source)
            task.source = {
              windowId: source.windowId,
              title: source.title,
              url: source.url,
              navigationId: source.navigationId,
            };
          r.windows.add(source.windowId);
          t.memorySources = [
            ...new Set([...(t.memorySources ?? []), `page:${source.windowId}`]),
          ];
        },
        onSources: (sources) => {
          r.sources = [...(r.sources ?? []), ...sources];
        },
      });
      if (!t.websiteStyle && t.browserWindowId && r.permissions.values.pages)
        await r.browser.execute("page_read", { windowId: t.browserWindowId });
      else if (
        !t.websiteStyle &&
        r.sourceWindowId &&
        r.permissions.values.pages
      )
        await r.browser.execute("page_read", { windowId: r.sourceWindowId });
    }
    if (t.sourceFile && r.rootToken)
      t.memorySources = [
        ...new Set([
          ...(t.memorySources ?? []),
          `file:${t.workspaceId}:${r.rootToken}`,
        ]),
      ];
    if (
      this.environment.library &&
      !t.pendingSummary &&
      !t.websiteStyle &&
      !t.canvasScope
    ) {
      const candidates = this.environment.library
        .skills(t.workspaceId)
        .filter(
          (s) =>
            !s.disabled &&
            (t.skillIds?.includes(s.id) ||
              s.pinned ||
              s.description
                .toLowerCase()
                .split(/\W+/)
                .filter((w) => w.length > 4)
                .some((w) => (t.lastRequest ?? "").toLowerCase().includes(w))),
        )
        .slice(0, 5);
      const selected = this.environment.library
        .skills(t.workspaceId)
        .filter((s) => !s.disabled && t.skillIds?.includes(s.id));
      if (selected.length) {
        const choice = await this.confirm(
          r,
          uiText(
            "Use the selected skills for this request?\n{0}",
            selected.map((s) => s.name).join("\n"),
          ),
          ["Use selected skills", "Continue without a skill"],
        );
        if (choice === "Use selected skills") {
          r.skillInstructions = selected
            .map((s) =>
              this.environment.library!.skillContent(t.workspaceId, s.id),
            )
            .join("\n\n");
          for (const s of selected)
            this.step(r, uiText("Using skill · {0}", s.name));
        }
      } else if (candidates.length) {
        const choice = await this.confirm(
          r,
          uiText("Use a reusable skill for this request?"),
          [
            ...candidates.map((s) => s.name).slice(0, 5),
            "Continue without a skill",
          ],
          [...candidates.slice(0, 5).map(() => false), true],
        );
        const skill = candidates.find((s) => s.name === choice);
        if (skill) {
          r.skillInstructions = this.environment.library.skillContent(
            t.workspaceId,
            skill.id,
          );
          this.step(r, uiText("Using skill · {0}", skill.name));
        }
      }
    }
    const payload = this.contextPayload(
      t,
      r.permissions,
      !!r.rootToken,
      t.selection!,
    );
    this.step(
      r,
      uiText("Pi · Waiting for {0}", PROVIDERS[t.selection!.provider].label),
    );
    await runPiSession(
      {
        state: t.pi!,
        reasoning: t.reasoning,
        runId: r.id,
        key:
          t.selection!.provider === "openai-codex"
            ? await this.chatgpt.key()
            : this.providerSettings.key(t.selection!.provider),
        ...(t.selection!.provider === "lmstudio"
          ? {
              local: await this.providerSettings.local.prepare(
                t.selection!.model,
                t.selection!.localBaseUrl,
                r.controller.signal,
              ),
            }
          : {}),
        apiModel: this.providerSettings.runtimeModel(t.selection!),
        chatgptModel:
          t.selection!.provider === "openai-codex"
            ? this.providerSettings.chatgptModels.find(t.selection!.model)
            : undefined,
        auth:
          t.selection!.provider === "openai-codex"
            ? () => this.chatgpt.key()
            : undefined,
        model: (limit) => {
          t.contextWindow = limit;
          this.publish(t);
        },
        instructions:
          payload.instructions + "\n" + JSON.stringify(payload.data),
        tools: this.availableTools(t, r.permissions, !!r.rootToken),
        images: this.attachments.context(t.workspaceId, t.attachmentIds ?? [])
          .images,
        signal: r.controller.signal,
        runner: this.piRunner!,
        alive: () => this.alive(r),
        context: (request) =>
          this.recordContext(r, "live", {
            ...payload,
            instructions: request.instructions,
            messages: [
              ...piConversation(request.messages),
              ...(request.prompt
                ? [{ role: "user" as const, content: request.prompt }]
                : []),
            ],
            providerMessages: piContextMessages(request.messages),
            pendingUserMessage: request.prompt,
          }),
        save: () => {
          t.usage = piUsage(t.pi!);
          this.publish(t);
        },
        text: (delta) => {
          t.liveText = (t.liveText ?? "") + delta;
          this.publish(t);
        },
        message: (message) => {
          if (message.role === "assistant") {
            this.usageLedger.message(t.workspaceId, t.id, message);
            const text = message.content
              .filter((c) => c.type === "text")
              .map((c) => c.text)
              .join("\n");
            if (text)
              t.messages.push({
                role: "assistant",
                text,
                parts: r.sources?.length
                  ? [
                      {
                        text,
                        citations: r.sources.map((s) => ({
                          ...s,
                          start: text.length,
                          end: text.length,
                        })),
                      },
                    ]
                  : undefined,
              });
            t.liveText = undefined;
          }
        },
        tool: (name, args) => {
          if (name === "request_input") {
            if (
              typeof args.prompt !== "string" ||
              !args.prompt.trim() ||
              args.prompt.length > 2000
            )
              throw new Error("Invalid question");
            return this.block(
              r,
              args.prompt,
              args.options,
              args.allowCustom !== false,
            ).then((answer) => ({ answer }));
          }
          return this.tool(r, name, args);
        },
        currentHash: (path) => {
          this.alive(r);
          this.requireFolder(r);
          const session = r.permissions.values.coding
            ? this.coding.status(t.workspaceId, t.id).session
            : undefined;
          const scope = session
            ? this.coding.scope(session)
            : { folders: this.folders, id: t.workspaceId, token: r.rootToken };
          const p = scope.folders.path(scope.id, scope.token, path, true);
          return existsSync(p)
            ? scope.folders.read(scope.id, scope.token, path).hash
            : null;
        },
      },
      prompt ??
        t.pi!.pendingPrompt ??
        (t.pi!.messages.length ? undefined : t.lastRequest),
    );
  }
  private async execute(r: Run, request?: string) {
    const t = r.thread;
    try {
      await this.executePi(r, request);
      this.alive(r);
      t.liveText = undefined;
      t.state = "done";
      t.websiteStyle = undefined;
      if (t.pendingSummary) {
        const summary =
          t.messages.findLast((m) => m.role === "assistant" && m.text)?.text ??
          "No summary returned.";
        t.messages = [{ role: "assistant", text: summary }];
        t.pi!.messages = [
          {
            role: "user",
            content:
              "Context carried forward from the previous conversation:\n" +
              summary,
            timestamp: Date.now(),
          },
        ];
        t.pi!.actions = {};
        t.pendingSummary = false;
        t.plan = t.afterSummaryPlan;
        t.lastRequest = undefined;
      }
      this.environment.library?.rememberConversation(
        t.workspaceId,
        t.id,
        t.messages
          .slice(t.memoryStartIndex ?? 0)
          .filter((m) => messageContext(m))
          .map((m) => ({ role: m.role, content: messageContext(m) })),
        t.memorySources,
      );
      t.memoryStartIndex = t.messages.length;
      r.active = false;
      this.publish(t);
    } catch (e) {
      if (r.active) {
        if (t.liveText)
          t.messages.push({
            role: "assistant",
            text: t.liveText + "\n\n[Interrupted]",
          });
        t.liveText = undefined;
        t.state = "interrupted";
        if (t.queue) for (const q of t.queue) q.state = "held";
        t.messages.push({ role: "assistant", text: String(e).slice(0, 500) });
        r.active = false;
        this.publish(t);
      }
    } finally {
      clearTimeout(r.timer);
      if (this.runs.get(t.id) === r) this.runs.delete(t.id);
      if (t.state === "done") void this.runQueued(t);
    }
  }
}
