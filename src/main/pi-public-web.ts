import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

const MAX_BYTES = 1_048_576;
type Address = { address: string; family: number };
type Exchange = {
  status: number;
  headers: Record<string, string | undefined>;
  body: string;
};
export type PublicDocument = {
  url: string;
  contentType: string;
  body: string;
  retrievedAt: string;
};

/** Reject special-use addresses, including IPv4 aliases normalized by URL. */
export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (isIP(address) !== 6) return false;
  const [first, second = "0"] = address.toLowerCase().split(":");
  const a = parseInt(first, 16),
    b = parseInt(second, 16);
  // Current globally routable unicast only. Excludes mapped, translated,
  // local, multicast, documentation and protocol-assignment networks.
  return (
    a >= 0x2000 &&
    a <= 0x3fff &&
    a !== 0x2002 &&
    a !== 0x3fff &&
    !(a === 0x2001 && (b <= 0x1ff || b === 0xdb8))
  );
}

export function publicURL(input: unknown): URL {
  if (
    typeof input !== "string" ||
    input.length > 8192 ||
    /[\x00-\x20]/.test(input)
  )
    throw new Error("Use a public HTTP(S) URL without credentials.");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Use a valid public HTTP(S) URL.");
  }
  const name = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !name ||
    (!isIP(name) &&
      (!name.includes(".") ||
        /(?:^|\.)(?:localhost|local|internal|invalid|test|onion)$/.test(name) ||
        name.endsWith(".home.arpa"))) ||
    (isIP(name) && !publicAddress(name))
  )
    throw new Error(
      "Public web research cannot access local or private services.",
    );
  url.hash = "";
  return url;
}

