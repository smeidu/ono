export interface KeyInput {
  key: string;
  code?: string;
  meta: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
  repeat: boolean;
  composing: boolean;
  editable: boolean;
  type: "keydown" | "keyup";
}
interface Binding {
  key: string;
  meta?: boolean;
  control?: boolean;
  alt?: boolean;
  shift?: boolean;
  action: string;
  outsideEditable?: boolean;
}
export const layoutShortcuts = [
  { layout: "overview", label: "Overview", key: "1", shortcut: "⌘⌥1" },
  { layout: "half", label: "Stripe View", key: "2", shortcut: "⌘⌥2" },
  { layout: "full", label: "Fullscreen", key: "3", shortcut: "⌘⌥3" },
] as const;
export const bindings: Binding[] = [
  ...layoutShortcuts.map(({ layout, key }) => ({
    key,
    meta: true,
    alt: true,
    action: `layout:${layout}`,
  })),
  { key: "a", meta: true, shift: true, action: "overview" },
  { key: "ArrowRight", meta: true, alt: true, action: "next" },
  { key: "ArrowLeft", meta: true, alt: true, action: "previous" },
  {
    key: "ArrowLeft",
    meta: true,
    alt: true,
    shift: true,
    action: "stripe:move-left",
  },
  {
    key: "ArrowRight",
    meta: true,
    alt: true,
    shift: true,
    action: "stripe:move-right",
  },
  {
    key: "ArrowUp",
    meta: true,
    alt: true,
    shift: true,
    action: "stripe:wider",
  },
  {
    key: "ArrowDown",
    meta: true,
    alt: true,
    shift: true,
    action: "stripe:narrower",
  },
  { key: "r", meta: true, alt: true, action: "stripe:cycle-width" },
  { key: "Tab", control: true, action: "next" },
  { key: "Tab", control: true, shift: true, action: "previous" },
  { key: "Enter", meta: true, action: "full" },
  { key: "w", meta: true, action: "close" },
  { key: "w", meta: true, shift: true, action: "close-unpinned" },
  { key: "t", meta: true, action: "new-web" },
  { key: "t", meta: true, shift: true, action: "reopen" },
  { key: "n", meta: true, action: "new-thread" },
  { key: "n", meta: true, shift: true, action: "new-workspace" },
  { key: "d", meta: true, action: "pin" },
  { key: "l", meta: true, action: "url" },
  { key: "k", meta: true, action: "command" },
  { key: "r", meta: true, action: "reload" },
  { key: "r", meta: true, shift: true, action: "hard-reload" },
  { key: "f", meta: true, action: "find" },
  { key: "[", meta: true, action: "back" },
  { key: "]", meta: true, action: "forward" },
  { key: "ArrowLeft", meta: true, action: "back", outsideEditable: true },
  { key: "ArrowRight", meta: true, action: "forward", outsideEditable: true },
  { key: ",", meta: true, action: "settings" },
  { key: "j", meta: true, shift: true, action: "downloads" },
  { key: "x", meta: true, shift: true, action: "onepassword-open" },
  { key: "l", meta: true, shift: true, action: "onepassword-lock" },
  { key: "Escape", action: "escape" },
  { key: "q", meta: true, action: "quit" },
  { key: "e", meta: true, shift: true, action: "exit-kiosk" },
  ...Array.from({ length: 9 }, (_, i) => ({
    key: String(i + 1),
    meta: true,
    action: `tab:${i + 1}`,
  })),
  ...Array.from({ length: 9 }, (_, i) => ({
    key: String(i + 1),
    meta: true,
    control: true,
    action: `workspace:${i + 1}`,
  })),
];
export function resolveKey(input: KeyInput): string | null {
  if (input.type === "keyup" || input.composing || input.repeat) return null;
  const key =
    input.meta && input.alt && input.code === "KeyR" ? "r" : input.key;
  const b = bindings.find(
    (b) =>
      b.key.toLowerCase() === key.toLowerCase() &&
      !!b.meta === input.meta &&
      !!b.control === input.control &&
      !!b.alt === input.alt &&
      !!b.shift === input.shift &&
      (!b.outsideEditable || !input.editable),
  );
  return b?.action ?? null;
}
/** Escape belongs to the page unless ONO has an open browser transient. */
export function resolveGuestKey(
  input: KeyInput,
  escapeOwned: boolean,
  pageFullscreen: boolean,
): string | null {
  const action = resolveKey(input);
  return action === "escape" && (pageFullscreen || !escapeOwned)
    ? null
    : action;
}
export function editableTarget(target: EventTarget | null): boolean {
  const e = target instanceof Element ? target : null;
  return !!e?.closest(
    'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]',
  );
}
export function fromDOM(e: KeyboardEvent): KeyInput {
  return {
    key: e.metaKey && /^Digit[1-9]$/.test(e.code) ? e.code.slice(-1) : e.key,
    code: e.code,
    meta: e.metaKey,
    control: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    repeat: e.repeat,
    composing: e.isComposing,
    editable: editableTarget(e.composedPath()[0] ?? e.target),
    type: e.type === "keyup" ? "keyup" : "keydown",
  };
}
