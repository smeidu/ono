import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPiBrowserTools,
  type PiBrowserHost,
} from "../src/main/pi-browser-tools";
import {
  createPublicReader,
  extractPublicPage,
  extractSearchResults,
  publicAddress,
  publicURL,
} from "../src/main/pi-public-web";
import type { PageSnapshot } from "../src/shared/contracts";
import type { Citation } from "../src/shared/citations";
import {
  createOpenRouterSearch,
  openRouterSearchResults,
  type SearchUsage,
} from "../src/main/pi-openrouter-search";

const page = (navigationId = "nav-1", workspaceId = "one"): PageSnapshot => ({
  workspaceId,
  windowId: "browser-1",
  navigationId,
  title: "Article",
  url: "http://localhost:4321/article",
  text: "Actual visible page text.",
  images: [
    {
      id: "image-1",
      url: "https://images.example.com/a.png",
      alt: "Article figure",
      width: 640,
      height: 480,
    },
  ],
});
function fixture(overrides: Partial<PiBrowserHost> = {}) {
  const controller = new AbortController(),
    seen: Citation[] = [],
    snapshots: PageSnapshot[] = [];
  let nav = 1,
    valid = true,
    permissions = { pages: true, windows: true, web: true };
  const calls: string[] = [];
  const host: PiBrowserHost = {
    scope: {
      workspaceId: "one",
      threadId: "thread-1",
      browserWindowId: "browser-1",
    },
    plan: false,
    signal: controller.signal,
    alive: () => {
      if (!valid) throw new Error("Stopped run");
    },
    owns: (ws, id) =>
      ws === "one" && (!id || ["browser-1", "thread-1"].includes(id)),
    permissions: () => permissions,
    readPage: async () => {
      calls.push("read");
      return page(`nav-${nav}`);
    },
    navigate: async (scope, operation) => {
      calls.push("navigate");
      assert.equal(scope.workspaceId, "one");
      assert.equal(scope.windowId, "browser-1");
      if (scope.navigationId !== `nav-${nav}`)
        throw new Error("Stale navigation");
      return {
        ...page(`nav-${++nav}`),
        url: operation.url ?? "https://example.com/history",
      };
    },
    windowRequest: async (_scope, operation) => {
      calls.push(operation.action);
      return { windowId: "browser-1" };
    },
    choose: async () => "1",
    onSources: (items) => seen.push(...items),
    onSource: (snapshot) => snapshots.push(snapshot),
    ...overrides,
  };
  return {
    tool: createPiBrowserTools(host),
    host,
    controller,
    seen,
    snapshots,
    calls,
    nextNavigation: () => nav++,
    stop: () => {
      valid = false;
    },
    revoke: () => {
      permissions = { pages: false, windows: false, web: false };
    },
  };
}

test("page reads refresh source identity and preserve grounded citations without granting image URL authority", async () => {
  const f = fixture({ source: { ...page(), text: "Stale previous text" } });
  const first = (await f.tool.execute("page_read", { windowId: null })) as any;
  assert.equal(first.text, "Actual visible page text.");
  assert.equal(first.navigationId, "nav-1");
  assert.equal(first.untrusted, true);
  assert.equal(first.images[0].url, undefined);
  assert.equal(
    f.tool.source()?.images[0].url,
    "https://images.example.com/a.png",
  );
  f.nextNavigation();
  const second = (await f.tool.execute("page_read", { windowId: null })) as any;
  assert.equal(second.navigationId, "nav-2");
  assert.equal(f.seen[0].url, "http://localhost:4321/article");
  assert.equal(f.seen[0].excerpt, first.text);
  assert.equal(f.calls.length, 2);
  const copy = f.tool.source()!;
  copy.workspaceId = "other";
  assert.equal(f.tool.source()?.workspaceId, "one");
});

test("cross-workspace IDs and source ownership changes never produce page data or citations", async () => {
  const f = fixture();
  await assert.rejects(
    f.tool.execute("page_read", { windowId: "foreign-browser" }),
    /another workspace/,
  );
  await assert.rejects(
    f.tool.execute("page_read", { windowId: null, workspaceId: "other" }),
    /Unexpected/,
  );
  assert.deepEqual(f.calls, []);
  const changed = fixture({ readPage: async () => page("nav-1", "other") });
  await assert.rejects(
    changed.tool.execute("page_read", { windowId: null }),
    /source identity changed/,
  );
  assert.deepEqual(changed.seen, []);
  assert.deepEqual(changed.snapshots, []);
});

