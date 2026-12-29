import { t as uiText } from "../../../shared/i18n";
import { HandsFreeSettings } from "./HandsFreeSettings";
import { TrackpadGuide } from "./TrackpadGuide";
import { UpdateSettings } from "./AppUpdates";
import { PasswordManagers } from "./PasswordManagers";
import { AgentLibrary } from "./AgentLibrary";
import { IconButton } from "./IconButton";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { layoutShortcuts } from "../../../shared/keymap";
import { useOS, type SettingsSection } from "../os/store";
import { foundationCheck } from "../os/foundation-check";
import {
  SEARCH_ENGINES,
  type SearchEngine,
} from "../../../shared/browser-search";
import { THEMES, EINK_WEB_APPS, themeLabel } from "../../../shared/appearance";
import { IntelligenceSettings } from "./Intelligence";
import { WorkspaceRecovery } from "./WorkspaceActions";
import { Icon } from "./Icon";
import "../design/settings.css";

const sections: { id: SettingsSection; label: string }[] = [
  { id: "appearance", label: uiText("Appearance") },
  { id: "intelligence", label: uiText("Intelligence") },
  { id: "voice", label: uiText("Voice & gestures") },
  { id: "agent", label: uiText("Agent") },
  { id: "browsing", label: uiText("Browsing") },
  { id: "passwords", label: uiText("Password managers") },
  { id: "keyboard", label: uiText("Keyboard") },
  { id: "updates", label: uiText("Updates") },
  { id: "advanced", label: uiText("Advanced") },
];
export function SettingsDialog({
  openCheck: showCheck,
}: {
  openCheck(): void;
}) {
  const os = useOS();
  const dialog = useRef<HTMLDialogElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [visited, setVisited] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkStatus, setCheckStatus] = useState("");
  useLayoutEffect(() => {
    const element = dialog.current!;
    if (os.settingsOpen && !element.open) {
      previousFocus.current = document.activeElement as HTMLElement | null;
      document
        .querySelectorAll<HTMLElement>("[popover]:popover-open")
        .forEach((p) => p.hidePopover());
      setVisited(true);
      element.showModal();
      element
        .querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
        ?.focus();
    } else if (!os.settingsOpen && element.open) {
      element.close();
      const previous = previousFocus.current;
      // Restore in this layout commit. A deferred focus could steal focus from
      // an address/command shortcut pressed immediately after dismissal.
      if (previous?.isConnected && !previous.closest("[inert],[hidden],dialog"))
        previous.focus({ preventScroll: true });
    }
  }, [os.settingsOpen]);
  const openCheck = () => {
    os.closeSettings();
    showCheck();
  };
  return (
    <dialog
      ref={dialog}
      className="settings-dialog"
      aria-labelledby="settings-title"
      onCancel={(e) => {
        e.preventDefault();
        os.closeSettings();
      }}
      onClose={() => {
        if (!dialog.current?.open) useOS.getState().closeSettings();
      }}
    >
      <header className="settings-dialog-header">
        <div>
          <h1 id="settings-title">{uiText("Settings")}</h1>
          <p>{uiText("App-wide preferences for every project.")}</p>
        </div>
        <IconButton
          aria-label={uiText("Close Settings")}
          title={uiText("Close Settings (Esc)")}
          onClick={os.closeSettings}
        >
          <Icon name="close" />
        </IconButton>
      </header>
      <div
        className="settings-tabs"
        role="tablist"
        aria-label={uiText("Settings sections")}
        onKeyDown={(e) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
            return;
          e.preventDefault();
          const current = sections.findIndex(
            (s) => s.id === os.settingsSection,
          );
          const index =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? sections.length - 1
                : (current +
                    (e.key === "ArrowRight" ? 1 : -1) +
                    sections.length) %
                  sections.length;
          os.openSettings(sections[index].id);
          dialog.current
            ?.querySelector<HTMLButtonElement>(
              `#settings-tab-${sections[index].id}`,
            )
            ?.focus();
        }}
      >
        {sections.map((section) => (
          <button
            key={section.id}
            role="tab"
            id={`settings-tab-${section.id}`}
            aria-selected={os.settingsSection === section.id}
            aria-controls={`settings-panel-${section.id}`}
            tabIndex={os.settingsSection === section.id ? 0 : -1}
            onClick={() => os.openSettings(section.id)}
          >
            {section.label}
          </button>
        ))}
      </div>
      <div className="settings-content">
        {visited && (
          <>
            <section
              role="tabpanel"
              id="settings-panel-voice"
              aria-labelledby="settings-tab-voice"
              hidden={os.settingsSection !== "voice"}
            >
              <HandsFreeSettings />
            </section>
            <section
              role="tabpanel"
              id="settings-panel-appearance"
              aria-labelledby="settings-tab-appearance"
              hidden={os.settingsSection !== "appearance"}
              tabIndex={0}
            >
              <h2>{uiText("Appearance")}</h2>
              <p>{uiText("Choose the theme used throughout ONO.")}</p>
              <div className="theme-grid">
                {THEMES.map((t) => (
                  <button
                    key={t}
                    aria-pressed={os.theme === t}
                    data-theme-choice={t}
                    className={os.theme === t ? "selected" : ""}
                    onClick={() => os.setTheme(t)}
                  >
                    <i className={`swatch ${t}`} />
                    {themeLabel(t)}
                  </button>
                ))}
              </div>
              <div className="eink-app-settings">
                <h3>
                  {uiText("e-ink for your web apps")}{" "}
                  <span className="caption">{uiText("Preview")}</span>
                </h3>
                <p>
                  {uiText(
                    "Warm paper, crisp borders and monochrome pages. Turn on each app below; its appearance changes only while the e-ink theme is selected.",
                  )}
                </p>
                <div className="eink-app-choices">
                  {EINK_WEB_APPS.map((app) => (
                    <label key={app.id}>
                      <input
                        type="checkbox"
                        checked={os.einkWebApps.includes(app.id)}
                        onChange={(e) =>
                          os.setEinkWebApp(app.id, e.target.checked)
                        }
                      />
                      {app.label}
                    </label>
                  ))}
                </div>
                <p className="caption">
                  {uiText(
                    "These optional styles are a preview and may need adjustments as the apps change. Switch off here or in a browser view’s ••• menu to restore its original appearance. Messages, events, tasks and files are unchanged.",
                  )}
                </p>
              </div>
              <h2>{uiText("Kiosk / Fullscreen")}</h2>
              <button
                className="text-button"
                onClick={() =>
                  window.pagi.shell("enter-kiosk").then((ok) => {
                    if (!ok)
                      os.setNotice(
                        uiText(
                          "Fullscreen could not be opened. Try the green macOS window button.",
                        ),
                      );
                  })
                }
              >
                {uiText("Enter kiosk")}
              </button>
              <button
                className="text-button"
                onClick={() => window.pagi.shell("exit-kiosk")}
              >
                {uiText("Leave kiosk")}
              </button>
              <p className="caption">
                {uiText(
                  "The same fullscreen view as the green macOS window button. Switching apps keeps ONO fullscreen; leaving fullscreen restores your window.",
                )}
              </p>
            </section>
            <section
              role="tabpanel"
              id="settings-panel-intelligence"
              aria-labelledby="settings-tab-intelligence"
              hidden={os.settingsSection !== "intelligence"}
              tabIndex={0}
            >
              <IntelligenceSettings />
            </section>
            <section
              role="tabpanel"
              id="settings-panel-agent"
              aria-labelledby="settings-tab-agent"
              hidden={os.settingsSection !== "agent"}
              tabIndex={0}
            >
              {os.settingsSection === "agent" && (
                <AgentLibrary
                  key={os.activeWorkspaceId}
                  workspaceId={os.activeWorkspaceId}
                />
              )}
            </section>
            <section
              role="tabpanel"
              id="settings-panel-browsing"
              aria-labelledby="settings-tab-browsing"
              hidden={os.settingsSection !== "browsing"}
              tabIndex={0}
            >
              <h2>{uiText("Browsing")}</h2>
              <p>
                {uiText("Search from the address field in any browser tab.")}
              </p>
              <label className="search-engine-setting">
                <span>{uiText("Default search engine")}</span>
                <select
                  value={os.searchEngine}
                  onChange={(e) =>
                    os.setSearchEngine(e.target.value as SearchEngine)
                  }
                >
                  {Object.entries(SEARCH_ENGINES).map(([id, engine]) => (
                    <option key={id} value={id}>
                      {engine.label}
                    </option>
                  ))}
                </select>
              </label>
            </section>
            <section
              role="tabpanel"
              id="settings-panel-passwords"
              aria-labelledby="settings-tab-passwords"
              hidden={os.settingsSection !== "passwords"}
              tabIndex={0}
            >
              <PasswordManagers />
            </section>
            <section
              role="tabpanel"
              id="settings-panel-keyboard"
              aria-labelledby="settings-tab-keyboard"
              hidden={os.settingsSection !== "keyboard"}
              tabIndex={0}
            >
              <h2>{uiText("Keyboard, at a glance")}</h2>
              <dl>
                <dt>{uiText("Move between windows")}</dt>
                <dd>⌘⌥← / →</dd>
                {layoutShortcuts.map(({ layout, label, shortcut }) => (
                  <Fragment key={layout}>
                    <dt>
                      {layout === "full"
                        ? uiText("Full View (Tabs UI)")
                        : label}
                    </dt>
                    <dd>{shortcut}</dd>
                  </Fragment>
                ))}
                <dt>{uiText("Move a window left / right in the stripe")}</dt>
                <dd>
                  {uiText("⌘⌥⇧← / → · Within its pinned or unpinned group")}
                </dd>
                <dt>{uiText("Cycle stripe window width")}</dt>
                <dd>⌘⌥R · 33%, 50%, 67%, 80%</dd>
                <dt>{uiText("Make a stripe window wider / narrower")}</dt>
                <dd>⌘⌥⇧↑ / ↓</dd>
                <dt>{uiText("Expand or restore")}</dt>
                <dd>⌘Enter</dd>
                <dt>{uiText("Toggle Overview")}</dt>
                <dd>⌘⇧A</dd>
                <dt>
                  {uiText("Dismiss a menu, dialog or website fullscreen")}
                </dt>
                <dd>{uiText("Esc · Keeps the Tabs layout")}</dd>
                <dt>{uiText("Pin or unpin view")}</dt>
                <dd>⌘D</dd>
                <dt>{uiText("Website address")}</dt>
                <dd>⌘L</dd>
                <dt>{uiText("Open 1Password")}</dt>
                <dd>⌘⇧X</dd>
                <dt>{uiText("Lock 1Password")}</dt>
                <dd>⌘⇧L</dd>
                <dt>{uiText("Agent prompt for this view")}</dt>
                <dd>⌘K</dd>
                <dt>{uiText("Leave fullscreen")}</dt>
                <dd>⌘⇧E</dd>
                <dt>{uiText("Switch macOS apps")}</dt>
                <dd>⌘Tab</dd>
                <dt>{uiText("Quit ONO")}</dt>
                <dd>⌘Q</dd>
              </dl>
              <h2>{uiText("Trackpad gestures")}</h2>
              <TrackpadGuide />
            </section>
            <section
              role="tabpanel"
              id="settings-panel-updates"
              aria-labelledby="settings-tab-updates"
              hidden={os.settingsSection !== "updates"}
              tabIndex={0}
            >
              <UpdateSettings />
            </section>
            <section
              role="tabpanel"
              id="settings-panel-advanced"
              aria-labelledby="settings-tab-advanced"
              hidden={os.settingsSection !== "advanced"}
              tabIndex={0}
            >
              <WorkspaceRecovery />
              <h2>{uiText("Browser foundation check")}</h2>
              <p>
                {uiText(
                  "Measures the open browser-check pages and motion for about a minute. Keep this app in front.",
                )}
              </p>
              <button
                className="text-button"
                disabled={checking}
                onClick={() => {
                  os.closeSettings();
                  setChecking(true);
                  void foundationCheck((status) => {
                    setCheckStatus(status);
                    useOS.getState().setNotice(status);
                  })
                    .catch((e) => setCheckStatus(String(e)))
                    .finally(() => setChecking(false));
                }}
              >
                {uiText("Run browser foundation check")}
              </button>
              <p role="status">{checkStatus}</p>
              <p className="caption">
                {uiText(
                  "Local project files and agent tools. Voice input is planned.",
                )}
              </p>
              <button className="text-button" onClick={openCheck}>
                {uiText("Open five-page browser check")}
              </button>
            </section>
          </>
        )}
      </div>
    </dialog>
  );
}
