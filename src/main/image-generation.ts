import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
type Settings = { enabled: boolean; model: string };
/** Separately selected image model through OpenRouter's dedicated Image API. */
export class ImageGeneration {
  private settings: Settings = { enabled: false, model: "" };
  constructor(
    private root: string,
    private key: () => string,
    private transport: typeof fetch = fetch,
  ) {
    const p = join(root, "image-generation.json");
    if (existsSync(p)) {
      const s = JSON.parse(readFileSync(p, "utf8"));
      if (
        s.version === 1 &&
        typeof s.model === "string" &&
        typeof s.enabled === "boolean"
      )
        this.settings = { enabled: s.enabled, model: s.model };
    }
  }
  status() {
    return { ...this.settings, provider: "openrouter" };
  }
  async configure(value: unknown) {
    const v = value as Settings;
    if (
      !v ||
      typeof v.enabled !== "boolean" ||
      typeof v.model !== "string" ||
      v.model.length > 200
    )
      throw Error("Choose an image model");
    if (
      v.enabled &&
      !(await this.models()).some((m: { id: string }) => m.id === v.model)
    )
      throw Error("Choose an available OpenRouter image model");
    this.settings = { enabled: v.enabled, model: v.model };
    const p = join(this.root, "image-generation.json");
    writeFileSync(
      p + ".tmp",
      JSON.stringify({ version: 1, ...this.settings }),
      { mode: 0o600 },
    );
    renameSync(p + ".tmp", p);
    return this.status();
  }
  private async request(path: string, body?: unknown, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const combined = AbortSignal.any([
      AbortSignal.timeout(body ? 150000 : 20000),
      ...(signal ? [signal] : []),
    ]);
    try {
      const response = await this.transport(
        "https://openrouter.ai/api/v1/" + path,
        {
          method: body ? "POST" : "GET",
          headers: {
            Authorization: "Bearer " + this.key(),
            "Content-Type": "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
          redirect: "error",
          signal: combined,
        },
      );
      combined.throwIfAborted();
      if (!response.ok) {
        await response.body?.cancel();
        throw Error(
          `Image provider returned ${response.status}. Check the selected model, key, and account credit.`,
        );
      }
      const reader = response.body?.getReader();
      if (!reader) throw Error("Image provider returned an empty response");
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          combined.throwIfAborted();
          const { done, value } = await reader.read();
          combined.throwIfAborted();
          if (done) break;
          size += value.length;
          if (size > 30_000_000)
            throw Error("Image response exceeds the size limit");
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      if (combined.aborted)
        throw Error(
          signal?.aborted
            ? "Image generation cancelled"
            : "Image provider timed out",
        );
      if (
        error instanceof Error &&
        /^Image (provider returned|response exceeds)/.test(error.message)
      )
        throw error;
      throw Error(
        "Image provider could not be read. Check the connection, OpenRouter key, and account credit.",
      );
    }
  }
  async models() {
    const value = await this.request("images/models");
    return (Array.isArray(value.data) ? value.data : [])
      .filter(
        (m: any) =>
          m &&
          typeof m.id === "string" &&
          m.architecture?.output_modalities?.includes("image"),
      )
      .map((m: any) => ({
        id: m.id,
        name: String(m.name ?? m.id),
        acceptsImages:
          m.architecture?.input_modalities?.includes("image") === true,
      }));
  }
  async generate(prompt: string, signal: AbortSignal) {
    if (!this.settings.enabled || !this.settings.model)
      throw Error(
        "Choose and enable an image model in Settings → Intelligence → Image generation",
      );
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 6000)
      throw Error("Describe the image in up to 6,000 characters");
    const result = await this.request(
      "images",
      { model: this.settings.model, prompt },
      signal,
    );
    signal.throwIfAborted();
    const output = result.data?.[0];
    if (
      typeof output?.b64_json !== "string" ||
      output.b64_json.length > 28_000_000 ||
      output.media_type === "image/svg+xml"
    )
      throw Error(
        "The selected image model did not return a supported raster image",
      );
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(output.b64_json))
      throw Error("The selected image model returned invalid image data");
    const image = sharp(Buffer.from(output.b64_json, "base64"), {
      limitInputPixels: 40_000_000,
    });
    let png: Buffer;
    try {
      const metadata = await image.metadata();
      if (
        !["png", "jpeg", "webp", "gif", "avif", "heif"].includes(
          metadata.format ?? "",
        )
      )
        throw Error("Unsupported raster image");
      png = await image.png().toBuffer();
    } catch {
      throw Error(
        "The selected image model did not return a supported raster image",
      );
    }
    signal.throwIfAborted();
    return {
      png,
      provider: "openrouter",
      model: this.settings.model,
      cost:
        Number.isFinite(result.usage?.cost) && result.usage.cost >= 0
          ? result.usage.cost
          : null,
    };
  }
}
