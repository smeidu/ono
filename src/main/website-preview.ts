import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { dirname, extname, posix } from "node:path";
import { ContentFolders, digest } from "./content-folders";
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};
/** Read-only, token-scoped static preview. No shell, external serving, or project execution. */
export class WebsitePreview {
  private server?: Server;
  private port = 0;
  private starting?: Promise<void>;
  private sessions = new Map<
    string,
    { ws: string; token: string; root: string }
  >();
  constructor(private folders: ContentFolders) {}
  private start() {
    return (this.starting ??= new Promise<void>((resolve, reject) => {
      this.server = createServer((req, res) => {
        try {
          if (req.method !== "GET" && req.method !== "HEAD")
            throw Error("Read only");
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          const segments = url.pathname
            .split("/")
            .filter(Boolean)
            .map(decodeURIComponent);
          const scope = this.sessions.get(segments.shift() ?? "");
          if (
            !scope ||
            segments.some(
              (p) =>
                p === ".." ||
                p === "." ||
                p.includes("/") ||
                p.includes("\\") ||
                p.includes("\0"),
            )
          )
            throw Error("Unknown preview");
          const relative = segments.join("/") || "index.html";
          const type = mime[extname(relative).toLowerCase()];
          if (!type) throw Error("This file type cannot be previewed");
          const path = scope.root ? scope.root + "/" + relative : relative;
          const content = this.folders.read(scope.ws, scope.token, path).bytes;
          res.writeHead(200, {
            "Content-Type": type,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy":
              "sandbox allow-scripts; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'",
          });
          res.end(req.method === "HEAD" ? undefined : content);
        } catch {
          res.writeHead(404, {
            "Content-Type": "text/plain",
            "Cache-Control": "no-store",
          });
          res.end(
            "Preview unavailable. Check the workspace folder and saved files.",
          );
        }
      });
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.port = (this.server!.address() as any).port;
        resolve();
      });
    }));
  }
  async open(ws: string, token: string, path: string) {
    if (!/\.html?$/i.test(path))
      throw Error("Choose a saved HTML page to preview");
    this.folders.read(ws, token, path);
    await this.start();
    const root = dirname(path) === "." ? "" : dirname(path);
    let id = [...this.sessions].find(
      ([, s]) => s.ws === ws && s.token === token && s.root === root,
    )?.[0];
    if (!id) {
      id = randomUUID();
      this.sessions.set(id, { ws, token, root });
    }
    // A changed directory entry refreshes the view; the parent owns live refresh.
    const entries: any[] = [];
    const walk = (dir: string, depth: number) => {
      for (const f of this.folders.list(ws, token, dir)) {
        if (entries.length > 500) break;
        entries.push([f.path, f.modified, f.size]);
        if (f.kind === "directory" && depth < 5) walk(f.path, depth + 1);
      }
    };
    walk(root, 0);
    return {
      kind: "html",
      name: posix.basename(path),
      url: `http://127.0.0.1:${this.port}/${id}/${encodeURIComponent(posix.basename(path))}?revision=${digest(JSON.stringify(entries)).slice(0, 16)}`,
    };
  }
  revoke(ws: string) {
    for (const [id, s] of this.sessions)
      if (s.ws === ws) this.sessions.delete(id);
  }
  close() {
    this.sessions.clear();
    this.server?.close();
  }
}
