import { t as uiText } from "../../../shared/i18n";
import { useState } from "react";
import type {
  OnePasswordCommand,
  OnePasswordTarget,
} from "../../../shared/onepassword";
import {
  openOnePassword,
  sendOnePassword,
  useOnePassword,
} from "../os/onepassword";
import { useOS } from "../os/store";
import { IconButton } from "./IconButton";

export function OnePasswordButton({ target }: { target: OnePasswordTarget }) {
  const status = useOnePassword((state) => state.status);
  if (!status?.installed || !status.enabled) return null;
  return (
    <IconButton
      className="onepassword-button"
      title={
        status?.installed && status.enabled
          ? status.popup === "unresponsive"
            ? uiText(
                "1Password is not responding. Restart it in Settings → Password managers.",
              )
            : "1Password (⌘⇧X)"
          : uiText("Set up 1Password")
      }
      aria-label="1Password"
      aria-haspopup="dialog"
      disabled={status?.busy}
      onClick={(event) => {
        const { x, y, width, height } =
          event.currentTarget.getBoundingClientRect();
        void openOnePassword(target, { x, y, width, height }).catch((error) =>
          useOS.getState().setNotice(String(error)),
        );
      }}
    >
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="12"
          cy="12"
          r="9.5"
          stroke="currentColor"
          strokeWidth="1.7"
        />
        <path
          d="M10 7h4v4l-1.5 1.5L14 14v3h-4v-4l1.5-1.5L10 10Z"
          fill="currentColor"
        />
      </svg>
    </IconButton>
  );
}

