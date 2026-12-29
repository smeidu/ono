import { t as uiText } from "../../../shared/i18n";
import {
  emptyTripValues,
  tripPanel,
  tripInputErrors,
  tripStale,
  type TripPanel,
} from "../../../shared/trip";
import type { AgentWindowRequest } from "../../../shared/agent-windows";
import type { BrowserWindowState } from "../../../shared/contracts";
import { closeWindow } from "./close";
import { useOS } from "./store";

type WindowResult = {
  windows?: { windowId: string; [key: string]: any }[];
  [key: string]: any;
};
const canvasReceipts = new Map<
  string,
  { payload: string; value: WindowResult }
>();

export async function operateAgentWindow(
  request: AgentWindowRequest,
  active: () => Promise<boolean>,
): Promise<WindowResult> {
  const { workspaceId, operation } = request;
  const workspace = () => {
    const ws = useOS.getState().workspaces.find((w) => w.id === workspaceId);
    if (!ws) throw new Error(uiText("Unknown project"));
    return ws;
  };
  const describe = (item: BrowserWindowState) => {
    let url: string | null = null;
    if (item.kind === "web") {
      try {
        const u = new URL(item.url);
        u.username = "";
        u.password = "";
        u.search = "";
        u.hash = "";
        url = u.href;
      } catch {
        /* An in-progress navigation may have no address yet. */
      }
    }
    return {
      windowId: item.id,
      kind: item.kind,
      title: item.title.slice(0, 500),
      url,
      pinned: item.pinned,
      createdSequence: item.createdSequence,
      placement: workspace().canvas?.placements[item.id],
      focused: workspace().windows[workspace().focusIndex]?.id === item.id,
    };
  };
  if (!(await active())) throw new Error(uiText("Cancelled"));
  const ws = workspace();
  const receiptKey =
    "commandId" in operation && operation.commandId
      ? `${workspaceId}:${request.threadId}:${operation.commandId}`
      : null;
  const payload = JSON.stringify(operation);
  const receipt = receiptKey && canvasReceipts.get(receiptKey);
  if (receipt) {
    if (receipt.payload !== payload)
      throw Error("This requestId already belongs to a different Canvas edit.");
    return receipt.value;
  }
  const remember = (value: WindowResult) => {
    if (receiptKey) canvasReceipts.set(receiptKey, { payload, value });
    while (canvasReceipts.size > 512)
      canvasReceipts.delete(canvasReceipts.keys().next().value!);
    return value;
  };
  if (operation.action === "canvas-branch") {
    if (
      !ws.canvas ||
      operation.windowIds.some((id) => !ws.windows.some((w) => w.id === id))
    )
      throw Error(uiText("Choose input windows in this Canvas project."));
    if (ws.windows.length >= 128)
      throw Error(uiText("Close a window before opening more."));
    const created = await window.pagi.intelligence({
      action: "canvas-branch",
      workspaceId,
      threadId: request.threadId,
      payload: {
        requestId: operation.commandId,
        purpose: operation.purpose,
        windowIds: operation.windowIds,
      },
    });
    if (!(await active()))
      throw Error(
        uiText(
          "Cancelled. The prepared conversation is saved, but was not started.",
        ),
      );
    useOS.getState().peer(workspaceId, "thread", created.threadId, false);
    const item = workspace().windows.find(
      (w) => w.kind === "thread" && w.refId === created.threadId,
    )!;
    useOS
      .getState()
      .update(item.id, { title: operation.purpose.slice(0, 120) });
    useOS.getState().connectCanvas(workspaceId, {
      id: `branch-${created.threadId}`,
      from: operation.windowIds[0],
      to: item.id,
      kind: "alternative-to",
      label: uiText("Scoped research"),
    });
    return remember({
      ...describe(workspace().windows.find((w) => w.id === item.id)!),
      message: uiText(
        "Prepared. The user can open this conversation and start it after the current task finishes.",
      ),
    });
  }
  if (operation.action === "trip-read") {
    const item = ws.windows.find(
      (w) => w.id === operation.windowId && w.kind === "trip",
    );
    if (!item?.trip)
      throw Error(uiText("Choose a trip window in this project."));
    return {
      ...describe(item),
      panel: tripPanel(item.trip),
      stale: tripStale(item.trip, ws.windows),
      untrusted: true,
    };
  }
  if (operation.action === "trip-preferences") {
    const existing = ws.windows.find((w) => w.trip?.type === "preferences");
    if (existing) return remember(describe(existing));
    if (ws.windows.length >= 128)
      throw Error(uiText("Close a window before opening more."));
    const id = useOS
      .getState()
      .addTrip(workspaceId, uiText("Trip preferences"), {
        version: 1,
        type: "preferences",
        revision: 0,
        values: emptyTripValues(),
      });
    return remember(describe(workspace().windows.find((w) => w.id === id)!));
  }
  if (
    operation.action === "trip-comparison" ||
    operation.action === "trip-summary"
  ) {
    const input = ws.windows.find((w) => w.id === operation.windowId)?.trip;
    const type =
      operation.action === "trip-comparison" ? "comparison" : "summary";
    if (
      !input ||
      input.revision !== operation.revision ||
      tripStale(input, ws.windows)
    )
      throw Error(
        uiText(
          "Trip inputs changed. Read them again before refreshing; the existing result was kept.",
        ),
      );
    const existing = ws.windows.find((w) =>
      type === "comparison"
        ? w.trip?.type === "comparison" &&
          w.trip.preferencesId === operation.windowId
        : w.trip?.type === "summary" &&
          w.trip.comparisonId === operation.windowId,
    );
    if (!existing && ws.windows.length >= 128)
      throw Error(uiText("Close a window before opening more."));
    let panel: TripPanel;
    if (
      operation.action === "trip-comparison" &&
      input.type === "preferences"
    ) {
      const errors = tripInputErrors(input.values);
      if (errors.length) throw Error(errors.join(" "));
      panel = tripPanel({
        version: 1,
        type,
        revision: (existing?.trip?.revision ?? -1) + 1,
        preferencesId: operation.windowId,
        inputRevision: input.revision,
        conditions: input.values,
        options: operation.options,
        selectedId:
          existing?.trip?.type === "comparison"
            ? existing.trip.selectedId
            : null,
      });
    } else if (
      operation.action === "trip-summary" &&
      input.type === "comparison"
    ) {
      panel = tripPanel({
        version: 1,
        type,
        revision: (existing?.trip?.revision ?? -1) + 1,
        comparisonId: operation.windowId,
        inputRevision: input.revision,
        conditions: input.conditions,
        options: input.selectedId
          ? input.options.filter((o) => o.id === input.selectedId)
          : input.options,
        text: operation.text,
        unknowns: operation.unknowns,
      });
    } else
      throw Error(
        uiText(
          "Choose preferences for a comparison, or a comparison for a summary.",
        ),
      );
    const id =
      existing?.id ??
      useOS
        .getState()
        .addTrip(
          workspaceId,
          type === "comparison"
            ? uiText("Trip comparison")
            : uiText("Trip summary"),
          panel,
        );
    if (existing) useOS.getState().update(id, { trip: panel });
    if (
      ws.canvas &&
      !ws.canvas.relationships.some(
        (r) => r.from === operation.windowId && r.to === id,
      )
    )
      useOS.getState().connectCanvas(workspaceId, {
        id: crypto.randomUUID(),
        from: operation.windowId,
        to: id,
        kind: type === "summary" ? "summarizes" : "source-for",
      });
    useOS
      .getState()
      .setNotice(
        uiText(
          "{0} is ready. Open it from Canvas Windows when you are ready.",
          type === "comparison"
            ? uiText("Trip comparison")
            : uiText("Trip summary"),
        ),
      );
    return remember({
      ...describe(workspace().windows.find((w) => w.id === id)!),
      revision: panel.revision,
    });
  }
  if (operation.action === "list")
    return {
      windows: ws.windows.map(describe),
      relationships: ws.canvas?.relationships ?? [],
    };
  if (
    operation.action === "canvas-arrange" ||
    operation.action === "canvas-connect" ||
    operation.action === "canvas-disconnect"
  ) {
    if (!ws.canvas)
      throw new Error(
        uiText("Enable Canvas UI in this project before arranging windows."),
      );
    let value: WindowResult;
    if (operation.action === "canvas-arrange") {
      const p = ws.canvas.placements[operation.windowId];
      if (
        !p ||
        !ws.windows.some(
          (w) => w.id === operation.windowId && !w.workspaceAgent,
        )
      )
        throw new Error(uiText("Choose a Canvas window in this project."));
      if (p.userPositioned)
        throw new Error(
          uiText(
            "The user placed this window. Keep its position; ask them to move it if needed.",
          ),
        );
      if (
        !useOS.getState().setCanvasPlacement(
          workspaceId,
          operation.windowId,
          {
            ...p,
            x: operation.x,
            y: operation.y,
            width: operation.width,
            height: operation.height,
          },
          operation.revision,
        )
      )
        throw new Error(
          uiText("The window layout changed. Read windows_list again."),
        );
      value = describe(
        workspace().windows.find((w) => w.id === operation.windowId)!,
      );
    } else if (operation.action === "canvas-connect") {
      if (
        ![operation.windowId, operation.targetId].every((id) =>
          ws.windows.some((w) => w.id === id && !w.workspaceAgent),
        )
      )
        throw new Error(
          uiText("Connections require two Canvas windows in this project."),
        );
      const existing = ws.canvas.relationships.find(
        (r) =>
          r.from === operation.windowId &&
          r.to === operation.targetId &&
          r.kind === operation.kind,
      );
      const relationship = {
        id: existing?.id ?? crypto.randomUUID(),
        from: operation.windowId,
        to: operation.targetId,
        kind: operation.kind,
        label: operation.label,
      };
      useOS.getState().connectCanvas(workspaceId, relationship);
      value = relationship;
    } else {
      if (!ws.canvas.relationships.some((r) => r.id === operation.connectionId))
        throw new Error(uiText("Connection no longer exists in this project."));
      useOS.getState().disconnectCanvas(workspaceId, operation.connectionId);
      value = { removed: operation.connectionId };
    }
    return remember(value);
  }
  if (operation.action === "open") {
    if (ws.windows.length >= 128)
      throw new Error(
        uiText("Close a window before opening more in this project."),
      );
    const id = useOS
      .getState()
      .open(
        operation.url,
        workspaceId,
        "web",
        useOS.getState().navigationMode === "canvas" ? false : operation.focus,
      );
    return remember({
      ...describe(workspace().windows.find((w) => w.id === id)!),
      loading: operation.url !== "about:blank",
    });
  }
  const item = ws.windows.find((w) => w.id === operation.windowId);
  if (!item)
    throw new Error(
      uiText(
        "Window is closed or belongs to another project. Refresh windows_list.",
      ),
    );
  if (operation.action === "focus") {
    if (useOS.getState().navigationMode === "canvas") {
      useOS
        .getState()
        .setNotice(
          uiText(
            "Ready on Canvas: {0}. Open it from Windows when you are ready.",
            item.title,
          ),
        );
      return describe(item);
    }
    useOS.getState().focus(item.id);
    // Work in a background workspace never switches the user's workspace.
    const current = workspace();
    if (current.layoutMode === "overview")
      useOS.setState((s) => ({
        workspaces: s.workspaces.map((w) =>
          w.id === workspaceId
            ? {
                ...w,
                layoutMode: w.priorLayout,
                selection: [],
                overviewQuery: "",
              }
            : w,
        ),
      }));
  } else if (operation.action === "pin" || operation.action === "unpin") {
    if (item.kind === "system")
      throw new Error(uiText("Settings cannot be pinned."));
    useOS.getState().update(item.id, { pinned: operation.action === "pin" });
  } else if (operation.action === "close") {
    if (
      (item.kind === "thread" && item.refId === request.threadId) ||
      item.id === request.browserWindowId ||
      (item.kind === "artifact" && item.refId === request.artifactId)
    )
      throw new Error(
        uiText(
          "This window belongs to the current run. Stop the run before closing it.",
        ),
      );
    const closed = await closeWindow(
      item,
      active,
      useOS.getState().activeWorkspaceId === workspaceId,
    );
    return {
      windowId: item.id,
      closed,
      message: closed
        ? uiText("Window closed.")
        : uiText(
            "Window kept open. It has unsaved changes, a save choice was cancelled, or the run stopped.",
          ),
    };
  }
  return describe(workspace().windows.find((w) => w.id === item.id)!);
}

export function connectAgentWindows() {
  return window.pagi.onAgentWindowRequest((incoming) => {
    void (async () => {
      const request = await window.pagi.claimAgentWindowRequest(
        incoming.requestId,
      );
      if (!request) return;
      try {
        const value = await operateAgentWindow(request, () =>
          window.pagi.agentWindowRequestActive(request.requestId),
        );
        await window.pagi.completeAgentWindowRequest(request.requestId, {
          value,
        });
      } catch (e) {
        await window.pagi.completeAgentWindowRequest(request.requestId, {
          error:
            e instanceof Error ? e.message : uiText("Window operation failed"),
        });
      }
    })().catch(() => {});
  });
}
