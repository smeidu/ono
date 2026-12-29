import { t as uiText } from "./i18n";
export interface BatteryStatus {
  hasBattery: boolean;
  onBattery: boolean;
  percent: number | null;
  charging: boolean | null;
}

export function batteryLabel(battery: BatteryStatus): string {
  const level =
    battery.percent === null
      ? uiText("Battery level unavailable")
      : uiText("Battery {0}%", battery.percent);
  const power = battery.onBattery
    ? uiText("On battery")
    : battery.charging
      ? uiText("Charging")
      : battery.percent === 100
        ? uiText("Fully charged")
        : uiText("Connected to power");
  return `${level} · ${power}`;
}
