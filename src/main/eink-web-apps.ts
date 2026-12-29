import type { EinkWebApp } from "../shared/appearance";

// WhatsApp's current WDS surfaces use both colors and RGB channel tokens.
// Keep each pair together so translucent controls cannot retain dark-mode ink.
const whatsappPaper: Record<string, string> = {
  accent: "111111",
  "accent-deemphasized": "ececec",
  "accent-emphasized": "111111",
  "background-wash-plain": "f5f5f3",
  "background-wash-inset": "ffffff",
  "background-elevated-wash-plain": "ffffff",
  "background-elevated-wash-inset": "f5f5f3",
  "surface-default": "ffffff",
  "surface-emphasized": "ececec",
  "surface-elevated-default": "ffffff",
  "surface-elevated-emphasized": "ececec",
  "surface-highlight": "ececec",
  "surface-pressed": "dddddd",
  "surface-inverse": "111111",
  "content-default": "111111",
  "content-inverse": "ffffff",
  "content-on-accent": "ffffff",
  "content-deemphasized": "444444",
  "content-disabled": "62625f",
  "content-action-default": "444444",
  "content-action-emphasized": "111111",
  "content-external-link": "111111",
  "content-read": "111111",
  "lines-divider": "d6d6d6",
  "lines-outline-deemphasized": "aaaaaa",
  "lines-outline-default": "777777",
  "components-active-list-row": "dddddd",
  "components-filter-surface-selected": "dddddd",
  "components-surface-nav-bar": "f5f5f3",
  "components-outline-profile-photo": "aaaaaa",
  "systems-chat-background-wallpaper": "f5f5f3",
  "systems-chat-foreground-wallpaper": "dddddd",
  "systems-chat-surface-composer": "ffffff",
  "systems-chat-surface-tray": "f5f5f3",
  "systems-bubble-surface-incoming": "ffffff",
  "systems-bubble-surface-outgoing": "e5e5e3",
  "systems-bubble-surface-system": "ececec",
  "systems-bubble-surface-business": "ececec",
  "systems-bubble-surface-e2e": "ececec",
  "systems-bubble-content-deemphasized": "444444",
  "systems-bubble-content-business": "111111",
  "systems-bubble-content-e2e": "444444",
};
const whatsappTokens = Object.entries(whatsappPaper)
  .map(
    ([name, hex]) =>
      `--WDS-${name}: #${hex} !important; --WDS-${name}-RGB: ${[0, 2, 4].map((start) => parseInt(hex.slice(start, start + 2), 16)).join(", ")} !important;`,
  )
  .join("\n");

