import { t as uiText } from "../../../shared/i18n";
import type { BrowserWindowState } from "../../../shared/contracts";
import { Icon } from "./Icon";
export function BrowserStatus({ item }: { item: BrowserWindowState }) {
  if (item.kind !== "web") return null;
  return (
    <>
      {item.muted && (
        <span
          className="browser-muted"
          title={uiText("Tab muted")}
          aria-label={uiText("Tab muted")}
        >
          <Icon name="mute" size={13} />
        </span>
      )}
      {item.webUnread && (
        <span
          className="browser-unread"
          title={uiText("Unread website activity")}
          aria-label={uiText("Unread website activity")}
        />
      )}
    </>
  );
}
