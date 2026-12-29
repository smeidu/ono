import HandWorker from "./hand-worker?worker";
import { HandNavigation, type GestureResult } from "../../../shared/hands-free";
export async function startGestures(
  deviceId: string,
  hand: "Left" | "Right",
  onFrame: (result: GestureResult) => void,
  onError: (message: string) => void,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 15, max: 15 },
    },
    audio: false,
  });
  if (signal.aborted) {
    stream.getTracks().forEach((t) => t.stop());
    signal.throwIfAborted();
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  const worker = new HandWorker();
  const recognizer = new HandNavigation(hand);
  let stopped = false,
    pending = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let startup: ReturnType<typeof setTimeout> | undefined;
  let rejectStart: ((error: unknown) => void) | undefined;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    clearTimeout(watchdog);
    clearTimeout(startup);
    worker.terminate();
    signal.removeEventListener("abort", stop);
    rejectStart?.(Error("Camera start cancelled."));
    rejectStart = undefined;
    stream.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    video.pause();
    video.srcObject = null;
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    await video.play();
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      rejectStart = reject;
      const timeout = (startup = setTimeout(
        () => reject(Error("The local hand model did not load.")),
        20000,
      ));
      worker.onerror = () => {
        clearTimeout(timeout);
        reject(Error("Hand tracking could not start."));
      };
      worker.onmessage = ({ data }) => {
        if (data.type === "ready") {
          clearTimeout(timeout);
          resolve();
        } else if (data.type === "error") {
          clearTimeout(timeout);
          reject(Error(data.message));
        }
      };
      worker.postMessage({ type: "init" });
    });
    rejectStart = undefined;
    signal.throwIfAborted();
    const fail = (message: string) => {
      if (!stopped) {
        stop();
        onError(message);
      }
    };
    worker.onmessage = ({ data }) => {
      clearTimeout(watchdog);
      pending = false;
      if (stopped) return;
      if (data.type === "error") fail(data.message);
      else if (data.type === "hands")
        onFrame(recognizer.frame(data.hands, data.at));
    };
    worker.onerror = () =>
      fail("Hand tracking stopped. Enable the camera to try again.");
    stream.getTracks().forEach((t) => {
      t.onended = () =>
        fail("Camera disconnected. Reconnect it, then enable gestures again.");
    });
    const frame = async () => {
      if (stopped) return;
      if (!pending && video.readyState >= 2) {
        pending = true;
        try {
          const image = await createImageBitmap(video);
          if (stopped) {
            image.close();
            return;
          }
          worker.postMessage({ type: "frame", image, at: performance.now() }, [
            image,
          ]);
          watchdog = setTimeout(
            () => fail("Hand tracking stopped responding. Camera released."),
            3000,
          );
        } catch {
          fail("The camera frame could not be read.");
          return;
        }
      }
      timer = setTimeout(
        frame,
        recognizer.state === "ready" || recognizer.state === "candidate"
          ? 120
          : 67,
      );
    };
    void frame();
    return () => {
      clearTimeout(watchdog);
      stop();
    };
  } catch (error) {
    stop();
    throw error;
  }
}
