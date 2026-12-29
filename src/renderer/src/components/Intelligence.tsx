import { t as uiText, locale } from "../../../shared/i18n";
import type { ReactNode } from "react";
import { WorkspaceBackdrop } from "./WorkspaceBackground";
import { CodingPanel } from "./CodingPanel";
import { ConversationMinimap } from "./ConversationMinimap";
import { reasoningLevels } from "../../../shared/reasoning";
import { AgentPrompt } from "./AgentPrompt";
import { WorkspaceTasks } from "./WorkspaceTasks";
import { openWorkspaceAgent } from "../os/workspace-agent";
import {
  promptOwner,
  requestPromptFocus,
  usePrompts,
  promptKey,
} from "../os/agent-prompts";
import { ImageSettings } from "./ImageSettings";
import { ApiModelSettings, apiChoices } from "./ApiModelSettings";
import { LocalModelSettings } from "./LocalModelSettings";
import { effectiveView } from "../../../shared/navigation";
import { Icon } from "./Icon";
import { AgentStatus } from "./AgentStatus";
import { AgentWorkbench } from "./AgentWorkbench";
import {
  AgentResultPreview,
  type AgentPreviewResult,
} from "./AgentResultPreview";
import {
  AttachmentList,
  MessageActions,
  QuestionCard,
  QueueCard,
  ResultCard,
  openDerivedConversation,
} from "./AgentConversation";
import { agentCostLabel, useAgentState } from "../os/agent-state";
import "../design/agent.css";
import "../design/agent-views.css";
import "../design/agent-focus.css";
import { CitedAnswer } from "./CitedAnswer";
import { AgentPermissionControls } from "./AgentPermissions";
import { AgentContext } from "./AgentContext";
import { errorMessage } from "../os/errors";
import { useEffect, useId, useRef, useState } from "react";
import type { BrowserWindowState } from "../../../shared/contracts";
import { useOS } from "../os/store";
import {
  PROVIDERS,
  apiProviders,
  isApiProvider,
  type Provider,
} from "../../../shared/intelligence";
function connectionModels(
  provider: Provider,
  settings: any,
): { id: string; label: string }[] {
  if (isApiProvider(provider)) return apiChoices(provider, settings);
  if (provider === "lmstudio") return settings?.local?.models ?? [];
  if (provider === "openai-codex" && settings?.chatgptModels?.models?.length)
    return settings.chatgptModels.models;
  return PROVIDERS[provider].models;
}
function openWebChat(url: string) {
  const os = useOS.getState();
  const owner = os.workspaces.find((w) => w.id === os.activeWorkspaceId);
  const origin = new URL(url).origin;
  const tab = owner?.windows.find(
    (item) => item.kind === "web" && item.url.startsWith(origin + "/"),
  );
  os.closeSettings();
  if (tab) os.activateWindow(os.activeWorkspaceId, tab.id);
  else os.open(url);
}

