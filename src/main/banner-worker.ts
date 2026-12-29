import { renderBanner } from "./banner";

// One fixed image job per process. No file paths, provider settings or browser
// handles cross this port. The Node transport also exercises this entry in tests.
const send = (value: unknown) => {
  if (process.parentPort) process.parentPort.postMessage(value);
  else process.send?.(value);
};
const receive = async (value: any) => {
  try {
    if (!(value?.bytes instanceof Uint8Array)) throw new Error("Invalid image");
    const result = await renderBanner(
      Buffer.from(value.bytes),
      value.operations,
      () => send({ type: "processing" }),
    );
    send({ type: "result", ...result });
  } catch {
    // Native decoder diagnostics must not become raw UI/tool errors.
    send({ type: "error" });
  }
};
if (process.parentPort)
  process.parentPort.once("message", (event) => void receive(event.data));
else {
  process.once("message", (value) => void receive(value));
  process.once("disconnect", () => process.exit(0));
}
// Backstop for a lost parent. Normal completion and cancellation are reaped by
// the parent; no worker can linger indefinitely waiting for another request.
setTimeout(() => process.exit(1), 90_000).unref();
