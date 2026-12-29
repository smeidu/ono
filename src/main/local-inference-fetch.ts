import { localBaseUrl } from "../shared/local-models";

export function localInferenceFetch(
  base: string,
  authenticated = true,
): typeof fetch {
  const baseUrl = localBaseUrl(base);
  return (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (url.href !== `${baseUrl}/chat/completions`)
      return Promise.reject(
        Error("Local inference cannot leave its configured endpoint"),
      );
    // The OpenAI client requires a nonempty key even on keyless servers.
    // Send no placeholder credential over the wire.
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (!authenticated) headers.delete("authorization");
    return fetch(input, { ...init, headers, redirect: "error" });
  };
}
