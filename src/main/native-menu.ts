import type { Menu } from "electron";
import { t } from "../shared/i18n";

/** Keep native command roles/accelerators; localize only their visible labels. */
export function localizedNativeMenu(menu: Menu): Menu {
  for (const item of menu.items) {
    item.label = t(item.label);
    if (item.submenu) localizedNativeMenu(item.submenu);
  }
  return menu;
}
