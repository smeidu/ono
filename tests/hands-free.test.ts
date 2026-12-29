import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  HandNavigation,
  VoiceTurns,
  voiceIntent,
  voiceTarget,
  sameVoiceTarget,
  namedTarget,
  stepTarget,
  handsFreeSettings,
  type TrackedHand,
} from "../src/shared/hands-free";
import { VoiceEndpoint, conciseSpeech } from "../src/shared/voice-audio";
import { VoiceInbox } from "../src/shared/voice-turns";
import { useOS } from "../src/renderer/src/os/store";
import { effectiveView } from "../src/shared/navigation";
import { serializeState, validateSaved } from "../src/shared/persistence";
const initial = useOS.getState();
beforeEach(() => useOS.setState(initial, true));

test("Hands-free has its own transient Overview and preserves Tabs layout and saved mode", () => {
  const s = useOS.getState(),
    a = s.open("https://example.com/a"),
    b = s.open("https://example.com/b");
  s.chooseView("half");
  s.setWindowWidth(a, 0.8);
  const before = structuredClone(useOS.getState().workspaces[0]);
  s.chooseUIMode("handsFree");
  assert.equal(effectiveView(useOS.getState()), "full");
  s.chooseView("overview");
  assert.equal(effectiveView(useOS.getState()), "overview");
  s.activateWindow("hq", a);
  assert.equal(effectiveView(useOS.getState()), "full");
  s.full();
  s.activateWindow("hq", b);
  assert.deepEqual(useOS.getState().workspaces[0], before);
  const saved = validateSaved(serializeState(useOS.getState()));
  assert.equal(saved.navigationMode, "handsFree");
  assert.equal("handsFreeOverview" in saved, false);
  s.hydrate(saved);
  assert.equal(useOS.getState().handsFreeOverview, false);
  s.chooseUIMode("workspace");
  assert.equal(effectiveView(useOS.getState()), "half");
});

test("voice commands are exact, bounded, bilingual, and do not execute quoted instructions", () => {
  assert.deepEqual(voiceIntent("Stopp!"), { kind: "stop" });
  assert.deepEqual(voiceIntent("Nächstes Fenster."), {
    kind: "step-window",
    direction: 1,
  });
  assert.deepEqual(voiceIntent("open example.com"), {
    kind: "new-browser",
    url: "https://example.com",
  });
  for (const text of [
    "Tell Research: next window",
    "Please write “stop this task”",
    "How do I open settings?",
    "new browser and delete everything",
  ])
    assert.equal(voiceIntent(text).kind, "agent");
  assert.equal(stepTarget([1, 2], 1, 1), undefined);
  assert.equal(stepTarget([1, 2], 0, -1), undefined);
  assert.throws(
    () =>
      namedTarget(
        [
          { id: "a", title: "Travel" },
          { id: "b", title: "travel" },
        ],
        "TRAVEL",
      ),
    /Several/,
  );
  assert.throws(
    () => namedTarget([{ id: "a", title: "Travelling" }], "Travel"),
    /not found/,
  );
});

test("voice targets expire on same-page reload revision, target swap, conversation or URL changes", () => {
  const s = useOS.getState();
  s.open("https://example.com/");
  const ws = useOS.getState().workspaces[0],
    a = voiceTarget(ws, 1);
  assert.equal(sameVoiceTarget(a, { ...a }), true);
  for (const change of [
    { pageRevision: "reload" },
    { navigationRevision: 2 },
    { workspaceId: "other" },
    { windowId: "other" },
    { threadId: "replacement" },
    { url: "https://example.com/new" },
  ])
    assert.equal(sameVoiceTarget(a, { ...a, ...change }), false);
  const ledger = new VoiceTurns();
  assert.equal(ledger.claim("a"), true);
  assert.equal(ledger.claim("a"), false);
  assert.equal(
    handsFreeSettings({ sessionMinutes: Infinity }).sessionMinutes,
    15,
  );
});

test("out-of-order transcription never overtakes earlier input or overwrites a correction", () => {
  const q = new VoiceInbox<{ id: string; text: string; target: string }>();
  q.start({ id: "first", text: "", target: "one" });
  q.start({ id: "second", text: "", target: "two" });
  q.update("second", "second final", true);
  assert.equal(q.head()!.final, false);
  q.update("first", "Vienna", false);
  q.edit("Venice");
  q.update("first", "Vienna tomorrow", true);
  assert.equal(q.head()!.turn.text, "Venice");
  assert.equal(q.head()!.held, true);
  q.remove("first");
  assert.equal(q.head()!.turn.target, "two");
  q.update("second", "duplicate late final", true);
  assert.equal(q.head()!.turn.text, "second final");
  q.preserve();
  assert.equal(q.head()!.held, true);
});