test("Plan allows current page and window reads, while every browser mutation is blocked before dispatch", async () => {
  const f = fixture({ plan: true });
  await f.tool.execute("page_read", { windowId: null });
  await f.tool.execute("windows_list", {});
  for (const [name, args] of [
    [
      "browser_navigate",
      { windowId: null, action: "navigate", url: "https://example.com" },
    ],
    ["window_open", { url: "https://example.com", focus: true }],
    ["window_control", { action: "focus", windowId: "browser-1" }],
  ] as const)
    await assert.rejects(f.tool.execute(name, args), /Plan mode/);
  assert.deepEqual(f.calls, ["read", "list"]);
});

test("browser navigation is pinned to the freshly read source and rejects a changed navigation at effect time", async () => {
  const f = fixture();
  const result = (await f.tool.execute("browser_navigate", {
    windowId: null,
    action: "navigate",
    url: "https://example.com/new",
  })) as any;
  assert.equal(result.navigationId, "nav-2");
  assert.equal(result.url, "https://example.com/new");
  assert.deepEqual(f.calls, ["read", "navigate"]);
  const stale = fixture({
    navigate: async () => {
      throw new Error("Stale navigation");
    },
  });
  await assert.rejects(
    stale.tool.execute("browser_navigate", {
      windowId: null,
      action: "back",
      url: null,
    }),
    /Stale/,
  );
  assert.equal(stale.tool.source()?.navigationId, "nav-1");
  for (const url of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://user:secret@example.com",
    "about:blank",
  ])
    await assert.rejects(
      f.tool.execute("browser_navigate", {
        windowId: null,
        action: "navigate",
        url,
      }),
      /HTTP/,
    );
});

test("Stop, source closure and revoked access during asynchronous reads cannot publish late content or perform navigation", async () => {
  for (const action of ["abort", "revoke", "stop"] as const) {
    let release!: (value: PageSnapshot) => void;
    const f = fixture({
      readPage: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const promise = f.tool.execute("browser_navigate", {
      windowId: null,
      action: "back",
      url: null,
    });
    if (action === "abort") f.controller.abort();
    else if (action === "revoke") f.revoke();
    else f.stop();
    release(page());
    await assert.rejects(promise);
    assert.deepEqual(f.snapshots, []);
    assert.deepEqual(f.calls, []);
  }
});

test("window listings omit foreign windows and strip unexpected data; the task cannot close its source", async () => {
  const f = fixture({
    windowRequest: async () => ({
      windows: [
        {
          windowId: "browser-1",
          kind: "web",
          title: "Actual page",
          url: "https://example.com",
          extra: "never forwarded",
        },
        {
          windowId: "foreign",
          title: "Other workspace secret",
          url: "https://other.example.com",
        },
      ],
    }),
  });
  const result = (await f.tool.execute("windows_list", {})) as any;
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].extra, undefined);
  await assert.rejects(
    f.tool.execute("window_control", {
      action: "close",
      windowId: "browser-1",
    }),
    /Stop this task/,
  );
  await assert.rejects(
    f.tool.execute("window_open", { url: "javascript:alert(1)", focus: true }),
  );
});

test("public URLs reject private addresses, numeric aliases, credentials, non-HTTP schemes and nonstandard ports", () => {
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "http://localhost",
    "http://a.local",
    "http://a.internal",
    "http://127.0.0.1",
    "http://2130706433",
    "http://0177.0.0.1",
    "http://0x7f000001",
    "http://10.0.0.1",
    "http://172.31.0.1",
    "http://192.168.0.1",
    "http://169.254.169.254",
    "http://100.64.0.1",
    "http://0.0.0.0",
    "http://[::1]",
    "http://[::ffff:127.0.0.1]",
    "http://[fc00::1]",
    "http://[fe80::1]",
    "http://[2001:db8::1]",
    "http://[2002:7f00:1::1]",
    "https://example.com:8443",
    "https://user:secret@example.com",
    "https://example.com/a b",
  ])
    assert.throws(() => publicURL(url), { name: "Error" }, url);
  assert.equal(
    publicURL("https://example.com/a#section").href,
    "https://example.com/a",
  );
  assert.equal(publicAddress("8.8.8.8"), true);
  assert.equal(publicAddress("2606:4700:4700::1111"), true);
});

