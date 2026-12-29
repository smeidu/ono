import { t as uiText } from "../../../shared/i18n";
import { create } from "zustand";
import type { BrowserWindowState, PagiBridge } from "../../../shared/contracts";
import type { Attachment } from "../components/AgentConversation";
import { agentBusy } from "./agent-state";
import { useOS } from "./store";
import { saveCurrent } from "./session";
import { errorMessage } from "./errors";

export interface PromptOwner {
  workspaceId: string;
  windowId: string;
  threadId: string;
  browserWindowId?: string;
}
export interface PromptDraft {
  text: string;
  attachments: Attachment[];
  skills: string[];
  source?: BrowserWindowState;
  sending: boolean;
  attaching: boolean;
  error: string;
}
export const emptyPrompt: PromptDraft = {
  text: "",
  attachments: [],
  skills: [],
  sending: false,
  attaching: false,
  error: "",
};
export const usePrompts = create(() => ({
  drafts: {} as Record<string, PromptDraft>,
  focus: { key: "", revision: 0 },
}));
export const promptKey = (owner: PromptOwner) =>
  `${owner.workspaceId}:${owner.windowId}:${owner.threadId}`;
export function promptOwner(item: BrowserWindowState): PromptOwner | null {
  const threadId =
    item.kind === "web"
      ? item.browserThreadId
      : item.kind === "thread"
        ? item.refId
        : undefined;
  return threadId
    ? {
        workspaceId: item.workspaceId,
        windowId: item.id,
        threadId,
        browserWindowId: item.kind === "web" ? item.id : undefined,
      }
    : null;
}
export const getPrompt = (owner: PromptOwner) =>
  usePrompts.getState().drafts[promptKey(owner)] ?? emptyPrompt;
export function changePrompt(owner: PromptOwner, patch: Partial<PromptDraft>) {
  usePrompts.setState((s) => ({
    drafts: {
      ...s.drafts,
      [promptKey(owner)]: {
        ...(s.drafts[promptKey(owner)] ?? emptyPrompt),
        ...patch,
      },
    },
  }));
}
export function requestPromptFocus(owner: PromptOwner) {
  usePrompts.setState((s) => ({
    focus: { key: promptKey(owner), revision: s.focus.revision + 1 },
  }));
}
function currentWindow(workspaceId: string, id: string) {
  return useOS
    .getState()
    .workspaces.find((w) => w.id === workspaceId)
    ?.windows.find((w) => w.id === id);
}
export function ownsPrompt(owner: PromptOwner) {
  const item = currentWindow(owner.workspaceId, owner.windowId);
  return !!item && promptOwner(item)?.threadId === owner.threadId;
}
function ownsSource(source: BrowserWindowState) {
  const current = currentWindow(source.workspaceId, source.id);
  return (
    !!current &&
    current.kind === source.kind &&
    current.refId === source.refId &&
    current.url === source.url
  );
}
interface PromptServices {
  request: PagiBridge["intelligence"];
  save(): Promise<void>;
  owns(owner: PromptOwner): boolean;
  sourceExists(source: BrowserWindowState): boolean;
}
const services = (): PromptServices => ({
  request: (input) => window.pagi.intelligence(input),
  save: saveCurrent,
  owns: ownsPrompt,
  sourceExists: ownsSource,
});

/** Capture the recipient and payload before any asynchronous work. */
export async function sendPrompt(
  owner: PromptOwner,
  api = services(),
  voice?: { valid(): boolean; blockId?: string },
) {
  const draft = getPrompt(owner),
    text = draft.text.trim();
  if (!text || draft.sending || draft.attaching) return;
  const attachments = [...draft.attachments],
    skills = [...draft.skills],
    source = draft.source;
  const valid = () =>
    api.owns(owner) &&
    (!source || api.sourceExists(source)) &&
    (!voice || voice.valid());
  const guard = () => {
    if (!valid())
      throw new Error(
        uiText(
          "The agent or source view has closed, moved, or changed. Your draft is still here.",
        ),
      );
  };
  const clearSent = () => {
    const current = getPrompt(owner);
    changePrompt(owner, {
      text: current.text.trim() === text ? "" : current.text,
      // A successful turn owns its persisted context. The removable chip is
      // only pending context, so it must not imply it can erase that history.
      source: current.source === source ? undefined : current.source,
      attachments: current.attachments.filter(
        (a) => !attachments.some((sent) => sent.id === a.id),
      ),
    });
  };
  changePrompt(owner, { sending: true, error: "" });
  try {
    guard();
    await api.save();
    guard();
    const thread = await api.request({
      action: "thread",
      workspaceId: owner.workspaceId,
      threadId: owner.threadId,
    });
    guard();
    const target = { workspaceId: owner.workspaceId, threadId: owner.threadId };
    if (
      thread.block &&
      voice &&
      (thread.block.id !== voice.blockId ||
        !thread.block.options?.some(
          (option: string) => option.toLowerCase() === text.toLowerCase(),
        ))
    )
      throw Error(
        uiText(
          "This task now needs a different answer. Review its current question before sending.",
        ),
      );
    if (thread.block && !attachments.length) {
      await api.request({
        ...target,
        action: "resume",
        blockId: thread.block.id,
        text,
      });
    } else if (agentBusy(thread.state)) {
      await api.request({
        ...target,
        action: "queue-add",
        text,
        payload: {
          attachments: attachments.map((a) => a.id),
          skills,
          ...(thread.workspaceAgent && source?.kind === "web"
            ? { sourceWindowId: source.id, sourceUrl: source.url }
            : {}),
        },
      });
    } else {
      await api.request({
        ...target,
        action: "start",
        text,
        browserWindowId: owner.browserWindowId,
        sourceWindowId:
          thread.workspaceAgent && source?.kind === "web"
            ? source.id
            : owner.browserWindowId,
        artifactId: source?.kind === "artifact" ? source.refId : undefined,
        filePath:
          source && ["files", "document"].includes(source.kind)
            ? source.url || undefined
            : undefined,
        payload: {
          attachments: attachments.map((a) => a.id),
          skills,
          ...(thread.workspaceAgent && source?.kind === "web"
            ? { sourceUrl: source.url }
            : {}),
        },
      });
      // Acceptance is an effect: a focus change after the main process accepts
      // a voice request must not leave a retryable copy of that same request.
      if (!valid() && !voice) {
        await api.request({ ...target, action: "cancel" });
        guard();
      }
    }
    clearSent();
  } catch (error) {
    changePrompt(owner, { error: errorMessage(error) });
  } finally {
    changePrompt(owner, { sending: false });
  }
}