export function IntelligenceSettings() {
  const [status, setStatus] = useState<any>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const refresh = () => {
      void window.pagi
        .intelligence({ action: "settings" })
        .then(setStatus)
        .catch((e) => setError(errorMessage(e)));
    };
    refresh();
    return window.pagi.onModelsChanged(refresh);
  }, []);
  const [access, setAccess] = useState<"api" | "subscription" | "local" | null>(
    null,
  );
  const method =
    access ??
    (status?.provider === "lmstudio"
      ? "local"
      : status?.provider === "openai-codex"
        ? "subscription"
        : "api");
  const accessId = useId();
  const accessMethods = [
    { id: "subscription", label: uiText("Subscriptions") },
    { id: "local", label: uiText("Local AI") },
    { id: "api", label: uiText("API access") },
  ] as const;
  const local = method === "local";
  const subscription = method === "subscription";
  const provider = "openai-codex";
  const [code, setCode] = useState("");
  useEffect(() => {
    if (status?.chatgpt?.state !== "connecting") return;
    const timer = setInterval(() => {
      void window.pagi
        .intelligence({ action: "settings" })
        .then(setStatus)
        .catch(() => {});
    }, 800);
    return () => clearInterval(timer);
  }, [status?.chatgpt?.state]);
  async function auth(action: string) {
    setError("");
    setBusy(true);
    try {
      setStatus(await window.pagi.intelligence({ action, code }));
      setCode("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const info = PROVIDERS[provider];
  async function select(next: Provider, model?: string) {
    setBusy(true);
    setError("");
    try {
      setStatus(
        await window.pagi.intelligence({
          action: "select-provider",
          provider: next,
          model,
        }),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="intelligence-settings">
      <h2>{uiText("Intelligence")}</h2>
      <p>
        {uiText(
          "Connect cloud accounts or local models across all projects. Choose a default for new agent windows; each window can select its own model.",
        )}
      </p>
      <div className="intelligence-access-card">
        <header className="intelligence-access-header">
          <h3 id={`${accessId}-heading`}>{uiText("Access method")}</h3>
          <div role="tablist" aria-labelledby={`${accessId}-heading`}>
            {accessMethods.map((entry, index) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                id={`${accessId}-${entry.id}`}
                aria-selected={method === entry.id}
                aria-controls={`${accessId}-panel`}
                tabIndex={method === entry.id ? 0 : -1}
                onClick={() => setAccess(entry.id)}
                onKeyDown={(event) => {
                  const next =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? accessMethods.length - 1
                        : event.key === "ArrowRight"
                          ? (index + 1) % accessMethods.length
                          : event.key === "ArrowLeft"
                            ? (index + accessMethods.length - 1) %
                              accessMethods.length
                            : null;
                  if (next === null) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setAccess(accessMethods[next].id);
                  document
                    .getElementById(`${accessId}-${accessMethods[next].id}`)
                    ?.focus();
                }}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </header>
        <div
          className="intelligence-access-content"
          role="tabpanel"
          id={`${accessId}-panel`}
          aria-labelledby={`${accessId}-${method}`}
          tabIndex={0}
        >
          {method === "api" && status && (
            <ApiModelSettings status={status} onChange={setStatus} />
          )}
          {subscription && (
            <>
              <div className="intelligence-selectors subscription-model">
                <label>
                  {uiText("Provider")}
                  <strong>OpenAI ChatGPT</strong>
                </label>
                <label>
                  {uiText("Model")}
                  <select
                    aria-label={uiText("{0} model", info.label)}
                    value={
                      status?.providers?.[provider]?.model ?? info.defaultModel
                    }
                    disabled={!status || busy}
                    onChange={(e) => void select(provider, e.target.value)}
                  >
                    {!connectionModels(provider, status).some(
                      (m) =>
                        m.id ===
                        (status?.providers?.[provider]?.model ??
                          info.defaultModel),
                    ) && (
                      <option
                        value={
                          status?.providers?.[provider]?.model ??
                          info.defaultModel
                        }
                      >
                        {status?.providers?.[provider]?.model ??
                          info.defaultModel}
                        {uiText(" · not listed")}
                      </option>
                    )}
                    {connectionModels(provider, status).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="chatgpt-model-refresh">
                <button
                  disabled={
                    busy ||
                    status?.chatgptModels?.refreshing ||
                    !status?.chatgpt?.configured
                  }
                  onClick={() => void auth("chatgpt-models-refresh")}
                >
                  {uiText("Refresh ChatGPT models")}
                </button>
                <p className="caption">
                  {status?.chatgptModels?.checkedAt
                    ? uiText(
                        "Models last refreshed: {0}",
                        new Date(status.chatgptModels.checkedAt).toLocaleString(
                          locale(),
                        ),
                      )
                    : uiText("Using bundled models until discovery succeeds.")}
                </p>
                {status?.chatgptModels?.error && (
                  <p role="status">{uiText(status.chatgptModels.error)}</p>
                )}
              </div>
              <div className="subscription-connection">
                <p role="status">
                  {status?.chatgpt?.state === "connecting"
                    ? uiText("Waiting for browser sign-in…")
                    : status?.chatgpt?.configured
                      ? uiText(
                          "ChatGPT connected · {0}",
                          status.chatgpt.account || uiText("ChatGPT account"),
                        )
                      : uiText("Connect your ChatGPT account")}
                </p>
                <p className="caption">
                  {uiText(
                    "Uses your eligible Codex subscription access. Account limits apply. Image generation and web search keep their separate connections. Never falls back to paid API access.",
                  )}
                </p>
                {status?.chatgpt?.state === "connecting" ? (
                  <>
                    <button
                      disabled={busy}
                      onClick={() => void auth("chatgpt-cancel")}
                    >
                      {uiText("Cancel sign-in")}
                    </button>
                    <details>
                      <summary>
                        {uiText("Browser did not return to ONO?")}
                      </summary>
                      <label>
                        {uiText("Redirect URL")}
                        <input
                          type="password"
                          autoComplete="off"
                          value={code}
                          onChange={(e) => setCode(e.target.value)}
                        />
                      </label>
                      <button
                        disabled={!code || busy}
                        onClick={() => void auth("chatgpt-answer")}
                      >
                        {uiText("Complete sign-in")}
                      </button>
                    </details>
                  </>
                ) : (
                  <button
                    disabled={busy || !status?.secureStorage}
                    onClick={() => void auth("chatgpt-login")}
                  >
                    {status?.chatgpt?.configured
                      ? uiText("Reconnect ChatGPT…")
                      : uiText("Sign in with ChatGPT…")}
                  </button>
                )}
                {status?.chatgpt?.configured && (
                  <button
                    disabled={busy}
                    onClick={() => void auth("chatgpt-logout")}
                  >
                    {uiText("Sign out")}
                  </button>
                )}
                {status?.chatgpt?.error && (
                  <p role="alert">{status.chatgpt.error}</p>
                )}
                {!status?.secureStorage && (
                  <p>
                    {uiText("Secure storage is required to connect ChatGPT.")}
                  </p>
                )}
                <button
                  disabled={busy || !status?.chatgpt?.configured}
                  onClick={() =>
                    void select(
                      "openai-codex",
                      status?.providers?.["openai-codex"]?.model,
                    )
                  }
                >
                  {uiText("Use as default for new agents")}
                </button>
              </div>
              <section className="subscription-web">
                <h3>{uiText("Web chats")}</h3>
                <p className="caption">
                  {uiText(
                    "Use your Claude or Gemini subscription in a browser tab. To run ONO agents with these providers, connect an API key under API access.",
                  )}
                </p>
                <div>
                  <button onClick={() => openWebChat("https://claude.ai/new")}>
                    {uiText("Open Claude")}
                  </button>
                  <button
                    onClick={() => openWebChat("https://gemini.google.com/app")}
                  >
                    {uiText("Open Gemini")}
                  </button>
                </div>
              </section>
            </>
          )}
          {local && <LocalModelSettings status={status} onChange={setStatus} />}
          {error && <p className="surface-error">{error}</p>}
        </div>
      </div>
      <ImageSettings />
    </section>
  );
}
export type AgentRecovery = (
  item: BrowserWindowState,
  action: "edit-request" | "settings",
  text?: string,
) => void;
function SavedBannerSource({
  workspaceId,
  artifactId,
}: {
  workspaceId: string;
  artifactId: string;
}) {
  const [source, setSource] = useState<any>(null),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setSource(null);
    setError("");
    void window.pagi
      .intelligence({ action: "artifact-source", workspaceId, artifactId })
      .then((value) => {
        if (live) setSource(value);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [workspaceId, artifactId, retry]);
  let host = uiText("Saved article");
  try {
    host = new URL(source?.pageUrl).hostname;
  } catch {
    /* Older history can omit a URL. */
  }
  return (
    <aside
      className="agent-context agent-source-preview"
      aria-label={uiText("Selected banner source")}
    >
      {source?.preview && (
        <img
          src={source.preview}
          alt={source.imageAlt || uiText("Selected source image")}
        />
      )}
      <div>
        <span className="agent-label">
          {uiText("Selected source · saved original")}
        </span>
        <strong>{source?.title ?? uiText("Loading saved source…")}</strong>
        {source && (
          <span>
            {source.kind === "bundled-sample" ? uiText("Local sample") : host} ·{" "}
            {source.width}×{source.height}
          </span>
        )}
        {(error || source?.error) && (
          <>
            <span role="alert">{error || source.error}</span>
            <button
              className="text-button"
              onClick={() => setRetry((n) => n + 1)}
            >
              {uiText("Retry saved source")}
            </button>
          </>
        )}
      </div>
    </aside>
  );
}

export function ThreadSurface({
  item,
  onRecovery,
  chrome,
}: {
  item: BrowserWindowState;
  onRecovery: AgentRecovery;
  chrome?: { controls: ReactNode; menu: ReactNode };
}) {
  const embedded = item.kind === "web";
  const [thread, setThread] = useState<any>(null),
    [error, setError] = useState(""),
    [reload, setReload] = useState(0),
    [configuring, setConfiguring] = useState(false),
    [search, setSearch] = useState(""),
    [searching, setSearching] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{
    result: AgentPreviewResult;
    trigger: HTMLButtonElement;
  } | null>(null);
  const promptFocus = usePrompts((s) => s.focus);
  useEffect(() => {
    const owner = promptOwner(item);
    if (
      owner &&
      promptFocus.key === promptKey(owner) &&
      (surface.current?.clientWidth ?? 0) < 720
    )
      setPreview(null);
  }, [promptFocus]);
  const baseView = item.agentView === "workbench" ? "workbench" : "quiet";
  const agentView = preview ? "studio" : baseView;
  useEffect(() => {
    setPreview(null);
  }, [item.id, item.refId, item.workspaceId, item.agentView]);
  useEffect(() => {
    if (preview)
      surface.current
        ?.querySelector<HTMLButtonElement>('[aria-label="Close preview"]')
        ?.focus({ preventScroll: true });
  }, [preview]);
  function openPreview(result: AgentPreviewResult, trigger: HTMLButtonElement) {
    setPreview({ result, trigger });
  }
  function closePreview() {
    const trigger = preview?.trigger;
    const resultPath = preview?.result.path;
    setPreview(null);
    requestAnimationFrame(() => {
      if (trigger?.isConnected && trigger.getClientRects().length)
        trigger.focus({ preventScroll: true });
      else {
        const file = [
          ...(surface.current?.querySelectorAll<HTMLButtonElement>(
            ".agent-workbench-file",
          ) ?? []),
        ].find((button) => button.dataset.resultPath === resultPath);
        (file ?? scroll.current)?.focus({ preventScroll: true });
      }
    });
  }
  const accessPanel = useRef<HTMLDetailsElement>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    let live = true;
    setError("");
    setThread(null);
    if (!item.refId) {
      setThread({ state: "idle", messages: [], steps: [] });
      return;
    }
    void window.pagi
      .intelligence({
        action: "thread",
        workspaceId: item.workspaceId,
        threadId: item.refId,
      })
      .then((t) => {
        if (live)
          setThread((current: any) =>
            !current || t.seq >= current.seq ? t : current,
          );
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    const off = window.pagi.onThread((e) => {
      if (
        e.threadId === item.refId &&
        e.workspaceId === item.workspaceId &&
        live
      )
        setThread((t: any) => (!t || e.sequence >= t.seq ? e.thread : t));
    });
    return () => {
      live = false;
      off();
    };
  }, [item.refId, item.workspaceId, reload]);
  const workspace = useOS((s) =>
    s.workspaces.find((w) => w.id === item.workspaceId),
  );
  const inCanvas = useOS((s) => s.navigationMode === "canvas");
  const showBackground = !embedded && !inCanvas && !!workspace?.background;
  const visible = useOS((s) => {
    const w = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
    return (
      w?.id === item.workspaceId &&
      effectiveView(s) !== "overview" &&
      (s.navigationMode === "canvas"
        ? item.workspaceAgent
          ? s.canvasOperatorOpen
          : s.canvasFocusedId === item.id
        : w.windows[w.focusIndex]?.id === item.id)
    );
  });
  useEffect(() => {
    if (
      visible &&
      (item.kind !== "web" || item.chatOpen) &&
      item.attention === "done"
    )
      useOS.getState().update(item.id, { attention: undefined });
  }, [visible, item.attention, item.chatOpen]);
  useEffect(() => {
    if (atBottom.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [thread?.seq, thread?.messages?.length]);
  useEffect(() => {
    if (thread?.id)
      useAgentState
        .getState()
        .update(item.workspaceId, thread.id, thread.state);
  }, [thread?.id, thread?.state, item.workspaceId]);
  const running = ["working", "waiting", "blocked"].includes(thread?.state);
  const state = thread?.state ?? "loading";
  const [headerDetails, setHeaderDetails] = useState(false);
  const recoverable = ["failed", "interrupted", "cancelled"].includes(state);
  const lastRequest =
    thread?.lastRequest ??
    thread?.messages
      .slice()
      .reverse()
      .find((m: any) => m.role === "user")?.text;
  const stateLabel: Record<string, string> = {
    loading: uiText("Loading conversation"),
    idle: uiText("Ready"),
    working: uiText("Working"),
    waiting: uiText("Waiting"),
    blocked: uiText("Your reply is needed"),
    done: uiText("Complete"),
    failed: uiText("Request failed"),
    cancelled: uiText("Stopped"),
    interrupted: uiText("Interrupted"),
  };
  function focusCommand() {
    const owner = promptOwner(item);
    if (owner) requestPromptFocus(owner);
  }
  async function configure(plan: boolean) {
    setConfiguring(true);
    setError("");
    try {
      const updated = await window.pagi.intelligence({
        action: "configure-thread",
        workspaceId: item.workspaceId,
        threadId: thread.id,
        plan,
      });
      setThread((current: any) =>
        !current || updated.seq >= current.seq ? updated : current,
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setConfiguring(false);
    }
  }
  const promptFooter = (
    <footer className="agent-footer" hidden={!headerDetails}>
      {thread?.usage && (
        <span
          className="agent-usage"
          title={uiText(
            "Usage from completed provider responses. Interrupted usage may be missing. Estimated USD cost, not a provider invoice.",
          )}
        >
          {(
            thread.usage.inputTokens + thread.usage.outputTokens
          ).toLocaleString(locale())}{" "}
          {uiText("tokens ·") + " "}
          {agentCostLabel(thread.usage)}
        </span>
      )}
      {thread?.messages?.length > 0 && (
        <div className="agent-context-capacity">
          <span
            title={uiText(
              "Context usage is an estimate of the current model input, including instructions and tool definitions.",
            )}
          >
            {thread.contextUsage?.percent != null
              ? uiText(
                  "Context · {0}%",
                  Math.round(thread.contextUsage.percent),
                )
              : uiText("Conversation context")}
          </span>
          {thread.contextUsage?.percent != null && (
            <meter
              aria-label={uiText("Context capacity")}
              min={0}
              max={100}
              value={Math.min(100, thread.contextUsage.percent)}
            />
          )}
        </div>
      )}
      <div className="agent-footer-actions">
        <div className="agent-run-status" data-state={state} role="status">
          <span className="agent-status-dot" />
          {error
            ? uiText("Unable to load conversation")
            : (stateLabel[state] ?? state)}
        </div>
        {thread?.messages?.length > 0 && (
          <button
            type="button"
            className="agent-summary-action"
            disabled={running || configuring}
            onClick={async () => {
              setConfiguring(true);
              setError("");
              try {
                await openDerivedConversation(
                  item.workspaceId,
                  thread.id,
                  "continue-thread",
                );
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setConfiguring(false);
              }
            }}
          >
            {uiText("Continue with summary") + " "}
            <Icon name="right" size={13} />
          </button>
        )}
      </div>
    </footer>
  );
  return (
    <div
      ref={surface}
      className="thread-content agent-surface"
      data-agent-view={agentView}
      data-window-chrome={!!chrome}
      data-background={showBackground}
      data-empty={thread?.state === "idle" && !thread.messages.length}
      data-active={visible}
      data-state={state}
    >
      {showBackground && workspace && (
        <WorkspaceBackdrop workspace={workspace} />
      )}
      <div className="agent-atmosphere" aria-hidden="true" />
      <header
        className={
          chrome
            ? "agent-heading window-header agent-window-header"
            : "agent-heading"
        }
      >
        <div className="agent-heading-main">
          {chrome?.controls}
          <span className="agent-heading-mark">
            <AgentStatus state={state} size={23} />
          </span>
          <div className="agent-heading-title">
            <h1>
              {embedded
                ? uiText("Chat with this page")
                : (thread?.title ?? uiText("New Agent Window"))}
            </h1>
            <span className="agent-header-status">
              {stateLabel[state] ?? state}
            </span>
          </div>
          {thread?.selection && (
            <AgentModelSelector
              thread={thread}
              workspaceId={item.workspaceId}
              active={visible}
              onChange={(updated) =>
                setThread((current: any) =>
                  !current || updated.seq >= current.seq ? updated : current,
                )
              }
            />
          )}
          <div className="agent-heading-actions">
            {running && (
              <button
                className="agent-stop"
                aria-label={uiText("Stop run")}
                title={uiText("Stop run")}
                onClick={() =>
                  void window.pagi
                    .intelligence({
                      action: "cancel",
                      workspaceId: item.workspaceId,
                      threadId: item.refId,
                    })
                    .catch((e) => setError(errorMessage(e)))
                }
              >
                <span aria-hidden="true">■</span>
                <span className="agent-stop-label">{uiText("Stop run")}</span>
              </button>
            )}
            <button
              className="agent-details-toggle"
              aria-label={uiText("Agent details")}
              title={uiText("Show or hide agent details")}
              aria-expanded={headerDetails}
              onClick={() => setHeaderDetails(!headerDetails)}
            >
              <Icon name="gear" size={18} />
            </button>
            {chrome?.menu}
          </div>
        </div>
        <div className="agent-header-panels" hidden={!headerDetails}>
          {thread?.access && (
            <details
              ref={accessPanel}
              name={`agent-panels-${item.id}`}
              className="agent-activity agent-access"
              onToggle={(event) => {
                if (event.currentTarget.open) atBottom.current = false;
              }}
            >
              <summary>
                <Icon name="lock" size={15} />
                {" " + uiText("Agent access")}
                <Icon name="chevron" size={12} />
              </summary>
              <AgentPermissionControls
                key={item.workspaceId}
                workspaceId={item.workspaceId}
              />
              {thread.access.page && (
                <p className="caption">
                  {uiText("Saved conversation source:") + " "}
                  {thread.access.page}
                </p>
              )}
              <button
                className="text-button"
                onClick={() => useOS.getState().peer(item.workspaceId, "files")}
              >
                {uiText("Manage project folder")}
              </button>
            </details>
          )}
          {thread?.id && (
            <AgentContext
              key={`${item.workspaceId}:${thread.id}`}
              workspaceId={item.workspaceId}
              threadId={thread.id}
              contexts={thread.contexts ?? []}
              disclosureGroup={`agent-panels-${item.id}`}
              onOpen={() => {
                atBottom.current = false;
              }}
            />
          )}
          {thread?.id && (
            <div className="agent-runtime-controls">
              <label>
                {uiText("Mode")}
                <select
                  aria-label={uiText("Pi task mode")}
                  value={thread.plan ? "plan" : "execute"}
                  disabled={running || configuring}
                  onChange={(e) => void configure(e.target.value === "plan")}
                >
                  <option value="execute">{uiText("Execute")}</option>
                  <option value="plan">{uiText("Plan · Read only")}</option>
                </select>
              </label>
            </div>
          )}
          <button
            className="agent-search-toggle"
            title={uiText("Search this conversation")}
            aria-label={uiText("Search this conversation")}
            aria-expanded={searching}
            onClick={() => setSearching(!searching)}
          >
            <Icon name="search" size={16} />
          </button>
        </div>
        {searching && (
          <div className="agent-search">
            <Icon name="search" size={16} />
            <input
              aria-label={uiText("Search conversation")}
              placeholder={uiText("Search messages…")}
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span>
              {thread?.messages?.filter((m: any) =>
                m.text
                  ?.toLocaleLowerCase()
                  .includes(search.toLocaleLowerCase()),
              ).length ?? 0}{" "}
              {uiText("messages")}
            </span>
            <button
              aria-label={uiText("Close search")}
              onClick={() => {
                setSearching(false);
                setSearch("");
              }}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        )}
      </header>
      <div className="agent-workspace">
        {agentView === "workbench" && (
          <AgentWorkbench
            thread={thread}
            stateLabel={stateLabel[state] ?? state}
            onPreview={openPreview}
          />
        )}
        <div className="agent-conversation-column">
          <div
            ref={scroll}
            onScroll={() => {
              const el = scroll.current!;
              atBottom.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 60;
            }}
            className="agent-scroll"
            tabIndex={0}
            role="region"
            aria-label={uiText("Conversation")}
          >
            <div className="agent-reading">
              {thread?.id && (
                <CodingPanel
                  workspaceId={item.workspaceId}
                  threadId={thread.id}
                  running={running}
                />
              )}
              {thread?.workspaceAgent && !!thread.messages.length && (
                <WorkspaceTasks
                  thread={thread}
                  workspaceId={item.workspaceId}
                />
              )}
              {embedded && (
                <div className="browser-chat-context" title={item.url}>
                  <Icon name="globe" size={14} />
                  <span>
                    {item.title}
                    <small>{item.url}</small>
                  </span>
                </div>
              )}
              {embedded && (
                <button
                  className="text-button"
                  onClick={() =>
                    void openWorkspaceAgent(item.workspaceId, item)
                  }
                >
                  <Icon name="bot" size={15} />
                  {" " + uiText("Start a project task with this page")}
                </button>
              )}
              {error && (
                <div className="agent-choice" role="alert">
                  <p className="surface-error">{error}</p>
                  <button onClick={() => setReload((n) => n + 1)}>
                    {uiText("Retry saved conversation")}
                  </button>
                </div>
              )}
              {thread?.movedFrom && (
                <p className="caption">
                  {uiText("Moved conversation")}
                  {thread.movedFrom.sourceTitle
                    ? uiText(
                        " · Original source: {0}",
                        thread.movedFrom.sourceTitle,
                      )
                    : ""}
                  {uiText(
                    ". Select a page or file in this project for new context. Saved image revisions retain their source history.",
                  )}
                </p>
              )}
              {thread?.state === "idle" && !thread.messages.length && (
                <section className="agent-empty">
                  <div className="agent-empty-mark">
                    <Icon name="bot" size={32} />
                  </div>
                  <p className="eyebrow">
                    {uiText("A place to think things through")}
                  </p>
                  <h2>
                    {embedded ? (
                      uiText("What would you like to know?")
                    ) : (
                      <>
                        {uiText("Where should we") + " "}
                        <span>{uiText("begin?")}</span>
                      </>
                    )}
                  </h2>
                  <p>
                    {thread?.workspaceAgent
                      ? uiText(
                          "Your ongoing project conversation. Add a task, ask a question, or continue earlier work.",
                        )
                      : embedded
                        ? uiText(
                            "Ask about this page, say “open example.com”, “go back”, or “go forward”.",
                          )
                        : uiText(
                            "A question. A rough idea. Something worth making. Start a conversation — no folder needed.",
                          )}
                  </p>
                </section>
              )}
              {thread?.artifactId && (
                <SavedBannerSource
                  workspaceId={item.workspaceId}
                  artifactId={thread.artifactId}
                />
              )}
              {!thread?.artifactId &&
                (thread?.source || thread?.sourceFile) && (
                  <aside
                    className="agent-context"
                    aria-label={uiText("Conversation context")}
                  >
                    <Icon name={thread.source ? "globe" : "files"} size={17} />
                    <div>
                      <span className="agent-label">
                        {uiText("Captured") + " "}
                        {thread.source ? "source" : "file"}
                      </span>
                      <strong>
                        {thread.source?.title ?? thread.sourceFile}
                      </strong>
                      {thread.source && (
                        <span>
                          {(() => {
                            try {
                              return new URL(thread.source.url).hostname;
                            } catch {
                              return uiText("Source unavailable");
                            }
                          })()}
                        </span>
                      )}
                      {thread.source && thread.sourceFile && (
                        <span>{thread.sourceFile}</span>
                      )}
                    </div>
                  </aside>
                )}
              {thread?.canvasScope && (
                <aside className="trip-warning">
                  <strong>{uiText("Scoped research")}</strong>
                  <p>{thread.canvasScope.purpose}</p>
                  <p>
                    {uiText("Read-only ·") + " "}
                    {thread.canvasScope.windowIds.length}
                    {" " +
                      uiText(
                        "input windows · Public web · No file changes or further agents",
                      )}
                  </p>
                  <ul>
                    {thread.canvasScope.windowIds.map((id: string) => (
                      <li key={id}>
                        {useOS
                          .getState()
                          .workspaces.find((w) => w.id === item.workspaceId)
                          ?.windows.find((w) => w.id === id)?.title ??
                          uiText("Closed input")}
                      </li>
                    ))}
                  </ul>
                  {!thread.messages?.some((m: any) => m.role === "user") && (
                    <button
                      onClick={() =>
                        void window.pagi
                          .intelligence({
                            action: "start",
                            workspaceId: item.workspaceId,
                            threadId: item.refId,
                            text: thread.canvasScope.purpose,
                          })
                          .catch((e) => useOS.getState().setNotice(String(e)))
                      }
                    >
                      {uiText("Start research")}
                    </button>
                  )}
                </aside>
              )}
              {thread?.branchedFrom && (
                <p className="agent-lineage">
                  {uiText("Continued from")}{" "}
                  <button
                    onClick={() =>
                      useOS
                        .getState()
                        .peer(
                          item.workspaceId,
                          "thread",
                          thread.branchedFrom.threadId ?? thread.branchedFrom,
                          true,
                        )
                    }
                  >
                    {uiText("earlier conversation")}
                  </button>
                </p>
              )}
              {thread?.messages
                .map((m: any, i: number) => ({ m, i }))
                .filter(
                  ({ m }: any) =>
                    !search ||
                    m.text
                      ?.toLocaleLowerCase()
                      .includes(search.toLocaleLowerCase()),
                )
                .map(({ m, i }: any) => (
                  <article
                    key={m.id ?? i}
                    data-message-index={i}
                    className={`message agent-message ${m.role === "system" ? "model-change" : m.role === "user" ? "user" : "assistant"}`}
                  >
                    <div className="agent-message-label">
                      {m.role === "system" ? (
                        uiText("Model selection")
                      ) : m.role === "user" ? (
                        uiText("You")
                      ) : (
                        <>
                          <Icon name="bot" size={15} /> ONO
                        </>
                      )}
                    </div>
                    {m.question?.answer ? (
                      <details className="agent-question-record">
                        <summary>
                          {uiText("Answered ·") + " "}
                          {m.question.answer}
                        </summary>
                        <p>{m.question.prompt}</p>
                      </details>
                    ) : (
                      <CitedAnswer
                        parts={m.parts}
                        fallback={m.text ?? ""}
                        workspaceId={item.workspaceId}
                      />
                    )}
                    {m.attachments?.length > 0 &&
                      typeof m.attachments[0] === "object" && (
                        <AttachmentList items={m.attachments} />
                      )}
                    {m.results?.map((result: any, index: number) => (
                      <ResultCard
                        key={result.path ?? index}
                        result={result}
                        workspaceId={item.workspaceId}
                        onPreview={openPreview}
                      />
                    ))}
                    {m.role !== "system" && (
                      <MessageActions
                        workspaceId={item.workspaceId}
                        threadId={thread.id}
                        index={i}
                        message={m}
                        disabled={running}
                      />
                    )}
                  </article>
                ))}
              {search &&
                !thread?.messages.some((m: any) =>
                  m.text
                    ?.toLocaleLowerCase()
                    .includes(search.toLocaleLowerCase()),
                ) && (
                  <p className="caption">
                    {uiText("No messages match “")}
                    {search}”.
                  </p>
                )}
              {thread?.liveText && (
                <article className="message agent-message assistant agent-streaming">
                  <div className="agent-message-label">
                    <Icon name="bot" size={15} /> ONO{" "}
                    <span>{uiText("Responding")}</span>
                  </div>
                  <CitedAnswer
                    fallback={thread.liveText}
                    workspaceId={item.workspaceId}
                  />
                </article>
              )}
              {thread?.steps.length > 0 && (
                <details className="agent-activity">
                  <summary>
                    <Icon name="bot" size={14} />{" "}
                    {thread.state === "working"
                      ? thread.steps.at(-1)
                      : uiText("Activity")}{" "}
                    <span>
                      {thread.steps.length}
                      {" " + uiText("steps")}
                    </span>
                  </summary>
                  <ol className="run-steps">
                    {thread.steps.map((s: string, i: number) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ol>
                </details>
              )}
              {thread?.block && (
                <QuestionCard
                  key={thread.block.id}
                  block={thread.block}
                  workspaceId={item.workspaceId}
                  threadId={thread.id}
                />
              )}
              <QueueCard
                queue={thread?.queue ?? []}
                workspaceId={item.workspaceId}
                threadId={thread?.id}
                running={running}
              />
              {thread?.results?.map((result: any, index: number) => (
                <ResultCard
                  key={result.path ?? index}
                  result={result}
                  workspaceId={item.workspaceId}
                  onPreview={openPreview}
                />
              ))}
              {recoverable && (
                <aside
                  className="agent-choice agent-recovery"
                  aria-label={uiText("Request recovery")}
                >
                  <span className="agent-label">
                    {uiText("Continue when you’re ready")}
                  </span>
                  <p>
                    {uiText(
                      "Your request and saved results are still here. Review any saved work before sending again.",
                    )}
                  </p>
                  <div className="surface-actions">
                    {thread.lastRequest && (
                      <button
                        className="agent-action"
                        disabled={configuring}
                        onClick={async () => {
                          setConfiguring(true);
                          setError("");
                          try {
                            await window.pagi.intelligence({
                              action: "resume-pi",
                              workspaceId: item.workspaceId,
                              threadId: thread.id,
                            });
                          } catch (e) {
                            setError(errorMessage(e));
                          } finally {
                            setConfiguring(false);
                          }
                        }}
                      >
                        {uiText("Resume interrupted task")}
                      </button>
                    )}
                    {/agent access|agent permission/i.test(
                      thread?.messages.at(-1)?.text ?? "",
                    ) && (
                      <button
                        className="agent-action"
                        onClick={() => {
                          setHeaderDetails(true);
                          atBottom.current = false;
                          requestAnimationFrame(() => {
                            if (!accessPanel.current) return;
                            accessPanel.current.open = true;
                            accessPanel.current.scrollIntoView({
                              block: "start",
                            });
                            accessPanel.current
                              .querySelector("summary")
                              ?.focus();
                          });
                        }}
                      >
                        {uiText("Review agent access")}
                      </button>
                    )}
                    {lastRequest && (
                      <button
                        className="agent-action"
                        onClick={() =>
                          onRecovery(item, "edit-request", lastRequest)
                        }
                      >
                        {uiText("Edit last request")}
                      </button>
                    )}
                    {thread?.mode === "live" && (
                      <>
                        <button
                          className="text-button"
                          onClick={() => onRecovery(item, "settings")}
                        >
                          {uiText("Intelligence settings")}
                        </button>
                      </>
                    )}
                  </div>
                </aside>
              )}
              {thread?.artifactId && (
                <button
                  className="agent-artifact"
                  onClick={() =>
                    useOS
                      .getState()
                      .peer(item.workspaceId, "artifact", thread.artifactId)
                  }
                >
                  <Icon name="image" size={22} />
                  <span>
                    <strong>{uiText("Open banner")}</strong>
                    <small>{uiText("Preview and revision history")}</small>
                  </span>
                  <Icon name="right" size={17} />
                </button>
              )}
            </div>
          </div>
          {!search && (
            <ConversationMinimap
              scroll={scroll}
              messages={thread?.messages ?? []}
              onNavigate={() => {
                atBottom.current = false;
              }}
            />
          )}
          {promptOwner(item) && (
            <AgentPrompt item={item} footer={promptFooter} />
          )}
        </div>
        {preview && (
          <AgentResultPreview
            key={`${item.workspaceId}:${preview.result.path}`}
            result={preview.result}
            workspaceId={item.workspaceId}
            active={visible}
            onClose={closePreview}
          />
        )}
      </div>
      {thread?.budgetWarnings?.length > 0 && (
        <aside
          className="agent-budget-warning"
          aria-label={uiText("Usage budget notice")}
          role="status"
        >
          <Icon name="info" size={15} />
          <div>
            {thread.budgetWarnings.map((warning: string, i: number) => (
              <p key={i}>{warning}</p>
            ))}
            <small>{uiText("Warnings only · your work continues.")}</small>
          </div>
        </aside>
      )}
      {!promptOwner(item) && promptFooter}
    </div>
  );
}
export function ArtifactSurface({ item }: { item: BrowserWindowState }) {
  const [artifact, setArtifact] = useState<any>(null),
    [error, setError] = useState(""),
    [saving, setSaving] = useState(false),
    [revision, setRevision] = useState<string | undefined>(),
    [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    let live = true;
    setError("");
    const refresh = () =>
      window.pagi
        .intelligence({
          action: "artifact",
          workspaceId: item.workspaceId,
          artifactId: item.refId,
          revision,
        })
        .then((a) => {
          if (live) setArtifact(a);
        })
        .catch((e) => {
          if (live) setError(errorMessage(e));
        });
    void refresh();
    const off = window.pagi.onThread((e) => {
      if (
        e.workspaceId === item.workspaceId &&
        e.thread.artifactId === item.refId
      )
        void refresh();
    });
    return () => {
      live = false;
      off();
    };
  }, [item.workspaceId, item.refId, revision, refreshCount]);
  return (
    <div className="artifact-content">
      <p className="eyebrow">
        {artifact?.source.kind === "bundled-sample"
          ? uiText("SAMPLE SOURCE · REAL PNG")
          : uiText("SAVED BANNER · REAL PNG")}
      </p>
      <h1>{uiText("Your dark banner.")}</h1>
      {error && <p className="surface-error">{error}</p>}
      {(error || artifact?.previewError || artifact?.beforeError) && (
        <button onClick={() => setRefreshCount((n) => n + 1)}>
          {uiText("Retry saved images")}
        </button>
      )}
      {artifact && (
        <>
          <figure>
            {artifact.preview ? (
              <img src={artifact.preview} alt={uiText("Current dark banner")} />
            ) : (
              <div className="artifact-recovery">
                <p className="surface-error">{artifact.previewError}</p>
                <p>
                  {uiText(
                    "History is intact. Try another revision, or restore the matching PNG from this project’s Files.",
                  )}
                </p>
                <button
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true);
                    setError("");
                    try {
                      setArtifact(
                        await window.pagi.intelligence({
                          action: "restore-artifact-png",
                          workspaceId: item.workspaceId,
                          artifactId: item.refId,
                          revision: artifact.displayedRevisionId,
                        }),
                      );
                    } catch (e) {
                      setError(errorMessage(e));
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {uiText("Restore PNG from project")}
                </button>
              </div>
            )}
            <figcaption>
              {artifact.displayedRevisionId === artifact.currentRevisionId
                ? uiText("Current revision")
                : uiText("Saved revision")}{" "}
              ·{" "}
              {artifact.revisions.findIndex(
                (r: any) => r.id === artifact.displayedRevisionId,
              ) + 1}
            </figcaption>
          </figure>
          <details>
            <summary>{uiText("Original source")}</summary>
            {artifact.before ? (
              <img
                className="source-image"
                src={artifact.before}
                alt={uiText("Immutable original source")}
              />
            ) : (
              <p className="surface-error">
                {artifact.beforeError}
                {" " +
                  uiText(
                    "Restore the original source file in app storage and retry. Saved PNG revisions can still be viewed.",
                  )}
              </p>
            )}
            <p>
              {artifact.source.title} · {artifact.source.pageUrl}
            </p>
            <p>
              {uiText("License:") + " "}
              {artifact.source.license}
            </p>
          </details>
          <h2>{uiText("Revision history")}</h2>
          {artifact.revisions.map((r: any, i: number) => (
            <div className="revision-row" key={r.id}>
              <strong>
                {uiText("Revision") + " "}
                {i + 1}
              </strong>
              <button
                className="text-button"
                aria-pressed={artifact.displayedRevisionId === r.id}
                onClick={() => setRevision(r.id)}
              >
                {uiText("View revision") + " "}
                {i + 1}
              </button>
              <p>
                {r.operations.width}×{r.operations.height} ·{" "}
                {Math.round(r.operations.blackOverlay * 100)}
                {uiText("% black overlay ·")} {r.filename}
              </p>
              <p>
                {uiText("Crop:")}{" "}
                {r.operations.crop.x === 0 &&
                r.operations.crop.y === 0 &&
                r.operations.crop.width === 1 &&
                r.operations.crop.height === 1
                  ? uiText("full source, centered to fit")
                  : uiText(
                      "{0}% wide × {1}% high, from {2}% left / {3}% top",
                      Math.round(r.operations.crop.width * 100),
                      Math.round(r.operations.crop.height * 100),
                      Math.round(r.operations.crop.x * 100),
                      Math.round(r.operations.crop.y * 100),
                    )}
                {r.operations.title
                  ? uiText(" · Title: “{0}”", r.operations.title)
                  : uiText(" · No title")}
              </p>
            </div>
          ))}
          {artifact.revisions.at(-1)?.exported === false &&
            artifact.displayedRevisionId === artifact.currentRevisionId &&
            artifact.preview && (
              <div className="artifact-recovery">
                <p>
                  {uiText(
                    "This revision is stored in the app. Its preview and history are saved; the PNG still needs to be saved to your project folder.",
                  )}
                </p>
                <button
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true);
                    setError("");
                    try {
                      await window.pagi.intelligence({
                        action: "export-artifact",
                        workspaceId: item.workspaceId,
                        artifactId: item.refId,
                      });
                      setArtifact(
                        await window.pagi.intelligence({
                          action: "artifact",
                          workspaceId: item.workspaceId,
                          artifactId: item.refId,
                        }),
                      );
                    } catch (e) {
                      setError(errorMessage(e));
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {saving
                    ? uiText("Saving PNG…")
                    : uiText("Save PNG to project")}
                </button>
              </div>
            )}
          <button
            className="text-button"
            onClick={() => useOS.getState().peer(item.workspaceId, "files")}
          >
            {uiText("Open project files")}
          </button>
          <p className="caption">
            {uiText(
              "Ask the agent for a new image or revision. Earlier PNGs remain in your folder, and saved previews and exports stay available.",
            )}
          </p>
        </>
      )}
    </div>
  );
}

function AgentModelSelector({
  thread,
  workspaceId,
  onChange,
  active,
}: {
  thread: any;
  workspaceId: string;
  onChange: (thread: any) => void;
  active: boolean;
}) {
  const [settings, setSettings] = useState<any>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const popover = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    if (!active) popover.current?.hidePopover();
  }, [active]);
  const selection = thread.pendingSelection ?? thread.selection;
  const providerInfo = PROVIDERS[selection.provider as Provider];
  const modelLabel =
    connectionModels(selection.provider, settings).find(
      (model: { id: string; label: string }) => model.id === selection.model,
    )?.label ?? selection.model;
  const refresh = () => {
    void window.pagi
      .intelligence({ action: "settings" })
      .then(setSettings)
      .catch(() => setError(uiText("Could not load connections.")));
  };
  useEffect(() => {
    refresh();
    return window.pagi.onModelsChanged(refresh);
  }, []);
  const available = connectionModels(selection.provider, settings);
  const apiConnection = isApiProvider(selection.provider)
    ? settings?.providers?.[selection.provider]
    : undefined;
  const catalog =
    apiConnection?.catalog ??
    (selection.provider === "openai-codex"
      ? settings?.chatgptModels
      : undefined);
  const switchModel = (p: Provider) => {
    const saved = settings?.providers?.[p]?.model;
    const choices = connectionModels(p, settings);
    if (choices.some((m) => m.id === saved)) return saved;
    return p === "azure" ? "" : choices[0]?.id;
  };
  async function choose(provider: Provider, model: string, close = false) {
    setBusy(true);
    setError("");
    try {
      onChange(
        await window.pagi.intelligence({
          action: "select-thread-model",
          workspaceId,
          threadId: thread.id,
          provider,
          model,
        }),
      );
      if (close) {
        popover.current?.hidePopover();
        if (activeRef.current) trigger.current?.focus();
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="agent-model-control">
      <button
        ref={trigger}
        className="agent-model-trigger"
        aria-label={uiText("Choose connection and model")}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-haspopup="dialog"
        popoverTarget={popoverId}
        title={`${providerInfo.label} · ${modelLabel}${thread.pendingSelection ? uiText(" · next message") : ""}`}
        onClick={() => {
          const rect = trigger.current!.getBoundingClientRect();
          setPosition({
            left: Math.max(8, Math.min(rect.right - 320, innerWidth - 328)),
            top: Math.max(8, Math.min(rect.bottom + 6, innerHeight - 310)),
          });
        }}
      >
        <span className="agent-model-name">{modelLabel}</span>
        {thread.pendingSelection && (
          <span className="agent-model-next">{uiText("Next")}</span>
        )}
        <Icon name="chevron" size={13} />
      </button>
      <div
        ref={popover}
        id={popoverId}
        className="agent-model-popover"
        popover="auto"
        role="dialog"
        aria-label={uiText("Connection and model")}
        style={position}
        onToggle={(event) => {
          setOpen(event.newState === "open");
          if (event.newState === "open") {
            refresh();
            popover.current?.querySelector("select")?.focus();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            popover.current?.hidePopover();
            trigger.current?.focus();
          }
        }}
      >
        <div className="agent-model-popover-heading">
          <strong>{uiText("Connection & model")}</strong>
          <button
            aria-label={uiText("Close model selection")}
            onClick={() => {
              popover.current?.hidePopover();
              trigger.current?.focus();
            }}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="agent-model-picker">
          <label>
            {uiText("Connection")}
            <select
              aria-label={uiText("Agent connection")}
              value={selection.provider}
              disabled={busy}
              onFocus={refresh}
              onChange={(e) => {
                const p = e.target.value as Provider;
                const model = switchModel(p);
                if (model) void choose(p, model);
              }}
            >
              <optgroup label={uiText("API access")}>
                {apiProviders.map((p) => {
                  const configured = settings?.providers?.[p]?.configured;
                  const model = switchModel(p);
                  return (
                    <option key={p} value={p} disabled={!configured || !model}>
                      {PROVIDERS[p].label}
                      {!configured
                        ? uiText(" · not connected")
                        : !model
                          ? uiText(" · choose a model in Settings")
                          : ""}
                    </option>
                  );
                })}
              </optgroup>
              <optgroup label={uiText("Local models")}>
                <option
                  value="lmstudio"
                  disabled={!settings?.providers?.lmstudio?.configured}
                >
                  {uiText("Local AI")}
                  {!settings?.providers?.lmstudio?.configured
                    ? uiText(" · not connected")
                    : ""}
                </option>
              </optgroup>
              <optgroup label={uiText("Subscriptions")}>
                <option
                  value="openai-codex"
                  disabled={!settings?.providers?.["openai-codex"]?.configured}
                >
                  OpenAI ChatGPT
                  {!settings?.providers?.["openai-codex"]?.configured
                    ? uiText(" · not connected")
                    : ""}
                </option>
              </optgroup>
            </select>
          </label>
          <label>
            {uiText("Model")}
            <select
              aria-label={uiText("Agent model")}
              value={selection.model}
              disabled={
                busy || !settings?.providers?.[selection.provider]?.configured
              }
              onChange={(e) =>
                void choose(selection.provider, e.target.value, true)
              }
            >
              {!available.some(
                (m: { id: string }) => m.id === selection.model,
              ) && (
                <option value={selection.model}>
                  {selection.model}
                  {selection.provider !== "azure" && uiText(" · not listed")}
                </option>
              )}
              {available.map((m: { id: string; label: string }) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={
              busy ||
              catalog?.refreshing ||
              (isApiProvider(selection.provider) && !apiConnection?.configured)
            }
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                setSettings(
                  await window.pagi.intelligence({
                    action:
                      selection.provider === "lmstudio"
                        ? "lmstudio-refresh"
                        : selection.provider === "openai-codex"
                          ? "chatgpt-models-refresh"
                          : "api-models-refresh",
                    provider: selection.provider,
                  }),
                );
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {selection.provider === "lmstudio"
              ? uiText("Refresh local models")
              : selection.provider === "openai-codex"
                ? uiText("Refresh ChatGPT models")
                : uiText("Refresh models")}
          </button>
          {catalog?.error && <span role="status">{uiText(catalog.error)}</span>}
          <label>
            {uiText("Thinking effort")}
            <select
              aria-label={uiText("Thinking effort")}
              value={thread.reasoning ?? ""}
              disabled={
                busy ||
                !reasoningLevels(selection).length ||
                ["working", "waiting", "blocked"].includes(thread.state)
              }
              onChange={async (event) => {
                setBusy(true);
                setError("");
                try {
                  onChange(
                    await window.pagi.intelligence({
                      action: "select-thread-reasoning",
                      workspaceId,
                      threadId: thread.id,
                      reasoning: event.target.value,
                    }),
                  );
                } catch (error) {
                  setError(errorMessage(error));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <option value="">{uiText("Model default")}</option>
              {reasoningLevels(selection).map((level) => (
                <option key={level} value={level}>
                  {
                    {
                      off: uiText("Off"),
                      minimal: uiText("Minimal"),
                      low: uiText("Low"),
                      medium: uiText("Medium"),
                      high: uiText("High"),
                      xhigh: uiText("Extra high"),
                      max: uiText("Maximum"),
                    }[level]
                  }
                </option>
              ))}
            </select>
            <span className="caption">
              {selection.provider === "lmstudio"
                ? uiText("Configure thinking on your local server.")
                : reasoningLevels(selection).length
                  ? uiText("More thinking can take longer and use more tokens.")
                  : uiText("This model uses its default thinking settings.")}
            </span>
          </label>
          {thread.pendingSelection && (
            <span className="caption" role="status">
              {uiText("Applies to the next message")}
            </span>
          )}
          {error && <span role="alert">{error}</span>}
        </div>
        <p className="caption">
          {uiText("For this agent window. Changes apply to the next message.")}
        </p>
      </div>
    </div>
  );
}
