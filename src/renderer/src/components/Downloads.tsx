import { t as uiText, locale } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  downloadBytes,
  type DownloadCommand,
  type DownloadRecord,
  type DownloadsSnapshot,
} from "../../../shared/downloads";
import { useOS } from "../os/store";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import "../design/downloads.css";

const labels = {
  "awaiting-save": uiText("Choose a save location"),
  downloading: uiText("Downloading"),
  paused: uiText("Paused"),
  interrupted: uiText("Interrupted"),
  completed: uiText("Completed"),
  cancelled: uiText("Cancelled"),
};
function progressText(item: DownloadRecord) {
  const received = downloadBytes(item.receivedBytes);
  return item.totalBytes
    ? uiText("{0} of {1}", received, downloadBytes(item.totalBytes))
    : uiText("{0} received", received);
}

export function Downloads() {
  const [snapshot, setSnapshot] = useState<DownloadsSnapshot>({
    revision: -1,
    items: [],
  });
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  const previous = useRef<Map<string, string> | null>(null);
  const accept = (next: DownloadsSnapshot) =>
    setSnapshot((current) =>
      next.revision >= current.revision ? next : current,
    );
  const show = () => {
    useOS.getState().closeSettings();
    document
      .querySelectorAll<HTMLElement>("[popover]:popover-open")
      .forEach((p) => {
        if (p !== panel.current) p.hidePopover();
      });
    panel.current?.showPopover();
  };
  const close = () => {
    panel.current?.hidePopover();
    document
      .querySelector<HTMLButtonElement>(".os-menu-trigger")
      ?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const off = window.pagi.onDownloads(accept);
    void window.pagi
      .downloads({ action: "list" })
      .then(accept)
      .catch(() =>
        setError(
          uiText("Download history is unavailable. Try reopening Downloads."),
        ),
      );
    addEventListener("ono:downloads", show);
    return () => {
      off();
      removeEventListener("ono:downloads", show);
    };
  }, []);
  useEffect(() => {
    if (snapshot.revision < 0) return;
    if (previous.current) {
      const changed = snapshot.items.find(
        (r) =>
          previous.current!.get(r.id) !== r.state &&
          (r.state === "completed" || !previous.current!.has(r.id)),
      );
      if (changed) {
        useOS
          .getState()
          .setNotice(
            changed.state === "completed"
              ? uiText(
                  "Downloaded {0}. Open Downloads to find it.",
                  changed.filename,
                )
              : changed.blockedAutomatic
                ? uiText(
                    "Automatic download blocked: {0}. Open Downloads to review it.",
                    changed.filename,
                  )
                : uiText("Download started: {0}.", changed.filename),
          );
      }
    }
    previous.current = new Map(snapshot.items.map((r) => [r.id, r.state]));
  }, [snapshot]);
  const command = async (value: DownloadCommand) => {
    const key = "id" in value ? value.id : value.action;
    setBusy((list) => [...list, key]);
    setError("");
    try {
      accept(await window.pagi.downloads(value));
    } catch (e) {
      setError(
        String(e instanceof Error ? e.message : e).replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          "",
        ),
      );
    } finally {
      setBusy((list) => list.filter((id) => id !== key));
    }
  };
  const active = snapshot.items.filter((r) => r.active || r.retrying).length;
  return (
    <>
      {open &&
        createPortal(
          <div
            className="downloads-dismiss"
            aria-hidden="true"
            onPointerDown={(e) => {
              e.preventDefault();
              close();
            }}
          />,
          document.body,
        )}
      <div
        ref={panel}
        id="downloads-panel"
        className="downloads-panel"
        popover="auto"
        role="dialog"
        aria-labelledby="downloads-title"
        onToggle={(e) => {
          const visible = e.newState === "open";
          setOpen(visible);
          if (visible) {
            panel.current
              ?.querySelector<HTMLButtonElement>("[data-close-downloads]")
              ?.focus();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
          if (e.key === "Tab") {
            const buttons = [
              ...panel.current!.querySelectorAll<HTMLButtonElement>(
                "button:not(:disabled)",
              ),
            ];
            const first = buttons[0],
              last = buttons.at(-1);
            if (e.shiftKey && e.target === first) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && e.target === last) {
              e.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <header className="downloads-header">
          <div>
            <h2 id="downloads-title">{uiText("Downloads")}</h2>
            <p>
              {active
                ? uiText("{0} in progress", active)
                : uiText("Recent files from all projects")}
            </p>
          </div>
          <IconButton
            data-close-downloads
            aria-label={uiText("Close Downloads")}
            title={uiText("Close Downloads (Esc)")}
            onClick={close}
          >
            <Icon name="close" size={18} />
          </IconButton>
        </header>
        {(error || snapshot.warning) && (
          <p className="downloads-error" role="alert">
            {error || snapshot.warning}
          </p>
        )}
        <div className="downloads-list">
          {!snapshot.items.length ? (
            <div className="downloads-empty">
              <Icon name="download" size={32} />
              <h3>{uiText("No downloads yet")}</h3>
              <p>
                {uiText(
                  "Download a file from a website. Its progress and saved location will appear here.",
                )}
              </p>
            </div>
          ) : (
            <ul>
              {snapshot.items.map((item) => (
                <li
                  key={item.id}
                  data-download-id={item.id}
                  data-download-state={item.state}
                >
                  <Icon name="file" size={24} />
                  <div className="download-detail">
                    <h3 title={item.filename}>{item.filename}</h3>
                    <p className="download-source">
                      {item.source} ·{" "}
                      {new Date(item.startedAt).toLocaleDateString(locale())}
                    </p>
                    <p className="download-status">
                      {item.retrying
                        ? uiText("Starting…")
                        : item.blockedAutomatic
                          ? uiText("Automatic download blocked")
                          : labels[item.state]}{" "}
                      · {progressText(item)}
                    </p>
                    {item.active && item.state !== "awaiting-save" && (
                      <progress
                        aria-label={uiText("{0} progress", item.filename)}
                        max={item.totalBytes || undefined}
                        value={
                          item.totalBytes
                            ? Math.min(item.receivedBytes, item.totalBytes)
                            : undefined
                        }
                      />
                    )}
                    {item.message && (
                      <p className="download-message">{item.message}</p>
                    )}
                    {item.state === "completed" && (
                      <p className="download-path" title={item.path}>
                        {item.path}
                      </p>
                    )}
                    <div
                      className="download-actions"
                      aria-label={uiText("Actions for {0}", item.filename)}
                    >
                      {item.state === "completed" && (
                        <>
                          <button
                            disabled={busy.includes(item.id)}
                            onClick={() =>
                              void command({ action: "open", id: item.id })
                            }
                          >
                            {uiText("Open file")}
                          </button>
                          <button
                            disabled={busy.includes(item.id)}
                            onClick={() =>
                              void command({ action: "reveal", id: item.id })
                            }
                          >
                            {uiText("Show in Finder")}
                          </button>
                        </>
                      )}
                      {item.active && (
                        <>
                          {item.state === "downloading" && (
                            <button
                              disabled={busy.includes(item.id)}
                              onClick={() =>
                                void command({ action: "pause", id: item.id })
                              }
                            >
                              {uiText("Pause")}
                            </button>
                          )}
                          {["paused", "interrupted"].includes(item.state) &&
                            item.canResume && (
                              <button
                                disabled={busy.includes(item.id)}
                                onClick={() =>
                                  void command({
                                    action: "resume",
                                    id: item.id,
                                  })
                                }
                              >
                                {uiText("Resume")}
                              </button>
                            )}
                          <button
                            disabled={busy.includes(item.id)}
                            onClick={() =>
                              void command({ action: "cancel", id: item.id })
                            }
                          >
                            {uiText("Cancel")}
                          </button>
                        </>
                      )}
                      {item.canRetry && (
                        <button
                          disabled={busy.includes(item.id)}
                          onClick={() =>
                            void command({ action: "retry", id: item.id })
                          }
                        >
                          {item.blockedAutomatic
                            ? uiText("Download")
                            : uiText("Retry")}
                        </button>
                      )}
                      {!item.active && !item.retrying && (
                        <button
                          disabled={busy.includes(item.id)}
                          onClick={() =>
                            void command({ action: "remove", id: item.id })
                          }
                        >
                          {uiText("Remove from list")}
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <footer className="downloads-footer">
          <div>
            <button
              disabled={busy.includes("open-folder")}
              onClick={() => void command({ action: "open-folder" })}
            >
              {uiText("Open Downloads folder")}
            </button>
            <button
              disabled={
                busy.includes("clear-finished") ||
                !snapshot.items.some((r) => !r.active && !r.retrying)
              }
              onClick={() => void command({ action: "clear-finished" })}
            >
              {uiText("Clear finished")}
            </button>
          </div>
          <p>
            {uiText(
              "Removing entries keeps your files. Closing this panel keeps downloads running.",
            )}
          </p>
        </footer>
      </div>
    </>
  );
}