export function OnePasswordSettings() {
  const { status, error: connectionError } = useOnePassword();
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const run = async (command: OnePasswordCommand) => {
    setPending(true);
    setError("");
    setNotice("");
    try {
      const next = await sendOnePassword(command);
      if (!next.error && command.action === "install")
        setNotice(
          uiText(
            "1Password {0} installed. Reload open websites to activate it there.",
            next.version ?? "extension",
          ),
        );
      if (!next.error && command.action === "update")
        setNotice(
          next.version === status?.version
            ? uiText(
                "1Password{0} is already installed. Reload the website and retry 1Password.",
                next.version ? ` ${next.version}` : "",
              )
            : uiText(
                "1Password updated{0} to {1}. Your account storage was kept. Reload open websites, then retry 1Password.",
                status?.version ? uiText(" from {0}", status.version) : "",
                next.version ?? uiText("the official version"),
              ),
        );
      if (!next.error && command.action === "restart")
        setNotice(
          uiText(
            "1Password restarted. Your account storage was kept. Reload the website, then open 1Password again; it may ask you to unlock.",
          ),
        );
      return !next.error;
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : uiText("1Password could not complete this action."),
      );
      return false;
    } finally {
      setPending(false);
    }
  };
  const busy = pending || status?.busy;
  return (
    <section
      className="onepassword-settings"
      aria-labelledby="onepassword-settings-title"
    >
      <h2 id="onepassword-settings-title">1Password</h2>
      <p>
        {uiText(
          "Use the official 1Password extension to fill and save logins. Sign in and manage your vault inside 1Password.",
        )}
      </p>
      <p className="muted">
        {status?.installed
          ? uiText(
              "Version {0} · {1}",
              status.version ?? "installed",
              !status.enabled
                ? uiText("Disabled")
                : status.loaded
                  ? uiText("Extension loaded")
                  : uiText("Not loaded"),
            )
          : uiText("Install from the Chrome Web Store.")}
        {busy ? uiText(" Working…") : ""}
      </p>
      {status?.installed && (
        <p className="muted">
          {uiText(
            "Updating ONO keeps your installed extension. Use Check for updates below to update 1Password separately; your account storage is kept.",
          )}
        </p>
      )}
      {status?.popup === "unresponsive" && (
        <p role="alert">
          {uiText(
            "The 1Password popup is not responding. Try Restart 1Password once. If it still stalls, copy the troubleshooting information below.",
          )}
        </p>
      )}
      {status?.enabled &&
        status.loaded &&
        !status.popup &&
        status.lastPopupHealth === "unresponsive" && (
          <p role="alert">
            {uiText(
              "The last 1Password popup did not respond. Check for updates, reload the website and retry. If it still stalls, copy the troubleshooting information below.",
            )}
          </p>
        )}
      <fieldset
        disabled={!status || busy}
        style={{ border: 0, padding: 0, margin: 0 }}
      >
        {!status?.installed ? (
          <>
            <p>
              {uiText(
                "The extension can read and change websites to offer autofill. ONO agents do not gain access to your vault.",
              )}
            </p>
            <button
              className="text-button"
              onClick={() => void run({ action: "install" })}
            >
              {uiText("Install official 1Password extension")}
            </button>
          </>
        ) : (
          <>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                margin: "16px 0",
              }}
            >
              <input
                type="checkbox"
                checked={status.enabled}
                onChange={(event) =>
                  void run({
                    action: "set-enabled",
                    enabled: event.target.checked,
                  })
                }
              />
              {uiText("Enable 1Password")}
            </label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                className="text-button"
                disabled={!status.enabled}
                onClick={() => void run({ action: "restart" })}
              >
                {uiText("Restart 1Password")}
              </button>
              <button
                className="text-button"
                disabled={!status.enabled || !status.loaded}
                onClick={async () => {
                  if (await run({ action: "open" }))
                    useOS.getState().closeSettings();
                }}
              >
                {uiText("Open 1Password")}
              </button>
              <button
                className="text-button"
                onClick={() => void run({ action: "update" })}
              >
                {uiText("Check for updates")}
              </button>
              <button
                className="text-button"
                disabled={!status.enabled || !status.loaded}
                onClick={() => void run({ action: "lock" })}
              >
                {uiText("Lock 1Password")}
              </button>
            </div>
          </>
        )}
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            margin: "20px 0 8px",
          }}
        >
          <input
            type="checkbox"
            checked={!!status?.desktopIntegration}
            disabled={!status?.installed || !status.enabled}
            onChange={(event) =>
              void run({ action: "set-desktop", enabled: event.target.checked })
            }
          />
          {uiText("Connect with the 1Password Mac app")}
        </label>
        <p className="muted">
          {uiText(
            "Experimental · Automatic Mac app connection is not yet verified in ONO. Signing in through 1Password.com and confirming with its mobile app is a separate setup path, previously verified in ONO.",
          )}
        </p>
        <p className="muted">
          {uiText(
            "For shared locking and Touch ID, put the signed ONO.app in Applications. In the 1Password Mac app, open Settings → Browser → Add Browser and choose ONO. Enable desktop app integration in the extension’s settings too.",
          )}
        </p>
        <p className="muted" role="status">
          {status?.desktopIntegration && status.enabled
            ? status.desktopIssue === "unknown-browser"
              ? uiText(
                  "1Password does not recognize ONO as an allowed browser. Restart the 1Password Mac app. If ONO is already listed in its Browser settings, remove that entry and add /Applications/ONO.app again, then retry.",
                )
              : status.desktopIssue === "signature-invalid"
                ? uiText(
                    "1Password rejected ONO’s code signature. Quit ONO and reinstall the signed app in Applications, then retry.",
                  )
                : status.desktopIssue === "verification-failed"
                  ? uiText(
                      "1Password could not verify ONO’s browser identity. Check its Browser settings and the installed ONO app, then retry.",
                    )
                  : status.desktopConnection === "available"
                    ? uiText(
                        "Mac app responding. Account and unlock status are shown by 1Password.",
                      )
                    : status.desktopConnection === "unavailable"
                      ? uiText(
                          "Mac app connection failed. Check that 1Password is running and ONO is allowed in its Browser settings, then retry.",
                        )
                      : status.desktopConnection === "connecting"
                        ? uiText("Connecting to the Mac app…")
                        : uiText(
                            "Waiting for the extension to connect to the Mac app.",
                          )
            : uiText(
                "Account and unlock status are shown by 1Password itself.",
              )}
        </p>
        {status?.desktopIntegration && status.enabled && (
          <button
            className="text-button"
            disabled={!status.loaded}
            onClick={() => void run({ action: "set-desktop", enabled: true })}
          >
            {uiText("Retry Mac app connection")}
          </button>
        )}
      </fieldset>
      {(error || status?.error || connectionError) && (
        <p role="alert">{error || status?.error || connectionError}</p>
      )}
      {notice && <p role="status">{notice}</p>}
      <details>
        <summary>{uiText("Troubleshooting")}</summary>
        <p className="muted">
          {uiText(
            "Copy version numbers, extension startup status and failed API names. No account information, passwords or page content is included.",
          )}
        </p>
        <button
          className="text-button"
          disabled={!status || busy}
          onClick={async () => {
            setPending(true);
            setError("");
            setNotice("");
            try {
              await sendOnePassword({ action: "copy-diagnostics" });
              setNotice(
                uiText("1Password troubleshooting information copied."),
              );
            } catch {
              setError(
                uiText(
                  "Could not copy troubleshooting information. Try again.",
                ),
              );
            } finally {
              setPending(false);
            }
          }}
        >
          {uiText("Copy troubleshooting information")}
        </button>
      </details>
      <p className="muted">{uiText("Open: ⌘⇧X · Lock: ⌘⇧L")}</p>
      <button
        className="text-button"
        disabled={busy}
        onClick={() => void run({ action: "help" })}
      >
        {uiText("1Password setup help")}
      </button>
    </section>
  );
}
