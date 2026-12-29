# Local hand tracking

`hand_landmarker.task` is Google's MediaPipe HandLandmarker (full), retrieved 4 October 2026 from the official model link:
https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task

SHA-256: `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`.

The exact file is bundled; ONO does not download a model or send camera frames during use. Runtime/WASM are supplied by the pinned `@mediapipe/tasks-vision` dependency. Both the model and library are Apache-2.0 licensed. See [Google’s Hand Landmarker documentation](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker). The recognizer does not establish identity or gaze. Physical handedness and gesture accuracy require device testing.
