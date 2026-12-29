import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Squirrel may launch a privileged helper if either the bundle or its parent
// is not writable. Check both again immediately before the native handoff.
export function writableInstallation(
  executable: string,
  home: string,
  systemApps = "/Applications",
) {
  try {
    const bundle = resolve(executable, "../../..");
    if (
      join(bundle, "Contents", "MacOS", "ONO") !== executable ||
      !bundle.endsWith(".app")
    )
      return false;
    const parent = dirname(bundle);
    if (parent !== join(home, "Applications") && parent !== systemApps)
      return false;
    if (realpathSync(bundle) !== bundle || !lstatSync(bundle).isDirectory())
      return false;
    for (const dir of [parent, bundle])
      accessSync(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
