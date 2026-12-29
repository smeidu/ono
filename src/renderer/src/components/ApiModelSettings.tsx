import { useId, useState } from "react";
import { locale, t as uiText } from "../../../shared/i18n";
import {
  apiProviders,
  isApiProvider,
  PROVIDERS,
  type Provider,
  type ApiProvider,
  type ApiModel,
} from "../../../shared/intelligence";
import { errorMessage } from "../os/errors";

type Choice = Pick<ApiModel, "id" | "label">;
type ApiStatus = {
  provider: Provider;
  model: string;
  secureStorage: boolean;
  providers: Record<
    ApiProvider,
    {
      configured: boolean;
      sessionOnly: boolean;
      model: string;
      endpoint?: string;
      catalog: {
        models: ApiModel[];
        checkedAt: number | null;
        refreshing: boolean;
        error: string;
      };
    }
  >;
};

export function apiChoices(
  provider: ApiProvider,
  status?: ApiStatus | null,
): Choice[] {
  const connection = status?.providers[provider];
  const list = connection?.catalog?.models;
  const choices = list?.length ? list : PROVIDERS[provider].models;
  // The name of a user's deployment may differ from every available base model.
  if (
    provider === "azure" &&
    connection?.model &&
    !choices.some((m) => m.id === connection.model)
  )
    return [{ id: connection.model, label: connection.model }, ...choices];
  return choices;
}

export function ApiModelSettings({
  status,
  onChange,
}: {
  status: ApiStatus;
  onChange: (s: ApiStatus) => void;
}) {
  const [provider, setProvider] = useState<ApiProvider>(() =>
    isApiProvider(status.provider) ? status.provider : "anthropic",
  );
  const [key, setKey] = useState("");
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [sessionOnly, setSessionOnly] = useState(
    !status.secureStorage || status.providers[provider].sessionOnly,
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const deploymentList = useId();
  const name = PROVIDERS[provider].label;
  const saved = status.providers[provider];
  const catalog = saved.catalog;
  const azure = provider === "azure";
  const address = endpoint ?? saved.endpoint ?? "";
  const dirty = !!key || (azure && address !== (saved.endpoint ?? ""));
  const models = apiChoices(provider, status);
  const model = draft ?? saved.model;
  const listed = models.some((m) => m.id === model);
  const isDefault =
    status.provider === provider && status.model === model && !!model;
  const saving = busy || catalog.refreshing;
  const canApply =
    saved.configured && !dirty && !!model.trim() && (azure || listed);
  const connect = async (
    action: "select-provider" | "save-key" | "api-models-refresh",
  ) => {
    setError("");
    setBusy(true);
    try {
      const next = await window.pagi.intelligence({
        action,
        provider,
        ...(action === "select-provider" ? { model: model.trim() } : {}),
        ...(action === "save-key"
          ? {
              key: key.trim(),
              sessionOnly,
              payload: {
                refresh: true,
                ...(azure ? { endpoint: address.trim() } : {}),
              },
            }
          : {}),
      });
      if (action === "save-key") {
        setKey("");
        setEndpoint(null);
        if (!azure) setDraft(null);
      }
      if (action === "select-provider") setDraft(null);
      onChange(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="api-settings" aria-busy={saving}>
      <p className="caption">
        {uiText(
          "Your provider bills API usage separately from chat subscriptions. ONO sends requests and permitted project context to the selected provider.",
        )}
      </p>
      <div className="intelligence-selectors">
        <label>
          {uiText("Provider")}
          <select
            aria-label={uiText("Intelligence provider")}
            value={provider}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.value as ApiProvider;
              setKey("");
              setSessionOnly(
                !status.secureStorage || status.providers[next].sessionOnly,
              );
              setEndpoint(null);
              setDraft(null);
              setError("");
              setProvider(next);
            }}
          >
            {apiProviders.map((id) => (
              <option key={id} value={id}>
                {PROVIDERS[id].label}
              </option>
            ))}
          </select>
        </label>
        {azure ? (
          <label>
            {uiText("Deployment name")}
            <input
              aria-label={uiText("Deployment name")}
              list={deploymentList}
              value={model}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              placeholder={uiText("Enter your deployment name")}
              onChange={(e) => setDraft(e.target.value)}
            />
            <datalist id={deploymentList}>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </datalist>
          </label>
        ) : (
          <label>
            {uiText("Model")}
            <select
              aria-label={uiText("{0} model", name)}
              value={model}
              disabled={busy || !models.length}
              onChange={(event) => setDraft(event.target.value)}
            >
              {!listed && (
                <option value={model} disabled>
                  {model
                    ? model + uiText(" · not listed")
                    : uiText("No models discovered")}
                </option>
              )}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {azure && (
        <label>
          {uiText("Azure resource endpoint")}
          <input
            aria-label={uiText("Azure resource endpoint")}
            type="url"
            disabled={busy}
            value={address}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://example.openai.azure.com"
            onChange={(e) => setEndpoint(e.target.value)}
          />
          <span className="caption">
            {uiText(
              "Use your Responses deployment name. Azure may list base models under different names. Changing the resource requires its key.",
            )}
          </span>
        </label>
      )}
      <div className="api-credentials">
        <label>
          <span role="status">
            {saved.configured
              ? uiText(
                  "{0} key configured{1}",
                  name,
                  saved.sessionOnly ? uiText(" · session only") : "",
                )
              : uiText("{0} API key", name)}
          </span>
          <input
            type="password"
            aria-label={uiText("{0} API key", name)}
            autoComplete="off"
            value={key}
            placeholder={
              saved.configured
                ? uiText("Enter a new key to replace it")
                : uiText("Paste your API key")
            }
            disabled={busy}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        <button
          disabled={busy || !key.trim() || (azure && !address.trim())}
          onClick={() => void connect("save-key")}
        >
          {uiText("Save {0} key", name)}
        </button>
      </div>
      <label className="api-session">
        <input
          type="checkbox"
          checked={sessionOnly}
          disabled={busy || !status.secureStorage}
          onChange={(e) => setSessionOnly(e.target.checked)}
        />
        {uiText("Use only for this session")}
      </label>
      {provider === "openai" && (
        <p className="caption">
          {uiText(
            "This key enables paid OpenAI agent requests. An existing speech key stays separate.",
          )}
        </p>
      )}
      <div className="api-model-actions">
        <button
          disabled={!saved.configured || dirty || saving}
          onClick={() => void connect("api-models-refresh")}
        >
          {uiText("Refresh models")}
        </button>
        <span className="caption" role="status">
          {saving
            ? uiText("Updating…")
            : catalog.checkedAt
              ? uiText(
                  "Models last refreshed: {0}",
                  new Date(catalog.checkedAt).toLocaleString(locale()),
                )
              : models.length && !azure
                ? uiText("Using bundled models until discovery succeeds.")
                : saved.configured
                  ? uiText("No models discovered")
                  : uiText("Save a key to discover models.")}
        </span>
        {isDefault && saved.configured ? (
          <strong className="api-default" role="status">
            {uiText("Default for new agents")}
          </strong>
        ) : (
          <button
            className="apply-model"
            disabled={saving || !canApply}
            onClick={() => void connect("select-provider")}
          >
            {uiText("Use for new agents")}
          </button>
        )}
      </div>
      {(error || catalog.error) && (
        <p role="alert">{error || uiText(catalog.error)}</p>
      )}
      <p className="caption">
        {uiText(
          "ONO refreshes connected models at startup. Saved keys use macOS secure storage. Web search and image generation keep their separate connections.",
        )}
      </p>
    </section>
  );
}
