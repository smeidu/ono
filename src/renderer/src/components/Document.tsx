import { t as uiText, locale } from "../../../shared/i18n";
import { fileMediaType } from "../../../shared/file-preview";
import { FilePreview } from "./FilePreview";
import { IconButton } from "./IconButton";
import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { BrowserWindowState } from "../../../shared/contracts";
import { documentLink } from "../../../shared/document-links";
import { websiteURL } from "../../../shared/persistence";
import { useOS } from "../os/store";
import { documentGuards } from "../os/close";
import { Icon } from "./Icon";
export function LocalImage({
  src,
  alt,
  source,
  workspaceId,
  token,
}: {
  src?: string;
  alt?: string;
  source: string;
  workspaceId: string;
  token: string;
}) {
  const [image, setImage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setImage("");
    setError("");
    if (src && /^https?:/i.test(src) && websiteURL(src)) {
      setImage(src);
      return;
    }
    const link = documentLink(source, src ?? "");
    if (!link) {
      setError(uiText("Image unavailable"));
      return;
    }
    window.pagi
      .folder({ action: "read", workspaceId, token, path: link.path })
      .then((f) => {
        if (alive) {
          if (f.image) setImage(f.image);
          else setError(uiText("Unsupported image format"));
        }
      })
      .catch(() => {
        if (alive) setError(uiText("Image unavailable"));
      });
    return () => {
      alive = false;
    };
  }, [src, source, workspaceId, token]);
  return image ? (
    <img src={image} alt={alt ?? ""} />
  ) : (
    <span className="image-placeholder">
      {alt || uiText("Image")} · {error || uiText("Loading…")}
    </span>
  );
}
function headingIds() {
  return (tree: any) => {
    const counts = new Map<string, number>();
    const label = (node: any): string =>
      node.type === "text"
        ? node.value
        : (node.children ?? []).map(label).join("");
    const visit = (node: any) => {
      if (/^h[1-6]$/.test(node.tagName ?? "")) {
        const base = label(node)
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_ -]/gu, "")
          .replace(/ /g, "-");
        const n = counts.get(base) ?? 0;
        counts.set(base, n + 1);
        node.properties = { ...node.properties, id: base + (n ? `-${n}` : "") };
      }
      (node.children ?? []).forEach(visit);
    };
    visit(tree);
  };
}
export function Document({ item }: { item: BrowserWindowState }) {
  return fileMediaType(item.refId ?? "") ? (
    <MediaDocument item={item} />
  ) : (
    <TextDocument item={item} />
  );
}
function MediaDocument({ item }: { item: BrowserWindowState }) {
  const [token, setToken] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    window.pagi
      .folder({ action: "info", workspaceId: item.workspaceId })
      .then((g) => {
        if (alive) setToken(g?.token);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [item.workspaceId]);
  return (
    <div className="document-content media-document">
      <div className="document-toolbar">
        <Icon name="file" />
        <strong>{item.title}</strong>
        <span className="toolbar-spacer" />
        <button
          onClick={() =>
            void window.pagi
              .folder({
                action: "reveal",
                workspaceId: item.workspaceId,
                token,
                path: item.refId,
              })
              .catch((e) => setError(String(e)))
          }
        >
          {uiText("Show in Finder")}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {token && (
        <FilePreview
          workspaceId={item.workspaceId}
          token={token}
          path={item.refId!}
        />
      )}
    </div>
  );
}
function TextDocument({ item }: { item: BrowserWindowState }) {
  const path = item.refId ?? "";
  const markdown = /\.(md|markdown)$/i.test(path);
  const [root, setRoot] = useState<{ token: string } | null>(null);
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [hash, setHash] = useState<string | null>(null);
  const [picture, setPicture] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [revisions, setRevisions] = useState<{ id: string; date: string }[]>(
    [],
  );
  const [prompt, setPrompt] = useState(false);
  const pending = useRef<{
    promise: Promise<boolean>;
    resolve: (value: boolean) => void;
  } | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const source = useRef<HTMLTextAreaElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const dirty = loaded && text !== savedText;
  const [rememberedMode] = useState<"edit" | "preview">(() => {
    try {
      return localStorage.getItem(
        `document-mode:${item.workspaceId}:${path}`,
      ) === "edit"
        ? "edit"
        : "preview";
    } catch {
      return "preview";
    }
  });
  const mode = markdown ? (item.documentMode ?? rememberedMode) : "edit";
  useEffect(() => {
    try {
      localStorage.setItem(`document-mode:${item.workspaceId}:${path}`, mode);
    } catch {}
  }, [mode, item.workspaceId, path]);
  const call = (action: string, extra = {}) =>
    window.pagi.folder({
      workspaceId: item.workspaceId,
      token: root?.token,
      action,
      path,
      ...extra,
    });
  const notify = () =>
    window.dispatchEvent(new Event("workspace-files-changed"));
  async function load(grant = root) {
    if (!grant) return;
    const f = await window.pagi.folder({
      workspaceId: item.workspaceId,
      token: grant.token,
      action: "read",
      path,
    });
    setText(f.text ?? "");
    setSavedText(f.text ?? "");
    setHash(f.hash);
    setPicture(f.image ?? "");
    setLoaded(true);
    setRevisions(
      await window.pagi.folder({
        workspaceId: item.workspaceId,
        token: grant.token,
        action: "revisions",
        path,
      }),
    );
  }
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const g = await call("info");
        if (!alive) return;
        setRoot(g);
        await load(g);
      } catch (e) {
        if (alive) setError(String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [item.id]);
  async function save(): Promise<boolean> {
    if (saving.current) return saving.current;
    if (!loaded || picture) return false;
    const draft = text;
    setBusy(true);
    setError("");
    saving.current = (async () => {
      try {
        const result = await call("write", { text: draft, expected: hash });
        setHash(result.hash);
        setSavedText(draft);
        setStatus(uiText("Saved"));
        notify();
        try {
          setRevisions(await call("revisions"));
        } catch {
          setStatus(uiText("Saved. Revision list could not be refreshed."));
        }
        return true;
      } catch (e) {
        setError(String(e));
        return false;
      } finally {
        setBusy(false);
        saving.current = null;
      }
    })();
    return saving.current;
  }
  const latest = useRef({ dirty, save });
  latest.current = { dirty, save };
  useEffect(() => {
    documentGuards.set(item.id, async (options) => {
      if (saving.current && !(await saving.current)) return false;
      if (!latest.current.dirty) return true;
      if (options?.allowFocus === false) return false;
      if (pending.current) return pending.current.promise;
      const os = useOS.getState();
      os.switchWorkspace(item.workspaceId);
      os.focus(item.id);
      let resolve!: (v: boolean) => void;
      const promise = new Promise<boolean>((r) => {
        resolve = r;
      });
      pending.current = { promise, resolve };
      setPrompt(true);
      return promise;
    });
    return () => {
      documentGuards.delete(item.id);
      pending.current?.resolve(false);
    };
  }, [item.id, item.workspaceId]);
  function resolvePrompt(value: boolean) {
    setPrompt(false);
    pending.current?.resolve(value);
    pending.current = null;
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const os = useOS.getState(),
        ws = os.workspaces.find((w) => w.id === os.activeWorkspaceId);
      if (
        ws?.windows[ws.focusIndex]?.id === item.id &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "s"
      ) {
        e.preventDefault();
        void latest.current.save();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [item.id]);
  async function reload() {
    if (!(await documentGuards.get(item.id)!())) return;
    setError("");
    try {
      await load();
      setStatus(uiText("Reloaded from disk"));
    } catch (e) {
      setError(String(e));
    }
  }
  const follow = useCallback(
    (href: string) => {
      if (websiteURL(href)) {
        useOS.getState().open(href, item.workspaceId);
        return;
      }
      const link = documentLink(path, href);
      if (!link) {
        setError(uiText("This link is not a project file or web address."));
        return;
      }
      if (link.path === path && link.hash) {
        const target = Array.from(
          preview.current?.querySelectorAll("[id]") ?? [],
        ).find((e) => e.id === link.hash);
        target?.scrollIntoView({ block: "start" });
        return;
      }
      useOS.getState().peer(item.workspaceId, "document", link.path);
    },
    [item.workspaceId, path],
  );
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => (
        <a
          href={href}
          onClick={(e) => {
            e.preventDefault();
            follow(href ?? "");
          }}
        >
          {children}
        </a>
      ),
      img: ({ src, alt }) => (
        <LocalImage
          src={typeof src === "string" ? src : undefined}
          alt={alt}
          source={path}
          workspaceId={item.workspaceId}
          token={root?.token ?? ""}
        />
      ),
    }),
    [follow, path, item.workspaceId, root?.token],
  );
  return (
    <div className="document-content">
      <div className="document-toolbar" inert={prompt}>
        <Icon name="edit" size={18} />
        <strong title={path}>{item.title}</strong>
        <span className="document-save-status" role="status">
          {dirty
            ? uiText("Unsaved changes")
            : status || (loaded ? uiText("Saved on disk") : uiText("Loading…"))}
        </span>
        <span className="toolbar-spacer" />
        {markdown && !picture && (
          <div
            className="document-modes"
            role="group"
            aria-label={uiText("Document mode")}
          >
            <IconButton
              title={uiText("Edit Markdown")}
              aria-label={uiText("Edit Markdown")}
              aria-pressed={mode === "edit"}
              onClick={() => {
                useOS.getState().update(item.id, { documentMode: "edit" });
                requestAnimationFrame(() => source.current?.focus());
              }}
            >
              <Icon name="edit" size={17} />
            </IconButton>
            <IconButton
              title={uiText("Preview Markdown")}
              aria-label={uiText("Preview Markdown")}
              aria-pressed={mode === "preview"}
              onClick={() =>
                useOS.getState().update(item.id, { documentMode: "preview" })
              }
            >
              <Icon name="preview" size={17} />
            </IconButton>
          </div>
        )}
        {!picture && (
          <button
            className="document-save"
            disabled={!loaded || busy || !dirty}
            onClick={() => void save()}
          >
            {uiText("Save") + " "}
            <kbd>⌘S</kbd>
          </button>
        )}
        <details className="folder-menu">
          <summary
            aria-label={uiText("Document actions")}
            data-tooltip="Show document actions"
          >
            ···
          </summary>
          <div className="folder-menu-options">
            <button disabled={busy} onClick={() => void reload()}>
              {uiText("Reload from disk")}
            </button>
            <button
              onClick={() =>
                void call("reveal").catch((e) => setError(String(e)))
              }
            >
              {uiText("Show in Finder")}
            </button>
            {revisions.map((r) => (
              <button
                key={r.id}
                disabled={busy}
                onClick={() =>
                  void (async () => {
                    if (!(await documentGuards.get(item.id)!())) return;
                    try {
                      await call("restore", { revision: r.id, expected: hash });
                      await load();
                      notify();
                      setStatus(uiText("Revision restored"));
                    } catch (e) {
                      setError(String(e));
                    }
                  })()
                }
              >
                {uiText("Restore ·") + " "}
                {new Date(r.date).toLocaleString(locale())}
              </button>
            ))}
          </div>
        </details>
      </div>
      {error && (
        <p className="surface-error" role="alert">
          {error}
        </p>
      )}
      {loaded &&
        (picture ? (
          <div className="document-image">
            <img src={picture} alt={path} />
          </div>
        ) : (
          <div className="document-pages" inert={prompt}>
            <textarea
              ref={source}
              hidden={mode !== "edit"}
              aria-label={uiText("File contents")}
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              disabled={busy || prompt}
            />
            {markdown && (
              <div
                ref={preview}
                hidden={mode !== "preview"}
                className="markdown-preview"
              >
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  rehypePlugins={[headingIds]}
                  skipHtml
                  components={components}
                >
                  {text}
                </Markdown>
                {!text && (
                  <p className="empty-preview">
                    {uiText(
                      "This document is empty. Switch to Edit to start writing.",
                    )}
                  </p>
                )}
              </div>
            )}
          </div>
        ))}
      {prompt && (
        <div
          className="document-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={uiText("Unsaved document")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              resolvePrompt(false);
            }
            if (e.key === "Tab") {
              const buttons = Array.from(
                e.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "button:not(:disabled)",
                ),
              );
              if (e.shiftKey && document.activeElement === buttons[0]) {
                e.preventDefault();
                buttons.at(-1)?.focus();
              } else if (
                !e.shiftKey &&
                document.activeElement === buttons.at(-1)
              ) {
                e.preventDefault();
                buttons[0]?.focus();
              }
            }
          }}
        >
          <h2>
            {uiText("Save changes to") + " "}
            {item.title}?
          </h2>
          <p>{uiText("Your edits haven’t been saved to the file.")}</p>
          {error && <p className="surface-error">{error}</p>}
          <div className="surface-actions">
            <button
              autoFocus
              disabled={busy}
              onClick={() => resolvePrompt(false)}
            >
              {uiText("Cancel")}
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setText(savedText);
                resolvePrompt(true);
              }}
            >
              {uiText("Discard")}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void save().then((ok) => {
                  if (ok) resolvePrompt(true);
                })
              }
            >
              {uiText("Save")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
