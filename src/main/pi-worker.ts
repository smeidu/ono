import { chatGPTWorkerModel } from "../shared/chatgpt-models";
import {
  providerFailure,
  type ProviderFailure,
} from "../shared/provider-failure";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  createModels,
  getSupportedThinkingLevels,
} from "@earendil-works/pi-ai";
import { isApiProvider } from "../shared/intelligence";
import { piApiProvider, discoveredModel } from "./pi-api-provider";
import { lmstudioProvider } from "./pi-lmstudio-provider";
import { localInferenceFetch } from "./local-inference-fetch";
import { piMessage, type PiEvent, type PiRequest } from "./pi-protocol";

const send = (value: unknown) =>
  process.parentPort
    ? process.parentPort.postMessage(value)
    : process.send?.(value);
let failure: ProviderFailure = "connection";
let started = false,
  runId = "",
  seq = 0;
let awaiting: { seq: number; resolve: (value: any) => void } | undefined;
const host = (event: PiEvent) =>
  new Promise<any>((resolve) => {
    if (awaiting) throw new Error("Concurrent Pi host request");
    awaiting = { seq: ++seq, resolve };
    send({ type: "event", runId, seq, event });
  });

async function start(request: PiRequest) {
  const { selection, key } = request;
  if (selection.provider === "lmstudio") failure = "local-connection";
  const models = createModels();
  if (isApiProvider(selection.provider)) {
    // One isolated worker handles exactly one request. The Google SDK only
    // accepts the global fetch. Apply the same no-redirect rule to all SDKs.
    const transport = globalThis.fetch;
    globalThis.fetch = (input, init) =>
      transport(input, { ...init, redirect: "error" });
    models.setProvider(
      piApiProvider(selection.provider, selection.azureBaseUrl),
    );
  } else if (selection.provider === "openai-codex")
    models.setProvider(openaiCodexProvider());
  else if (
    selection.provider === "lmstudio" &&
    request.local &&
    request.local.baseUrl === selection.localBaseUrl &&
    request.local.model.id === selection.model
  )
    models.setProvider(lmstudioProvider(request.local));
  else throw new Error("Provider is outside this evaluation");
  const model =
    models.getModel(selection.provider, selection.model) ??
    (isApiProvider(selection.provider) &&
    request.apiModel?.id === selection.model
      ? discoveredModel(
          selection.provider,
          request.apiModel,
          selection.azureBaseUrl,
        )
      : undefined) ??
    (selection.provider === "openai-codex" &&
    request.chatgptModel?.id === selection.model
      ? chatGPTWorkerModel(request.chatgptModel)
      : undefined);
  if (!model || (!key && selection.provider !== "lmstudio"))
    throw new Error("Model or key unavailable");
  await host({ type: "model", contextWindow: model.contextWindow });
  if (
    request.reasoning &&
    !getSupportedThinkingLevels(model).includes(request.reasoning)
  )
    throw Error("Unsupported thinking effort");
  let turns = 0,
    calls = 0;
  const agent = new Agent({
    initialState: {
      model,
      ...(request.reasoning ? { thinkingLevel: request.reasoning } : {}),
      systemPrompt: request.instructions,
      messages: request.messages.map(piMessage),
      tools: request.tools.map((tool): AgentTool => ({
        ...tool,
        label: tool.name,
        execute: async (callId, args) => {
          if (++calls > 32) throw new Error("Tool limit reached");
          const result = await host({
            type: "tool",
            callId,
            name: tool.name,
            args,
          });
          return {
            content: [{ type: "text", text: JSON.stringify(result) }],
            details: {},
          };
        },
      })),
    },
    toolExecution: "sequential",
    streamFn: async (selected, context, options) => {
      if (
        ++turns > 24 ||
        selected.id !== model.id ||
        selected.provider !== model.provider
      )
        throw new Error("Pi turn limit reached");
      // ONO resolves the selected key or OAuth token in the main process.
      // Avoid credential lookup and environment overrides in the SDK registry.
      return models
        .getProvider(selection.provider)!
        .streamSimple(selected, context, {
          ...options,
          apiKey:
            selection.provider === "openai-codex"
              ? ((await host({ type: "auth" })) as string)
              : key || "local",
          ...(selection.provider === "lmstudio"
            ? {
                fetch: localInferenceFetch(request.local!.baseUrl, !!key),
                cacheRetention: "none" as const,
              }
            : {}),
          maxTokens: Math.min(8192, model.maxTokens),
          maxRetryDelayMs: 1000,
        });
    },
  });
  agent.subscribe(async (event) => {
    if (
      event.type === "message_end" &&
      event.message.role === "assistant" &&
      event.message.errorMessage
    )
      failure =
        selection.provider === "lmstudio"
          ? providerFailure(event.message.errorMessage) === "authentication"
            ? "local-authentication"
            : /context|model|400|404|422/i.test(event.message.errorMessage)
              ? "local-model"
              : "local-connection"
          : providerFailure(event.message.errorMessage);
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_delta"
    )
      await host({ type: "text", text: event.assistantMessageEvent.delta });
    // Pi 1.x carries instructions and tool declarations in system messages.
    // ONO rebuilds those from current permissions for every run.
    if (event.type === "message_end" && event.message.role !== "system")
      await host({ type: "message", message: piMessage(event.message) });
  });
  if (request.images?.length && !model.input.includes("image"))
    throw new Error("Choose a model with image input");
  if (request.prompt !== undefined)
    await agent.prompt(request.prompt, request.images);
  else await agent.continue();
  const last = agent.state.messages.at(-1);
  if (
    last?.role !== "assistant" ||
    !["stop", "length"].includes(last.stopReason)
  )
    throw new Error("Incomplete provider turn");
  send({ type: "done", runId });
}
const receive = (value: any) => {
  if (
    value?.type === "ack" &&
    value.runId === runId &&
    value.seq === awaiting?.seq
  ) {
    const resolve = awaiting!.resolve;
    awaiting = undefined;
    resolve(value.result);
  } else if (value?.type === "start" && !started) {
    started = true;
    runId = value.runId;
    void start(value).catch(() => send({ type: "failed", runId, failure }));
  }
};
if (process.parentPort)
  process.parentPort.on("message", (event) => receive(event.data));
else {
  process.on("message", receive);
  process.once("disconnect", () => process.exit(0));
}
process.on("uncaughtException", () => process.exit(1));
process.on("unhandledRejection", () => process.exit(1));
// Parent owns normal deadlines and pauses them for required questions.
// A lost parent still cannot leave a windowless provider process indefinitely.
setInterval(() => {
  if (process.ppid === 1) process.exit(1);
}, 1000).unref();