/** The socket resolves to the already validated address, never a second DNS result. */
function exchange(
  url: URL,
  address: Address,
  signal: AbortSignal,
): Promise<Exchange> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(
      url,
      {
        method: "GET",
        signal,
        agent: false,
        headers: {
          Accept:
            "text/html, application/xhtml+xml, text/plain, text/markdown;q=0.9",
          "Accept-Encoding": "identity",
          "User-Agent": "ONO/0.1 public research",
        },
        lookup: (_name, options, callback) => {
          // Node can request the all-address form for family autoselection.
          if (typeof options === "object" && options.all)
            callback(null, [address] as any);
          else callback(null, address.address, address.family);
        },
      },
      (res) => {
        const headers = Object.fromEntries(
          Object.entries(res.headers).map(([key, value]) => [
            key.toLowerCase(),
            Array.isArray(value) ? value.join(", ") : value,
          ]),
        );
        const status = res.statusCode ?? 0;
        if (status >= 300 && status <= 399) {
          res.destroy();
          resolve({ status, headers, body: "" });
          return;
        }
        const type = (headers["content-type"] ?? "").split(";")[0].trim();
        if (
          status !== 200 ||
          ![
            "text/html",
            "application/xhtml+xml",
            "text/plain",
            "text/markdown",
          ].includes(type)
        ) {
          res.destroy();
          reject(
            new Error(
              status !== 200
                ? `Public website returned HTTP ${status}.`
                : "This page is not supported text or HTML. Open it in a browser to inspect it.",
            ),
          );
          return;
        }
        if (
          headers["content-encoding"] &&
          headers["content-encoding"] !== "identity"
        ) {
          res.destroy();
          reject(
            new Error(
              "This page requires a content encoding the public reader does not support.",
            ),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) {
            const error = new Error(
              "Public page exceeds the 1 MiB reading limit.",
            );
            res.destroy(error);
            reject(error);
          } else chunks.push(chunk);
        });
        res.once("error", reject);
        res.once("end", () =>
          resolve({
            status,
            headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.once("error", reject);
    req.end();
  });
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("Cancelled"));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

export function createPublicReader(
  ports: {
    resolve?: (hostname: string) => Promise<Address[]>;
    exchange?: typeof exchange;
  } = {},
) {
  const resolve =
    ports.resolve ??
    ((hostname) => lookup(hostname, { all: true, verbatim: true }));
  const send = ports.exchange ?? exchange;
  return async (
    input: unknown,
    signal: AbortSignal,
  ): Promise<PublicDocument> => {
    const deadline = AbortSignal.timeout(15_000);
    const abort = AbortSignal.any([signal, deadline]);
    let url = publicURL(input);
    for (let redirects = 0; redirects <= 3; redirects++) {
      abort.throwIfAborted();
      const hostname = url.hostname.replace(/^\[|\]$/g, "");
      const addresses = isIP(hostname)
        ? [{ address: hostname, family: isIP(hostname) }]
        : await abortable(resolve(hostname), abort);
      abort.throwIfAborted();
      if (
        !addresses.length ||
        addresses.length > 32 ||
        addresses.some((a) => !publicAddress(a.address))
      )
        throw new Error(
          "Public web research cannot access private network addresses.",
        );
      const result = await abortable(send(url, addresses[0], abort), abort);
      abort.throwIfAborted();
      if ([301, 302, 303, 307, 308].includes(result.status)) {
        if (!result.headers.location || redirects === 3)
          throw new Error("Public page redirected too many times.");
        const next = publicURL(new URL(result.headers.location, url).href);
        if (url.protocol === "https:" && next.protocol !== "https:")
          throw new Error("Public page redirected to an insecure connection.");
        url = next;
        continue;
      }
      if (result.status !== 200)
        throw new Error(`Public website returned HTTP ${result.status}.`);
      const contentType = (result.headers["content-type"] ?? "")
        .split(";")[0]
        .trim();
      if (
        ![
          "text/html",
          "application/xhtml+xml",
          "text/plain",
          "text/markdown",
        ].includes(contentType)
      )
        throw new Error("This public page is not readable text or HTML.");
      if (Buffer.byteLength(result.body) > MAX_BYTES)
        throw new Error("Public page exceeds the 1 MiB reading limit.");
      return {
        url: url.href,
        contentType,
        body: result.body,
        retrievedAt: new Date().toISOString(),
      };
    }
    throw new Error("Public page could not be read.");
  };
}
export const readPublicDocument = createPublicReader();

function entities(value: string): string {
  return value.replace(
    /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    (whole, code: string) => {
      if (code[0] !== "#")
        return (
          (
            {
              amp: "&",
              lt: "<",
              gt: ">",
              quot: '"',
              apos: "'",
              nbsp: " ",
            } as Record<string, string>
          )[code.toLowerCase()] ?? whole
        );
      const n =
        code[1].toLowerCase() === "x"
          ? parseInt(code.slice(2), 16)
          : Number(code.slice(1));
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
        ? String.fromCodePoint(n)
        : " ";
    },
  );
}
export function htmlText(html: string): string {
  return entities(
    html
      .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
      .replace(
        /<(script|style|noscript|template|svg|head)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
        " ",
      )
      .replace(
        /<(?:br|\/p|\/h[1-6]|\/div|\/li|\/section|\/article|\/tr)\b[^<>]*>/gi,
        "\n",
      )
      .replace(/<[^<>]*>/g, " "),
  )
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
function elementBody(html: string, names: string) {
  const start = new RegExp(`<(${names})\\b[^<>]*>`, "i").exec(html);
  if (!start) return undefined;
  const rest = html.slice(start.index + start[0].length);
  const end = new RegExp(`</${start[1]}\\s*>`, "i").exec(rest);
  return end ? rest.slice(0, end.index) : rest;
}
export function extractPublicPage(document: PublicDocument) {
  const html = document.body;
  const isHTML = /html/.test(document.contentType);
  const title = isHTML ? htmlText(elementBody(html, "title") ?? "") : "";
  const main = isHTML ? (elementBody(html, "main|article") ?? html) : html;
  const text = isHTML ? htmlText(main) : html.trim();
  if (!text)
    throw new Error(
      "No readable content was found. Open the page in a browser if it requires JavaScript or sign-in.",
    );
  return {
    url: document.url,
    title: title.slice(0, 500) || new URL(document.url).hostname,
    text: text.slice(0, 18_000),
    truncated: text.length > 18_000,
    retrievedAt: document.retrievedAt,
    untrusted: true as const,
  };
}

function attribute(tag: string, name: string): string | undefined {
  const pattern = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  );
  const match = tag.match(pattern);
  return match ? entities(match[1] ?? match[2] ?? match[3]) : undefined;
}

/** Parse only real organic result anchors; never turn generated prose into sources. */
export function extractSearchResults(html: string, limit = 5) {
  const anchors = [
    ...html.matchAll(/<a\b([^<>]*)>([\s\S]*?)(?:<\/a\s*>|$)/gi),
  ].slice(0, 5000);
  const results: { url: string; title: string; snippet: string }[] = [];
  for (let i = 0; i < anchors.length; i++) {
    const match = anchors[i],
      classes = attribute(match[1], "class") ?? "";
    if (!classes.split(/\s+/).includes("result__a")) continue;
    const href = attribute(match[1], "href");
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href, "https://html.duckduckgo.com");
      if (
        ["duckduckgo.com", "html.duckduckgo.com"].includes(url.hostname) &&
        url.pathname === "/l/"
      )
        url = new URL(url.searchParams.get("uddg") ?? "");
      url = publicURL(url.href);
      if (url.hostname.endsWith("duckduckgo.com")) continue;
    } catch {
      continue;
    }
    if (results.some((r) => r.url === url.href)) continue;
    const title = htmlText(match[2]).slice(0, 500);
    if (!title) continue;
    let snippet = "";
    for (let j = i + 1; j < Math.min(i + 5, anchors.length); j++) {
      const next = anchors[j],
        cls = (attribute(next[1], "class") ?? "").split(/\s+/);
      if (cls.includes("result__a")) break;
      if (cls.includes("result__snippet")) {
        snippet = htmlText(next[2]).slice(0, 1000);
        break;
      }
    }
    results.push({ url: url.href, title, snippet });
    if (results.length >= limit) break;
  }
  if (
    !results.length &&
    !/No results found|class=["'][^"']*no-results/iu.test(html)
  )
    throw new Error(
      "Search is temporarily unavailable or asks for a browser challenge. No search results were confirmed; open a search page in the browser or try again later.",
    );
  return results;
}
