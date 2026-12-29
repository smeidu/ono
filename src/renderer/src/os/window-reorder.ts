import { useEffect, useRef, useState, type DragEvent } from "react";
import { useOS } from "./store";

type DraggedWindow = { workspaceId: string; id: string };
type DropTarget = { id: string; placement: "before" | "after" };
// Only drags started by our window controls can reorder workspace windows.
let draggedWindow: DraggedWindow | null = null;

export function useWindowReorder(workspaceId: string) {
  const [source, setSource] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const suppressClickUntil = useRef(0);
  useEffect(() => {
    const reset = () => {
      draggedWindow = null;
      setSource(null);
      setTarget(null);
    };
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
      window.removeEventListener("blur", reset);
    };
  }, [workspaceId]);

  const canDrop = () =>
    draggedWindow?.workspaceId === workspaceId &&
    useOS.getState().activeWorkspaceId === workspaceId &&
    !useOS.getState().managementBusy;
  const canDropOn = (id: string) => {
    if (!canDrop()) return false;
    const windows = useOS
      .getState()
      .workspaces.find((w) => w.id === workspaceId)!.windows;
    return (
      windows.find((w) => w.id === draggedWindow!.id)?.pinned ===
      windows.find((w) => w.id === id)?.pinned
    );
  };
  const placement = (e: DragEvent<HTMLElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    return e.clientX < bounds.left + bounds.width / 2 ? "before" : "after";
  };
  return {
    containerProps: {
      onDragOverCapture(e: DragEvent<HTMLElement>) {
        if (!canDrop()) return;
        // Keep offscreen tabs and lower overview rows reachable during a drag.
        const scroll = e.currentTarget.closest<HTMLElement>(".tabs, .overview");
        if (!scroll) return;
        const bounds = scroll.getBoundingClientRect();
        if (scroll.matches(".tabs")) {
          if (e.clientX < bounds.left + 32) scroll.scrollLeft -= 24;
          if (e.clientX > bounds.right - 32) scroll.scrollLeft += 24;
        } else {
          if (e.clientY < bounds.top + 48) scroll.scrollTop -= 24;
          if (e.clientY > bounds.bottom - 48) scroll.scrollTop += 24;
        }
      },
      onDragLeave(e: DragEvent<HTMLElement>) {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setTarget(null);
      },
    },
    itemProps(id: string) {
      return {
        draggable: true,
        "data-dragging": source === id || undefined,
        "data-drop-position": target?.id === id ? target.placement : undefined,
        onDragStartCapture(e: DragEvent<HTMLElement>) {
          if (
            useOS.getState().managementBusy ||
            (e.target as Element).closest(".overview-actions, .tab-close")
          ) {
            e.preventDefault();
            return;
          }
          e.stopPropagation();
          draggedWindow = { workspaceId, id };
          setSource(id);
          setTarget(null);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("application/x-smeidu-window", id);
        },
        onDragOverCapture(e: DragEvent<HTMLElement>) {
          if (!canDropOn(id)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (draggedWindow!.id === id) {
            setTarget(null);
            return;
          }
          const next: DropTarget = { id, placement: placement(e) };
          setTarget((current) =>
            current?.id === next.id && current.placement === next.placement
              ? current
              : next,
          );
        },
        onDropCapture(e: DragEvent<HTMLElement>) {
          if (!canDropOn(id)) return;
          e.preventDefault();
          e.stopPropagation();
          useOS
            .getState()
            .reorderWindow(workspaceId, draggedWindow!.id, id, placement(e));
          draggedWindow = null;
          setSource(null);
          setTarget(null);
          suppressClickUntil.current = Date.now() + 250;
        },
        onDragEndCapture() {
          suppressClickUntil.current = Date.now() + 250;
        },
        onClickCapture(e: React.MouseEvent<HTMLElement>) {
          if (Date.now() < suppressClickUntil.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        },
      };
    },
  };
}
