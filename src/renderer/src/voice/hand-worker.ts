import { HandLandmarker } from "@mediapipe/tasks-vision";
import loaderURL from "@mediapipe/tasks-vision/vision_wasm_internal.js?url";
import wasmURL from "@mediapipe/tasks-vision/vision_wasm_internal.wasm?url";
import modelURL from "../../../../assets/gestures/hand_landmarker.task?url";
let detector: HandLandmarker | undefined;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "init") {
      detector = await HandLandmarker.createFromOptions(
        {
          wasmLoaderPath: new URL(loaderURL, self.location.href).href,
          wasmBinaryPath: new URL(wasmURL, self.location.href).href,
        },
        {
          baseOptions: {
            modelAssetPath: new URL(modelURL, self.location.href).href,
            delegate: "CPU",
          },
          runningMode: "VIDEO",
          numHands: 2,
          minHandDetectionConfidence: 0.7,
          minHandPresenceConfidence: 0.7,
          minTrackingConfidence: 0.7,
        },
      );
      self.postMessage({ type: "ready" });
    } else if (data.type === "frame" && detector) {
      try {
        const result = detector.detectForVideo(data.image, data.at);
        self.postMessage({
          type: "hands",
          at: data.at,
          hands: result.landmarks.map((points, i) => ({
            points,
            // MediaPipe's handedness convention assumes mirrored input; capture is unmirrored.
            hand:
              result.handedness[i][0].categoryName === "Left"
                ? "Right"
                : "Left",
            score: result.handedness[i][0].score,
          })),
        });
      } finally {
        data.image.close();
      }
    }
  } catch {
    self.postMessage({
      type: "error",
      message:
        "Hand tracking could not start. Turn the camera off and try again.",
    });
  }
};
