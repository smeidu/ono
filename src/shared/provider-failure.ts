import { t as uiText } from "./i18n";
export type ProviderFailure =
  | "authentication"
  | "limit"
  | "model"
  | "connection"
  | "local-connection"
  | "local-authentication"
  | "local-model";
export function providerFailure(value: unknown): ProviderFailure {
  const text = typeof value === "string" ? value : "";
  if (/401|unauthorized|token.*expired|authentication/i.test(text))
    return "authentication";
  if (/429|rate.?limit|usage.?limit|quota|limit.*reached/i.test(text))
    return "limit";
  if (
    /403|model.*(not|unavailable)|not.*(access|support)|permission/i.test(text)
  )
    return "model";
  return "connection";
}
export const PROVIDER_FAILURE_MESSAGES: Record<ProviderFailure, string> = {
  "local-connection": uiText(
    "The local server did not complete this request. Check that it is running and try again. Saved work remains available.",
  ),
  "local-authentication": uiText(
    "The local server rejected the API key. Update it in Intelligence settings and test the connection again.",
  ),
  "local-model": uiText(
    "The local server could not run this model. Load it with enough context and refresh the model list.",
  ),
  authentication: uiText(
    "Reconnect your account in Intelligence settings, then send your message again. No API fallback was used.",
  ),
  limit: uiText(
    "This connection reached a usage limit. Wait for access to reset or explicitly choose another connected model. No API fallback was used.",
  ),
  model: uiText(
    "This model is unavailable for the connected account. Choose another model or reconnect in Intelligence settings.",
  ),
  connection: uiText(
    "The provider request did not complete. Check your connection and account access, then try again. Saved work remains available.",
  ),
};