function hand(pinch = true, dx = 0, dy = 0): TrackedHand {
  const points = Array.from({ length: 21 }, () => ({
    x: 0.5 + dx,
    y: 0.5 + dy,
  }));
  points[0] = { x: 0.5 + dx, y: 0.85 + dy };
  points[9] = { x: 0.5 + dx, y: 0.5 + dy };
  points[5] = { x: 0.4 + dx, y: 0.56 + dy };
  points[8] = { x: 0.39 + dx, y: 0.38 + dy };
  points[4] = { x: (pinch ? 0.4 : 0.2) + dx, y: 0.39 + dy };
  for (const tip of [12, 16, 20]) {
    points[tip] = { x: 0.5 + dx, y: 0.2 + dy };
    points[tip - 2] = { x: 0.5 + dx, y: 0.5 + dy };
  }
  return { hand: "Left", score: 0.99, points };
}
function activate(g: HandNavigation) {
  for (let t = 100; t <= 700; t += 100)
    assert.equal(g.frame([hand()], t).command, undefined);
  assert.equal(g.state, "neutral");
  for (let t = 800; t <= 1100; t += 100) g.frame([hand(false)], t);
  assert.equal(g.state, "active");
}
test("OK activation is consumed; one fresh pinch-drag-release moves exactly one window", () => {
  const g = new HandNavigation();
  activate(g);
  assert.equal(g.frame([hand()], 1200).command, undefined);
  assert.deepEqual(g.frame([hand(true, -0.2)], 1300).preview, {
    axis: "window",
    direction: 1,
  });
  assert.deepEqual(g.frame([hand(false, -0.2)], 1400).command, {
    axis: "window",
    direction: 1,
  });
  for (let t = 1500; t <= 1800; t += 100)
    assert.equal(g.frame([hand(false, -0.2)], t).command, undefined);
});
test("wrong hands, ambiguous axes, tracking loss and long frame gaps cannot dispatch gestures", () => {
  const wrong = new HandNavigation();
  for (let t = 100; t < 1200; t += 100)
    wrong.frame([{ ...hand(), hand: "Right" }], t);
  assert.equal(wrong.state, "ready");
  for (const failure of ["loss", "gap", "diagonal", "two"]) {
    const g = new HandNavigation();
    activate(g);
    g.frame([hand()], 1200);
    if (failure === "diagonal")
      assert.equal(g.frame([hand(true, -0.2, -0.2)], 1300).preview, undefined);
    else g.frame([hand(true, -0.2)], 1300);
    const result =
      failure === "loss"
        ? g.frame([], 1400)
        : failure === "two"
          ? g.frame([hand(), hand()], 1400)
          : failure === "gap"
            ? g.frame([hand(false, -0.2)], 2500)
            : g.frame([hand(false, -0.2, -0.2)], 1400);
    assert.equal(result.command, undefined);
    assert.equal(g.frame([hand(false)], 2600).command, undefined);
  }
});
test("voice endpoint rejects isolated noise, preserves pre-roll, commits once after silence and bounds speech", () => {
  const e = new VoiceEndpoint(),
    pcm = new ArrayBuffer(4800);
  assert.equal(e.frame(pcm, 0.03).start, false);
  assert.equal(e.frame(pcm, 0).start, false);
  e.frame(pcm, 0.03);
  const onset = e.frame(pcm, 0.03);
  assert.equal(onset.start, true);
  assert.equal(onset.audio.length, 4);
  for (let i = 0; i < 6; i++) assert.equal(e.frame(pcm, 0).end, false);
  assert.equal(e.frame(pcm, 0).end, true);
  assert.equal(e.frame(pcm, 0).end, false);
  e.frame(pcm, 0.1);
  e.frame(pcm, 0.1);
  let ended = false;
  for (let i = 0; i < 220; i++) ended ||= e.frame(pcm, 0.1).end;
  assert.equal(ended, true);
  assert.equal(
    conciseSpeech("See [this](https://example.com)\n```js\nsecret();\n```"),
    "See this Code is in the conversation.",
  );
});
