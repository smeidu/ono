import { t as uiText, language } from "../../../shared/i18n";
import { VoiceInbox } from "../../../shared/voice-turns";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useOS } from "../os/store";
import { saveCurrent } from "../os/session";
import { openWorkspaceAgent } from "../os/workspace-agent";
import {
  changePrompt,
  getPrompt,
  promptOwner,
  sendPrompt,
} from "../os/agent-prompts";
import {
  VoiceTurns,
  voiceIntent,
  voiceTarget,
  sameVoiceTarget,
  namedTarget,
  stepTarget,
  type VoiceTarget,
  type VoicePurpose,
  type VoiceEvent,
  type VoiceStatus,
  type GestureResult,
} from "../../../shared/hands-free";
import { VoiceEndpoint, conciseSpeech } from "../../../shared/voice-audio";
import { captureMicrophone, SpeechPlayback } from "../voice/audio";
import { startGestures } from "../voice/gestures";
import { Icon } from "./Icon";
import "../design/hands-free.css";

type Turn = {
  id: string;
  target: VoiceTarget;
  purpose: VoicePurpose;
  blockId?: string;
  text: string;
  interruptedSpeech?: boolean;
};
const retainedInbox = new VoiceInbox<Turn>();
const connections = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [5, 9, 10, 11, 12],
  [9, 13, 14, 15, 16],
  [13, 17, 18, 19, 20],
  [0, 17],
];

