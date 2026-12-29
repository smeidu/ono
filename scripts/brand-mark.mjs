import { readFile } from "node:fs/promises";

// Orbitron 630. Each 720-unit letter shares one 124-unit stem with its neighbour.
export const geometry = { markWidth: 1912, markHeight: 720, clearSpace: 124 };
const { markWidth, markHeight } = geometry;
export const mark = await readFile(
  new URL("../assets/brand/logo-mark.svg", import.meta.url),
  "utf8",
);
export const artwork = mark.match(/<g\b[\s\S]*<\/g>/)?.[0];
export const markPath = artwork?.match(/<path d="([^"]+)"/)?.[1];
if (
  !mark.includes(`viewBox="0 0 ${markWidth} ${markHeight}"`) ||
  !markPath ||
  markPath.match(/M/g)?.length !== 3
) {
  throw Error("Expected the Shared Frame outline and two open counters.");
}

export function centeredMark(x, y, width) {
  return `translate(${x} ${y}) scale(${width / markWidth}) translate(${-markWidth / 2} ${-markHeight / 2})`;
}