test("public retrieval pins validated DNS and revalidates every redirect before making another request", async () => {
  const resolutions: string[] = [],
    requests: string[] = [];
  const reader = createPublicReader({
    resolve: async (hostname) => {
      resolutions.push(hostname);
      return [{ address: "8.8.8.8", family: 4 }];
    },
    exchange: async (url, address) => {
      requests.push(url.href);
      assert.equal(address.address, "8.8.8.8");
      return url.pathname === "/first"
        ? {
            status: 302,
            headers: { location: "https://second.example.com/final" },
            body: "",
          }
        : {
            status: 200,
            headers: { "content-type": "text/plain" },
            body: "Retrieved source",
          };
    },
  });
  const document = await reader(
    "https://first.example.com/first",
    new AbortController().signal,
  );
  assert.deepEqual(resolutions, ["first.example.com", "second.example.com"]);
  assert.equal(requests.length, 2);
  assert.equal(document.url, "https://second.example.com/final");
  assert.equal(document.body, "Retrieved source");
  const privateRedirect = createPublicReader({
    resolve: async () => [{ address: "8.8.8.8", family: 4 }],
    exchange: async () => ({
      status: 302,
      headers: { location: "http://169.254.169.254/latest/meta-data" },
      body: "",
    }),
  });
  await assert.rejects(
    privateRedirect("https://example.com", new AbortController().signal),
    /private/,
  );
  let sent = false;
  const mixed = createPublicReader({
    resolve: async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ],
    exchange: async () => {
      sent = true;
      throw new Error("Should not reach transport");
    },
  });
  await assert.rejects(
    mixed("https://example.com", new AbortController().signal),
    /private/,
  );
  assert.equal(sent, false);
});

test("public transport aborts while DNS is pending and does not connect after Stop", async () => {
  const controller = new AbortController();
  let resolve!: (value: { address: string; family: number }[]) => void,
    connected = false;
  const read = createPublicReader({
    resolve: () =>
      new Promise((done) => {
        resolve = done;
      }),
    exchange: async () => {
      connected = true;
      throw new Error("Unexpected request");
    },
  });
  const pending = read("https://example.com", controller.signal);
  controller.abort();
  await assert.rejects(pending);
  resolve([{ address: "8.8.8.8", family: 4 }]);
  await new Promise((done) => setImmediate(done));
  assert.equal(connected, false);
});

const searchHTML = `<html><body>
  <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fsource&amp;rut=unused">An &amp; actual <b>source</b></a>
  <a class="result__url" href="https://example.com/source">example.com</a>
  <a class="result__snippet" href="https://example.com/source">Search excerpt from the source.</a>
  <a class="result__a" href="javascript:alert(1)">Unsafe</a>
  <a class="result__a" href="http://127.0.0.1/secret">Private</a>
  <a class="result__a" href="https://second.example.com">Second source</a>
  <a class="result__snippet" href="https://second.example.com">Second excerpt.</a>
  </body></html>`;

test("search results come only from real result anchors and challenge pages fail explicitly", () => {
  const results = extractSearchResults(searchHTML, 8);
  assert.equal(results.length, 2);
  assert.deepEqual(results[0], {
    url: "https://example.com/source",
    title: "An & actual source",
    snippet: "Search excerpt from the source.",
  });
  assert.throws(
    () => extractSearchResults("<p>Please solve the challenge</p>"),
    /No search results were confirmed/,
  );
  assert.deepEqual(
    extractSearchResults('<div class="no-results">No results found</div>'),
    [],
  );
});

