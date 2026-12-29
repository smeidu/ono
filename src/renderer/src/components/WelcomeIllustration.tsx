import { t as uiText } from "../../../shared/i18n";
import { motion } from "motion/react";
import { useId } from "react";
import type { NavigationPreferences } from "../../../shared/contracts";
import type { TourChapter } from "../../../shared/onboarding";
type Mode = NavigationPreferences["navigationMode"];
export type TourView = "stripe" | "full" | "overview";

function Glyph({ kind, x, y }: { kind: number; x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`} className="tour-glyph">
      {kind === 0 ? (
        <>
          <circle cx="0" cy="0" r="8" />
          <path d="M-8 0H8M0-8C-5-2-5 2 0 8C5 2 5-2 0-8Z" />
        </>
      ) : kind === 1 ? (
        <>
          <rect x="-9" y="-7" width="18" height="15" rx="5" />
          <path d="M0-7V-11M-12-2V4M12-2V4" />
          <circle cx="-3" cy="0" r="1" />
          <circle cx="3" cy="0" r="1" />
        </>
      ) : (
        <>
          <path d="M-8-9H3L8-4V9H-8ZM3-9V-4H8M-4 1H4M-4 5H3" />
        </>
      )}
    </g>
  );
}

export function DesktopSketch({
  mode = "workspace",
  view = "stripe",
  reduced = false,
  system = false,
}: {
  mode?: Mode;
  view?: TourView;
  reduced?: boolean;
  system?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const sidebar = mode === "sidebar",
    canvas = mode === "canvas",
    voice = mode === "handsFree";
  const actualView = sidebar || voice ? "full" : view;
  const transition = {
    duration: reduced ? 0 : 0.65,
    ease: [0.22, 1, 0.36, 1] as const,
  };
  return (
    <svg
      viewBox="0 0 560 350"
      aria-hidden="true"
      className="tour-desktop-sketch"
    >
      <defs>
        <clipPath id={id}>
          <rect x="22" y="28" width="516" height="292" rx="15" />
        </clipPath>
        <pattern
          id={id + "dots"}
          width="14"
          height="14"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="1" cy="1" r=".8" className="tour-dot" />
        </pattern>
      </defs>
      <rect
        x="22"
        y="28"
        width="516"
        height="292"
        rx="15"
        className="tour-shell-shadow"
      />
      <g clipPath={`url(#${id})`}>
        <rect
          x="22"
          y="28"
          width="516"
          height="292"
          className="tour-shell-fill"
        />
        <rect
          x="22"
          y="28"
          width="516"
          height="34"
          className="tour-toolbar-fill"
        />
        <path d="M22 62H538" className="tour-rule" />
        <g className="tour-mini-brand">
          <path d="M39 40H53V50H39ZM57 40H71V50H57ZM53 40L57 50" />
        </g>
        {system ? (
          <g className="tour-mini-system">
            <text x="451" y="49">
              10:24
            </text>
            <rect x="494" y="39" width="22" height="12" rx="3" />
            <rect x="496" y="41" width="15" height="8" rx="1" />
            <path d="M518 43V47" />
          </g>
        ) : !voice && !canvas && !sidebar ? (
          [0, 1, 2].map((i) => (
            <rect
              key={i}
              x={91 + i * 90}
              y="36"
              width="79"
              height="19"
              rx="5"
              className={i === 1 ? "tour-mini-tab selected" : "tour-mini-tab"}
            />
          ))
        ) : (
          <text x="91" y="49" className="tour-svg-caption">
            {sidebar
              ? uiText("Projects")
              : canvas
                ? uiText("Canvas")
                : uiText("Hands-free")}
          </text>
        )}
        {sidebar && (
          <g>
            <rect
              x="22"
              y="62"
              width="107"
              height="258"
              className="tour-sidebar-fill"
            />
            <path d="M129 62V320" className="tour-rule" />
            {[0, 1, 2].map((i) => (
              <g key={i}>
                <rect
                  x="35"
                  y={82 + i * 55}
                  width="80"
                  height="24"
                  rx="5"
                  className={
                    i === 0 ? "tour-mini-tab selected" : "tour-mini-tab"
                  }
                />
                <path d={`M48 ${118 + i * 55}H100`} className="tour-line" />
              </g>
            ))}
          </g>
        )}
        {canvas && (
          <>
            <rect
              x="22"
              y="63"
              width="516"
              height="257"
              fill={`url(#${id}dots)`}
            />
            <path
              d="M180 155C230 155 240 220 291 220M365 167C402 167 407 116 445 116"
              className="tour-connection"
            />
          </>
        )}
        {[0, 1, 2].map((kind) => {
          const full = actualView === "full" && !canvas;
          const overview = actualView === "overview" && !canvas;
          const x = canvas
            ? [49, 239, 399][kind]
            : overview
              ? [43, 212, 381][kind]
              : full
                ? sidebar
                  ? 147
                  : 43
                : [-119, 164, 447][kind];
          const y = canvas ? [86, 147, 87][kind] : 83;
          const w = canvas
            ? [177, 159, 116][kind]
            : overview
              ? 137
              : full
                ? sidebar
                  ? 369
                  : 474
                : 256;
          const h = canvas
            ? [147, 142, 105][kind]
            : overview
              ? 190
              : voice
                ? 174
                : 214;
          return (
            <motion.g
              key={kind}
              initial={false}
              animate={{ x, y, opacity: full && kind !== 1 ? 0 : 1 }}
              transition={transition}
            >
              <motion.rect
                initial={false}
                animate={{ width: w, height: h }}
                x="0"
                y="0"
                rx="10"
                transition={transition}
                className={`tour-mini-window tour-window-${kind}`}
              />
              <Glyph kind={kind} x={19} y={19} />
              <text x="35" y="23" className="tour-window-title">
                {[uiText("Browser"), uiText("Agent"), uiText("Files")][kind]}
              </text>
              <motion.path
                initial={false}
                animate={{ d: `M0 38H${w}` }}
                transition={transition}
                className="tour-rule"
              />
              {kind === 0 ? (
                <g className="tour-mini-browser">
                  <motion.rect
                    initial={false}
                    x="14"
                    y="54"
                    animate={{ width: w - 28, height: h - 102 }}
                    rx="5"
                    transition={transition}
                  />
                  <path
                    d={`M15 ${h - 37}H79M15 ${h - 24}H105`}
                    className="tour-line"
                  />
                </g>
              ) : kind === 1 ? (
                <g>
                  <motion.rect
                    initial={false}
                    x="15"
                    y="53"
                    animate={{ width: Math.min(w - 30, 139) }}
                    height="23"
                    rx="6"
                    transition={transition}
                    className="tour-chat-question"
                  />
                  <path
                    d={h > 170 ? "M15 95H88M15 107H105M15 119H68" : "M15 87H88"}
                    className="tour-line"
                  />
                  <motion.rect
                    initial={false}
                    x="12"
                    animate={{ width: w - 24, y: h - 37 }}
                    height="24"
                    rx="6"
                    transition={transition}
                    className="tour-chat-input"
                  />
                </g>
              ) : (
                <g>
                  {Array.from(
                    { length: Math.min(4, Math.floor((h - 52) / 24)) },
                    (_, i) => i,
                  ).map((row) => (
                    <g key={row}>
                      <rect
                        x="15"
                        y={55 + row * 24}
                        width="10"
                        height="12"
                        rx="2"
                        className="tour-rule"
                      />
                      <path
                        d={`M34 ${61 + row * 24}H${Math.min(w - 15, 106 - row * 6)}`}
                        className="tour-line"
                      />
                    </g>
                  ))}
                </g>
              )}
            </motion.g>
          );
        })}
        {voice && (
          <g className="tour-voice-orb">
            <circle cx="280" cy="278" r="31" className="tour-orb-halo" />
            <circle cx="280" cy="278" r="23" className="tour-orb-fill" />
            <path d="M269 279V275M275 285V269M281 288V266M287 284V270M293 280V274" />
          </g>
        )}
        {actualView === "stripe" && !canvas && (
          <g>
            <rect
              x="196"
              y="305"
              width="168"
              height="7"
              rx="3.5"
              className="tour-map-track"
            />
            {[0, 1, 2, 3, 4, 5, 6].map((i) => (
              <rect
                key={i}
                x={200 + i * 23}
                y="307"
                width="19"
                height="3"
                rx="1"
                className={i === 3 ? "tour-map-selected" : "tour-map-tile"}
              />
            ))}
          </g>
        )}
      </g>
      <rect
        x="22"
        y="28"
        width="516"
        height="292"
        rx="15"
        className="tour-shell-outline"
      />
    </svg>
  );
}

export function WelcomeIllustration({
  chapter,
  mode,
  view,
  reduced,
  workspace = 0,
}: {
  chapter: TourChapter;
  mode: Mode;
  view: TourView;
  reduced: boolean;
  workspace?: number;
}) {
  if (chapter === "workspaces")
    return (
      <div className="tour-workspace-scene" aria-hidden="true">
        {[uiText("Your day"), uiText("A project"), uiText("Something new")].map(
          (label, i) => (
            <motion.div
              key={label}
              initial={false}
              animate={{
                y: workspace === i ? -14 : 12,
                scale: workspace === i ? 1.03 : 0.93,
                opacity: workspace === i ? 1 : 0.65,
                rotate: [-7, 0, 7][i],
              }}
              transition={{ duration: reduced ? 0 : 0.7 }}
              className="tour-workspace-card"
              data-current={workspace === i}
            >
              <span className="tour-workspace-icon">
                {["01", "02", "03"][i]}
              </span>
              <h2>{label}</h2>
              <div className="tour-card-windows">
                <i />
                <i />
                <i />
              </div>
              <span className="tour-workspace-caption">
                {uiText("Browser · Agent · Files")}
              </span>
            </motion.div>
          ),
        )}
      </div>
    );
  if (chapter === "companions")
    return (
      <div className="tour-companions-scene" aria-hidden="true">
        <span className="tour-workspace-tag">{uiText("One project")}</span>
        <div className="tour-companion-cards">
          {[uiText("Browser"), uiText("Project Agent"), uiText("Files")].map(
            (title, i) => (
              <motion.div
                key={title}
                initial={{ opacity: reduced ? 1 : 0, y: reduced ? 0 : 15 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: reduced ? 0 : 0.5,
                  delay: reduced ? 0 : i * 0.12,
                }}
                className="tour-companion-card"
              >
                <svg viewBox="-20 -20 40 40">
                  <Glyph kind={i} x={0} y={0} />
                </svg>
                <h2>{title}</h2>
                <div
                  className={
                    i === 1 ? "tour-companion-chat" : "tour-companion-lines"
                  }
                >
                  <i />
                  <i />
                  <i />
                </div>
              </motion.div>
            ),
          )}
        </div>
        <span className="tour-companion-footer">
          {uiText("The context stays together.")}
        </span>
      </div>
    );
  return (
    <DesktopSketch
      mode={chapter === "modes" ? mode : "workspace"}
      view={
        chapter === "views"
          ? view
          : chapter === "fullscreen"
            ? "full"
            : "stripe"
      }
      reduced={reduced}
      system={chapter === "fullscreen"}
    />
  );
}
