import { create } from "zustand";
import type {
  AppUpdateCommand,
  AppUpdateSnapshot,
} from "../../../shared/app-updates";
import { useOS } from "./store";
import { guardDocuments } from "./close";
import { saveUpdateCheckpoint } from "./session";

function readable(error: unknown) {
  return String(error instanceof Error ? error.message : error).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    "",
  );
}
function accept(snapshot: AppUpdateSnapshot) {
  const current = useAppUpdates.getState().snapshot;
  if (!current || snapshot.revision >= current.revision)
    useAppUpdates.setState({ snapshot });
}
export const useAppUpdates = create<{
  snapshot: AppUpdateSnapshot | null;
  error: string;
  restartBusy: boolean;
  installing: boolean;
  deferred: string;
  request(command: AppUpdateCommand): Promise<void>;
  restart(): Promise<void>;
  later(key: string): void;
}>((set, get) => ({
  snapshot: null,
  error: "",
  restartBusy: false,
  installing: false,
  deferred: "",
  later: (key) => set({ deferred: key }),
  request: async (command) => {
    set({ error: "" });
    try {
      accept(await window.pagi.appUpdate(command));
    } catch (error) {
      set({ error: readable(error) });
    }
  },
  restart: async () => {
    if (get().restartBusy || get().installing) return;
    set({ restartBusy: true, error: "" });
    useOS.getState().closeSettings(); // Unsaved file prompts must be reachable.
    try {
      if (!(await guardDocuments())) return;
      const state = await saveUpdateCheckpoint();
      // Freeze workspace navigation only after document guards have finished.
      set({ installing: true });
      const snapshot = await window.pagi.appUpdate({
        action: "restart",
        state,
      });
      accept(snapshot);
      set({ installing: get().snapshot?.phase === "restarting" });
    } catch (error) {
      set({ installing: false, error: readable(error) });
      useOS.getState().openSettings("updates");
    } finally {
      set({ restartBusy: false });
    }
  },
}));

export function connectAppUpdates() {
  let received = false;
  const off = window.pagi.onAppUpdate((snapshot) => {
    received = true;
    accept(snapshot);
    if (useAppUpdates.getState().snapshot?.phase !== "restarting")
      useAppUpdates.setState({ installing: false });
  });
  void window.pagi
    .appUpdate({ action: "status" })
    .then((snapshot) => {
      if (!received) accept(snapshot);
    })
    .catch((error) => useAppUpdates.setState({ error: readable(error) }));
  return off;
}
