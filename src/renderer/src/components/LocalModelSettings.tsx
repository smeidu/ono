import { t as uiText, locale, language } from "../../../shared/i18n";
import { useEffect, useState } from "react";
import {
  DEFAULT_LMSTUDIO_URL,
  type LocalModelStatus,
} from "../../../shared/local-models";
import { errorMessage } from "../os/errors";

export function LocalModelSettings({
  status,
  onChange,
}: {
  status: any;
  onChange: (value: any) => void;
}) {
  const connection = status?.local as LocalModelStatus | undefined;
  const [url, setUrl] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [sessionOnly, setSessionOnly] = useState(false);
  const [removeToken, setRemoveToken] = useState(false);
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const baseUrl = url ?? connection?.baseUrl ?? DEFAULT_LMSTUDIO_URL;
  const models = connection?.models ?? [];
  const selected = models.find((m) => m.id === model);
  const dirty =
    baseUrl !== (connection?.baseUrl ?? DEFAULT_LMSTUDIO_URL) ||
    !!token ||
    removeToken;
  useEffect(() => {
    setModel((old) =>
      models.some((m) => m.id === old)
        ? old
        : (models.find((m) => m.id === status?.providers?.lmstudio?.model)
            ?.id ??
          models[0]?.id ??
          ""),
    );
  }, [connection?.checkedAt, status?.providers?.lmstudio?.model]);
  async function connect() {
    setBusy(true);
    setTesting(true);
    setError("");
    try {
      const next = await window.pagi.intelligence({
        action: "lmstudio-connect",
        payload: {
          baseUrl,
          ...(token ? { token } : {}),
          removeToken,
          sessionOnly,
        },
      });
      onChange(next);
      setUrl(next.local.baseUrl);
      setToken("");
      setRemoveToken(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      setTesting(false);
    }
  }
  return (
    <section
      className="local-model-settings"
      aria-label={uiText("Local AI connection")}
      aria-busy={busy}
    >
      <h3>{uiText("Local server on this Mac")}</h3>
      <p>
        {uiText(
          "Start a server with an OpenAI-compatible chat API on this Mac. Enter its address and load your models in the server app.",
        )}
      </p>
      <label>
        {uiText("Server address")}
        <input
          aria-label={uiText("Local server address")}
          type="url"
          spellCheck={false}
          autoComplete="off"
          value={baseUrl}
          disabled={!status || busy}
          onChange={(e) => setUrl(e.target.value)}
        />
      </label>
      <details
        className="local-model-auth"
        open={connection?.tokenConfigured || undefined}
      >
        <summary>
          {uiText("API key · optional")}
          {connection?.tokenConfigured ? uiText(" · configured") : ""}
        </summary>
        <label>
          {uiText("API key")}
          <input
            aria-label={uiText("Local API key")}
            type="password"
            autoComplete="off"
            value={token}
            placeholder={
              connection?.tokenConfigured
                ? uiText("Key saved · enter to replace")
                : uiText("Only if required by your local server")
            }
            disabled={!status || busy || removeToken}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        {!!token && (
          <label className="local-model-checkbox">
            <input
              type="checkbox"
              checked={sessionOnly}
              disabled={busy}
              onChange={(e) => setSessionOnly(e.target.checked)}
            />
            {uiText("Use only for this session")}
          </label>
        )}
        {connection?.tokenConfigured && (
          <label className="local-model-checkbox">
            <input
              type="checkbox"
              checked={removeToken}
              disabled={busy}
              onChange={(e) => {
                setRemoveToken(e.target.checked);
                setToken("");
              }}
            />
            {uiText("Connect without the saved key")}
          </label>
        )}
      </details>
      <div className="local-model-actions">
        <button
          disabled={!status || busy || !baseUrl.trim()}
          onClick={() => void connect()}
        >
          {testing
            ? uiText("Testing connection…")
            : uiText("Test connection & refresh models")}
        </button>
      </div>
      <p role="status" aria-live="polite">
        {testing
          ? uiText("Checking the local server…")
          : connection?.state === "ready"
            ? models.length
              ? uiText(
                  "Connected · {0} language model{1} available",
                  models.length,
                  models.length === 1 ? "" : language() === "de" ? "e" : "s",
                )
              : uiText(
                  "Server connected. Load a language model on your server and refresh.",
                )
            : connection?.state === "token-needed"
              ? uiText("Enter your local API key again for this session.")
              : connection?.checkedAt
                ? uiText(
                    "Model list saved from the last connection check. Refresh to update availability.",
                  )
                : uiText("Test the connection to discover your local models.")}
      </p>
      {error && <p role="alert">{error}</p>}
      <label>
        {uiText("Model")}
        <select
          aria-label={uiText("Local model")}
          value={model}
          disabled={busy || !models.length || dirty}
          onChange={(e) => setModel(e.target.value)}
        >
          {!models.length && (
            <option value="">{uiText("No models discovered")}</option>
          )}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
              {m.loaded === true
                ? uiText(" · loaded")
                : m.loaded === false
                  ? uiText(" · not loaded")
                  : ""}
            </option>
          ))}
        </select>
      </label>
      {selected?.loaded === false && (
        <p className="caption">
          {uiText("Load this model on the server or enable loading on demand.")}
        </p>
      )}
      {selected && (
        <p className="caption local-model-capabilities">
          {selected.contextKnown
            ? uiText(
                "{0} tokens at last check",
                selected.contextWindow.toLocaleString(locale()),
              )
            : uiText("Context size not reported · using an 8,192-token limit")}
          {selected.vision
            ? uiText(" · images supported")
            : uiText(" · text input")}
          {selected.toolUse === true
            ? uiText(" · trained for tools")
            : selected.toolUse === false
              ? uiText(" · tool reliability depends on the model")
              : uiText(" · tool capability not reported")}
        </p>
      )}
      <div className="local-model-actions">
        <button
          disabled={busy || dirty || !selected || !connection?.configured}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              onChange(
                await window.pagi.intelligence({
                  action: "select-provider",
                  provider: "lmstudio",
                  model,
                }),
              );
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {status?.provider === "lmstudio" && status?.model === model
            ? uiText("Default for new agents")
            : uiText("Use for new agents")}
        </button>
      </div>
      <p className="caption">
        {uiText(
          "ONO sends requests to this server only. Check where your server runs the model. Browser tools can access the web. Voice and image generation use separate services.",
        )}
      </p>
    </section>
  );
}
