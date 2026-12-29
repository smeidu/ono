import { batteryLabel, type BatteryStatus } from "../../../shared/battery";

export function BatteryIndicator({
  battery,
}: {
  battery: BatteryStatus | null;
}) {
  if (!battery?.hasBattery) return null;
  const label = batteryLabel(battery);
  const fill =
    battery.percent === null
      ? 0
      : (19 * Math.max(0, Math.min(100, battery.percent))) / 100;
  return (
    <span
      className="power"
      role="img"
      aria-label={label}
      data-tooltip={label}
      data-percent={battery.percent ?? "unknown"}
      data-charging={battery.charging === true}
    >
      <svg
        width="28"
        height="16"
        viewBox="0 0 36 20"
        fill="none"
        aria-hidden="true"
      >
        <rect
          x="1"
          y="4"
          width="24"
          height="12"
          rx="2.5"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path
          d="M27 8v4"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
        {fill > 0 && (
          <rect
            data-battery-fill
            x="3.5"
            y="6.5"
            width={fill}
            height="7"
            rx="1"
            fill="currentColor"
          />
        )}
        {battery.percent === null && (
          <path
            d="M11 8a2 2 0 014 0c0 1-2 1-2 2.5M13 13h.01"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        )}
        {battery.charging && (
          <path d="M33 4l-4 7h3l-1 5 5-8h-3z" fill="currentColor" />
        )}
      </svg>
    </span>
  );
}
