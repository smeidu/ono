import { t as uiText } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import type { Workspace, WorkspaceBackground } from "../../../shared/contracts";
import { useOS } from "../os/store";
import { Icon } from "./Icon";

const images = new Map<string, Promise<string>>();
function loadImage(assetId: string) {
  let image = images.get(assetId);
  if (!image) {
    image = window.pagi.readWorkspaceBackground(assetId).then(async (src) => {
      const decoded = new Image();
      decoded.src = src;
      await decoded.decode();
      return src;
    });
    if (images.size >= 8) images.delete(images.keys().next().value!);
    images.set(assetId, image);
    void image.catch(() => images.delete(assetId));
  }
  return image;
}

function useBackgroundImage(background?: WorkspaceBackground) {
  const assetId = background?.assetId;
  const [result, setResult] = useState({ assetId: "", src: "", error: "" });
  useEffect(() => {
    let cancelled = false;
    if (assetId)
      void loadImage(assetId).then(
        (src) => !cancelled && setResult({ assetId, src, error: "" }),
        () =>
          !cancelled &&
          setResult({
            assetId,
            src: "",
            error: uiText(
              "This image is unavailable. Choose another image or remove it to use your theme.",
            ),
          }),
      );
    return () => {
      cancelled = true;
    };
  }, [background]);
  // Never show the previous workspace's image while the next one loads.
  return result.assetId === assetId ? result : { src: "", error: "" };
}

export function WorkspaceBackdrop({ workspace }: { workspace: Workspace }) {
  const { src } = useBackgroundImage(workspace.background);
  if (!src) return null;
  return (
    <div
      className="workspace-backdrop"
      aria-hidden="true"
      data-workspace-id={workspace.id}
    >
      <img src={src} alt="" />
    </div>
  );
}

export function WorkspaceBackgroundSettings({
  workspace,
}: {
  workspace: Workspace;
}) {
  const { src, error: loadError } = useBackgroundImage(workspace.background);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choosing = useRef(false);
  async function choose(fromProject = false) {
    if (choosing.current) return;
    choosing.current = true;
    setBusy(true);
    setError("");
    try {
      const background = await window.pagi.chooseWorkspaceBackground(
        fromProject ? workspace.id : undefined,
      );
      // Capture the target workspace before opening the native picker.
      if (background)
        useOS.getState().setWorkspaceBackground(workspace.id, background);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message.replace(
              /^Error invoking remote method '[^']+': Error: /,
              "",
            )
          : uiText("The image could not be saved. Please try again."),
      );
    } finally {
      choosing.current = false;
      setBusy(false);
    }
  }
  return (
    <section
      className="workspace-background-settings"
      aria-label={uiText("Background for {0}", workspace.title)}
    >
      <h2>{uiText("Project background")}</h2>
      <p>
        {uiText("Make") + " "}
        {workspace.title}
        {" " + uiText("your own.")}
      </p>
      <div className="workspace-background-preview">
        {src ? (
          <img src={src} alt={uiText("Background for {0}", workspace.title)} />
        ) : (
          <span>
            <Icon name="image" size={24} />
            {workspace.background
              ? loadError
                ? uiText("Image unavailable")
                : uiText("Loading image…")
              : uiText("Theme background")}
          </span>
        )}
      </div>
      {workspace.background && (
        <p
          className="workspace-background-name"
          title={workspace.background.name}
        >
          {workspace.background.name}
        </p>
      )}
      <div className="workspace-background-actions">
        <button
          className="text-button"
          disabled={busy}
          onClick={() => void choose(true)}
        >
          <Icon name="files" size={16} />
          {uiText("From project folder…")}
        </button>
        <button
          className="text-button"
          disabled={busy}
          onClick={() => void choose()}
        >
          <Icon name="image" size={16} />
          {busy
            ? uiText("Choosing image…")
            : workspace.background
              ? uiText("Change image…")
              : uiText("Choose image…")}
        </button>
        {workspace.background && (
          <button
            className="text-button"
            disabled={busy}
            onClick={() => {
              useOS.getState().setWorkspaceBackground(workspace.id);
              setError("");
            }}
          >
            {uiText("Remove image")}
          </button>
        )}
      </div>
      <p className="caption">
        {uiText(
          "Saved locally for this project. PNG, JPG, WebP, GIF or AVIF, up to 20 MB.",
        )}
      </p>
      {(error || loadError) && (
        <p className="workspace-background-error" role="alert">
          {error || loadError}
        </p>
      )}
    </section>
  );
}
