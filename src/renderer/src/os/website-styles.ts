import { t as uiText } from "../../../shared/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserWindowState } from "../../../shared/contracts";
import {
  websiteOrigin,
  type WebsiteStyleStatus,
} from "../../../shared/website-style";
import { useOS } from "./store";
import { saveCurrent } from "./session";
import { openContextPrompt } from "./agent-prompts";
import { agentBusy } from "./agent-state";

export function useWebsiteStyle(
  item: Pick<BrowserWindowState, "id" | "workspaceId" | "url">,
) {
  const origin = websiteOrigin(item.url),
    key = `${item.workspaceId}:${item.id}:${origin}`;
  const current = useRef(key);
  const revision = useRef(0);
  current.current = key;
  const [record, setRecord] = useState<{
    key: string;
    status: WebsiteStyleStatus;
  }>();
  const refresh = useCallback(async () => {
    if (!origin) return;
    const request = ++revision.current;
    try {
      const status = await window.pagi.websiteStyle({
        action: "status",
        workspaceId: item.workspaceId,
        windowId: item.id,
        url: origin,
      });
      if (current.current === key && request === revision.current)
        setRecord({ key, status });
    } catch {
      /* The browser may not have registered yet. Its registration event retries. */
    }
  }, [key, origin, item.workspaceId, item.id]);
  useEffect(() => {
    void refresh();
    return window.pagi.onWebsiteStyles(() => {
      void refresh();
    });
  }, [refresh]);
  return { status: record?.key === key ? record.status : undefined, refresh };
}

/** Sends a separate, visible task without replacing an existing composer draft. */
export async function generateWebsiteStyle(source: BrowserWindowState) {
  const origin = websiteOrigin(source.url);
  if (!origin)
    throw Error(uiText("Open a website before creating an e-ink style."));
  const owns = () =>
    useOS
      .getState()
      .workspaces.find((w) => w.id === source.workspaceId)
      ?.windows.some(
        (w) => w.id === source.id && websiteOrigin(w.url) === origin,
      );
  await openContextPrompt(source.workspaceId, source);
  const item = useOS
    .getState()
    .workspaces.find((w) => w.id === source.workspaceId)
    ?.windows.find((w) => w.id === source.id);
  if (!item?.browserThreadId || !owns())
    throw Error(
      uiText("The website or project changed. Try again from its view menu."),
    );
  await saveCurrent();
  const target = {
    workspaceId: source.workspaceId,
    threadId: item.browserThreadId,
  };
  const thread = await window.pagi.intelligence({
    ...target,
    action: "thread",
  });
  if (thread.plan)
    throw Error(
      uiText(
        "Switch the this browser’s agent to Execute, then create the website style again.",
      ),
    );
  const access = thread.access;
  if (!access.pages || !access.filesWrite)
    throw Error(
      uiText(
        "Connect a project folder and allow page reading and file writing in Agent access to create this style.",
      ),
    );
  if (!owns())
    throw Error(uiText("The website changed. Try again from its view menu."));
  const text = uiText("Create or improve an e-ink style for {0}.", origin);
  const queued = agentBusy(thread.state);
  await window.pagi.intelligence({
    ...target,
    action: queued ? "queue-add" : "start",
    text,
    payload: { websiteStyle: { windowId: source.id, origin } },
  });
  useOS
    .getState()
    .setNotice(
      queued
        ? uiText("Website style queued in this browser’s agent.")
        : uiText("Website style task opened in this browser’s agent."),
    );
}
