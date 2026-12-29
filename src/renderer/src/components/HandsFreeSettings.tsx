import { t as uiText } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import {
  DEFAULT_HANDS_FREE,
  type VoiceStatus,
  type HandsFreeSettings,
} from "../../../shared/hands-free";
import { useOS } from "../os/store";

export function HandsFreeSettings() {
  const [status, setStatus] = useState<VoiceStatus>();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const refresh = async () => {
    setStatus(await window.pagi.voice({ action: "status" }));
    setDevices(await navigator.mediaDevices.enumerateDevices());
  };
  useEffect(() => {
    const update = () => {
      void refresh().catch((e) => setError(String(e)));
    };
    update();
    window.addEventListener("focus", update);
    navigator.mediaDevices.addEventListener("devicechange", update);
    return () => {
      window.removeEventListener("focus", update);
      navigator.mediaDevices.removeEventListener("devicechange", update);
    };
  }, []);
  async function save(change: Partial<HandsFreeSettings>) {
    setBusy(true);
    setError("");
    try {
      const value = await window.pagi.voice({
        action: "settings",
        settings: {
          ...(status?.settings ?? DEFAULT_HANDS_FREE),
          ...change,
          setupSeen: true,
        },
      });
      setStatus(value);
      window.dispatchEvent(new Event("ono:voice-settings"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="voice-settings">
      <h2>{uiText("Voice & gestures")}</h2>
      <p>
        {uiText(
          "Start a conversation, then keep talking. ONO uses OpenAI to transcribe your audio and generate its AI voice. Your selected agent still handles the work.",
        )}
      </p>
      <p>
        {uiText(
          "Camera frames stay on this Mac. ONO does not record audio or video. Devices start off, and stop when you leave ONO or Hands-free UI.",
        )}
      </p>
      {!status?.configured && (
        <div className="surface-note">
          <strong>{uiText("Add an OpenAI API key for speech.")}</strong>
          <p>
            {uiText(
              "Speech has separate API usage. A ChatGPT subscription or another agent provider does not include it.",
            )}
          </p>
          <button
            className="text-button"
            onClick={() => useOS.getState().openSettings("intelligence")}
          >
            {uiText("Open Intelligence settings")}
          </button>
        </div>
      )}
      <fieldset disabled={busy}>
        {(["microphone", "camera"] as const).map((device) => (
          <div className="voice-device" key={device}>
            <label>
              <strong>
                {device === "camera"
                  ? uiText("Camera for gestures")
                  : uiText("Microphone")}
              </strong>
              <span>
                {status
                  ? uiText(
                      (
                        {
                          granted: "Allowed",
                          denied: "Not allowed",
                          restricted: "Restricted",
                          "not-determined": "Not requested",
                        } as Record<string, string>
                      )[status[device]] ?? "Unknown",
                    )
                  : uiText("Checking access…")}
              </span>
              <select
                aria-label={
                  device === "camera"
                    ? uiText("Camera device")
                    : uiText("Microphone device")
                }
                value={
                  status?.settings[
                    device === "camera" ? "cameraId" : "microphoneId"
                  ] ?? ""
                }
                onChange={(e) =>
                  void save({
                    [device === "camera" ? "cameraId" : "microphoneId"]:
                      e.target.value,
                  })
                }
              >
                <option value="">{uiText("System default")}</option>
                {devices
                  .filter(
                    (d) =>
                      d.kind ===
                        (device === "camera" ? "videoinput" : "audioinput") &&
                      d.deviceId &&
                      d.deviceId !== "default",
                  )
                  .map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label ||
                        uiText(
                          device === "camera" ? "Camera {0}" : "Microphone {0}",
                          i + 1,
                        )}
                    </option>
                  ))}
              </select>
            </label>
            <button
              className="text-button"
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await window.pagi.voice({
                    action:
                      status?.[device] === "denied" ||
                      status?.[device] === "restricted"
                        ? "privacy"
                        : "permission",
                    device,
                  });
                  await refresh();
                } catch (e) {
                  setError(String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {" "}
              {status?.[device] === "granted"
                ? uiText("Refresh access")
                : status?.[device] === "denied"
                  ? uiText("Open macOS privacy settings")
                  : uiText(
                      "Set up {0}",
                      uiText(device === "camera" ? "Camera" : "Microphone"),
                    )}
            </button>
          </div>
        ))}
        <label className="voice-setting-row">
          {uiText("Gesture hand")}
          <select
            value={status?.settings.hand ?? "Left"}
            onChange={(e) =>
              void save({ hand: e.target.value as "Left" | "Right" })
            }
          >
            <option value="Left">{uiText("Left")}</option>
            <option value="Right">{uiText("Right")}</option>
          </select>
        </label>
        <p className="surface-note">
          {uiText(
            "Raise your chosen hand and form 👌 to activate. Release, then pinch and drag sideways for windows or vertically for projects. Release to select. Gestures never approve a task.",
          )}
        </p>
        <label className="voice-setting-row">
          <span>{uiText("Speak replies to voice")}</span>
          <input
            type="checkbox"
            checked={status?.settings.spokenReplies ?? true}
            onChange={(e) => void save({ spokenReplies: e.target.checked })}
          />
        </label>
        <label className="voice-setting-row">
          <span>{uiText("Send after a short correction pause")}</span>
          <input
            type="checkbox"
            checked={status?.settings.autoSend ?? true}
            onChange={(e) => void save({ autoSend: e.target.checked })}
          />
        </label>
        <label className="voice-setting-row">
          {uiText("Maximum voice session")}
          <select
            value={status?.settings.sessionMinutes ?? 15}
            onChange={(e) =>
              void save({ sessionMinutes: Number(e.target.value) })
            }
          >
            {[5, 10, 15, 30].map((n) => (
              <option key={n} value={n}>
                {n}
                {" " + uiText("minutes")}
              </option>
            ))}
          </select>
        </label>
        <p>
          {uiText(
            "When the limit is reached, voice stops. You can start another session explicitly. Headphones improve spoken interruption when other audio is playing.",
          )}
        </p>
        <button
          className="text-button"
          onClick={() => {
            void save({ setupSeen: true });
            useOS.getState().chooseUIMode("handsFree");
            useOS.getState().closeSettings();
          }}
        >
          {uiText("Go to Hands-free UI")}
        </button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