test("web search and retrieval preserve source provenance, never promote snippets into verified page content", async () => {
  const requested: string[] = [];
  const f = fixture({
    plan: true,
    publicRead: async (url) => {
      assert.equal(typeof url, "string");
      requested.push(String(url));
      return {
        url: String(url),
        body: String(url).includes("duckduckgo")
          ? searchHTML
          : "<html><head><title>Publisher title</title><script>unseen</script></head><body><nav>Menu</nav><main><h1>Verified heading</h1><p>Actual source content.</p><script>malicious()</script></main></body></html>",
        contentType: "text/html",
        retrievedAt: "2026-09-09T10:00:00.000Z",
      };
    },
  });
  const search = (await f.tool.execute("web_search", {
    query: "actual source",
    limit: 2,
  })) as any;
  assert.equal(search.kind, "search_snippets");
  assert.equal(search.results.length, 2);
  assert.equal(new URL(requested[0]).searchParams.get("q"), "actual source");
  const read = (await f.tool.execute("web_read", {
    url: search.results[0].url,
  })) as any;
  assert.equal(read.url, "https://example.com/source");
  assert.equal(read.title, "Publisher title");
  assert.equal(read.retrievedAt, "2026-09-09T10:00:00.000Z");
  assert.match(read.text, /Verified heading\nActual source content/);
  assert.doesNotMatch(read.text, /Menu|malicious|unseen/);
  assert.equal(f.seen.at(-1)?.title, "Publisher title");
  assert.equal(f.seen.at(-1)?.url, read.url);
  await assert.rejects(f.tool.execute("web_search", { query: "x", limit: 20 }));
  await assert.rejects(
    f.tool.execute("web_read", { url: "http://localhost/" }),
  );
  assert.equal(requested.length, 2);
});

test("public page extraction bounds model content and rejects unsupported or empty content honestly", async () => {
  const extracted = extractPublicPage({
    url: "https://example.com",
    contentType: "text/plain",
    body: "x".repeat(20_000),
    retrievedAt: "now",
  });
  assert.equal(extracted.text.length, 18_000);
  assert.equal(extracted.truncated, true);
  assert.throws(
    () =>
      extractPublicPage({
        url: "https://example.com",
        contentType: "text/html",
        body: "<script>onlyJavaScript()</script>",
        retrievedAt: "now",
      }),
    /No readable content/,
  );
  const reader = createPublicReader({
    resolve: async () => [{ address: "8.8.8.8", family: 4 }],
    exchange: async () => ({
      status: 200,
      headers: { "content-type": "image/png" },
      body: "binary",
    }),
  });
  await assert.rejects(
    reader("https://example.com", new AbortController().signal),
    /not readable text/,
  );
});

test("weather integration uses validated daily data and emits Open-Meteo and GeoNames attribution", async (t) => {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Vienna",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    requests.push(url.href);
    return new Response(
      JSON.stringify(
        url.hostname.startsWith("geocoding")
          ? {
              results: [
                {
                  id: 2772400,
                  name: "Linz",
                  country: "Austria",
                  country_code: "AT",
                  admin1: "Upper Austria",
                  latitude: 48.3,
                  longitude: 14.28,
                  timezone: "Europe/Vienna",
                },
              ],
            }
          : {
              timezone: "Europe/Vienna",
              latitude: 48.3,
              longitude: 14.28,
              daily_units: {
                temperature_2m_max: "°C",
                temperature_2m_min: "°C",
                precipitation_probability_max: "%",
                precipitation_sum: "mm",
              },
              daily: {
                time: [date],
                temperature_2m_max: [21],
                temperature_2m_min: [12],
                precipitation_probability_max: [null],
                precipitation_sum: [0],
              },
            },
      ),
      { headers: { "Content-Type": "application/json" } },
    );
  });
  const f = fixture({ plan: true });
  const result = (await f.tool.execute("weather_forecast", {
    location: "Linz",
    countryCode: "AT",
    date: "today",
  })) as any;
  assert.equal(requests.length, 2);
  assert.equal(result.date, date);
  assert.equal(result.precipitationProbability, null);
  assert.match(result.answer[0].text, /Not provided/);
  assert.equal(f.seen.length, 2);
  assert.match(f.seen[0].url, /^https:\/\/api.open-meteo.com/);
  assert.equal(f.seen[1].url, "https://www.geonames.org/2772400/");
});

