import { t as uiText, locale } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import type {
  LibrarySnapshot,
  LibraryScope,
  Skill,
  SkillProposal,
} from "../../../shared/agent-library";
import "./AgentLibrary.css";

type Tab = "Skills" | "Memory" | "Connections" | "Usage";
type Editor = {
  name: string;
  description: string;
  content: string;
  scope: LibraryScope;
  proposalId?: string;
  references?: Record<string, string>;
};
const emptyEditor: Editor = {
  name: "",
  description: "",
  content: "",
  scope: "global",
};
export function AgentLibrary({ workspaceId }: { workspaceId: string }) {
  const [tab, setTab] = useState<Tab>("Skills"),
    [snapshot, setSnapshot] = useState<LibrarySnapshot | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [editor, setEditor] = useState<Editor | null>(null),
    [memoryQuery, setMemoryQuery] = useState(""),
    [note, setNote] = useState(""),
    [provider, setProvider] = useState<"github" | "dropbox">("github"),
    [token, setToken] = useState(""),
    [resource, setResource] = useState(""),
    [write, setWrite] = useState(false),
    [monthly, setMonthly] = useState(""),
    [task, setTask] = useState("");
  const request = (payload: Record<string, unknown>) =>
    window.pagi.intelligence({
      action: "library",
      workspaceId,
      payload,
    } as any);
  async function refresh() {
    const data = (await request({ op: "snapshot" })) as LibrarySnapshot;
    setSnapshot(data);
    setMonthly(data.budgets.monthly?.toString() ?? "");
    setTask(data.budgets.task?.toString() ?? "");
  }
  useEffect(() => {
    setSnapshot(null);
    setEditor(null);
    setError("");
    setToken("");
    let cancelled = false;
    request({ op: "snapshot" })
      .then((data) => {
        if (!cancelled) {
          const value = data as LibrarySnapshot;
          setSnapshot(value);
          setMonthly(value.budgets.monthly?.toString() ?? "");
          setTask(value.budgets.task?.toString() ?? "");
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e.message ?? e));
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);
  async function act(
    payload: Record<string, unknown>,
    message = uiText("Saved"),
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(payload);
      await refresh();
      setNotice(message);
      return true;
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : uiText("The change could not be saved"),
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  const edit = (skill: Skill | SkillProposal) =>
    setEditor({
      name: skill.name,
      description: skill.description,
      content: skill.content,
      scope: skill.scope,
      ...("createdAt" in skill ? { proposalId: skill.id } : {}),
    });
  async function importFolder(files: FileList | null) {
    if (!files) return;
    try {
      const all = [...files];
      const skill = all.find((f) => f.name === "SKILL.md");
      if (!skill || skill.size > 64000)
        throw new Error(
          uiText("Choose a skill folder containing SKILL.md (up to 64 KB)"),
        );
      const base = skill.webkitRelativePath.slice(0, -"SKILL.md".length);
      const content = await skill.text();
      const references: Record<string, string> = {};
      let total = content.length;
      for (const file of all) {
        const path = file.webkitRelativePath.slice(base.length);
        if (
          !file.webkitRelativePath.startsWith(base) ||
          !path.startsWith("references/")
        )
          continue;
        if (file.size > 32000 || Object.keys(references).length >= 10)
          throw new Error(
            uiText("Import at most 10 reference text files, each up to 32 KB"),
          );
        const body = await file.text();
        total += body.length;
        if (total > 100000)
          throw new Error(
            uiText("Skill and references must be smaller than 100 KB"),
          );
        references[path] = body;
      }
      setEditor({
        ...emptyEditor,
        name:
          /^name:\s*["']?([a-z0-9-]+)/m.exec(content)?.[1] ?? "imported-skill",
        content,
        references,
      });
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : uiText("Skill folder could not be imported"),
      );
    }
  }
  return (
    <div className="agent-library">
      <div
        role="tablist"
        aria-label={uiText("Agent settings")}
        className="agent-library-tabs"
      >
        {(["Skills", "Memory", "Connections", "Usage"] as Tab[]).map((name) => (
          <button
            key={name}
            role="tab"
            aria-selected={tab === name}
            onClick={() => {
              setTab(name);
              setNotice("");
              setError("");
            }}
          >
            {uiText(name)}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="agent-library-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="agent-library-notice">
          {notice}
        </p>
      )}
      {!snapshot ? (
        <p>{uiText("Loading agent settings…")}</p>
      ) : (
        <div role="tabpanel" aria-label={tab}>
          {tab === "Skills" && (
            <>
              <p>
                {uiText(
                  "Reusable instructions work with every model. Skills are shared across projects by default. The agent asks before using them; pinning makes a skill easier to find.",
                )}
              </p>
              <div className="agent-library-actions">
                <button
                  disabled={busy}
                  onClick={() => setEditor({ ...emptyEditor })}
                >
                  {uiText("Create skill")}
                </button>
                <label className="agent-library-import">
                  {uiText("Import SKILL.md")}
                  <input
                    type="file"
                    accept=".md,text/markdown,text/plain"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 64000) {
                        setError(
                          uiText("Choose a SKILL.md smaller than 64 KB"),
                        );
                        return;
                      }
                      try {
                        const content = await file.text(),
                          name =
                            /^name:\s*["']?([a-z0-9-]+)/m.exec(content)?.[1] ??
                            "imported-skill";
                        setEditor({ ...emptyEditor, name, content });
                      } catch {
                        setError(uiText("The skill could not be opened"));
                      }
                      e.target.value = "";
                    }}
                  />
                </label>
                <label className="agent-library-import">
                  {uiText("Import skill folder")}
                  <input
                    type="file"
                    multiple
                    {...({ webkitdirectory: "" } as any)}
                    onChange={(e) => {
                      void importFolder(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              {!!snapshot.proposals.length && (
                <section>
                  <h3>{uiText("Drafts awaiting your review")}</h3>
                  {snapshot.proposals.map((p) => (
                    <article
                      className="agent-library-card agent-library-review"
                      key={p.id}
                    >
                      <strong>{p.name}</strong>
                      <p>{p.description}</p>
                      <button onClick={() => edit(p)}>
                        {uiText("Review and edit")}
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          act(
                            { op: "skill-proposal-dismiss", id: p.id },
                            uiText("Draft dismissed"),
                          )
                        }
                      >
                        {uiText("Dismiss")}
                      </button>
                    </article>
                  ))}
                </section>
              )}
              {editor && (
                <form
                  className="agent-library-editor"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (
                      await act(
                        { op: "skill-save", ...editor },
                        uiText("Skill saved"),
                      )
                    )
                      setEditor(null);
                  }}
                >
                  <h3>
                    {editor.proposalId
                      ? uiText("Review proposed skill")
                      : uiText("Skill editor")}
                  </h3>
                  <label>
                    {uiText("Name")}
                    <input
                      required
                      pattern="[a-z0-9][a-z0-9-]{0,63}"
                      placeholder="brand-guidelines"
                      value={editor.name}
                      onChange={(e) =>
                        setEditor({ ...editor, name: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    {uiText("Description")}
                    <input
                      maxLength={300}
                      value={editor.description}
                      onChange={(e) =>
                        setEditor({ ...editor, description: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    {uiText("Available in")}
                    <select
                      value={editor.scope}
                      onChange={(e) =>
                        setEditor({
                          ...editor,
                          scope: e.target.value as LibraryScope,
                        })
                      }
                    >
                      <option value="global">{uiText("All projects")}</option>
                      <option value="workspace">
                        {uiText("Only this project")}
                      </option>
                    </select>
                  </label>
                  <label>
                    {uiText("Instructions (Markdown)")}
                    <textarea
                      required
                      rows={12}
                      maxLength={64000}
                      value={editor.content}
                      onChange={(e) =>
                        setEditor({ ...editor, content: e.target.value })
                      }
                    />
                  </label>
                  <p>
                    {uiText(
                      "Saved as SKILL.md. Relative Markdown links to text files in the skill’s references folder are included when the skill is used. A project skill with the same name overrides the global skill.",
                    )}
                  </p>
                  {editor.references &&
                    Object.entries(editor.references).map(([path, body]) => (
                      <details key={path}>
                        <summary>{path}</summary>
                        <textarea
                          rows={5}
                          value={body}
                          onChange={(e) =>
                            setEditor({
                              ...editor,
                              references: {
                                ...editor.references,
                                [path]: e.target.value,
                              },
                            })
                          }
                        />
                      </details>
                    ))}
                  <div className="agent-library-actions">
                    <button disabled={busy} type="submit">
                      {uiText("Save skill")}
                    </button>
                    <button type="button" onClick={() => setEditor(null)}>
                      {uiText("Cancel")}
                    </button>
                  </div>
                </form>
              )}
              {!snapshot.skills.length && !editor && (
                <p className="agent-library-empty">
                  {uiText(
                    "No skills yet. Create one or ask the agent to draft a reusable workflow.",
                  )}
                </p>
              )}
              {snapshot.skills.map((s) => (
                <article key={s.id} className="agent-library-card">
                  <div className="agent-library-row">
                    <strong>{s.name}</strong>
                    <span>
                      {s.scope === "global"
                        ? uiText("All projects")
                        : uiText("This project")}
                      {s.overridesGlobal ? uiText(" · Overrides global") : ""}
                    </span>
                  </div>
                  <p>{s.description}</p>
                  <div className="agent-library-actions">
                    <label>
                      <input
                        type="checkbox"
                        checked={s.pinned}
                        disabled={busy}
                        onChange={(e) =>
                          act({
                            op: "skill-preference",
                            name: s.name,
                            pinned: e.target.checked,
                            disabled: s.disabled,
                          })
                        }
                      />{" "}
                      {uiText("Pin")}
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={s.disabled}
                        disabled={busy}
                        onChange={(e) =>
                          act({
                            op: "skill-preference",
                            name: s.name,
                            pinned: s.pinned,
                            disabled: e.target.checked,
                          })
                        }
                      />{" "}
                      {uiText("Disable here")}
                    </label>
                    <button onClick={() => edit(s)}>{uiText("Edit")}</button>
                    <button
                      disabled={busy}
                      onClick={() => {
                        if (
                          window.confirm(
                            uiText(
                              "Delete {0} from {1}?",
                              s.name,
                              s.scope === "global"
                                ? uiText("all projects")
                                : uiText("this project"),
                            ),
                          )
                        )
                          void act(
                            {
                              op: "skill-delete",
                              name: s.name,
                              scope: s.scope,
                            },
                            uiText("Skill deleted"),
                          );
                      }}
                    >
                      {uiText("Delete")}
                    </button>
                  </div>
                  <details>
                    <summary>{uiText("File location")}</summary>
                    <code>{s.path}</code>
                  </details>
                </article>
              ))}
            </>
          )}
          {tab === "Memory" && (
            <>
              <p>
                {uiText(
                  "Context stays inside this project. Disconnecting a source removes its remembered content from future requests; original chats and files remain. Forgetting an item also prevents that saved conversation item from being learned again.",
                )}
              </p>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (
                    await act(
                      { op: "memory-note", text: note },
                      uiText("Project note remembered"),
                    )
                  )
                    setNote("");
                }}
              >
                <label>
                  {uiText("Remember something in this project")}
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={3}
                    required
                  />
                </label>
                <div className="agent-library-actions">
                  <button disabled={busy || !note.trim()} type="submit">
                    {uiText("Remember in project")}
                  </button>
                  <button
                    disabled={busy || !note.trim()}
                    type="button"
                    onClick={async () => {
                      if (
                        await act(
                          { op: "preference-add", text: note },
                          uiText("Global preference saved"),
                        )
                      )
                        setNote("");
                    }}
                  >
                    {uiText("Save as global preference")}
                  </button>
                </div>
              </form>
              <label>
                {uiText("Search project memory")}
                <input
                  type="search"
                  value={memoryQuery}
                  onChange={(e) => setMemoryQuery(e.target.value)}
                  placeholder={uiText("Find remembered context")}
                />
              </label>
              <div className="agent-library-row">
                <span>
                  {snapshot.memories.length}
                  {" " + uiText("remembered items")}
                </span>
                <button
                  disabled={busy || !snapshot.memories.length}
                  onClick={() => {
                    if (
                      window.confirm(
                        uiText(
                          "Forget all remembered context in this project? Chats and files will remain.",
                        ),
                      )
                    )
                      void act(
                        { op: "memory-clear" },
                        uiText("Project memory cleared"),
                      );
                  }}
                >
                  {uiText("Forget project memory")}
                </button>
              </div>
              {snapshot.memories
                .filter((m) =>
                  m.text.toLowerCase().includes(memoryQuery.toLowerCase()),
                )
                .map((m) => (
                  <article className="agent-library-card" key={m.id}>
                    <small>
                      {uiText(m.kind)} · {m.sourceId} ·{" "}
                      {new Date(m.createdAt).toLocaleDateString(locale())}
                    </small>
                    <p className="agent-library-memory">{m.text}</p>
                    <button
                      disabled={busy}
                      onClick={() =>
                        act(
                          { op: "memory-forget", id: m.id },
                          uiText("Forgotten"),
                        )
                      }
                    >
                      {uiText("Forget")}
                    </button>
                  </article>
                ))}
              <h3>{uiText("Global preferences")}</h3>
              <p>
                {uiText(
                  "Only preferences you explicitly save here are shared across projects.",
                )}
              </p>
              {snapshot.preferences.map((m) => (
                <article className="agent-library-card" key={m.id}>
                  <p>{m.text}</p>
                  <button
                    disabled={busy}
                    onClick={() =>
                      act(
                        { op: "preference-delete", id: m.id },
                        uiText("Global preference removed"),
                      )
                    }
                  >
                    {uiText("Remove")}
                  </button>
                </article>
              ))}
            </>
          )}
          {tab === "Connections" && (
            <>
              <p>
                {uiText(
                  "Connect accounts once for the app, then grant each project specific resources. Tokens are encrypted by macOS and never included in agent requests.",
                )}
              </p>
              <div className="agent-library-connections">
                {snapshot.connections.map((c) => (
                  <article className="agent-library-card" key={c.provider}>
                    <strong>
                      {c.provider === "github" ? "GitHub" : "Dropbox"}
                    </strong>
                    <p>
                      {c.configured
                        ? uiText("Token saved")
                        : uiText("Not connected")}
                      {!c.secureStorage
                        ? uiText(" · Secure storage unavailable")
                        : ""}
                    </p>
                    {c.configured && (
                      <div className="agent-library-actions">
                        <button
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setError("");
                            try {
                              const r = (await request({
                                op: "connection-verify",
                                provider: c.provider,
                              })) as any;
                              setNotice(
                                uiText(
                                  "Connected{0}",
                                  r.account ? uiText(" as {0}", r.account) : "",
                                ),
                              );
                            } catch (e) {
                              setError(
                                e instanceof Error
                                  ? e.message
                                  : uiText("Connection could not be verified"),
                              );
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          {uiText("Check connection")}
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                uiText(
                                  "Disconnect {0} for all projects? Related memory will be forgotten.",
                                  c.provider,
                                ),
                              )
                            )
                              void act(
                                {
                                  op: "connection-disconnect",
                                  provider: c.provider,
                                },
                                uiText("Disconnected"),
                              );
                          }}
                        >
                          {uiText("Disconnect")}
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const value = token;
                  setToken("");
                  await act(
                    { op: "connection-save", provider, token: value },
                    uiText(
                      "Token securely saved. Use Check connection to verify it.",
                    ),
                  );
                }}
              >
                <h3>{uiText("Connect an account")}</h3>
                <label>
                  {uiText("Service")}
                  <select
                    value={provider}
                    onChange={(e) => {
                      setProvider(e.target.value as typeof provider);
                      setToken("");
                      setResource("");
                      setWrite(false);
                    }}
                  >
                    <option value="github">GitHub</option>
                    <option value="dropbox">Dropbox</option>
                  </select>
                </label>
                <label>
                  {provider === "github"
                    ? uiText("Personal access token")
                    : uiText("Dropbox access token")}
                  <input
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    required
                  />
                </label>
                <p>
                  {provider === "github"
                    ? uiText(
                        "Use a fine-grained GitHub token scoped to the repositories you choose, with Contents access and Pull requests access if needed.",
                      )
                    : uiText(
                        "Use a Dropbox app access token with files.metadata.read and files.content.read. Expired tokens must be replaced here.",
                      )}
                </p>
                <button
                  disabled={
                    busy ||
                    !token ||
                    !snapshot.connections.find((c) => c.provider === provider)
                      ?.secureStorage
                  }
                >
                  {uiText("Save token")}
                </button>
              </form>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (
                    await act(
                      { op: "connection-grant", provider, resource, write },
                      uiText("Project access granted"),
                    )
                  )
                    setResource("");
                }}
              >
                <h3>{uiText("Allow access in this project")}</h3>
                <label>
                  {provider === "github"
                    ? uiText("GitHub repository")
                    : uiText("Dropbox folder")}
                  <input
                    value={resource}
                    placeholder={
                      provider === "github"
                        ? "owner/repository"
                        : "/Project folder (or / for all files)"
                    }
                    onChange={(e) => setResource(e.target.value)}
                    required
                  />
                </label>
                {provider === "github" && (
                  <label>
                    <input
                      type="checkbox"
                      checked={write}
                      onChange={(e) => setWrite(e.target.checked)}
                    />{" "}
                    {uiText("Allow proposed writes with review")}
                  </label>
                )}
                <button
                  disabled={
                    busy ||
                    !snapshot.connections.find((c) => c.provider === provider)
                      ?.configured
                  }
                >
                  {uiText("Grant access")}
                </button>
              </form>
              <p>
                {uiText(
                  "GitHub: read files and folders; create or update one file per commit; create pull requests. Every write requires exact review. File deletion and pull request merges require review of the exact revision. Cloning and local Git are not included. Dropbox: read folders and text files only.",
                )}
              </p>
              {snapshot.grants.map((g) => (
                <article
                  key={`${g.provider}:${g.resource}`}
                  className="agent-library-card"
                >
                  <strong>
                    {g.provider} · {g.resource || uiText("All files")}
                  </strong>
                  <p>
                    {g.write
                      ? uiText("Read and propose writes")
                      : uiText("Read only")}
                  </p>
                  <button
                    disabled={busy}
                    onClick={() =>
                      act(
                        {
                          op: "connection-revoke",
                          provider: g.provider,
                          resource: g.resource,
                        },
                        uiText("Access removed and related memory forgotten"),
                      )
                    }
                  >
                    {uiText("Remove project access")}
                  </button>
                </article>
              ))}
              <h3>{uiText("GitHub changes")}</h3>
              {!snapshot.pendingWrites.length && (
                <p>
                  {uiText(
                    "No proposed changes. Ask the agent to prepare a commit or pull request.",
                  )}
                </p>
              )}
              {snapshot.pendingWrites.map((p) => (
                <article
                  key={p.id}
                  className="agent-library-card agent-library-review"
                >
                  <strong>
                    {p.operation.kind === "file"
                      ? uiText("File commit")
                      : p.operation.kind === "pull-request"
                        ? uiText("Pull request")
                        : p.operation.kind === "delete-file"
                          ? uiText("Delete file")
                          : uiText("Merge pull request")}{" "}
                    · {p.operation.repo}
                  </strong>
                  <p>
                    {p.status === "review"
                      ? uiText("Review required before sending")
                      : p.status === "uncertain"
                        ? uiText(
                            "Outcome uncertain. Check GitHub before preparing another change.",
                          )
                        : p.status}
                  </p>
                  <details open={p.status === "review"}>
                    <summary>{uiText("Exact change")}</summary>
                    <pre>{JSON.stringify(p.operation, null, 2)}</pre>
                  </details>
                  {p.reviewingInChat && (
                    <p>
                      {uiText(
                        "Answer the active review question in the conversation.",
                      )}
                    </p>
                  )}
                  {p.status === "review" && !p.reviewingInChat && (
                    <div className="agent-library-actions">
                      <button
                        disabled={busy}
                        onClick={() =>
                          act(
                            { op: "connection-confirm", id: p.id },
                            uiText("Change sent to GitHub"),
                          )
                        }
                      >
                        {uiText("Approve and send")}
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          act(
                            { op: "connection-reject", id: p.id },
                            uiText("Change rejected"),
                          )
                        }
                      >
                        {uiText("Reject")}
                      </button>
                    </div>
                  )}
                  {p.result?.url && <p>{p.result.url}</p>}
                </article>
              ))}
            </>
          )}
          {tab === "Usage" && (
            <>
              <p>
                {uiText(
                  "Estimated usage from this app. Provider bills may include other apps. Budgets warn only and never stop work.",
                )}
              </p>
              <div className="agent-library-totals">
                <span>
                  <strong>
                    {(
                      snapshot.usage.inputTokens + snapshot.usage.outputTokens
                    ).toLocaleString(locale())}
                  </strong>{" "}
                  {uiText("tokens")}
                </span>
                <span>
                  <strong>${snapshot.usage.cost.toFixed(4)}</strong>
                  {" " + uiText("estimated USD")}
                </span>
              </div>
              {snapshot.usage.unpriced > 0 && (
                <p>
                  {snapshot.usage.unpriced}
                  {" " + uiText("usage records do not include a price.")}
                </p>
              )}
              {snapshot.usage.warnings.map((w) => (
                <p role="status" className="agent-library-review" key={w}>
                  {w}
                </p>
              ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(
                    { op: "budgets", monthly, task },
                    uiText("Warning budgets saved"),
                  );
                }}
              >
                <label>
                  {uiText("Monthly app budget (USD)")}
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder={uiText("No budget")}
                    value={monthly}
                    onChange={(e) => setMonthly(e.target.value)}
                  />
                </label>
                <label>
                  {uiText("Per-conversation budget (USD)")}
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder={uiText("No budget")}
                    value={task}
                    onChange={(e) => setTask(e.target.value)}
                  />
                </label>
                <button disabled={busy}>
                  {uiText("Save warning budgets")}
                </button>
              </form>
              <h3>{uiText("By provider")}</h3>
              <table>
                <thead>
                  <tr>
                    <th>{uiText("Provider")}</th>
                    <th>{uiText("Tokens")}</th>
                    <th>{uiText("Estimated USD")}</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(snapshot.usage.byProvider).map(
                    ([name, row]) => (
                      <tr key={name}>
                        <td>{name}</td>
                        <td>{row.tokens.toLocaleString(locale())}</td>
                        <td>${row.cost.toFixed(4)}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
              <h3>{uiText("By project")}</h3>
              <table>
                <thead>
                  <tr>
                    <th>{uiText("Project")}</th>
                    <th>{uiText("Tokens")}</th>
                    <th>{uiText("Estimated USD")}</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(snapshot.usage.byWorkspace).map(
                    ([name, row]) => (
                      <tr key={name}>
                        <td>
                          {name === workspaceId ? uiText("This project") : name}
                        </td>
                        <td>{row.tokens.toLocaleString(locale())}</td>
                        <td>${row.cost.toFixed(4)}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}
