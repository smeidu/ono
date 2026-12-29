export const mediaTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
};
export function fileMediaType(path: string) {
  return mediaTypes[path.split(".").pop()?.toLowerCase() ?? ""];
}
export type FilePreview = {
  data?: string;
  mime?: string;
  url?: string;
  text?: string;
  unavailable?: string;
};