// Preview adapters: semantic surfaces first, then narrowly scoped app-specific
// surfaces. Never change layout, visibility, content or pointer interaction.
const common = `
:root {
  color-scheme: light !important;
  --gm3-sys-color-background: #f5f5f3 !important;
  --gm3-sys-color-surface: #f5f5f3 !important;
  --gm3-sys-color-surface-container: #ececec !important;
  --gm3-sys-color-surface-container-low: #f5f5f3 !important;
  --gm3-sys-color-surface-container-high: #ececec !important;
  --gm3-sys-color-surface-container-highest: #d6d6d6 !important;
  --gm3-sys-color-on-surface: #111 !important;
  --gm3-sys-color-on-surface-variant: #444 !important;
  --gm3-sys-color-primary: #111 !important;
  --gm3-sys-color-on-primary: #fff !important;
  --gm3-sys-color-primary-container: #ddd !important;
  --gm3-sys-color-on-primary-container: #111 !important;
  --gm3-sys-color-secondary-container: #ddd !important;
  --gm3-sys-color-on-secondary-container: #111 !important;
  --gm3-sys-color-outline: #444 !important;
  --gm3-sys-color-outline-variant: #aaa !important;
}
html, body { background: #f5f5f3 !important; color: #111 !important; }
body { accent-color: #111 !important; }
:where([role="main"], [role="navigation"], [role="banner"], [role="complementary"]) {
  background-color: #f5f5f3 !important; color: #111 !important;
}
:where([role="dialog"], [role="menu"], [role="listbox"]) {
  background: #fff !important; color: #111 !important;
  border: 2px solid #111 !important; box-shadow: none !important;
}
:where(input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]) {
  background-color: #fff !important; color: #111 !important; caret-color: #111 !important;
}
:where(button, [role="button"]) { box-shadow: none !important; }
:where(button, [role="button"], a, input, textarea, [contenteditable="true"]):focus-visible {
  outline: 2px solid #111 !important; outline-offset: 2px !important;
}
:where([role="tab"][aria-selected="true"], [role="option"][aria-selected="true"]) {
  background: #111 !important; color: #fff !important;
}
:where([role="tab"][aria-selected="true"], [role="option"][aria-selected="true"]) :where(span, div) { color: inherit !important; }
::selection { background: #111 !important; color: #fff !important; }
`;
const apps: Record<EinkWebApp, string> = {
  gmail: `
    .nH, .aeF, .aeJ, .aeN, .aAU, .aKh { background-color: #f5f5f3 !important; }
    .zA { background: #fff !important; color: #111 !important; box-shadow: inset 0 -1px #d6d6d6 !important; }
    .zA.zE { background: #ececec !important; font-weight: 700 !important; }
    .zA:hover { background: #ddd !important; }
    .zA :where(.yP, .y2, .yW, .xW) { color: #444 !important; }
    .T-I { background: #fff !important; color: #111 !important; border: 1px solid #111 !important; box-shadow: none !important; }
    .T-I-KE { background: #111 !important; color: #fff !important; }
    .a3s { background-color: #fff !important; color: #111 !important; }
    [role="search"] { background: #fff !important; color: #111 !important; border: 1px solid #111 !important; }
  `,
  calendar: `
    /* Calendar can remain in its dark appearance while ONO uses paper. Reset
       inherited dark surfaces as well as semantic containers; never alter layout. */
    body :where(div, span, header, aside, section, nav, label, button, a, h1, h2, h3, td, th, time) {
      background-color: transparent !important; color: #111 !important;
      border-color: #d6d6d6 !important; box-shadow: none !important;
    }
    body :where(header, aside, nav, [role="navigation"], [role="banner"], [role="complementary"], [role="toolbar"]) { background-color: #f5f5f3 !important; }
    body :where([role="dialog"], [role="menu"], [role="listbox"]) { background-color: #fff !important; border-color: #777 !important; }
    body :where(button, [role="button"], input, textarea, [contenteditable="true"]) { color: #111 !important; background-color: #fff !important; }
    body :where([aria-selected="true"], [aria-pressed="true"], [role="checkbox"][aria-checked="true"]) { background-color: #ddd !important; color: #111 !important; }
    body :where([aria-selected="true"], [aria-pressed="true"]) :where(span,div) {color:#111 !important;}
    body :where(svg) { color:#444 !important; }
    [role="grid"], [role="gridcell"], [role="rowheader"], [role="columnheader"] { background-color: #fff !important; color: #111 !important; border-color: #aaa !important; }
    [role="gridcell"][aria-selected="true"] { background: #ddd !important; }
    [data-eventid] { background-color: #ececec !important; color: #111 !important; border: 1px solid #444 !important; box-shadow: none !important; }
    [data-eventid] :where(span, div) { color: inherit !important; }
    [data-today="true"] { outline: 2px solid #111 !important; outline-offset: -2px !important; }
  `,
  tasks: `
    [role="list"], [role="listitem"] { background: #fff !important; color: #111 !important; }
    [role="listitem"] { border-bottom: 1px solid #d6d6d6 !important; }
    [role="checkbox"] { color: #111 !important; border-color: #111 !important; }
    [role="checkbox"][aria-checked="true"] { background-color: #ddd !important; }
    [role="toolbar"] { background: #f5f5f3 !important; border-bottom: 1px solid #111 !important; }
  `,
  whatsapp: `
    :root, body, #app, .dark, .light, [data-testid="web-app"] {
      ${whatsappTokens}
      --app-background: #f5f5f3 !important;
      --app-background-stripe: #f5f5f3 !important;
      --background-default: #fff !important;
      --background-default-hover: #ececec !important;
      --background-default-active: #ddd !important;
      --panel-background-lighter: #fff !important;
      --panel-background: #f5f5f3 !important;
      --panel-background-deeper: #ececec !important;
      --panel-header-background: #f5f5f3 !important;
      --panel-background-colored: #ececec !important;
      --drawer-background: #fff !important;
      --dropdown-background: #fff !important;
      --dropdown-background-hover: #ececec !important;
      --filters-container-background: #f5f5f3 !important;
      --search-container-background: #f5f5f3 !important;
      --search-input-container-background: #fff !important;
      --search-input-container-background-active: #fff !important;
      --conversation-panel-background: #f5f5f3 !important;
      --incoming-background: #fff !important;
      --incoming-background-deeper: #ececec !important;
      --outgoing-background: #e5e5e3 !important;
      --outgoing-background-deeper: #d6d6d6 !important;
      --compose-input-background: #fff !important;
      --compose-primary: #111 !important;
      --input-placeholder: #62625f !important;
      --rich-text-panel-background: #f5f5f3 !important;
      --primary: #111 !important; --primary-strong: #111 !important;
      --secondary: #444 !important; --secondary-stronger: #444 !important;
      --icon: #444 !important; --icon-lighter: #444 !important;
      --message-primary: #111 !important; --bubble-meta: #444 !important;
      --unread-marker-background: #111 !important;
      --unread-marker-text: #fff !important;
      --conversation-header-border: #aaa !important;
      --conversation-panel-border: #aaa !important;
    }
    #app > header, #side > header, #main > header, #main > footer {
      background-color: #f5f5f3 !important; color: #111 !important;
    }
    #pane-side { background: #fff !important; color: #111 !important; border-right: 1px solid #111 !important; }
    #pane-side :is([role="row"], [role="listitem"], [aria-selected]) {
      background-color: #fff !important; color: #111 !important;
    }
    #pane-side [aria-selected] > div { background-color: transparent !important; }
    #pane-side [aria-selected="false"]:hover { background-color: #ececec !important; }
    #pane-side [aria-selected="true"] {
      background-color: #ddd !important; color: #111 !important;
      outline: 1px solid #777 !important; outline-offset: -1px !important;
    }
    #main { background: #f5f5f3 !important; }
    .message-in, .message-out { color: #111 !important; }
    [data-testid="conversation-panel-messages"] { background: #f5f5f3 !important; }
  `,
};
export const einkAppCSS = (app: EinkWebApp) =>
  `@media screen { ${common}\n${apps[app]} }`;
