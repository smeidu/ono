import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  composeBanner,
  defaultOperations,
  operations,
} from "../src/main/banner";
const source = () =>
  sharp({
    create: {
      width: 800,
      height: 400,
      channels: 4,
      background: { r: 160, g: 120, b: 80, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
test("banner bytes have real dimensions, overlay darkens pixels, and invalid operations are rejected", async () => {
  const bytes = await source();
  const light = await composeBanner(bytes, defaultOperations);
  const dark = await composeBanner(bytes, {
    ...defaultOperations,
    blackOverlay: 0.8,
    title: "Safe <script>& text",
  });
  const a = await sharp(light).stats(),
    b = await sharp(dark).stats();
  assert.equal((await sharp(dark).metadata()).width, 1600);
  assert.equal((await sharp(dark).metadata()).height, 600);
  assert.ok(b.channels[0].mean < a.channels[0].mean);
  assert.throws(() => operations({ ...defaultOperations, width: 9000 }));
  assert.throws(() =>
    operations({
      ...defaultOperations,
      crop: { x: 0.9, y: 0, width: 0.5, height: 1 },
    }),
  );
});
