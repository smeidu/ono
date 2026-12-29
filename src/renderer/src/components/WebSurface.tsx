import {
  faviconOrigin,
  faviconURLs,
  savedFavicon,
} from "../../../shared/favicons";
import { t as uiText } from "../../../shared/i18n";
import { invalidateCanvasPreview } from "../os/canvas-previews";
import { unreadTitle } from "../../../shared/browser-status";
import { usesEinkWebApp } from "../../../shared/appearance";
import { useWebsiteStyle } from "../os/website-styles";
import { openContextPrompt } from "../os/agent-prompts";
import { saveCurrent } from "../os/session";
import { AgentStatus } from "./AgentStatus";
import { OnePasswordButton } from "./OnePassword";
import { focusOnePassword } from "../os/onepassword";
import { IconButton } from "./IconButton";
import { effectiveView } from "../../../shared/navigation";
import { browserAddress } from "../../../shared/browser-search";
import { orfProtectedVideo } from "../../../shared/browser-external";
import { openBrowserPage } from "../os/browser-external";
import { errorMessage } from "../os/errors";
import { useEffect, useRef, useState, createElement } from "react";
import type { BrowserWindowState } from "../../../shared/contracts";
import { useOS } from "../os/store";
import { ThreadSurface, type AgentRecovery } from "./Intelligence";
import "../design/browser-chat.css";
import { Icon } from "./Icon";
export const webviews = new Map<string, Electron.WebviewTag>();
export function WebSurface({
  item,
  onAction,
  onRecovery,
}: {
  item: BrowserWindowState;
  onAction: (action: string) => void;
  onRecovery: AgentRecovery;
}) {
  const ref = useRef<Electron.WebviewTag | null>(null),
    findInput = useRef<HTMLInputElement | null>(null),
    initialURL = useRef(item.url),
    crashed = useRef(false),
    lastURL = useRef(item.url);
  const [generation, setGeneration] = useState(0);
  const [openingChat, setOpeningChat] = useState(false);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [mediaDismissed, setMediaDismissed] = useState(false);
  const [openingExternal, setOpeningExternal] = useState(false);
  useEffect(
    () =>
      window.pagi.onPopupBlocked((target) => {
        if (
          target.workspaceId === item.workspaceId &&
          target.windowId === item.id
        )
          setPopupBlocked(true);
      }),
    [item.id, item.workspaceId],
  );
  const [url, setURL] = useState(item.url),
    [editing, setEditing] = useState(item.url === "about:blank"),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [history, setHistory] = useState({ back: false, forward: false }),
    [finding, setFinding] = useState(false),
    [query, setQuery] = useState(""),
    [targetURL, setTargetURL] = useState("");
  const website = useWebsiteStyle({ ...item, url });
  const eink = useOS(
    (s) =>
      s.theme === "eink" &&
      (website.status?.configured || website.status?.available
        ? !!website.status?.enabled
        : usesEinkWebApp(url, s)),
  );
  const layout = useOS((s) => effectiveView(s));
  const selected = useOS((s) => {
    const active = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
    return (
      active?.id === item.workspaceId &&
      active.windows[active.focusIndex]?.id === item.id &&
      effectiveView(s) !== "overview" &&
      (s.navigationMode !== "canvas" || s.canvasFocusedId === item.id)
    );
  });
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    const target = { workspaceId: item.workspaceId, windowId: item.id };
    focusOnePassword(target, selected);
    return () => focusOnePassword(target, false);
  }, [selected, item.workspaceId, item.id, generation]);
  useEffect(() => {
    try {
      ref.current?.setAudioMuted(!!item.muted);
    } catch {
      /* dom-ready reapplies. */
    }
  }, [item.muted, generation]);
  useEffect(() => {
    const clear = () => {
      if (selected) useOS.getState().update(item.id, { webUnread: false });
    };
    if (document.hasFocus()) clear();
    window.addEventListener("focus", clear);
    return () => window.removeEventListener("focus", clear);
  }, [selected, item.id]);
  const update = useOS((s) => s.update),
    focus = useOS((s) => s.focus);
  const navigate = async (
    perform: (w: Electron.WebviewTag) => void | Promise<unknown>,
  ) => {
    const w = ref.current;
    if (!w) return;
    try {
      // Browser chrome is a deliberate navigation, unlike initial tab restoration.
      await window.pagi.allowDownloads(w.getWebContentsId());
      if (ref.current === w) await perform(w);
    } catch (e) {
      setError(String(e));
    }
  };
  const reload = (hard = false) => {
    void navigate((w) => {
      if (crashed.current) {
        initialURL.current = lastURL.current;
        crashed.current = false;
        setError("");
        setLoading(true);
        setGeneration((value) => value + 1);
      } else if (hard) w.reloadIgnoringCache();
      else w.reload();
    });
  };
  useEffect(() => {
    const w = ref.current!;
    const frame = w.closest<HTMLElement>(".window")!;
    const clearFullscreen = () => delete frame.dataset.pageFullscreen;
    webviews.set(item.id, w);
    const listeners: [string, EventListener][] = [];
    const on = (name: string, handler: (e: any) => void) => {
      w.addEventListener(name, handler);
      listeners.push([name, handler]);
    };
    on("enter-html-full-screen", () => {
      frame.dataset.pageFullscreen = "true";
      setTargetURL("");
    });
    on("leave-html-full-screen", clearFullscreen);
    on("update-target-url", (event: Electron.UpdateTargetUrlEvent) =>
      setTargetURL(event.url),
    );
    on("mouseleave", () => setTargetURL(""));
    const icons = new Map<string, string[]>();
    const restored = savedFavicon(item);
    if (restored.faviconOrigin && restored.faviconURL)
      icons.set(restored.faviconOrigin, [restored.faviconURL]);
    let currentOrigin = faviconOrigin(item.url),
      pendingOrigin = currentOrigin;
    const applyIcon = (origin: string | undefined, values: string[]) => {
      if (origin && values.length) icons.set(origin, values);
      while (icons.size > 12) icons.delete(icons.keys().next().value!);
      update(item.id, {
        faviconOrigin: origin,
        faviconURL: values[0],
        faviconCandidates: values,
      });
    };
    const unsubscribeIcon = window.pagi.onFavicon((event) => {
      const origin = faviconOrigin(event.pageURL);
      if (
        event.workspaceId !== item.workspaceId ||
        event.windowId !== item.id ||
        !origin ||
        origin !== faviconOrigin(w.getURL())
      )
        return;
      const cached = savedFavicon({
        url: event.pageURL,
        faviconOrigin: origin,
        faviconURL: event.dataURL,
      });
      if (cached.faviconURL) applyIcon(origin, [cached.faviconURL]);
    });
    const sync = () => {
      const origin = faviconOrigin(w.getURL());
      if (origin !== currentOrigin) {
        currentOrigin = origin;
        applyIcon(
          origin,
          origin
            ? (icons.get(origin) ?? [new URL("/favicon.ico", w.getURL()).href])
            : [],
        );
      }
      if (w.getURL()) lastURL.current = w.getURL();
      setURL(w.getURL());
      update(item.id, {
        url: w.getURL(),
        title:
          w.getURL() === "about:blank"
            ? uiText("New Browser Window")
            : w.getTitle() || uiText("New Browser Window"),
      });
      setHistory({ back: w.canGoBack(), forward: w.canGoForward() });
    };
    on("dom-ready", () => {
      const current = useOS
        .getState()
        .workspaces.find((ws) => ws.id === item.workspaceId)
        ?.windows.find((v) => v.id === item.id);
      w.setAudioMuted(!!current?.muted);
      window.pagi
        .registerGuest({
          guestId: w.getWebContentsId(),
          workspaceId: item.workspaceId,
          windowId: item.id,
        })
        .then(() => {
          if (ref.current === w)
            focusOnePassword(
              { workspaceId: item.workspaceId, windowId: item.id },
              selectedRef.current,
            );
        })
        .catch((e) => setError(String(e)));
      sync();
    });
    on("did-start-loading", () => {
      invalidateCanvasPreview(item.id);
      setLoading(true);
      setError("");
    });
    on("did-start-navigation", (e: Electron.DidStartNavigationEvent) => {
      if (e.isMainFrame) {
        update(item.id, { webNavigationId: crypto.randomUUID() });
        setTargetURL("");
        setPopupBlocked(false);
        setMediaDismissed(false);
      }
      if (e.isMainFrame && !e.isInPlace) {
        clearFullscreen();
        pendingOrigin = faviconOrigin(e.url);
        if (pendingOrigin !== currentOrigin) applyIcon(undefined, []);
      }
    });
    on("page-favicon-updated", (e: Electron.PageFaviconUpdatedEvent) => {
      const origin = faviconOrigin(w.getURL()),
        values = faviconURLs(e.favicons);
      if (!origin || pendingOrigin !== origin || !values.length) return;
      const decoded = icons
        .get(origin)
        ?.find((value) => value.startsWith("data:image/png;base64,"));
      applyIcon(origin, [
        ...new Set([
          ...(decoded ? [decoded] : []),
          ...values,
          new URL("/favicon.ico", w.getURL()).href,
        ]),
      ]);
    });
    on("did-stop-loading", () => {
      invalidateCanvasPreview(item.id);
      setLoading(false);
      sync();
    });
    on("did-navigate-in-page", () => {
      sync();
      invalidateCanvasPreview(item.id);
    });
    const unread = () =>
      update(item.id, {
        webUnread:
          unreadTitle(w.getTitle(), w.getURL()) > 0 &&
          !(selectedRef.current && document.hasFocus()),
      });
    on("page-title-updated", () => {
      sync();
      unread();
    });
    on("did-stop-loading", unread);
    on("did-fail-load", (e) => {
      if (e.errorCode !== -3 && e.isMainFrame) {
        setError(
          uiText(
            "{0}. Try reloading or open another address.",
            e.errorDescription,
          ),
        );
        setLoading(false);
      }
    });
    on("render-process-gone", () => {
      clearFullscreen();
      setTargetURL("");
      crashed.current = true;
      setLoading(false);
      setError(uiText("This page stopped responding. Reload to restore it."));
    });
    on("ipc-message", (e) => {
      if (e.channel === "pagi:focus") {
        const s = useOS.getState();
        const active = s.workspaces.find((ws) => ws.id === s.activeWorkspaceId);
        if (
          s.activeWorkspaceId === item.workspaceId &&
          effectiveView(s) !== "overview" &&
          (s.navigationMode !== "canvas" || s.canvasFocusedId === item.id) &&
          !s.sidebarDrawerOpen &&
          (s.navigationMode !== "sidebar" ||
            active?.windows[active.focusIndex]?.id === item.id)
        ) {
          focus(item.id);
          update(item.id, { webUnread: false });
          // The trusted pointer event already focuses the guest and places its
          // caret. Blurring/re-focusing here destroys native text selection.
        }
      }
      if (
        e.channel === "pagi:stripe-pan" &&
        (selectedRef.current || e.args[0] === false)
      ) {
        window.dispatchEvent(
          new CustomEvent("ono-stripe-pan", { detail: e.args[0] === true }),
        );
      }
      if (e.channel === "pagi:key" && e.args[0]?.phase === "keydown") {
        const state = useOS.getState();
        const active = state.workspaces.find(
          (v) => v.id === state.activeWorkspaceId,
        );
        if (active?.windows[active.focusIndex]?.id !== item.id) return;
        onAction(e.args[0].action);
      }
      if (e.channel === "pagi:escape-request") {
        const s = useOS.getState(),
          ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
        if (ws?.windows[ws.focusIndex]?.id === item.id) onAction("escape");
      }
    });
    const handle = (e: Event) => {
      const action = (e as CustomEvent).detail;
      if (action === "url") {
        setEditing(true);
        setTimeout(
          () =>
            document
              .querySelector<HTMLInputElement>(`[data-url="${item.id}"]`)
              ?.select(),
          0,
        );
      }
      if (action === "find") {
        setFinding(true);
        // The bar may already be open while keyboard focus is in the page.
        setTimeout(() => findInput.current?.select(), 0);
      }
      if (action === "escape") {
        setEditing(false);
        setFinding(false);
        w.stopFindInPage("clearSelection");
      }
      if (action === "back" && w.canGoBack()) void navigate((w) => w.goBack());
      if (action === "forward" && w.canGoForward())
        void navigate((w) => w.goForward());
      if (action === "reload") reload();
      if (action === "hard-reload") reload(true);
    };
    frame.addEventListener("browser-action", handle);
    return () => {
      unsubscribeIcon();
      clearFullscreen();
      listeners.forEach(([name, fn]) => w.removeEventListener(name, fn));
      webviews.delete(item.id);
      frame.removeEventListener("browser-action", handle);
    };
  }, [item.id, generation]);
  useEffect(() => {
    const w = ref.current;
    if (!selected && w?.closest<HTMLElement>("[data-page-fullscreen]"))
      void w
        .executeJavaScript(
          "document.fullscreenElement && document.exitFullscreen()",
        )
        .catch(() => {});
  }, [selected]);
  useEffect(() => {
    const w = ref.current;
    if (!w) return;
    const send = () => {
      try {
        w.send("pagi:context", {
          escapeOwned: editing || finding,
          stripePan: layout === "half" && !editing && !finding,
        });
      } catch {
        /* guest not ready yet */
      }
    };
    w.addEventListener("dom-ready", send);
    send();
    return () => {
      w.removeEventListener("dom-ready", send);
    };
  }, [editing, finding, generation, layout]);
  useEffect(() => setTargetURL(""), [layout]);
  let host = uiText("New window");
  try {
    host =
      new URL(url).hostname.replace(/^www\./, "") ||
      uiText("Search or enter address");
  } catch {}
  return (
    <>
      <div
        className="browser-navigation"
        onPointerDown={(e) => {
          e.stopPropagation();
          focus(item.id);
        }}
      >
        <div className="history-controls">
          <IconButton
            className="reload"
            title={uiText("Reload (⌘R)")}
            onClick={() => reload()}
          >
            <Icon name="reload" size={17} />
          </IconButton>
          <IconButton
            title={uiText("Back (⌘[)")}
            disabled={!history.back}
            onClick={() => void navigate((w) => w.goBack())}
          >
            <Icon name="left" size={17} />
          </IconButton>
          <IconButton
            title={uiText("Forward (⌘])")}
            disabled={!history.forward}
            onClick={() => void navigate((w) => w.goForward())}
          >
            <Icon name="right" size={17} />
          </IconButton>
        </div>
        <form
          className={`address ${editing ? "expanded" : ""}`}
          onSubmit={(e) => {
            e.preventDefault();
            try {
              const next = browserAddress(url, useOS.getState().searchEngine);
              if (!next) return;
              // did-fail-load supplies the visible error; consume Electron's
              // rejected navigation promise as well (including cancellation).
              void navigate((w) => w.loadURL(next).catch(() => {}));
              setURL(next);
              setEditing(false);
            } catch {
              setError(
                uiText("Enter an HTTP or HTTPS address, or a search query."),
              );
            }
          }}
        >
          {editing ? (
            <input
              data-url={item.id}
              aria-label={uiText("Website address")}
              value={url === "about:blank" ? "" : url}
              placeholder={uiText("Search or enter address")}
              onChange={(e) => setURL(e.target.value)}
              onBlur={() => setEditing(false)}
              autoFocus
            />
          ) : (
            <IconButton
              title={uiText("Edit address or search (⌘L)")}
              onClick={() => setEditing(true)}
              type="button"
            >
              <Icon
                name={url.startsWith("https:") ? "lock" : "globe"}
                size={12}
              />
              <span>{host}</span>
            </IconButton>
          )}
        </form>
        <OnePasswordButton
          target={{ workspaceId: item.workspaceId, windowId: item.id }}
        />
        <IconButton
          className="browser-chat-toggle"
          title={uiText("Chat with this page")}
          aria-label={uiText("Chat with this page")}
          aria-expanded={!!item.chatOpen}
          disabled={openingChat}
          onClick={async () => {
            if (item.chatOpen) {
              update(item.id, { chatOpen: false });
              return;
            }
            if (openingChat) return;
            setOpeningChat(true);
            try {
              await openContextPrompt(item.workspaceId, item);
            } catch (e) {
              useOS.getState().setNotice(String(e));
            } finally {
              setOpeningChat(false);
            }
          }}
        >
          <AgentStatus
            workspaceId={item.workspaceId}
            threadId={item.browserThreadId}
            size={17}
          />
        </IconButton>
      </div>
      <div className={`load-line ${loading ? "loading" : ""}`} />
      {popupBlocked && (
        <div className="browser-popup-notice" role="status">
          <span>{uiText("This website tried to open a pop-up.")}</span>
          <button
            onClick={async () => {
              try {
                await window.pagi.allowPopups({
                  workspaceId: item.workspaceId,
                  windowId: item.id,
                });
                setPopupBlocked(false);
                useOS
                  .getState()
                  .setNotice(
                    uiText(
                      "Pop-ups allowed for this tab. Try the website’s sign-in button again.",
                    ),
                  );
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            {uiText("Allow pop-ups for this tab")}
          </button>
          <button
            aria-label={uiText("Dismiss pop-up notice")}
            onClick={() => setPopupBlocked(false)}
          >
            ×
          </button>
        </div>
      )}
      <div className="web-content">
        {!loading && !mediaDismissed && orfProtectedVideo(item.url) && (
          <div className="browser-media-notice" role="status">
            <span>
              {uiText(
                "Some ORF videos need protected playback that ONO does not support yet. Use Safari, Chrome or Firefox for those videos.",
              )}
            </span>
            <button
              disabled={openingExternal}
              onClick={async () => {
                setOpeningExternal(true);
                try {
                  await openBrowserPage(item);
                } catch (error) {
                  useOS.getState().setNotice(errorMessage(error));
                } finally {
                  setOpeningExternal(false);
                }
              }}
            >
              {uiText("Open in default browser")}
            </button>
            <button
              aria-label={uiText("Dismiss protected-video notice")}
              onClick={() => setMediaDismissed(true)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {item.chatOpen && (
          <aside
            className="browser-chat"
            aria-label={uiText("Chat with this page")}
          >
            <ThreadSurface
              item={{ ...item, refId: item.browserThreadId }}
              onRecovery={onRecovery}
            />
          </aside>
        )}
        {createElement("webview", {
          key: generation,
          ref,
          src: initialURL.current,
          partition: "persist:pagi-os",
          allowpopups: "",
          "data-window-id": item.id,
          "data-eink": eink ? "true" : undefined,
        })}
        {targetURL && (
          <div className="link-preview" aria-hidden="true">
            {targetURL}
          </div>
        )}
        {error && (
          <div className="error-card">
            <Icon name="globe" size={32} />
            <h2>{uiText("That page is unavailable.")}</h2>
            <p>{error}</p>
            <button className="text-button" onClick={() => reload()}>
              {uiText("Try again")}
            </button>
          </div>
        )}
      </div>
      {finding && (
        <form
          className="find-bar"
          onSubmit={(e) => {
            e.preventDefault();
            if (query) ref.current?.findInPage(query);
          }}
        >
          <input
            ref={findInput}
            autoFocus
            aria-label={uiText("Find in page")}
            placeholder={uiText("Find in page")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (e.target.value) ref.current?.findInPage(e.target.value);
              else ref.current?.stopFindInPage("clearSelection");
            }}
          />
          <IconButton
            title={uiText("Close find (Esc)")}
            type="button"
            onClick={() => {
              setFinding(false);
              ref.current?.stopFindInPage("clearSelection");
            }}
          >
            <Icon name="close" size={14} />
          </IconButton>
        </form>
      )}
    </>
  );
}
