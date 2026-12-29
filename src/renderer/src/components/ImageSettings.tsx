import { t as uiText } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import { errorMessage } from "../os/errors";

export function ImageSettings() {
  const [settings, setSettings] = useState<any>(null),
    [models, setModels] = useState<{ id: string; name: string }[]>([]),
    [model, setModel] = useState(""),
    [enabled, setEnabled] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    window.pagi
      .intelligence({ action: "image-settings" })
      .then((value) => {
        if (live) {
          setSettings(value);
          setModel(value.model ?? "");
          setEnabled(!!value.enabled);
        }
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, []);
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      setModels(await window.pagi.intelligence({ action: "image-models" }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setError("");
    try {
      setSettings(
        await window.pagi.intelligence({
          action: "image-settings",
          payload: { enabled, model },
        }),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="image-tool-settings">
      <h2>{uiText("Image generation")}</h2>
      <p>
        {uiText(
          "Choose an image model separately from the conversation model. Image requests use your OpenRouter key, including when you chat with Anthropic.",
        )}
      </p>
      <label>
        <input
          type="checkbox"
          checked={enabled}
          disabled={!settings || busy}
          onChange={(e) => setEnabled(e.target.checked)}
        />{" "}
        {uiText("Generate images when requested")}
      </label>
      <div className="intelligence-selectors">
        <label>
          {uiText("Image model")}
          <select
            aria-label={uiText("Image generation model")}
            value={model}
            disabled={busy || !settings}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="">{uiText("Choose an image model")}</option>
            {model && !models.some((m) => m.id === model) && (
              <option value={model}>{model}</option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <button
          className="text-button"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {uiText("Find available models")}
        </button>
      </div>
      <button
        className="text-button"
        disabled={busy || !settings || (enabled && !model)}
        onClick={() => void save()}
      >
        {uiText("Save image settings")}
      </button>
      <p className="caption" role="status">
        {busy
          ? uiText("Updating image settings…")
          : settings?.enabled
            ? uiText("Enabled · {0}", settings.model)
            : uiText("Image generation is off.")}
      </p>
      <p className="caption">
        {uiText(
          "Generated images are saved to project Files and appear in the conversation. Availability and charges depend on your OpenRouter account.",
        )}
      </p>
      {error && (
        <p className="surface-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
