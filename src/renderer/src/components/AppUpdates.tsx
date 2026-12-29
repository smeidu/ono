import { t as uiText, locale } from "../../../shared/i18n";
import { useState } from "react";
import { useAppUpdates } from "../os/app-updates";
import { useOS } from "../os/store";
import { Icon } from "./Icon";
import type { AppUpdateSnapshot } from "../../../shared/app-updates";
import "../design/app-updates.css";

function statusText(s: AppUpdateSnapshot) {
  switch (s.phase) {
    case "checking":
      return uiText("Checking for updates…");
    case "available":
      return uiText("ONO {0} is available.", s.release?.version);
    case "downloading":
      return uiText("Downloading ONO {0}…", s.release?.version);
    case "verifying":
      return uiText("Verifying and preparing the update…");
    case "ready":
      return uiText("ONO {0} is ready to install.", s.release?.version);
    case "restarting":
      return uiText("Saving your session and restarting…");
    case "error":
      return (
        s.message || uiText("The update could not be completed. Try again.")
      );
    default:
      return (
        s.message ||
        uiText("Keep ONO up to date with the latest fixes and improvements.")
      );
  }
}
export function UpdateSettings() {
  const {
    snapshot: status,
    error,
    request,
    restart,
    restartBusy,
  } = useAppUpdates();
  const [saving, setSaving] = useState(false);
  if (!status)
    return (
      <div className="app-update-settings">
        <h2>{uiText("ONO updates")}</h2>
        <p role="status">{error || uiText("Loading update settings…")}</p>
        {error && (
          <button
            className="text-button"
            onClick={() => void request({ action: "status" })}
          >
            {uiText("Try again")}
          </button>
        )}
      </div>
    );
  const busy = ["checking", "downloading", "verifying", "restarting"].includes(
    status.phase,
  );
  async function preference(key: "autoCheck" | "autoDownload", value: boolean) {
    setSaving(true);
    try {
      await request({
        action: "preferences",
        ...status!.preferences,
        [key]: value,
      });
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="app-update-settings">
      <h2>{uiText("ONO updates")}</h2>
      <p>
        {uiText("Version") + " "}
        {status.currentVersion}
        {" " + uiText("· Mac, Apple Silicon")}
      </p>
      <div className="app-update-card" data-update-phase={status.phase}>
        <Icon name="reload" size={24} />
        <div className="app-update-status">
          <p role="status" aria-live="polite">
            {statusText(status)}
          </p>
          {status.progress && (
            <>
              <progress
                aria-label={uiText("Update download")}
                max={100}
                value={status.progress.percent}
              />
              <span className="caption">
                {status.progress.percent}% ·{" "}
                {Math.round(status.progress.transferred / 1e6)}
                {" " + uiText("of")} {Math.round(status.progress.total / 1e6)}{" "}
                MB
              </span>
            </>
          )}
          {status.phase === "ready" && (
            <p className="caption">
              {uiText(
                "Restart when you’re ready, or keep working and quit normally later.",
              )}
            </p>
          )}
        </div>
      </div>
      {status.installationNote && (
        <p className="app-update-installation-note">
          {status.installationNote}
        </p>
      )}
      <div className="app-update-actions">
        {status.phase === "ready" ? (
          <button
            className="app-update-primary"
            onClick={() => void restart()}
            disabled={restartBusy}
          >
            {uiText("Restart to update")}
          </button>
        ) : (
          <>
            <button
              className="text-button"
              onClick={() => void request({ action: "check" })}
              disabled={!status.canCheck || busy}
            >
              {uiText("Check for updates")}
            </button>
            {status.release &&
              !busy &&
              (status.canInstall ? (
                <button
                  className="app-update-primary"
                  onClick={() => void request({ action: "download" })}
                >
                  {uiText("Download update")}
                </button>
              ) : (
                <button
                  className="text-button"
                  onClick={() => void request({ action: "open-download" })}
                >
                  {uiText("Download from website") + " "}
                  <Icon name="material:e89e" size={14} />
                </button>
              ))}
          </>
        )}
        {["checking", "downloading"].includes(status.phase) && (
          <button
            className="text-button"
            onClick={() => void request({ action: "cancel" })}
          >
            {uiText("Cancel")}
          </button>
        )}
      </div>
      {error && (
        <p className="app-update-error" role="alert">
          {error}
        </p>
      )}
      {status.message && !["idle", "error"].includes(status.phase) && (
        <p className="app-update-error" role="alert">
          {status.message}
        </p>
      )}
      <div className="app-update-preferences">
        <label>
          <input
            type="checkbox"
            checked={status.preferences.autoCheck}
            disabled={saving || !status.canCheck}
            onChange={(e) => void preference("autoCheck", e.target.checked)}
          />
          <span>
            {uiText("Automatically check for updates")}
            <small>
              {uiText("Check after opening ONO and every four hours.")}
            </small>
          </span>
        </label>
        <label className="app-update-download-preference">
          <input
            type="checkbox"
            checked={status.preferences.autoDownload}
            disabled={
              saving || !status.canInstall || !status.preferences.autoCheck
            }
            onChange={(e) => void preference("autoDownload", e.target.checked)}
          />
          <span>
            {uiText("Download updates automatically")}
            <small>
              {uiText(
                "Download in the background and install on quit. You choose when to restart.",
              )}
            </small>
          </span>
        </label>
      </div>
      {status.lastChecked !== undefined && (
        <p className="caption">
          {uiText("Last checked") + " "}
          {new Date(status.lastChecked).toLocaleString(locale())}.
        </p>
      )}
      <p className="caption">
        {uiText(
          "Your tabs, projects and browser sessions will reopen. Save any website drafts before restarting. Active agent work and development servers stop during restart.",
        )}
      </p>
    </div>
  );
}

export function AppUpdateNotice() {
  const updates = useAppUpdates();
  const hidden = useOS(
    (s) => s.settingsOpen || s.onboardingOpen || s.managementBusy,
  );
  const status = updates.snapshot;
  if (
    !status ||
    hidden ||
    !status.release ||
    !["available", "ready"].includes(status.phase)
  )
    return null;
  const key = `${status.release.version}:${status.phase}`;
  if (updates.deferred === key) return null;
  const ready = status.phase === "ready";
  return (
    <aside
      className="app-update-notice"
      aria-label={uiText("ONO update")}
      data-update-phase={status.phase}
    >
      <p role="status">
        {ready
          ? uiText("An update is ready.")
          : uiText("A new ONO is available.")}
      </p>
      <span>
        {status.message ||
          `ONO ${status.release.version}${ready ? uiText(" · Restart to apply it. Your tabs will reopen.") : uiText(" · The latest fixes and improvements.")}`}
      </span>
      <div className="app-update-actions">
        <button
          className="app-update-primary"
          disabled={updates.restartBusy}
          onClick={() =>
            ready
              ? void updates.restart()
              : void updates.request({
                  action: status.canInstall ? "download" : "open-download",
                })
          }
        >
          {ready
            ? uiText("Restart to update")
            : status.canInstall
              ? uiText("Download update")
              : uiText("View download")}
        </button>
        <button onClick={() => updates.later(key)}>{uiText("Later")}</button>
        <button
          aria-label={uiText("Update settings")}
          onClick={() => useOS.getState().openSettings("updates")}
        >
          <Icon name="gear" size={17} />
        </button>
      </div>
    </aside>
  );
}
export function UpdateRestartOverlay() {
  return (
    <div className="app-update-restarting" role="status">
      <Icon name="reload" size={28} />
      <p>{uiText("Preparing to restart ONO…")}</p>
      <span>{uiText("Saving your project and browser session.")}</span>
    </div>
  );
}
