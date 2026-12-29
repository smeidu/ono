import { t as uiText } from "../../../shared/i18n";
import { useOS } from "../os/store";
import { Icon } from "./Icon";
export function MacWindowControls() {
  const eink = useOS((s) => s.theme === "eink");
  return (
    <div className="window-controls-space">
      {eink && (
        <div
          className="eink-window-buttons"
          role="group"
          aria-label={uiText("macOS window controls")}
        >
          <button
            aria-label={uiText("Close ONO window")}
            title={uiText("Close window")}
            onClick={() => void window.pagi.shell("close-window")}
          >
            <Icon name="close" size={10} />
          </button>
          <button
            aria-label={uiText("Minimize ONO window")}
            title={uiText("Minimize window")}
            onClick={() => void window.pagi.shell("minimize")}
          >
            <span>−</span>
          </button>
          <button
            aria-label={uiText("Enter macOS fullscreen")}
            title={uiText("Enter fullscreen")}
            onClick={() => void window.pagi.shell("enter-kiosk")}
          >
            <Icon name="expand" size={10} />
          </button>
        </div>
      )}
    </div>
  );
}
