import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import {
  createReadStream,
  openSync,
  closeSync,
  fstatSync,
  constants,
} from "node:fs";
import { ContentFolders } from "./content-folders";
import { fileMediaType, type FilePreview } from "../shared/file-preview";

/** A capability URL grants read access to one file, never to its parent directory. */
export class FilePreviews {
  private server?: Server;
  private starting?: Promise<void>;
  private port = 0;
  private files = new Map<
    string,
    { ws: string; token: string; path: string; mime: string }
  >();
  constructor(private folders: ContentFolders) {}
  private start() {
    return (this.starting ??= new Promise<void>((resolve, reject) => {
      this.server = createServer((req, res) => {
        let fd: number | undefined;
        try {
          if (!["GET", "HEAD"].includes(req.method ?? ""))
            throw Error("Read only");
          const id = new URL(req.url ?? "/", "http://127.0.0.1").pathname.slice(
            1,
          );
          const scope = this.files.get(id);
          if (!scope) throw Error("Unknown file preview");
          const path = this.folders.path(scope.ws, scope.token, scope.path);
          fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
          const st = fstatSync(fd);
          if (!st.isFile()) throw Error("Not a file");
          this.folders.grant(scope.ws, scope.token);
          const range = req.headers.range;
          let start = 0,
            end = st.size - 1;
          if (range) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(range);
            if (!match || (!match[1] && !match[2]))
              throw Error("Invalid range");
            start = match[1]
              ? Number(match[1])
              : Math.max(0, st.size - Number(match[2]));
            end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
            if (
              !Number.isSafeInteger(start) ||
              !Number.isSafeInteger(end) ||
              start > end ||
              start < 0 ||
              start >= st.size
            ) {
              res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
              res.end();
              return;
            }
          }
          res.writeHead(range ? 206 : 200, {
            "Content-Type": scope.mime,
            "Content-Length": Math.max(0, end - start + 1),
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'",
            ...(range
              ? { "Content-Range": `bytes ${start}-${end}/${st.size}` }
              : {}),
          });
          if (req.method === "HEAD" || !st.size) {
            res.end();
            return;
          }
          const stream = createReadStream(path, {
            fd,
            autoClose: true,
            start,
            end,
          });
          fd = undefined;
          stream.on("error", () => res.destroy());
          res.on("close", () => stream.destroy());
          stream.pipe(res);
        } catch {
          if (!res.headersSent) res.writeHead(404);
          res.end("Preview unavailable");
        } finally {
          if (fd !== undefined) closeSync(fd);
        }
      });
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.port = (this.server!.address() as { port: number }).port;
        resolve();
      });
    }));
  }
  async open(ws: string, token: string, path: string): Promise<FilePreview> {
    this.folders.path(ws, token, path);
    const mime = fileMediaType(path);
    if (mime === "application/pdf")
      return {
        mime,
        data: this.folders.read(ws, token, path).bytes.toString("base64"),
      };
    if (!mime) {
      try {
        const { bytes } = this.folders.read(ws, token, path, 1024 * 1024);
        if (bytes.includes(0)) throw Error("Binary file");
        return {
          text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        };
      } catch {
        return {
          unavailable:
            "No preview for this file type or size. Its details are available below.",
        };
      }
    }
    await this.start();
    let id = [...this.files].find(
      ([, s]) => s.ws === ws && s.token === token && s.path === path,
    )?.[0];
    if (!id) {
      if (this.files.size >= 512)
        this.files.delete(this.files.keys().next().value!);
      id = randomUUID();
      this.files.set(id, { ws, token, path, mime });
    }
    return { mime, url: `http://127.0.0.1:${this.port}/${id}` };
  }
  close() {
    this.files.clear();
    this.server?.closeAllConnections();
    this.server?.close();
  }
}