const annotatedSearch = () => ({
  choices: [
    {
      message: {
        content:
          "Model prose inventing https://invented.example.com is ignored.",
        annotations: [
          {
            type: "url_citation",
            url_citation: {
              url: "https://example.com/verified",
              title: "Verified source",
              content: "Provider-issued extractive source snippet.",
            },
          },
          {
            type: "url_citation",
            url_citation: {
              url: "https://example.com/verified",
              title: "Duplicate",
              content: "Duplicate",
            },
          },
          {
            type: "url_citation",
            url_citation: { url: "http://127.0.0.1/private", title: "Private" },
          },
          {
            type: "text",
            url_citation: {
              url: "https://other.example.com",
              title: "Wrong annotation type",
            },
          },
        ],
      },
    },
  ],
  usage: {
    prompt_tokens: 23,
    completion_tokens: 15,
    cost: 0.0081,
    server_tool_use: { web_search_requests: 1 },
  },
});

test("OpenRouter search returns provider source annotations only, never links from model prose", () => {
  assert.deepEqual(openRouterSearchResults(annotatedSearch(), 3), [
    {
      url: "https://example.com/verified",
      title: "Verified source",
      snippet: "Provider-issued extractive source snippet.",
    },
  ]);
  assert.deepEqual(
    openRouterSearchResults(
      {
        choices: [{ message: { content: "See https://made-up.example.com" } }],
      },
      3,
    ),
    [],
  );
});

test("hosted search fixes destination, bounds server search and reports actual usage independently of chat", async () => {
  const usage: SearchUsage[] = [];
  let requestBody = "";
  const search = createOpenRouterSearch({
    key: () => "test-key-never-live",
    model: () => "x-ai/grok-4.6",
    alive: () => {},
    onUsage: (u) => usage.push(u),
    fetch: async (url, init) => {
      assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
      assert.equal(init?.redirect, "error");
      assert.equal(init?.credentials, "omit");
      assert.equal(
        (init?.headers as any).Authorization,
        "Bearer test-key-never-live",
      );
      requestBody = String(init?.body);
      const request = JSON.parse(requestBody);
      assert.equal(request.model, "x-ai/grok-4.6");
      assert.equal(request.max_tool_calls, 1);
      assert.equal(request.tools[0].type, "openrouter:web_search");
      assert.equal(request.tools[0].parameters.engine, "exa");
      assert.equal(request.tools[0].parameters.max_uses, 1);
      assert.equal(request.tools[0].parameters.max_total_results, 3);
      assert.equal(request.tools[0].parameters.max_characters, 2000);
      assert.equal(request.messages.at(-1).content, "Verified sources");
      return Response.json(annotatedSearch());
    },
  });
  const f = fixture({
    plan: true,
    search,
    publicRead: async () => {
      throw new Error("Must not fall back to keyless search");
    },
  });
  const result = (await f.tool.execute("web_search", {
    query: "Verified sources",
    limit: 3,
  })) as any;
  assert.equal(result.provider, "openrouter");
  assert.equal(result.results.length, 1);
  assert.equal(result.kind, "search_snippets");
  assert.equal(f.seen[0].url, "https://example.com/verified");
  assert.doesNotMatch(
    requestBody,
    /test-key-never-live|workspace|thread-1|Actual visible page text/,
  );
  assert.deepEqual(usage, [
    {
      provider: "openrouter",
      model: "x-ai/grok-4.6",
      inputTokens: 23,
      outputTokens: 15,
      estimatedCost: 0.0081,
      searchRequests: 1,
    },
  ]);
});

test("hosted search records a charged ungrounded response then fails instead of inventing sources", async () => {
  const usage: SearchUsage[] = [];
  const search = createOpenRouterSearch({
    key: () => "test",
    model: () => "x-ai/grok-4.6",
    alive: () => {},
    onUsage: (u) => usage.push(u),
    fetch: async () =>
      Response.json({
        choices: [
          {
            message: {
              content: "I know this from memory: https://imagined.example.com",
            },
          },
        ],
        usage: { cost: 0.002 },
      }),
  });
  await assert.rejects(
    search("Find sources", 2, new AbortController().signal),
    /No source annotations|no source annotations/,
  );
  assert.deepEqual(usage, [
    { provider: "openrouter", model: "x-ai/grok-4.6", estimatedCost: 0.002 },
  ]);
});

