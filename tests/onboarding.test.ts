import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState, validateSaved } from "../src/shared/persistence";
import { WorkspaceSession } from "../src/main/workspace-session";
import { savedChange } from "../src/shared/workspace-management";
import { TOUR_DURATION, TOUR_MODES } from "../src/shared/onboarding";
import { initializePersistence } from "../src/renderer/src/os/session";

const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));

test("fresh profiles persist an unfinished tour before revealing the desktop, with Smeidu's Choice", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-first-run-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const session = new WorkspaceSession(dir);
  const prior = globalThis.window;
  (globalThis as any).window = {
    pagi: {
      loadState: async () => session.load(),
      saveState: async (value: unknown) =>
        session.save(value, session.load().revision),
    },
  };
  const unsubscribe = await initializePersistence();
  try {
    assert.equal(useOS.getState().theme, "dropbox");
    assert.equal(useOS.getState().onboardingOpen, true);
    const restarted = new WorkspaceSession(dir).load().state!;
    assert.equal(restarted.onboarding, "pending");
    assert.equal(restarted.workspaces[0].windows.length, 0);
  } finally {
    unsubscribe();
    (globalThis as any).window = prior;
  }
});

test("legacy installations keep their theme and skip the new first-run gate", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-existing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = {
    ...serializeState(initial),
    theme: "neutral",
    onboarding: undefined,
  };
  writeFileSync(join(dir, "workspaces-v1.json"), JSON.stringify(original));
  const session = new WorkspaceSession(dir),
    prior = globalThis.window;
  (globalThis as any).window = {
    pagi: {
      loadState: async () => session.load(),
      saveState: async (value: unknown) =>
        session.save(value, session.load().revision),
    },
  };
  const unsubscribe = await initializePersistence();
  try {
    assert.equal(useOS.getState().onboardingOpen, false);
    assert.equal(useOS.getState().onboarding, "completed");
    assert.equal(useOS.getState().theme, "neutral");
  } finally {
    unsubscribe();
    (globalThis as any).window = prior;
  }
});

test("completion and skip retain each selected mode across a disk restart and workspace changes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ono-tour-finish-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const mode of TOUR_MODES)
    for (const status of ["completed", "skipped"] as const) {
      useOS.setState(initial, true);
      useOS.getState().chooseUIMode(mode.id);
      useOS.setState({ onboarding: status });
      useOS.getState().newWorkspace();
      const state = serializeState(useOS.getState()),
        destination = join(dir, mode.id + "-" + status),
        session = new WorkspaceSession(destination);
      session.save(state, session.load().revision);
      const restarted = new WorkspaceSession(destination).load().state!;
      assert.equal(restarted.onboarding, status);
      assert.equal(restarted.navigationMode, mode.id);
      assert.equal(restarted.theme, "dropbox");
      assert.equal(
        savedChange(restarted, {
          action: "delete",
          workspaceId: "hq",
          confirmationId: "fixture",
        }).onboarding,
        status,
      );
    }
});

test("storage recovery never treats damaged existing data as a fresh installation", async () => {
  const prior = globalThis.window;
  let writes = 0;
  (globalThis as any).window = {
    pagi: {
      loadState: async () => ({
        state: null,
        warning: "Preserve original session",
        recovery: {
          warning: "Preserve original session",
          recoverable: false,
          workspaceCount: 0,
        },
      }),
      saveState: async () => {
        writes++;
      },
    },
  };
  const unsubscribe = await initializePersistence();
  try {
    assert.equal(useOS.getState().onboardingOpen, false);
    assert.equal(writes, 0);
    assert.ok(useOS.getState().storageRecovery);
  } finally {
    unsubscribe();
    (globalThis as any).window = prior;
  }
});

test("replay is transient and leaves window identities and the completion marker intact", () => {
  const s = useOS.getState();
  s.open("https://example.com");
  s.setTheme("eink");
  useOS.setState({ onboarding: "skipped" });
  const before = serializeState(useOS.getState());
  s.openWelcomeTour();
  assert.equal(useOS.getState().onboardingOpen, true);
  assert.deepEqual(serializeState(useOS.getState()), before);
  assert.equal("onboardingOpen" in before, false);
  assert.equal(
    validateSaved({ ...before, onboarding: { untrusted: true } }).onboarding,
    "completed",
  );
  assert.equal(TOUR_DURATION, 35000);
  assert.ok(TOUR_DURATION < 50000);
});
