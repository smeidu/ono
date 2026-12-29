import type { CSSProperties } from "react";
const paths: Record<string, string> = {
  type: "M3 6V3h14v3M10 3v14M7 17h6",
  sticky: "M3 3h14v9l-5 5H3zM12 17v-5h5",
  rectangle: "M4 4h12q2 0 2 2v8q0 2-2 2H4q-2 0-2-2V6q0-2 2-2z",
  ellipse: "M18 10a8 7 0 1 1-16 0 8 7 0 1 1 16 0",
  arrow: "M3 17 17 3M7 3h10v10",
  pen: "M2 14C4 8 10 1 12 3S3 17 7 17c2 0 6-7 7-6s-1 5 1 5l3-2",
  undo: "M7 3 2 8l5 5M3 8h10a5 5 0 0 1 0 10h-2",
  redo: "M13 3l5 5-5 5M17 8H7a5 5 0 0 0 0 10h2",
  cursor: "M4 2l12 9-6 1-3 6z",
  hand: "M6 10V5a1 1 0 012 0v5-7a1 1 0 012 0v7-6a1 1 0 012 0v6-4a1 1 0 012 0v7c0 3-2 5-5 5H8c-2 0-3-1-4-3l-2-4a1 1 0 012-1l2 2",
  magnet: "M4 3v7a6 6 0 0012 0V3h-4v7a2 2 0 01-4 0V3zM4 7h4M12 7h4",
  stop: "M5 5h10v10H5z",
  mute: "M3 7h3l5-4v14l-5-4H3zM14 7l5 6M19 7l-5 6",
  attach: "M7 12l6-6a2 2 0 013 3l-8 8a4 4 0 01-6-6l9-9",
  search: "M14 14l4 4M15 8a7 7 0 11-14 0 7 7 0 0114 0",
  branch: "M5 2v16M5 11c9 0 10-3 10-9M3 2h4M3 18h4M13 2h4",
  download: "M10 2v11M6 9l4 4 4-4M3 13v4h14v-4",
  file: "M4 2h8l4 4v12H4zM12 2v5h4",
  check: "M4 10l4 4 8-8",
  copy: "M7 7h10v11H7zM4 13H2V2h10v2",
  split: "M2 3h16v14H2zM10 3v14",
  sidebar: "M2 3h16v14H2zM7 3v14M4 6h1M4 9h1",
  more: "M4 10h.1M10 10h.1M16 10h.1",
  chat: "M3 3h14v11H8l-5 3V3zM6 7h8M6 10h5",
  edit: "M3 14l10-10 3 3L6 17H3zM11 6l3 3",
  preview:
    "M1 10s3-6 9-6 9 6 9 6-3 6-9 6-9-6-9-6zM13 10a3 3 0 11-6 0 3 3 0 016 0",
  info: "M10 9v6M10 5h.1M18 10a8 8 0 11-16 0 8 8 0 0116 0",
  finder: "M2 5h6l2 2h3M2 5V3h6l2 2M2 5v12h16v-6M10 13l8-8M13 5h5v5",
  trash: "M3 5h14M7 5V2h6v3M5 5l1 13h8l1-13M8.5 8v7M11.5 8v7",
  files: "M2 5h6l2 2h8v10H2zM2 5V3h6l2 2",
  image: "M2 3h16v14H2zM3 15l5-6 4 4 3-3 3 5M14 6h.1",
  close: "M5 5l10 10M15 5L5 15",
  expand: "M12 3h5v5M17 3l-6 6M8 17H3v-5M3 17l6-6",
  restore: "M17 8h-5V3M12 8l5-5M3 12h5v5M8 12l-5 5",
  left: "M12 4l-6 6 6 6",
  right: "M8 4l6 6-6 6",
  reload: "M16 6a7 7 0 10.5 7M16 2v5h-5",
  plus: "M10 3v14M3 10h14",
  home: "M2 9l8-7 8 7M5 8v10h4v-6h3v6h4V8",
  chevron: "M5 12l5-5 5 5",
  cloud: "M5 15a4 4 0 01-1-8 6 6 0 0111-1 4.5 4.5 0 011 9H5",
  bot: "M7 7h6a3 3 0 013 3v4a3 3 0 01-3 3H7a3 3 0 01-3-3v-4a3 3 0 013-3zM7.5 11v2M12.5 11v2M10 7V4.5M11.5 3a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0M1.5 10.5v3M18.5 10.5v3",
  gear: "M7.63 4.27L8.71 3.94L8.75 2.10L11.25 2.10L11.29 3.94L12.37 4.27L13.38 4.80L14.70 3.53L16.47 5.30L15.20 6.62L15.73 7.63L16.06 8.71L17.90 8.75L17.90 11.25L16.06 11.29L15.73 12.37L15.20 13.38L16.47 14.70L14.70 16.47L13.38 15.20L12.37 15.73L11.29 16.06L11.25 17.90L8.75 17.90L8.71 16.06L7.63 15.73L6.62 15.20L5.30 16.47L3.53 14.70L4.80 13.38L4.27 12.37L3.94 11.29L2.10 11.25L2.10 8.75L3.94 8.71L4.27 7.63L4.80 6.62L3.53 5.30L5.30 3.53L6.62 4.80Z M13 10a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  mic: "M7 4a3 3 0 016 0v6a3 3 0 01-6 0zM4 8v2a6 6 0 0012 0V8M10 16v3M6 19h8",
  send: "M3 10l14-7-5 14-2-5-7-2zM10 12l7-9",
  pin: "M7 3h6l-1 6 3 3H5l3-3-1-6zM10 12v6",
  globe:
    "M17 10a7 7 0 11-14 0 7 7 0 0114 0M3 10h14M10 3a14 14 0 010 14 14 14 0 010-14",
  lock: "M6 9V6a4 4 0 018 0v3M5 9h10v8H5z",
  layers: "M2 6l8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4",
  singleWindow: "M2 3h16v14H2zM6 13l8-6M6 10v3h3M11 7h3v3",
  overview: "M2 2h6v6H2zM12 2h6v6h-6zM2 12h6v6H2zM12 12h6v6h-6z",
};
export function Icon({
  name,
  size = 20,
  style,
}: {
  name: string;
  size?: number;
  style?: CSSProperties;
}) {
  if (
    /^material:[a-f0-9]{4,6}$/.test(name) &&
    parseInt(name.slice(9), 16) <= 0x10ffff
  )
    return (
      <span
        className="material-icon"
        aria-hidden="true"
        style={{ width: size, height: size, fontSize: size, ...style }}
      >
        {String.fromCodePoint(parseInt(name.slice(9), 16))}
      </span>
    );
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      style={style}
    >
      <path d={paths[name] ?? paths.globe} />
    </svg>
  );
}
