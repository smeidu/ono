import { t as uiText } from "../../../shared/i18n";
import { motion } from "motion/react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { NavigationPreferences } from "../../../shared/contracts";
import {
  TOUR_DURATION,
  TOUR_MODES,
  TOUR_STEPS,
} from "../../../shared/onboarding";
import mark from "../../../../assets/brand/menu-mark.svg";
import { useOS } from "../os/store";
import { useAppUpdates } from "../os/app-updates";
import { saveCurrent } from "../os/session";
import { MacWindowControls } from "./MacWindowControls";
import { Icon } from "./Icon";
import {
  DesktopSketch,
  WelcomeIllustration,
  type TourView,
} from "./WelcomeIllustration";
import "../design/welcome-tour.css";

export function WelcomeTour({
  replay,
  onFinish,
}: {
  replay: boolean;
  onFinish(
    mode: NavigationPreferences["navigationMode"],
    skipped: boolean,
  ): Promise<void>;
}) {
  const [prefersReduced, setPrefersReduced] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const automaticUpdates = useAppUpdates(
    (s) => s.snapshot?.canInstall && s.snapshot.preferences.autoDownload,
  );
  const eink = useOS((s) => s.theme === "eink");
  const reduced = !!prefersReduced || eink;
  const [step, setStep] = useState(0),
    [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(!reduced),
    [visible, setVisible] = useState(!document.hidden);
  const [mode, setMode] = useState(useOS.getState().navigationMode);
  const [manualMode, setManualMode] = useState<
    NavigationPreferences["navigationMode"] | null
  >(null);
  const [manualView, setManualView] = useState<TourView | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [fullscreen, setFullscreen] = useState<boolean | undefined>();
  const [mac, setMac] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null),
    container = useRef<HTMLElement>(null),
    finishing = useRef(false);
  const chapter = TOUR_STEPS[step];
  const final = step === TOUR_STEPS.length;
  const running = playing && visible && !reduced && !busy && !final;
  const progress = chapter ? elapsed / chapter.duration : 1;
  const previewMode =
    manualMode ?? TOUR_MODES[Math.min(3, Math.floor(progress * 4))].id;
  const previewView =
    manualView ??
    (["stripe", "full", "overview"] as const)[
      Math.min(2, Math.floor(progress * 3))
    ];
  const modeLabel = TOUR_MODES.find((item) => item.id === mode)!.label;

  useEffect(() => {
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setPrefersReduced(preference.matches);
    preference.addEventListener("change", change);
    return () => preference.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    heading.current?.focus({ preventScroll: true });
    const visibility = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", visibility);
    const stop = window.pagi.onNativeFullscreen(setFullscreen);
    void window.pagi
      .boot()
      .then((info) => {
        setMac(info.platform.startsWith("darwin/"));
        setFullscreen((current) => current ?? info.nativeFullscreen);
      })
      .catch(() => {});
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      stop();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (reduced) setPlaying(false);
  }, [reduced]);
  useEffect(() => {
    if (!running || !chapter) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const delta = now - last;
      last = now;
      setElapsed((current) => Math.min(chapter.duration, current + delta));
    }, 80);
    return () => clearInterval(timer);
  }, [running, step]);
  useEffect(() => {
    if (chapter && elapsed >= chapter.duration) {
      setStep((current) => Math.min(TOUR_STEPS.length, current + 1));
      setElapsed(0);
    }
  }, [elapsed, step]);

  const finish = useCallback(
    async (skipped: boolean) => {
      if (finishing.current) return;
      finishing.current = true;
      setBusy(true);
      setPlaying(false);
      setError("");
      try {
        await onFinish(
          skipped ? useOS.getState().navigationMode : mode,
          skipped,
        );
      } catch {
        setError(
          uiText(
            "Your choice could not be saved. Please try again; your projects are still safe.",
          ),
        );
      } finally {
        finishing.current = false;
        setBusy(false);
      }
    },
    [mode, onFinish],
  );
  useEffect(
    () =>
      window.pagi.onAction((action) => {
        if (action === "escape") void finish(true);
        if (!replay && ["quit", "persist-quit"].includes(action))
          void (async () => {
            await window.pagi.shell("cancel-quit");
            try {
              await saveCurrent();
              await window.pagi.shell("quit");
            } catch {
              setError(
                uiText(
                  "ONO could not save the welcome tour. Quit was cancelled; please try again.",
                ),
              );
            }
          })();
      }),
    [finish, replay],
  );
  function go(next: number) {
    if (busy) return;
    setPlaying(false);
    setElapsed(0);
    setManualMode(null);
    setManualView(null);
    setStep(Math.max(0, Math.min(TOUR_STEPS.length, next)));
    requestAnimationFrame(() =>
      heading.current?.focus({ preventScroll: true }),
    );
  }
  function keydown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      void finish(true);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Tab") {
      const buttons = [
        ...container.current!.querySelectorAll<HTMLButtonElement>(
          "button:not(:disabled),input:not(:disabled)",
        ),
      ].filter((item) => item.getClientRects().length);
      const first = buttons[0],
        last = buttons.at(-1),
        active = document.activeElement;
      if (
        event.shiftKey &&
        (active === first || !buttons.includes(active as HTMLButtonElement))
      ) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
      }
    } else if (!final && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      go(step + (event.key === "ArrowRight" ? 1 : -1));
    }
  }
  return (
    <section
      ref={container}
      className="welcome-tour"
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      aria-describedby="welcome-copy"
      aria-busy={busy || undefined}
      data-tour-step={step}
      data-replay={replay || undefined}
      data-reduced-motion={reduced || undefined}
      data-playing={running || undefined}
      data-macos={mac || undefined}
      data-fullscreen={fullscreen || undefined}
      onKeyDown={keydown}
      onFocusCapture={(event) => {
        if (event.target.matches("button:focus-visible,input:focus-visible"))
          setPlaying(false);
      }}
    >
      <header className="tour-header">
        <div className="tour-brand">
          <MacWindowControls />
          <span
            className="tour-mark"
            style={{ maskImage: `url("${mark}")` }}
            aria-hidden="true"
          />
          <span>{uiText("An experiment by smeidu")}</span>
        </div>
        <button
          className="tour-skip"
          disabled={busy}
          onClick={() => void finish(true)}
        >
          {uiText("Skip tour") + " "}
          <Icon name="right" size={17} />
        </button>
      </header>
      {final ? (
        <div className="tour-finale">
          <div className="tour-copy" aria-live="polite">
            <p className="tour-eyebrow">{uiText("A place to begin")}</p>
            <h1 id="welcome-title" ref={heading} tabIndex={-1}>
              {uiText("Choose your first view.")}
            </h1>
            <p id="welcome-copy">
              {uiText(
                "Start with what feels right. Change it any time in ONO → UI mode.",
              )}
            </p>
          </div>
          <fieldset className="tour-mode-choices">
            <legend className="sr-only">{uiText("Starting UI mode")}</legend>
            {TOUR_MODES.map((item) => (
              <label
                key={item.id}
                className="tour-mode-choice"
                data-selected={mode === item.id}
              >
                <input
                  type="radio"
                  name="welcome-mode"
                  value={item.id}
                  checked={mode === item.id}
                  onChange={() => setMode(item.id)}
                  disabled={busy}
                />
                <DesktopSketch mode={item.id} reduced={true} />
                <span className="tour-mode-name">
                  {item.label}
                  {item.preview && <small>{uiText("Preview")}</small>}
                  <Icon name="check" size={18} />
                </span>
                <span className="tour-mode-description">
                  {item.description}
                </span>
              </label>
            ))}
          </fieldset>
          <p className="tour-mode-note">
            {mode === "handsFree"
              ? uiText(
                  "Microphone and camera stay off until you enable them. Voice needs an OpenAI API key.",
                )
              : uiText(
                  "Your projects stay the same, whichever view you choose.",
                )}
          </p>
        </div>
      ) : (
        <div className="tour-story">
          <motion.div
            key={step}
            className="tour-copy"
            initial={reduced ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            aria-live="polite"
          >
            <p className="tour-eyebrow">
              {String(step + 1).padStart(2, "0")} /{" "}
              {chapter.id === "modes"
                ? uiText("UI modes")
                : chapter.id === "companions"
                  ? uiText("Working together")
                  : chapter.id === "views"
                    ? uiText("A change of perspective")
                    : chapter.id === "fullscreen"
                      ? uiText("The whole desktop")
                      : uiText("Projects")}
            </p>
            <h1 id="welcome-title" ref={heading} tabIndex={-1}>
              {chapter.title}
            </h1>
            <p id="welcome-copy">{chapter.copy}</p>
            {step === 0 && (
              <span className="tour-time">
                A {TOUR_DURATION / 1000}
                {uiText("-second introduction. At your pace.")}
                {!replay && automaticUpdates && (
                  <span className="tour-updates">
                    {uiText(
                      "ONO checks for and downloads updates automatically. Change this in Settings → Updates.",
                    )}
                  </span>
                )}
              </span>
            )}
          </motion.div>
          <div className="tour-stage">
            <WelcomeIllustration
              chapter={chapter.id}
              mode={previewMode}
              view={previewView}
              reduced={reduced}
              workspace={Math.min(2, Math.floor(progress * 3))}
            />
            {chapter.id === "modes" && (
              <div
                className="tour-scene-controls"
                role="group"
                aria-label={uiText("Preview UI modes")}
              >
                {TOUR_MODES.map((item) => (
                  <button
                    key={item.id}
                    aria-pressed={previewMode === item.id}
                    onClick={() => {
                      setPlaying(false);
                      setManualMode(item.id);
                    }}
                  >
                    {item.label}
                    {item.preview && (
                      <span className="sr-only">{" " + uiText("preview")}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {chapter.id === "views" && (
              <div
                className="tour-scene-controls"
                role="group"
                aria-label={uiText("Preview project views")}
              >
                {(["stripe", "full", "overview"] as const).map((view, i) => (
                  <button
                    key={view}
                    aria-pressed={previewView === view}
                    onClick={() => {
                      setPlaying(false);
                      setManualView(view);
                    }}
                  >
                    {
                      [
                        uiText("Stripe View"),
                        uiText("Full View"),
                        uiText("Overview"),
                      ][i]
                    }
                  </button>
                ))}
              </div>
            )}
            {chapter.id === "fullscreen" && (
              <span className="tour-fullscreen-hint">
                <kbd>⌃⌘F</kbd>
                {" " + uiText("macOS fullscreen")}
              </span>
            )}
          </div>
        </div>
      )}
      {error && (
        <p className="tour-error" role="alert">
          {error}
        </p>
      )}
      <footer className="tour-footer">
        <div className="tour-navigation">
          <nav aria-label={uiText("Welcome tour chapters")}>
            {[
              ...TOUR_STEPS.map((item) => item.title),
              uiText("Choose a UI mode"),
            ].map((title, i) => (
              <button
                key={title}
                aria-label={uiText("Chapter {0}: {1}", i + 1, title)}
                aria-current={step === i ? "step" : undefined}
                onClick={() => go(i)}
                disabled={busy}
              >
                <span
                  style={{
                    transform: `scaleX(${i < step ? 1 : i === step ? progress : 0})`,
                  }}
                />
              </button>
            ))}
          </nav>
          <span className="tour-progress-label">
            {final
              ? uiText("Your way in")
              : uiText("{0} of {1}", step + 1, TOUR_STEPS.length)}
          </span>
        </div>
        <div className="tour-footer-actions">
          {!final && (
            <button
              className="tour-play"
              disabled={reduced || busy}
              aria-pressed={playing && !reduced}
              onClick={() => {
                if (!playing) {
                  setManualMode(null);
                  setManualView(null);
                }
                setPlaying(!playing);
              }}
            >
              <Icon
                name={playing && !reduced ? "material:e034" : "material:e037"}
                size={16}
              />
              {reduced
                ? uiText("Motion reduced")
                : playing
                  ? uiText("Pause")
                  : uiText("Play tour")}
            </button>
          )}
          {step > 0 && (
            <button
              className="tour-back"
              onClick={() => go(step - 1)}
              disabled={busy}
            >
              {uiText("Back")}
            </button>
          )}
          <button
            className="tour-next"
            disabled={busy}
            onClick={() => (final ? void finish(false) : go(step + 1))}
          >
            {busy
              ? uiText("Saving…")
              : final
                ? uiText("Jump into ONO now")
                : step === TOUR_STEPS.length - 1
                  ? uiText("Choose your UI")
                  : uiText("Next")}
            <Icon name="right" size={19} />
          </button>
        </div>
      </footer>
      {final && (
        <span className="sr-only">
          {uiText("Selected starting mode:") + " "}
          {modeLabel}
        </span>
      )}
    </section>
  );
}