export async function attachToPrompt(
  owner: PromptOwner,
  load: () => Promise<Attachment[]>,
  owns = ownsPrompt,
) {
  if (getPrompt(owner).attaching || getPrompt(owner).sending || !owns(owner))
    return;
  changePrompt(owner, { attaching: true, error: "" });
  try {
    const added = await load();
    if (!owns(owner)) return;
    changePrompt(owner, {
      attachments: [...getPrompt(owner).attachments, ...(added ?? [])].filter(
        (a, i, all) => all.findIndex((b) => b.id === a.id) === i,
      ),
    });
  } catch (error) {
    changePrompt(owner, { error: errorMessage(error) });
  } finally {
    changePrompt(owner, { attaching: false });
  }
}

const opening = new Map<string, Promise<void>>();
const contextAgents = new Map<string, PromptOwner>();
/** Opening a prompt never sends a request or changes its captured source. */
export function openContextPrompt(
  workspaceId: string,
  source?: BrowserWindowState,
): Promise<void> {
  const key = `${workspaceId}:${source?.id ?? "new"}`;
  if (opening.has(key)) return opening.get(key)!;
  const work = (async () => {
    try {
      const initial = useOS.getState();
      if (initial.managementBusy) return;
      const focusRevision = initial.navigationRevision;
      const canFocus = () =>
        useOS.getState().activeWorkspaceId === workspaceId &&
        useOS.getState().navigationRevision === focusRevision;
      const sourceStillOpen = () => !source || ownsSource(source);
      let owner = source && promptOwner(source);
      const earlier = contextAgents.get(key);
      if (
        !owner &&
        earlier &&
        ownsPrompt(earlier) &&
        getPrompt(earlier).source &&
        ownsSource(getPrompt(earlier).source!)
      )
        owner = earlier;
      if (!owner) {
        await saveCurrent();
        if (!sourceStillOpen()) return;
        const created = await window.pagi.intelligence({
          action: "create-thread",
          workspaceId,
          browserWindowId: source?.kind === "web" ? source.id : undefined,
        });
        if (
          !sourceStillOpen() ||
          !useOS.getState().workspaces.some((ws) => ws.id === workspaceId)
        )
          return;
        if (source?.kind === "web") {
          useOS.getState().update(source.id, {
            browserThreadId: created.threadId,
            chatOpen: true,
          });
          owner = {
            workspaceId,
            windowId: source.id,
            threadId: created.threadId,
            browserWindowId: source.id,
          };
        } else {
          useOS.getState().peer(workspaceId, "thread", created.threadId, false);
          const item = useOS
            .getState()
            .workspaces.find((ws) => ws.id === workspaceId)!
            .windows.find(
              (w) => w.kind === "thread" && w.refId === created.threadId,
            )!;
          owner = promptOwner(item)!;
          if (source) {
            changePrompt(owner, { source: { ...source } });
            contextAgents.set(key, owner);
          }
        }
        await saveCurrent();
      }
      if (!owner || !ownsPrompt(owner) || !canFocus()) return;
      if (owner.browserWindowId)
        useOS.getState().update(owner.windowId, { chatOpen: true });
      useOS.getState().activateWindow(workspaceId, owner.windowId);
      requestPromptFocus(owner);
    } catch (error) {
      useOS.getState().setNotice(errorMessage(error));
    }
  })().finally(() => opening.delete(key));
  opening.set(key, work);
  return work;
}
