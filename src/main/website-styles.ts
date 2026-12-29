import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { ContentFolders, digest, validId } from "./content-folders";
import {
  websiteOrigin,
  type WebsiteStyleStatus,
} from "../shared/website-style";
import { MAX_STYLE_BYTES, validateWebsiteCSS } from "./website-style-css";

type Preference = {
  workspaceId: string;
  token: string;
  origin: string;
  enabled: boolean;
};
export type StyleRead = {
  workspaceId: string;
  token: string;
  origin: string;
  path: string;
  expected: string | null;
  preference: string;
};

export class WebsiteStyles {
  private preferences: Preference[] = [];
  private warning = "";
  private path: string;
  constructor(
    private folders: ContentFolders,
    internal: string,
    private changed: () => void,
  ) {
    this.path = join(internal, "website-styles.json");
    if (!existsSync(this.path)) return;
    try {
      const bytes = readFileSync(this.path);
      if (bytes.length > 1024 * 1024) throw Error();
      const data = JSON.parse(bytes.toString());
      if (
        data.version !== 1 ||
        !Array.isArray(data.sites) ||
        data.sites.length > 1000 ||
        !data.sites.every(
          (s: Preference) =>
            s &&
            validId(s.workspaceId) &&
            validId(s.token) &&
            typeof s.origin === "string" &&
            websiteOrigin(s.origin) === s.origin &&
            typeof s.enabled === "boolean",
        )
      )
        throw Error();
      this.preferences = data.sites;
    } catch {
      this.warning =
        "Website style settings need recovery. Their original file is preserved.";
    }
  }
  private origin(url: string) {
    const origin = websiteOrigin(url);
    if (!origin)
      throw Error("Website styles require an HTTP or HTTPS website.");
    return origin;
  }
  file(url: string) {
    const origin = this.origin(url),
      host = new URL(origin).hostname
        .replace(/[^a-zA-Z0-9.-]/g, "-")
        .slice(0, 100);
    return `e-ink/${host}-${digest(origin).slice(0, 16)}.css`;
  }
  private preference(ws: string, token: string, origin: string) {
    return this.preferences.find(
      (p) => p.workspaceId === ws && p.token === token && p.origin === origin,
    );
  }
  private set(ws: string, token: string, origin: string, enabled: boolean) {
    if (this.warning) throw Error(this.warning);
    const sites = this.preferences.filter(
      (p) => !(p.workspaceId === ws && p.origin === origin),
    );
    sites.push({ workspaceId: ws, token, origin, enabled });
    if (sites.length > 1000)
      throw Error("The saved website style limit has been reached.");
    writeFileSync(this.path + ".tmp", JSON.stringify({ version: 1, sites }), {
      mode: 0o600,
    });
    renameSync(this.path + ".tmp", this.path);
    this.preferences = sites;
    this.changed();
  }
  read(
    ws: string,
    token: string,
    url: string,
  ): StyleRead & { css: string | null } {
    const origin = this.origin(url),
      path = this.file(origin);
    this.folders.grant(ws, token);
    let file;
    const directory = this.folders.path(ws, token, "e-ink", true);
    if (existsSync(directory)) {
      const filename = this.folders.path(ws, token, path, true);
      if (existsSync(filename))
        file = this.folders.read(ws, token, path, MAX_STYLE_BYTES);
    }
    return {
      workspaceId: ws,
      token,
      origin,
      path,
      expected: file?.hash ?? null,
      preference: JSON.stringify(this.preference(ws, token, origin) ?? null),
      css: file ? file.bytes.toString("utf8") : null,
    };
  }
  status(ws: string, url: string): WebsiteStyleStatus {
    const origin = this.origin(url),
      path = this.file(origin);
    let configured = false;
    try {
      if (this.warning) throw Error(this.warning);
      const root = this.folders.info(ws);
      if (!root)
        throw Error(
          "Connect a project folder in Files to create or use website styles.",
        );
      configured = !!this.preference(ws, root.token, origin);
      const record = this.read(ws, root.token, origin);
      if (record.css === null)
        return { origin, path, available: false, enabled: false, configured };
      validateWebsiteCSS(record.css);
      return {
        origin,
        path,
        available: true,
        configured,
        enabled: !!this.preference(ws, root.token, origin)?.enabled,
      };
    } catch (error) {
      return {
        origin,
        path,
        available: false,
        enabled: false,
        configured,
        error:
          error instanceof Error
            ? error.message
            : "Cannot read the website style.",
      };
    }
  }
  resolve(ws: string, url: string): string | undefined {
    const origin = websiteOrigin(url);
    if (!origin || this.warning) return;
    try {
      const root = this.folders.info(ws);
      if (!root) return;
      const preference = this.preference(ws, root.token, origin);
      if (!preference) return;
      if (!preference.enabled) return "";
      const { css } = this.read(ws, root.token, origin);
      if (css) return validateWebsiteCSS(css);
      return "";
    } catch {
      return ""; /* Invalid, disconnected or edited files never execute. */
    }
  }
  toggle(ws: string, url: string, enabled: boolean) {
    const origin = this.origin(url),
      root = this.folders.info(ws);
    if (!root) throw Error("Connect this project’s folder first.");
    this.folders.grant(ws, root.token);
    if (enabled) {
      const status = this.status(ws, origin);
      if (!status.available)
        throw Error(
          status.error ??
            "Ask the Project Agent to create this website’s style first.",
        );
    }
    this.set(ws, root.token, origin, enabled);
    return this.status(ws, origin);
  }
  save(read: StyleRead, css: unknown, alive: () => void) {
    const { workspaceId: ws, token, origin, path, expected } = read;
    if (this.warning) throw Error(this.warning);
    const validated = validateWebsiteCSS(css, true);
    alive();
    if (
      path !== this.file(origin) ||
      read.preference !==
        JSON.stringify(this.preference(ws, token, origin) ?? null)
    )
      throw Error(
        "Website style settings changed. Inspect the website again before saving.",
      );
    this.folders.mkdir(ws, token, "e-ink", alive);
    const output = `/* ONO e-ink · ${origin}\n   Edit this workspace stylesheet, then choose Reload website style in the view menu. */\n${validated}\n`;
    if (Buffer.byteLength(output) > MAX_STYLE_BYTES)
      throw Error(
        "Shorten this stylesheet to fit within 48 KiB including its header.",
      );
    const result = this.folders.write(
      ws,
      token,
      path,
      Buffer.from(output),
      expected,
      alive,
    );
    alive();
    this.set(ws, token, origin, true);
    return { ...result, path, origin, enabled: true };
  }
}
