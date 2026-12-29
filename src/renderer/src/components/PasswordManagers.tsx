import { t as uiText } from "../../../shared/i18n";
import { useState } from "react";
import type { PasswordManagerAction } from "../../../shared/password-managers";
import { OnePasswordSettings } from "./OnePassword";

export function PasswordManagers() {
  const [error, setError] = useState("");
  async function open(action: PasswordManagerAction) {
    setError("");
    try {
      await window.pagi.passwordManager(action);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message.replace(
              /^Error invoking remote method '[^']+': Error: /,
              "",
            )
          : uiText("The password manager could not be opened."),
      );
    }
  }
  return (
    <div className="password-managers">
      <h2>{uiText("Password managers")}</h2>
      <p>
        {uiText(
          "Choose where you manage your logins. Availability of website autofill is shown for each provider.",
        )}
      </p>
      <OnePasswordSettings />
      <section aria-labelledby="apple-passwords-title">
        <h2 id="apple-passwords-title">{uiText("Apple Passwords")}</h2>
        <p className="muted">{uiText("Autofill in ONO · Not available yet")}</p>
        <p>
          {uiText(
            "Open the Passwords app to manage your iCloud passwords and verification codes. Integration with Apple’s iCloud Passwords browser extension is under compatibility review; enabling AutoFill in macOS alone does not enable it in ONO.",
          )}
        </p>
        <div className="password-manager-actions">
          <button
            className="text-button"
            onClick={() => void open("apple-app")}
          >
            {uiText("Open Apple Passwords")}
          </button>
          <button
            className="text-button"
            onClick={() => void open("apple-help")}
          >
            {uiText("Apple browser extension help")}
          </button>
        </div>
      </section>
      <section aria-labelledby="google-passwords-title">
        <h2 id="google-passwords-title">{uiText("Google Password Manager")}</h2>
        <p className="muted">
          {uiText("Web access · Autofill in ONO is not supported")}
        </p>
        <p>
          {uiText(
            "Manage saved passwords at Google’s website in your default browser. Chrome’s password sync and autofill are not available through ONO’s Chromium engine.",
          )}
        </p>
        <button className="text-button" onClick={() => void open("google-web")}>
          {uiText("Open Google Password Manager")}
        </button>
      </section>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
