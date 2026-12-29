import { t as uiText } from "./i18n";
export const DEFAULT_LMSTUDIO_URL = "http://127.0.0.1:1234/v1";

export type LocalModel = {
  id: string;
  label: string;
  contextWindow: number;
  contextKnown: boolean;
  loaded: boolean | null;
  vision: boolean;
  toolUse: boolean | null;
};
export type LocalRuntime = { baseUrl: string; model: LocalModel };
export type LocalModelStatus = {
  baseUrl: string;
  models: LocalModel[];
  checkedAt?: string;
  state: "not-tested" | "ready" | "unavailable" | "token-needed";
  configured: boolean;
  tokenConfigured: boolean;
  sessionOnly: boolean;
};

export function localModelId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > 512 ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    throw Error(uiText("Choose a model reported by the local server."));
  return value;
}

// This connection is explicitly local. Never send context/tokens to a remote
// host, a URL credential, or a server-selected redirect under that description.
export function localBaseUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048)
    throw Error(uiText("Enter the local server address."));
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw Error(uiText("Use an address such as http://127.0.0.1:1234."));
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["/", "/v1", "/v1/"].includes(url.pathname)
  )
    throw Error(
      uiText("Use localhost, 127.0.0.1 or [::1], optionally ending in /v1."),
    );
  // Pin localhost to the loopback address; do not delegate it to external DNS.
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return `${url.origin}/v1`;
}