export function HandsFree({ onAction }: { onAction(action: string): void }) {
  const os = useOS(),
    ws = os.workspaces.find((w) => w.id === os.activeWorkspaceId)!;
  const selected = ws.windows[ws.focusIndex];
  const [status, setStatus] = useState<VoiceStatus>();
  const [state, setState] = useState("off"),
    [level, setLevel] = useState(0);
  const [speaking, setSpeaking] = useState(false),
    [speechLevel, setSpeechLevel] = useState(0);
  const [caption, setCaption] = useState(""),
    [receipt, setReceipt] = useState(uiText("Start voice when you’re ready."));
  const [purpose, setPurpose] = useState<VoicePurpose>("talk");
  const [pinned, setPinned] = useState<VoiceTarget>();
  const [switcher, setSwitcher] = useState(false),
    [help, setHelp] = useState(false);
  const [camera, setCamera] = useState(false),
    [cameraStarting, setCameraStarting] = useState(false);
  const [gesture, setGesture] = useState<GestureResult>({
    state: "ready",
    progress: 0,
  });
  const [gestureLabel, setGestureLabel] = useState("");
  const [queuedCount, setQueuedCount] = useState(0);
  const [sending, setSending] = useState(false);
  const [activity, setActivity] = useState<string[]>([]);
  const [, refreshThreads] = useState(0);
  const session = useRef(""),
    generation = useRef(0),
    cameraGeneration = useRef(0);
  const stopMic = useRef<(() => void) | undefined>(undefined),
    stopCamera = useRef<(() => void) | undefined>(undefined);
  const endpoint = useRef(new VoiceEndpoint()),
    inbox = useRef(retainedInbox),
    ledger = useRef(new VoiceTurns());
  const currentTurn = useRef<Turn | undefined>(undefined),
    pending = useRef<Turn | undefined>(undefined);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const chain = useRef(Promise.resolve());
  const dispatching = useRef(false),
    micAbort = useRef<AbortController | undefined>(undefined),
    cameraAbort = useRef<AbortController | undefined>(undefined);
  const threadCache = useRef(new Map<string, any>());
  const awaited = useRef(
    new Map<string, { session: string; runId?: string; seq: number }>(),
  );
  const gestureTarget = useRef<
    { target: VoiceTarget; workspaceId: string; windowId?: string } | undefined
  >(undefined);
  const playback = useRef<SpeechPlayback | undefined>(undefined);
  if (!playback.current)
    playback.current = new SpeechPlayback((active, rms) => {
      setSpeaking(active);
      setSpeechLevel(rms);
    });
  const latest = useRef({ purpose, pinned, status, speaking });
  latest.current = { purpose, pinned, status, speaking };
  function note(text: string) {
    setReceipt(text);
    setActivity((old) => [text, ...old].slice(0, 6));
  }
  function cancelAutoSend(hold = true) {
    clearTimeout(sendTimer.current);
    sendTimer.current = undefined;
    if (hold) inbox.current.hold();
  }
  function refreshCaption(schedule = false) {
    const entry = inbox.current.head();
    pending.current = entry?.turn;
    setCaption(entry?.turn.text ?? "");
    setQueuedCount(inbox.current.size);
    if (
      schedule &&
      entry?.final &&
      !entry.held &&
      !currentTurn.current &&
      !dispatching.current &&
      stillOwned(entry.turn.target) &&
      (entry.turn.purpose === "dictate" ||
        latest.current.status?.settings.autoSend)
    ) {
      cancelAutoSend(false);
      sendTimer.current = setTimeout(
        () => void dispatchRef.current(entry.turn),
        700,
      );
    }
  }
  function targetNow() {
    const s = useOS.getState(),
      pin = latest.current.pinned;
    const workspace = s.workspaces.find(
      (w) => w.id === (pin?.workspaceId ?? s.activeWorkspaceId),
    )!;
    if (!workspace) throw Error(uiText("That project is no longer open."));
    const index = pin
      ? workspace.windows.findIndex((w) => w.id === pin.windowId)
      : workspace.focusIndex;
    if (pin && index < 0)
      throw Error(uiText("The pinned conversation has closed."));
    const target = voiceTarget(
      { ...workspace, focusIndex: index },
      s.navigationRevision,
    );
    if (target.threadId)
      target.runId = threadCache.current.get(target.threadId)?.runId;
    return target;
  }
  function stillOwned(target: VoiceTarget) {
    try {
      return sameVoiceTarget(target, targetNow());
    } catch {
      return false;
    }
  }
  function stopSpeaking() {
    playback.current!.stop();
    if (session.current)
      void window.pagi
        .voice({ action: "stop-speech", sessionId: session.current })
        .catch(() => {});
  }
  function endVoice(
    message = uiText("Microphone off. Submitted tasks continue."),
  ) {
    generation.current++;
    cancelAutoSend();
    const id = session.current;
    session.current = "";
    micAbort.current?.abort();
    micAbort.current = undefined;
    stopMic.current?.();
    stopMic.current = undefined;
    endpoint.current.reset();
    playback.current!.stop();
    currentTurn.current = undefined;
    awaited.current.clear();
    inbox.current.preserve();
    refreshCaption();
    if (id)
      void window.pagi.voice({ action: "end", sessionId: id }).catch(() => {});
    setState("off");
    setLevel(0);
    setReceipt(message);
  }
  function cameraOff() {
    cameraGeneration.current++;
    cameraAbort.current?.abort();
    cameraAbort.current = undefined;
    stopCamera.current?.();
    stopCamera.current = undefined;
    gestureTarget.current = undefined;
    setGesture({ state: "ready", progress: 0 });
    setGestureLabel("");
    setCamera(false);
    setCameraStarting(false);
    void window.pagi
      .voice({ action: "device-off", device: "camera" })
      .catch(() => {});
  }
  async function say(text: string) {
    const id = session.current;
    if (!id || !latest.current.status?.settings.spokenReplies) return;
    const spoken = conciseSpeech(text);
    if (!spoken) return;
    const speechId = crypto.randomUUID();
    playback.current!.begin(speechId);
    await window.pagi
      .voice({ action: "speak", sessionId: id, speechId, text: spoken })
      .catch((e) => setReceipt(String(e)));
  }
  // Stop controls bypass the normal speech inbox. An older draft or an awaited
  // agent response must never prevent the user from turning the microphone off.
  async function immediateControl(turn: Turn, queuedId = turn.id) {
    if (turn.purpose !== "talk") return false;
    const kind = voiceIntent(turn.text).kind;
    if (!["stop", "stop-speaking", "end-voice", "stop-task"].includes(kind))
      return false;
    if (!ledger.current.claim(turn.id)) return true;
    cancelAutoSend();
    inbox.current.remove(queuedId);
    try {
      if (kind === "end-voice") endVoice();
      else if (
        kind === "stop-speaking" ||
        (kind === "stop" && (turn.interruptedSpeech || latest.current.speaking))
      ) {
        stopSpeaking();
        note(uiText("Speech stopped. The task continues."));
      } else if (kind === "stop" && inbox.current.head()) {
        inbox.current.preserve();
        note(
          uiText(
            "Pending words are held for review. Nothing further was sent.",
          ),
        );
      } else {
        if (
          !stillOwned(turn.target) ||
          !turn.target.threadId ||
          !turn.target.runId
        )
          throw Error(uiText("Select the active task you want to stop."));
        note(uiText("Stop requested…"));
        await window.pagi.intelligence({
          action: "cancel",
          workspaceId: turn.target.workspaceId,
          threadId: turn.target.threadId,
          runId: turn.target.runId,
        });
        note(uiText("Task stopped. Its queued follow-ups are held."));
      }
    } catch (e) {
      note(e instanceof Error ? e.message : String(e));
    }
    refreshCaption();
    return true;
  }
  async function dispatch(turn: Turn, queuedId = turn.id) {
    const dispatchGeneration = generation.current;
    if (await immediateControl(turn, queuedId)) return;
    if (
      generation.current !== dispatchGeneration ||
      useOS.getState().navigationMode !== "handsFree"
    )
      return;
    if (dispatching.current) return;
    cancelAutoSend(false);
    if (!stillOwned(turn.target)) {
      note(
        uiText(
          "The target changed. Your words are kept below; select the intended window before sending.",
        ),
      );
      return;
    }
    if (!turn.text.trim() || !ledger.current.claim(turn.id)) return;
    dispatching.current = true;
    setSending(true);
    let succeeded = true;
    const stillActive = () =>
      generation.current === dispatchGeneration &&
      useOS.getState().navigationMode === "handsFree";
    const s = useOS.getState(),
      workspace = s.workspaces.find((w) => w.id === turn.target.workspaceId)!;
    const item = workspace.windows.find((w) => w.id === turn.target.windowId);
    const intent =
      turn.purpose === "dictate"
        ? { kind: "agent" as const, text: turn.text }
        : voiceIntent(turn.text);
    try {
      if (intent.kind === "step-window" || intent.kind === "step-workspace") {
        const target =
          intent.kind === "step-window"
            ? stepTarget(
                workspace.windows,
                workspace.windows.findIndex((w) => w.id === item?.id),
                intent.direction,
              )
            : stepTarget(
                s.workspaces,
                s.workspaces.findIndex((w) => w.id === workspace.id),
                intent.direction,
              );
        if (!target)
          throw Error(
            intent.direction === 1
              ? uiText("You’re at the last item.")
              : uiText("You’re at the first item."),
          );
        setPinned(undefined);
        if (intent.kind === "step-window")
          s.activateWindow(workspace.id, target.id);
        else s.switchWorkspace(target.id);
        note(uiText("{0} opened.", target.title));
        return;
      }
      if (intent.kind === "workspace" || intent.kind === "window") {
        setPinned(undefined);
        if (intent.kind === "workspace")
          s.switchWorkspace(namedTarget(s.workspaces, intent.name).id);
        else
          s.activateWindow(
            workspace.id,
            namedTarget(workspace.windows, intent.name).id,
          );
        note(uiText("{0} opened.", intent.name));
        return;
      }
      if (intent.kind === "new-browser") {
        s.open(intent.url ?? "about:blank", workspace.id);
        note(uiText("Browser window opened."));
        return;
      }
      if (intent.kind === "settings") {
        endVoice();
        cameraOff();
        s.openSettings("voice");
        return;
      }
      if (intent.kind === "overview") {
        s.chooseView("overview");
        note(uiText("Project overview opened."));
        return;
      }
      if (intent.kind === "show-targets") {
        setSwitcher(true);
        note(uiText("Choose a named window or project."));
        return;
      }
      if (intent.kind === "new-agent") {
        onAction("new-thread");
        note(uiText("New agent opened."));
        return;
      }
      let owner = item && promptOwner(item);
      if (!owner && item?.kind === "web") {
        // Create an owned page conversation without substituting the Workspace Agent.
        const created = await window.pagi.intelligence({
          action: "create-thread",
          workspaceId: workspace.id,
          browserWindowId: item.id,
        });
        // Thread events can bind this exact new conversation before the create
        // reply resolves. Accept that known transition, never a different one.
        if (
          !stillActive() ||
          (!stillOwned(turn.target) &&
            !stillOwned({ ...turn.target, threadId: created.threadId }))
        )
          throw Error(
            uiText(
              "The page changed before the conversation was ready. Please repeat the request.",
            ),
          );
        s.update(item.id, {
          browserThreadId: created.threadId,
          chatOpen: true,
        });
        owner = {
          workspaceId: workspace.id,
          windowId: item.id,
          threadId: created.threadId,
          browserWindowId: item.id,
        };
      } else if (!owner) {
        const agent = await openWorkspaceAgent(workspace.id, item);
        if (!agent)
          throw Error(uiText("The project agent could not be opened."));
        owner = promptOwner(agent)!;
        if (useOS.getState().activeWorkspaceId !== workspace.id)
          throw Error(
            uiText(
              "The project changed. Please repeat the request in its original project.",
            ),
          );
      }
      if (!owner) throw Error(uiText("Select an agent or browser page first."));
      const ownedTarget = targetNow();
      if (
        !stillActive() ||
        ownedTarget.workspaceId !== owner.workspaceId ||
        ownedTarget.windowId !== owner.windowId ||
        ownedTarget.threadId !== owner.threadId
      )
        throw Error(
          uiText(
            "The selected conversation changed. Review this request before sending.",
          ),
        );
      const thread = await window.pagi.intelligence({
        action: "thread",
        workspaceId: owner.workspaceId,
        threadId: owner.threadId,
      });
      if (!stillActive() || !stillOwned(ownedTarget))
        throw Error(
          uiText(
            "The target changed while preparing your request. Your words are kept for review.",
          ),
        );
      threadCache.current.set(thread.id, thread);
      const draft = getPrompt(owner);
      if (turn.purpose === "dictate") {
        changePrompt(owner, {
          text: draft.text + (draft.text ? " " : "") + turn.text,
        });
        note(uiText("Dictation added to this prompt. Nothing was sent."));
        return;
      }
      if (draft.text.trim() || draft.sending || draft.attaching)
        throw Error(
          uiText(
            "This conversation has an unfinished draft. Review it before sending a voice request.",
          ),
        );
      if (
        thread.block &&
        (turn.blockId !== thread.block.id ||
          !thread.block.options?.some(
            (choice: string) =>
              choice.toLowerCase() === turn.text.trim().toLowerCase(),
          ))
      )
        throw Error(
          uiText(
            "This task needs a specific answer: {0}. Choose its exact option in the conversation.",
            thread.block.prompt,
          ),
        );
      const id = session.current;
      if (!["working", "waiting"].includes(thread.state))
        awaited.current.set(owner.threadId, {
          session: id,
          seq: thread.seq ?? 0,
        });
      changePrompt(owner, { text: turn.text });
      await sendPrompt(owner, undefined, {
        valid: () => stillActive() && stillOwned(ownedTarget),
        blockId: turn.blockId,
      });
      const error = getPrompt(owner).error;
      if (error) throw Error(error);
      note(uiText("Request sent to the selected conversation."));
    } catch (e) {
      succeeded = false;
      inbox.current.hold();
      note(e instanceof Error ? e.message : String(e));
    } finally {
      if (succeeded) inbox.current.remove(queuedId);
      else if (!inbox.current.head()) {
        inbox.current.start({ ...turn, id: queuedId });
        inbox.current.update(queuedId, turn.text, true);
        inbox.current.hold();
      }
      dispatching.current = false;
      setSending(false);
      refreshCaption(succeeded);
    }
  }
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const handleVoice = useRef<(event: VoiceEvent) => void>(() => {});
  handleVoice.current = (event) => {
    if (event.sessionId !== session.current) return;
    if (event.type === "ready") {
      const id = session.current,
        token = generation.current;
      const controller = new AbortController();
      micAbort.current = controller;
      void captureMicrophone(
        latest.current.status?.settings.microphoneId ?? "",
        (pcm, rms) => {
          if (session.current !== id) return;
          setLevel(rms);
          const result = endpoint.current.frame(pcm, rms);
          if (result.start) {
            const interruptedSpeech = latest.current.speaking;
            cancelAutoSend();
            stopSpeaking();
            let target: VoiceTarget;
            try {
              target = targetNow();
            } catch (e) {
              endVoice(String(e));
              return;
            }
            const thread = target.threadId
              ? threadCache.current.get(target.threadId)
              : undefined;
            currentTurn.current = {
              id: crypto.randomUUID(),
              target,
              purpose: latest.current.purpose,
              text: "",
              blockId: thread?.block?.id,
              interruptedSpeech,
            };
            try {
              inbox.current.start(currentTurn.current);
            } catch (e) {
              endVoice(String(e));
              return;
            }
            setState("receiving");
            refreshCaption();
          }
          const turn = currentTurn.current;
          if (!turn) return;
          for (const bytes of result.audio)
            chain.current = chain.current
              .then(async () => {
                if (session.current === id)
                  await window.pagi.voice({
                    action: "audio",
                    sessionId: id,
                    pcm: bytes,
                  });
              })
              .catch((e) => endVoice(String(e)));
          if (result.end) {
            currentTurn.current = undefined;
            setState("finalizing");
            chain.current = chain.current
              .then(async () => {
                if (session.current === id)
                  await window.pagi.voice({
                    action: "commit",
                    sessionId: id,
                    turnId: turn.id,
                  });
              })
              .catch((e) => endVoice(String(e)));
          }
        },
        () =>
          endVoice(
            uiText(
              "Microphone disconnected. Reconnect it, then start voice again.",
            ),
          ),
        controller.signal,
      )
        .then((stop) => {
          if (session.current !== id || generation.current !== token) stop();
          else {
            stopMic.current = stop;
            setState("listening");
            note(
              uiText(
                "Listening. Speak naturally; you can interrupt the spoken reply.",
              ),
            );
          }
        })
        .catch((e) => {
          if (generation.current === token) endVoice(String(e));
        });
    } else if (event.type === "transcript") {
      const previous = inbox.current.get(event.turnId);
      const firstFinal =
        event.final && previous && !previous.final && !previous.edited;
      inbox.current.update(event.turnId, event.text, event.final);
      const completed = inbox.current.get(event.turnId);
      if (
        firstFinal &&
        completed?.turn.purpose === "talk" &&
        ["stop", "stop-speaking", "end-voice", "stop-task"].includes(
          voiceIntent(completed.turn.text).kind,
        )
      ) {
        void immediateControl(completed.turn);
        return;
      }
      if (event.final && !currentTurn.current) setState("listening");
      refreshCaption(event.final);
      const entry = inbox.current.head();
      if (entry?.final && (!stillOwned(entry.turn.target) || entry.held))
        note(
          uiText(
            "Words kept for review. Send uses the currently selected target.",
          ),
        );
    } else if (event.type === "error" || event.type === "ended")
      endVoice(event.type === "error" ? event.message : event.reason);
    else if (event.type === "speech") {
      if (event.pcm) playback.current!.append(event.speechId, event.pcm);
      if (event.error) setReceipt(event.error);
    }
  };
  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      void window.pagi
        .voice({ action: "status" })
        .then((value: VoiceStatus) => {
          if (!mounted) return;
          setStatus(value);
          if (!value.settings.setupSeen) {
            useOS.getState().openSettings("voice");
            void window.pagi.voice({
              action: "settings",
              settings: { ...value.settings, setupSeen: true },
            });
          }
        })
        .catch((e) => setReceipt(String(e)));
    };
    refreshCaption();
    refresh();
    window.addEventListener("ono:voice-settings", refresh);
    const off = window.pagi.onVoice((e) => handleVoice.current(e));
    const suspend = window.pagi.onMediaSuspended((reason) => {
      endVoice(reason);
      cameraOff();
    });
    const hidden = () => {
      if (document.hidden) {
        endVoice(uiText("Voice paused while ONO is hidden."));
        cameraOff();
      }
    };
    document.addEventListener("visibilitychange", hidden);
    const threadOff = window.pagi.onThread((event) => {
      threadCache.current.set(event.threadId, event.thread);
      refreshThreads((v) => v + 1);
      const wait = awaited.current.get(event.threadId);
      if (
        !wait ||
        !wait.session ||
        wait.session !== session.current ||
        event.sequence <= wait.seq
      )
        return;
      if (!wait.runId && ["working", "waiting"].includes(event.thread.state))
        wait.runId = event.runId;
      if (
        wait.runId !== event.runId ||
        !["done", "failed", "blocked"].includes(event.thread.state)
      )
        return;
      let target: VoiceTarget;
      try {
        target = targetNow();
      } catch {
        return;
      }
      if (
        event.workspaceId !== target.workspaceId ||
        target.threadId !== event.threadId
      )
        return;
      awaited.current.delete(event.threadId);
      const text =
        event.thread.block?.prompt ??
        [...event.thread.messages]
          .reverse()
          .find((m: any) => m.role === "assistant" && m.text)?.text;
      if (text) {
        setReceipt(
          event.thread.state === "blocked"
            ? uiText("Your answer is needed in the conversation.")
            : uiText("The agent has replied."),
        );
        void say(text);
      }
    });
    return () => {
      mounted = false;
      off();
      suspend();
      threadOff();
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("ono:voice-settings", refresh);
      endVoice();
      cameraOff();
      playback.current!.close();
    };
  }, []);
  useEffect(() => {
    const threadId =
      selected?.kind === "thread" ? selected.refId : selected?.browserThreadId;
    if (threadId)
      void window.pagi
        .intelligence({ action: "thread", workspaceId: ws.id, threadId })
        .then((t) => {
          threadCache.current.set(threadId, t);
          refreshThreads((v) => v + 1);
        })
        .catch(() => {});
    cancelAutoSend();
    stopSpeaking();
    gestureTarget.current = undefined;
    setSwitcher(false);
  }, [ws.id, selected?.id, selected?.webNavigationId, os.navigationRevision]);
  useEffect(() => {
    if (os.settingsOpen || os.onboardingOpen) {
      endVoice(
        os.onboardingOpen
          ? uiText("Voice is off during the welcome tour.")
          : uiText("Voice is off while Settings is open."),
      );
      cameraOff();
    }
  }, [os.settingsOpen, os.onboardingOpen]);
  async function startVoice() {
    if (session.current || state === "connecting") return;
    const token = ++generation.current;
    setState("connecting");
    try {
      await playback.current!.prepare();
      await saveCurrent();
      const value: VoiceStatus = await window.pagi.voice({ action: "status" });
      setStatus(value);
      if (token !== generation.current) return;
      if (!value.configured || value.microphone !== "granted") {
        setState("off");
        useOS.getState().openSettings("voice");
        return;
      }
      await window.pagi.voice({ action: "device-on", device: "microphone" });
      if (token !== generation.current) {
        await window.pagi.voice({ action: "device-off", device: "microphone" });
        return;
      }
      const id = crypto.randomUUID();
      session.current = id;
      ledger.current = new VoiceTurns();
      chain.current = Promise.resolve();
      setState("connecting");
      setReceipt(uiText("Connecting to OpenAI speech…"));
      await window.pagi.voice({ action: "start", sessionId: id });
    } catch (e) {
      endVoice(String(e));
    }
  }
  async function enableCamera() {
    const token = ++cameraGeneration.current;
    setCameraStarting(true);
    const controller = new AbortController();
    cameraAbort.current = controller;
    try {
      await saveCurrent();
      const value: VoiceStatus = await window.pagi.voice({ action: "status" });
      setStatus(value);
      if (value.camera !== "granted") {
        setCameraStarting(false);
        useOS.getState().openSettings("voice");
        return;
      }
      if (token !== cameraGeneration.current) return;
      await window.pagi.voice({ action: "device-on", device: "camera" });
      if (token !== cameraGeneration.current) {
        await window.pagi.voice({ action: "device-off", device: "camera" });
        return;
      }
      const stop = await startGestures(
        value.settings.cameraId,
        value.settings.hand,
        (result) => {
          if (latest.current.purpose === "dictate") {
            gestureTarget.current = undefined;
            setGesture({ state: "ready", progress: 0 });
            setGestureLabel(uiText("Gestures paused during dictation"));
            return;
          }
          setGesture(result);
          if (result.preview && !gestureTarget.current) {
            let target: VoiceTarget;
            try {
              target = targetNow();
            } catch {
              setGestureLabel(uiText("Select an open window first"));
              return;
            }
            const s = useOS.getState(),
              workspace = s.workspaces.find(
                (w) => w.id === target.workspaceId,
              )!;
            const next =
              result.preview.axis === "window"
                ? stepTarget(
                    workspace.windows,
                    workspace.focusIndex,
                    result.preview.direction,
                  )
                : stepTarget(
                    s.workspaces,
                    s.workspaces.indexOf(workspace),
                    result.preview.direction,
                  );
            if (next) {
              gestureTarget.current = {
                target,
                workspaceId:
                  result.preview.axis === "window" ? workspace.id : next.id,
                ...(result.preview.axis === "window"
                  ? { windowId: next.id }
                  : {}),
              };
              setGestureLabel(uiText("Release to open {0}", next.title));
            } else setGestureLabel(uiText("End of the list"));
          }
          if (result.command && gestureTarget.current) {
            const chosen = gestureTarget.current;
            gestureTarget.current = undefined;
            if (stillOwned(chosen.target)) {
              cancelAutoSend();
              setPinned(undefined);
              if (chosen.windowId)
                useOS
                  .getState()
                  .activateWindow(chosen.workspaceId, chosen.windowId);
              else useOS.getState().switchWorkspace(chosen.workspaceId);
            }
            setGestureLabel("");
          } else if (!result.preview) {
            gestureTarget.current = undefined;
            setGestureLabel("");
          }
        },
        (message) => {
          cameraOff();
          note(message);
        },
        controller.signal,
      );
      if (token !== cameraGeneration.current) stop();
      else {
        stopCamera.current = stop;
        setCamera(true);
      }
    } catch (e) {
      if (token === cameraGeneration.current) {
        cameraOff();
        note(String(e));
      }
    } finally {
      if (token === cameraGeneration.current) setCameraStarting(false);
    }
  }
  function sendReviewed() {
    if (!caption.trim() || dispatching.current) return;
    let target: VoiceTarget;
    try {
      target = targetNow();
    } catch {
      note(
        uiText(
          "Choose an open window before sending. Your words are kept here.",
        ),
      );
      return;
    }
    const entry = inbox.current.head();
    const turn = {
      id: crypto.randomUUID(),
      target,
      purpose,
      text: caption,
      blockId: entry?.turn.blockId,
    };
    void dispatch(turn, entry?.turn.id ?? turn.id);
  }
  const label = speaking
    ? uiText("Speaking")
    : sending
      ? uiText("Sending")
      : (
          {
            off: uiText("Start voice"),
            connecting: uiText("Connecting"),
            listening: uiText("Listening"),
            receiving: uiText("Hearing you"),
            finalizing: uiText("Transcribing"),
          } as Record<string, string>
        )[state];
  const pinnedWindow =
    pinned &&
    os.workspaces
      .find((w) => w.id === pinned.workspaceId)
      ?.windows.find((w) => w.id === pinned.windowId);
  const targetText = pinned
    ? uiText(
        "Pinned · {0}",
        pinnedWindow?.title ?? uiText("Closed conversation"),
      )
    : `${ws.title} · ${selected?.title ?? uiText("Project Agent")}`;
  const targetWindow = pinned ? pinnedWindow : selected;
  return (
    <section
      className="hands-free-deck"
      aria-label={uiText("Hands-free controls")}
      data-state={state}
      data-speaking={speaking || undefined}
      data-camera={camera || undefined}
    >
      <div className="hands-free-orb-wrap">
        <button
          className="hands-free-orb"
          aria-label={
            state === "connecting"
              ? uiText("Cancel voice")
              : session.current
                ? uiText("End voice")
                : uiText("Start voice")
          }
          onClick={() =>
            session.current || state === "connecting"
              ? endVoice()
              : void startVoice()
          }
          style={
            {
              "--voice-level": Math.min(
                1,
                (speaking ? speechLevel : level) * 6,
              ),
            } as CSSProperties
          }
        >
          <span className="voice-sphere-core" />
          <Icon name={session.current ? "stop" : "mic"} size={22} />
        </button>
        <strong>{label}</strong>
        <small>
          {session.current ? uiText("Microphone on") : uiText("Microphone off")}
        </small>
      </div>
      <div className="hands-free-dialogue">
        <div className="hands-free-target">
          <button
            aria-expanded={switcher}
            onClick={() => {
              cancelAutoSend();
              setSwitcher((v) => !v);
            }}
            title={uiText("Choose project or window")}
          >
            {targetText}
            <Icon name="chevron" size={12} />
          </button>
          <span>
            {Math.max(0, ws.focusIndex + 1)}
            {" " + uiText("of") + " "}
            {ws.windows.length}
          </span>
          <button
            className="voice-pin"
            aria-pressed={!!pinned}
            onClick={() => {
              cancelAutoSend();
              setPinned(pinned ? undefined : targetNow());
            }}
          >
            {pinned ? uiText("Follow selection") : uiText("Keep this target")}
          </button>
        </div>
        <div className="voice-caption">
          <input
            aria-label={uiText("Recognized speech — edit before sending")}
            placeholder={
              purpose === "dictate"
                ? uiText("Dictation stays in the selected prompt")
                : uiText("Say “next window” or ask this agent…")
            }
            value={caption}
            disabled={sending}
            onChange={(e) => {
              cancelAutoSend();
              setCaption(e.target.value);
              if (!inbox.current.head()) {
                const turn = {
                  id: crypto.randomUUID(),
                  target: targetNow(),
                  purpose,
                  text: e.target.value,
                };
                inbox.current.start(turn);
                inbox.current.update(turn.id, turn.text, true);
              }
              inbox.current.edit(e.target.value);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") cancelAutoSend();
              if (e.key === "Enter" && caption.trim()) sendReviewed();
            }}
          />
          {caption && (
            <>
              <button disabled={sending} onClick={sendReviewed}>
                {purpose === "dictate" ? uiText("Insert") : uiText("Send")}
              </button>
              <button
                disabled={sending}
                onClick={() => {
                  cancelAutoSend();
                  const entry = inbox.current.head();
                  if (entry) inbox.current.remove(entry.turn.id);
                  refreshCaption();
                }}
              >
                {uiText("Discard")}
              </button>
            </>
          )}
          {queuedCount > 1 && (
            <small>
              {queuedCount}
              {" " + uiText("to review")}
            </small>
          )}
        </div>
        <p className="voice-receipt" role="status">
          {receipt}
        </p>
        <div className="voice-actions">
          <select
            aria-label={uiText("Voice purpose")}
            value={purpose}
            onChange={(e) => {
              endVoice(uiText("Purpose changed. Start voice when ready."));
              cameraOff();
              setPurpose(e.target.value as VoicePurpose);
            }}
          >
            <option value="talk">{uiText("Talk")}</option>
            <option value="dictate">{uiText("Dictate into prompt")}</option>
          </select>
          <button onClick={stopSpeaking} disabled={!speaking}>
            {uiText("Stop speaking")}
          </button>
          <button
            disabled={
              !targetWindow ||
              !["working", "waiting", "blocked"].includes(
                threadCache.current.get(
                  (targetWindow.kind === "thread"
                    ? targetWindow.refId
                    : targetWindow.browserThreadId) ?? "",
                )?.state,
              )
            }
            onClick={() => {
              const target = targetNow();
              void dispatch({
                id: crypto.randomUUID(),
                target,
                purpose: "talk",
                text: uiText("stop this task"),
              });
            }}
          >
            {uiText("Stop task")}
          </button>
          <button
            onClick={() =>
              camera || cameraStarting ? cameraOff() : void enableCamera()
            }
          >
            {camera
              ? uiText("Camera off")
              : cameraStarting
                ? uiText("Cancel camera")
                : uiText("Enable gestures")}
          </button>
          <button aria-expanded={help} onClick={() => setHelp((v) => !v)}>
            {uiText("Help")}
          </button>
          <button
            onClick={() => os.openSettings("voice")}
            aria-label={uiText("Voice and gesture settings")}
          >
            <Icon name="gear" size={15} />
          </button>
        </div>
      </div>
      {camera && (
        <div className="gesture-status">
          <span>
            {gesture.state === "ready" || gesture.state === "candidate"
              ? uiText("Camera ready")
              : uiText("Gestures active")}
          </span>
          {gesture.points && (
            <svg
              viewBox="0 0 160 110"
              role="img"
              aria-label={uiText("Local hand and finger mirror")}
            >
              {connections.map((ids, i) => (
                <polyline
                  key={i}
                  points={ids
                    .map(
                      (id) =>
                        `${(1 - gesture.points![id].x) * 160},${gesture.points![id].y * 110}`,
                    )
                    .join(" ")}
                />
              ))}
            </svg>
          )}
          <small>
            {gestureLabel ||
              (gesture.state === "neutral"
                ? uiText("Release to continue")
                : gesture.state === "lost"
                  ? uiText("Hand not visible")
                  : gesture.state === "active"
                    ? uiText("Pinch, drag, release")
                    : uiText(
                        "Raise your {0} hand and form 👌",
                        language() === "de"
                          ? status?.settings.hand === "Right"
                            ? "rechte"
                            : "linke"
                          : (status?.settings.hand.toLowerCase() ?? "left"),
                      ))}
          </small>
          {gesture.state === "candidate" && (
            <progress
              max={1}
              value={gesture.progress}
              aria-label={uiText("Gesture activation")}
            />
          )}
        </div>
      )}
      {switcher && (
        <div
          className="hands-free-switcher"
          role="dialog"
          aria-label={uiText("Choose a window or project")}
        >
          <div>
            <strong>{uiText("Projects")}</strong>
            {os.workspaces.map((w) => (
              <button
                key={w.id}
                aria-current={w.id === ws.id}
                onClick={() => {
                  setPinned(undefined);
                  os.switchWorkspace(w.id);
                  setSwitcher(false);
                }}
              >
                {w.title}
              </button>
            ))}
          </div>
          <div>
            <strong>
              {ws.title}
              {" " + uiText("· Windows")}
            </strong>
            {ws.windows.map((w, i) => (
              <button
                key={w.id}
                aria-current={w.id === selected?.id}
                onClick={() => {
                  setPinned(undefined);
                  os.activateWindow(ws.id, w.id);
                  setSwitcher(false);
                }}
              >
                {i + 1}. {w.title}
              </button>
            ))}
            <button
              onClick={() => {
                os.overview();
                setSwitcher(false);
              }}
            >
              {uiText("Show Overview")}
            </button>
          </div>
        </div>
      )}
      {help && (
        <div
          className="hands-free-help"
          role="dialog"
          aria-label={uiText("Hands-free help")}
        >
          <button
            className="voice-help-close"
            aria-label={uiText("Close voice help")}
            onClick={() => setHelp(false)}
          >
            ×
          </button>
          <strong>{uiText("What can I say?")}</strong>
          <p>
            {uiText(
              "“Next window” · “Previous project” · “Open example.com” · “Show Overview” · “Summarize this page” · “Stop speaking” · “Stop listening”. German navigation commands work too.",
            )}
          </p>
          <p>
            {uiText(
              "For website clicks, enable Website interaction in this project’s Agent access. The agent identifies controls before acting. You can correct the recognized text before sending.",
            )}
          </p>
          <p>
            {uiText(
              "Gestures: form 👌, release, then pinch and drag sideways for windows or up/down for projects. Release to select. The camera stays ready until Camera off. ONO’s voice is AI-generated.",
            )}
          </p>
          {activity.length > 0 && (
            <details>
              <summary>{uiText("Recent voice activity")}</summary>
              <ul>
                {activity.map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
