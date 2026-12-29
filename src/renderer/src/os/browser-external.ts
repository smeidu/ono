import type { BrowserWindowState } from "../../../shared/contracts";

export async function openBrowserPage(item: BrowserWindowState) {
  const target = {
    workspaceId: item.workspaceId,
    windowId: item.id,
    expectedURL: item.url,
  };
  const page = await window.pagi.browserExternal({
    ...target,
    action: "inspect",
  });
  await window.pagi.browserExternal({
    ...target,
    action: "open",
    navigationId: page.navigationId,
  });
}