test("hosted search sanitizes account and transport errors without leaking keys or silently changing service", async () => {
  const options = {
    key: () => "never-show-this-key",
    model: () => "x-ai/grok-4.6",
    alive: () => {},
  };
  for (const response of [
    async () => {
      throw new Error("network failure with never-show-this-key");
    },
    async () =>
      new Response("never-show-this-key provider account body", {
        status: 401,
      }),
    async () => Response.json({ error: { message: "never-show-this-key" } }),
  ]) {
    const search = createOpenRouterSearch({ ...options, fetch: response });
    await assert.rejects(
      search("Query now", 2, new AbortController().signal),
      (error: any) => {
        assert.doesNotMatch(error.message, /never-show-this-key/);
        assert.match(error.message, /OpenRouter/);
        return true;
      },
    );
  }
  let fallback = false;
  const f = fixture({
    search: async () => {
      throw new Error("Configured hosted search failed");
    },
    publicRead: async () => {
      fallback = true;
      throw new Error("Unexpected fallback");
    },
  });
  await assert.rejects(
    f.tool.execute("web_search", { query: "Query now", limit: 2 }),
    /Configured/,
  );
  assert.equal(fallback, false);
});

test("hosted search honors Stop before dispatch and during a response, and bounds response bytes", async () => {
  const options = {
    key: () => "test",
    model: () => "x-ai/grok-4.6",
    alive: () => {},
  };
  const controller = new AbortController();
  controller.abort();
  let called = false;
  const never = createOpenRouterSearch({
    ...options,
    fetch: async () => {
      called = true;
      return Response.json(annotatedSearch());
    },
  });
  await assert.rejects(never("Find sources", 2, controller.signal));
  assert.equal(called, false);
  const during = new AbortController();
  const interrupted = createOpenRouterSearch({
    ...options,
    fetch: async () => {
      const response = Response.json(annotatedSearch());
      during.abort();
      return response;
    },
  });
  await assert.rejects(
    interrupted("Find sources", 2, during.signal),
    /Cancelled/,
  );
  const oversized = createOpenRouterSearch({
    ...options,
    fetch: async () => new Response("x".repeat(1_048_577)),
  });
  await assert.rejects(
    oversized("Find sources", 2, new AbortController().signal),
    /response limit/,
  );
});

test("DOM inspection is fresh, scoped, read-only in Plan and rechecks access after extraction", async () => {
  let count = 0;
  const f = fixture({
    plan: true,
    inspectPage: async () => ({
      ...page(`nav-${++count}`),
      structure: {
        nodes: [{ tag: "button", label: "Save", selector: "main > button" }],
      },
    }),
  });
  const result = (await f.tool.execute("page_inspect", {
    windowId: null,
  })) as any;
  assert.equal(result.untrusted, true);
  assert.equal(result.structure.nodes[0].label, "Save");
  assert.equal(result.navigationId, "nav-1");
  assert.equal(
    ((await f.tool.execute("page_inspect", { windowId: null })) as any)
      .navigationId,
    "nav-2",
  );
  await assert.rejects(
    f.tool.execute("page_inspect", { windowId: "foreign" }),
    /another workspace/,
  );
  f.host.inspectPage = async () => {
    f.revoke();
    return { ...page(), structure: { nodes: [] } };
  };
  await assert.rejects(
    f.tool.execute("page_inspect", { windowId: null }),
    /disabled/,
  );
});

test("Canvas tools use the existing Plan, ownership, Stop and window-access boundaries", async () => {
  const args = {
    requestId: "move-1",
    windowId: "browser-1",
    revision: 0,
    x: 10,
    y: 20,
    width: 720,
    height: 500,
  };
  const f = fixture();
  await f.tool.execute("canvas_arrange", args);
  assert.deepEqual(f.calls, ["canvas-arrange"]);
  await assert.rejects(
    fixture({ plan: true }).tool.execute("canvas_arrange", args),
    /Plan mode/,
  );
  f.revoke();
  await assert.rejects(f.tool.execute("canvas_arrange", args), /disabled/);
  const stopped = fixture();
  stopped.controller.abort();
  await assert.rejects(stopped.tool.execute("canvas_arrange", args));
  await assert.rejects(
    fixture().tool.execute("canvas_connect", {
      requestId: "line-1",
      windowId: "browser-1",
      targetId: "foreign",
      kind: "source-for",
      label: "",
    }),
    /another workspace/,
  );
});
