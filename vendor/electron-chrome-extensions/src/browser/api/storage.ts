// ONO GPL-3.0-only addition, 2026-10-04. No session values are written to disk.
import { ExtensionContext } from "../context";
import { ExtensionEvent } from "../router";
import { MemorySessionStorage } from "./lib/session-storage";

export class StorageAPI {
  private areas = new Map<string, MemorySessionStorage>();
  constructor(private ctx: ExtensionContext) {
    const handle = ctx.router.apiHandler();
    const resolve = (event: ExtensionEvent) => {
      const id = event.extension.id;
      let area = this.areas.get(id);
      if (!area) {
        area = new MemorySessionStorage();
        area.on("changed", (changes) =>
          ctx.router.sendEvent(id, "storage.session.onChanged", changes),
        );
        this.areas.set(id, area);
      }
      const trusted =
        event.type === "service-worker" ||
        event.sender.getURL().startsWith(`chrome-extension://${id}/`);
      if (!trusted && area.accessLevel !== "TRUSTED_AND_UNTRUSTED_CONTEXTS")
        throw new Error(
          "storage.session is restricted to trusted extension contexts",
        );
      return area;
    };
    for (const method of [
      "get",
      "set",
      "remove",
      "clear",
      "getKeys",
      "getBytesInUse",
      "setAccessLevel",
    ] as const) {
      handle(
        `storage.session.${method}`,
        (event, argument) => {
          if (
            method === "setAccessLevel" &&
            event.type === "frame" &&
            !event.sender
              .getURL()
              .startsWith(`chrome-extension://${event.extension.id}/`)
          )
            throw new Error("Only a trusted context can change storage access");
          return (resolve(event)[method] as (arg: unknown) => unknown)(
            argument,
          );
        },
        { permission: "storage" },
      );
    }
    const extensions = ctx.session.extensions || ctx.session;
    extensions.on("extension-unloaded", (_event, extension) => {
      this.areas.get(extension.id)?.reset();
      this.areas.delete(extension.id);
    });
  }
}
