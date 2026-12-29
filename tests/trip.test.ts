import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  emptyTripValues,
  tripValues,
  tripOptions,
  tripPanel,
  tripInputErrors,
  tripStale,
} from "../src/shared/trip";
import { windowOperation } from "../src/shared/agent-windows";
import { operateAgentWindow } from "../src/renderer/src/os/agent-windows";
import { useOS } from "../src/renderer/src/os/store";
import { serializeState, validateSaved } from "../src/shared/persistence";
import {
  toolPermission,
  DEFAULT_PERMISSIONS,
} from "../src/shared/agent-permissions";
const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));
const call = (name: string, args: object) =>
  operateAgentWindow(
    {
      workspaceId: "hq",
      threadId: "trip-test",
      requestId: crypto.randomUUID(),
      operation: windowOperation(name, args),
    },
    async () => true,
  );
const option = {
  id: "lake",
  title: "Lake example",
  description: "Synthetic fixture",
  price: "EUR 1000 total",
  evidence: "sample",
  availability: "Not checked",
  sources: [
    {
      url: "https://example.com",
      title: "Fixture source",
      observedAt: "2026-09-18T12:00:00Z",
    },
  ],
};
test("Trip controls validate dates, finite bounded money, independent priorities and safe source data", () => {
  assert.ok(tripInputErrors(emptyTripValues()).length);
  for (const patch of [
    { departure: "2026-02-30" },
    { budget: Infinity },
    { adults: 0 },
    { price: 101 },
    { currency: "EURO" },
    { constraints: "x".repeat(3001) },
  ])
    assert.throws(() => tripValues({ ...emptyTripValues(), ...patch }));
  assert.throws(() =>
    tripOptions([{ ...option, evidence: "observed", sources: [] }]),
  );
  assert.throws(() =>
    tripOptions([
      {
        ...option,
        sources: [{ ...option.sources[0], url: "javascript:alert(1)" }],
      },
    ]),
  );
  assert.throws(() =>
    tripOptions([
      {
        ...option,
        sources: [
          { ...option.sources[0], url: "https://u:secret@example.com" },
        ],
      },
    ]),
  );
  assert.throws(() =>
    windowOperation("trip_summary", {
      requestId: "x",
      windowId: "pref",
      revision: 0,
      text: "x",
      unknowns: "",
      script: "evil",
    }),
  );
  const safe = tripPanel({
    version: 1,
    type: "preferences",
    revision: 0,
    values: { ...emptyTripValues(), execute: "evil" },
    onApply: "evil",
  });
  assert.ok(!JSON.stringify(safe).includes("evil"));
  for (const name of [
    "canvas_arrange",
    "canvas_connect",
    "canvas_disconnect",
    "trip_preferences",
    "trip_read",
    "trip_comparison",
    "trip_summary",
  ]) {
    assert.equal(toolPermission(name, DEFAULT_PERMISSIONS), true);
    assert.equal(
      toolPermission(name, { ...DEFAULT_PERMISSIONS, windows: false }),
      false,
    );
  }
});
test("Trip workflow keeps identities, protects edited input revisions, records provenance and restores dependencies", async () => {
  const s = useOS.getState();
  s.chooseUIMode("canvas");
  const p = await call("trip_preferences", { requestId: "prefs-1" });
  assert.deepEqual(await call("trip_preferences", { requestId: "prefs-1" }), p);
  assert.equal(
    (await call("trip_preferences", { requestId: "prefs-2" })).windowId,
    p.windowId,
  );
  s.update(p.windowId, {
    trip: {
      version: 1,
      type: "preferences",
      revision: 1,
      values: {
        ...emptyTripValues(),
        departure: "2027-06-10",
        returnDate: "2027-06-17",
        budget: 3000,
        destinations: "Austria",
      },
    },
  });
  const args = {
    requestId: "comparison-1",
    windowId: p.windowId,
    revision: 1,
    options: [option],
  };
  const c = await call("trip_comparison", args);
  assert.deepEqual(await call("trip_comparison", args), c);
  const summary = await call("trip_summary", {
    requestId: "summary-1",
    windowId: c.windowId,
    revision: 0,
    text: "Consider the lake.",
    unknowns: "Availability has not been checked.",
  });
  let ws = useOS.getState().workspaces[0];
  assert.equal(ws.windows.length, 3);
  assert.equal(ws.canvas!.relationships.length, 2);
  assert.equal(
    tripStale(
      ws.windows.find((w) => w.id === summary.windowId)!.trip!,
      ws.windows,
    ),
    false,
  );
  const pref = ws.windows.find((w) => w.id === p.windowId)!.trip!;
  s.update(p.windowId, { trip: { ...pref, revision: 2 } });
  ws = useOS.getState().workspaces[0];
  assert.equal(
    tripStale(ws.windows.find((w) => w.id === c.windowId)!.trip!, ws.windows),
    true,
  );
  assert.equal(
    tripStale(
      ws.windows.find((w) => w.id === summary.windowId)!.trip!,
      ws.windows,
    ),
    true,
  );
  await assert.rejects(
    call("trip_comparison", {
      ...args,
      requestId: "late",
      options: [{ ...option, title: "Late stale output" }],
    }),
    /inputs changed/,
  );
  assert.equal(
    (await call("trip_read", { windowId: c.windowId })).panel.options[0].title,
    option.title,
  );
  const updated = await call("trip_comparison", {
    ...args,
    requestId: "refresh",
    revision: 2,
  });
  assert.equal(updated.windowId, c.windowId);
  assert.equal(updated.revision, 1);
  await assert.rejects(
    call("trip_summary", {
      requestId: "stale-summary",
      windowId: c.windowId,
      revision: 0,
      text: "late",
      unknowns: "",
    }),
    /inputs changed/,
  );
  const saved = validateSaved(
    JSON.parse(JSON.stringify(serializeState(useOS.getState()))),
  );
  assert.equal(saved.workspaces[0].windows.length, 3);
  assert.equal(
    tripStale(
      saved.workspaces[0].windows.find((w) => w.id === c.windowId)!.trip!,
      saved.workspaces[0].windows,
    ),
    false,
  );
  assert.equal(
    tripStale(
      saved.workspaces[0].windows.find((w) => w.id === summary.windowId)!.trip!,
      saved.workspaces[0].windows,
    ),
    true,
  );
  s.close(p.windowId);
  s.reopen();
  assert.ok(
    useOS
      .getState()
      .workspaces[0].windows.some(
        (w) => w.id === p.windowId && w.trip?.revision === 2,
      ),
  );
});
test("Stable browser creation request prevents duplicate windows and rejects changed retry payload", async () => {
  const args = {
    url: "https://example.com",
    focus: false,
    requestId: "source-1",
  };
  const a = await call("window_open", args),
    b = await call("window_open", args);
  assert.deepEqual(a, b);
  assert.equal(useOS.getState().workspaces[0].windows.length, 1);
  await assert.rejects(
    call("window_open", { ...args, url: "https://example.org" }),
    /different Canvas edit/,
  );
});
