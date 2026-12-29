import { t as uiText } from "../../../shared/i18n";
type Gesture = "swipe" | "focus" | "resize" | "menu" | "scroll";

const gestures: { gesture: Gesture; title: string; description: string }[] = [
  {
    gesture: "swipe",
    title: uiText("Move between windows in Tabs UI"),
    description: uiText(
      "Swipe left or right with two fingers over the project background or an empty view header. Works in Stripe View and Full View. Scrolling inside a website or conversation stays within that content.",
    ),
  },
  {
    gesture: "focus",
    title: uiText("Focus a visible Stripe View pane"),
    description: uiText(
      "Click inside the pane. Panes that already fit stay in place.",
    ),
  },
  {
    gesture: "resize",
    title: uiText("Resize a Stripe View pane"),
    description: uiText(
      "Drag either edge handle. Double-click to reset the width. Hold Space and drag to move through Stripe View; text fields keep normal spaces.",
    ),
  },
  {
    gesture: "menu",
    title: uiText("Tab actions"),
    description: uiText(
      "Click with two fingers on a tab or Sidebar item to open its menu.",
    ),
  },
  {
    gesture: "scroll",
    title: uiText("Scroll content"),
    description: uiText(
      "Move two fingers over the page or conversation. macOS three- and four-finger gestures stay with the system.",
    ),
  },
];

function GestureIllustration({ gesture }: { gesture: Gesture }) {
  const fingers =
    gesture === "swipe" || gesture === "menu" || gesture === "scroll";
  return (
    <svg
      className="trackpad-illustration"
      viewBox="0 0 120 88"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect
        className="trackpad-outline"
        x="12"
        y="26"
        width="96"
        height="56"
        rx="9"
      />
      {fingers ? (
        <g className="trackpad-contact">
          <rect x="43" y="35" width="10" height="25" rx="5" />
          <rect x="60" y="31" width="10" height="29" rx="5" />
        </g>
      ) : (
        <>
          <rect
            className="trackpad-pane"
            x="26"
            y="37"
            width="30"
            height="32"
            rx="3"
          />
          <rect
            className="trackpad-pane"
            x="61"
            y="37"
            width="30"
            height="32"
            rx="3"
          />
          <path className="trackpad-contact" d="m72 49 0 17 5-5 6 0z" />
        </>
      )}
      <g className="trackpad-direction">
        {gesture === "swipe" && (
          <path d="M31 15h58M37 9l-6 6 6 6M83 9l6 6-6 6" />
        )}
        {gesture === "scroll" && (
          <path d="M85 35v29M79 41l6-6 6 6M79 58l6 6 6-6" />
        )}
        {gesture === "menu" && (
          <>
            <path d="M48 6v15m-4-4 4 4 4-4M65 6v15m-4-4 4 4 4-4" />
            <path d="M39 67h34" />
          </>
        )}
        {gesture === "focus" && <circle cx="73" cy="49" r="10" />}
        {gesture === "resize" && (
          <>
            <path d="M58 34v39M42 15h32M47 10l-5 5 5 5M69 10l5 5-5 5" />
          </>
        )}
      </g>
    </svg>
  );
}

export function TrackpadGuide() {
  return (
    <ul className="trackpad-guide" aria-label={uiText("Trackpad gestures")}>
      {gestures.map(({ gesture, title, description }) => (
        <li key={gesture}>
          <GestureIllustration gesture={gesture} />
          <div>
            <h3>{title}</h3>
            <p>{description}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
