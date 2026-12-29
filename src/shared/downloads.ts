export type DownloadState =
  | "awaiting-save"
  | "downloading"
  | "paused"
  | "interrupted"
  | "completed"
  | "cancelled";

export interface DownloadRecord {
  id: string;
  filename: string;
  source: string;
  path: string;
  state: DownloadState;
  receivedBytes: number;
  totalBytes: number;
  startedAt: number;
  updatedAt: number;
  active: boolean;
  canResume: boolean;
  canRetry: boolean;
  retrying: boolean;
  blockedAutomatic?: boolean;
  message?: string;
}

export interface DownloadsSnapshot {
  revision: number;
  items: DownloadRecord[];
  warning?: string;
}

export type DownloadCommand =
  | { action: "list" | "clear-finished" | "open-folder" }
  | {
      action:
        "pause" | "resume" | "cancel" | "retry" | "open" | "reveal" | "remove";
      id: string;
    };

export function downloadBytes(bytes: number): string {
  if (bytes < 1000) return `${Math.max(0, Math.round(bytes))} B`;
  const units = ["kB", "MB", "GB", "TB"];
  let value = bytes / 1000,
    index = 0;
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000;
    index++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[index]}`;
}
