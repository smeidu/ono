import { test } from "node:test";
import assert from "node:assert/strict";
import { useOS } from "../src/renderer/src/os/store";
import {
  useAppUpdates,
  connectAppUpdates,
} from "../src/renderer/src/os/app-updates";
import {
  initializePersistence,
  saveCurrent,
} from "../src/renderer/src/os/session";
import { documentGuards } from "../src/renderer/src/os/close";
import { serializeState } from "../src/shared/persistence";
import type { AppUpdateSnapshot } from "../src/shared/app-updates";

const initial = useOS.getInitialState();
const updateInitial = useAppUpdates.getInitialState();
const ready: AppUpdateSnapshot = {
  revision: 0,
  currentVersion: "1.0.0",
  phase: "ready",
  preferences: { autoCheck: true, autoDownload: true },
  canCheck: true,
  canInstall: true,
};
let counter = 0;
async function setup(t: any, warning?: string) {
  useOS.setState(initial, true);
  useAppUpdates.setState(updateInitial, true);
  documentGuards.clear();
  const original = globalThis.window;
  const saved = serializeState({ ...initial, onboarding: "completed" });
  saved.workspaces[0].title = "Fixture " + ++counter;
  const requests: any[] = [],
    writes: unknown[] = [],
    order: string[] = [];
  const control = { failSave: false };
  (globalThis as any).window = {
    pagi: {
      loadState: async () => ({ state: saved, warning }),
      saveState: async (state: unknown) => {
        order.push("save");
        if (control.failSave) throw Error("disk full");
        writes.push(state);
      },
      appUpdate: async (input: unknown) => {
        order.push("restart");
        requests.push(input);
        return ready;
      },
    },
  };
  const off = await initializePersistence();
  off();
  t.after(async () => {
    await saveCurrent().catch(() => {});
    documentGuards.clear();
    useOS.setState(initial, true);
    (globalThis as any).window = original;
  });
  order.length = 0;
  writes.length = 0;
  useOS.getState().open("https://example.com/retained");
  const id = useOS.getState().workspaces[0].windows[0].id;
  return { requests, writes, order, control, id };
}
test("an unsaved-document cancellation never requests an updater restart", async (t) => {
  const f = await setup(t);
  documentGuards.set(f.id, async () => {
    f.order.push("guard");
    return false;
  });
  await useAppUpdates.getState().restart();
  assert.deepEqual(f.order, ["guard"]);
  assert.equal(f.requests.length, 0);
  assert.equal(useAppUpdates.getState().installing, false);
});
test("restart saves only after document guards finish and sends the latest complete session checkpoint", async (t) => {
  const f = await setup(t);
  documentGuards.set(f.id, async () => {
    f.order.push("guard");
    return true;
  });
  await useAppUpdates.getState().restart();
  assert.deepEqual(f.order, ["guard", "save", "restart"]);
  assert.deepEqual(f.requests[0].state, serializeState(useOS.getState()));
  assert.equal(f.requests[0].state.workspaces[0].windows[0].id, f.id);
  assert.equal(useAppUpdates.getState().installing, false); // Native confirmation chose Later.
});
test("failed or read-only workspace saving keeps the UI available and prevents restart", async (t) => {
  const f = await setup(t);
  f.control.failSave = true;
  await useAppUpdates.getState().restart();
  assert.equal(f.requests.length, 0);
  assert.match(useAppUpdates.getState().error, /disk full/);
  assert.equal(useAppUpdates.getState().installing, false);
  assert.equal(useOS.getState().settingsSection, "updates");
});
test("a recovery session cannot be mistaken for a successful checkpoint", async (t) => {
  const f = await setup(t, "Preserve damaged session");
  await useAppUpdates.getState().restart();
  assert.equal(f.requests.length, 0);
  assert.equal(f.writes.length, 0);
  assert.match(useAppUpdates.getState().error, /saving is unavailable/);
});
test("live updater events win over a delayed initial status and a failed exit unlocks the desktop", async (t) => {
  const prior = globalThis.window;
  useAppUpdates.setState(updateInitial, true);
  let deliver!: (s: AppUpdateSnapshot) => void,
    resolve!: (s: AppUpdateSnapshot) => void;
  const initialStatus = new Promise<AppUpdateSnapshot>((r) => (resolve = r));
  (globalThis as any).window = {
    pagi: {
      onAppUpdate: (cb: typeof deliver) => {
        deliver = cb;
        return () => {};
      },
      appUpdate: () => initialStatus,
    },
  };
  const off = connectAppUpdates();
  t.after(() => {
    off();
    (globalThis as any).window = prior;
  });
  deliver(ready);
  resolve({ ...ready, phase: "idle" });
  await initialStatus;
  await Promise.resolve();
  assert.equal(useAppUpdates.getState().snapshot?.phase, "ready");
  useAppUpdates.setState({ installing: true });
  deliver({ ...ready, message: "Restart did not finish" });
  assert.equal(useAppUpdates.getState().installing, false);
});
test("an out-of-order command reply cannot replace a newer live update state", async (t) => {
  const prior = globalThis.window;
  useAppUpdates.setState(updateInitial, true);
  let deliver!: (s: AppUpdateSnapshot) => void,
    resolve!: (s: AppUpdateSnapshot) => void;
  const late = new Promise<AppUpdateSnapshot>((r) => (resolve = r));
  (globalThis as any).window = {
    pagi: {
      onAppUpdate: (cb: typeof deliver) => {
        deliver = cb;
        return () => {};
      },
      appUpdate: (command: any) =>
        command.action === "status"
          ? Promise.resolve({ ...ready, revision: 1, phase: "downloading" })
          : late,
    },
  };
  const off = connectAppUpdates();
  t.after(() => {
    off();
    (globalThis as any).window = prior;
  });
  await Promise.resolve();
  const request = useAppUpdates.getState().request({ action: "cancel" });
  deliver({ ...ready, revision: 3, phase: "available" });
  resolve({ ...ready, revision: 2, phase: "downloading" });
  await request;
  assert.equal(useAppUpdates.getState().snapshot?.phase, "available");
  assert.equal(useAppUpdates.getState().snapshot?.revision, 3);
});
