import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { nativeImage } from "electron";
export async function startFixtures() {
  const token = randomBytes(24).toString("hex");
  const pixels = Buffer.alloc(800 * 400 * 4);
  for (let y = 0; y < 400; y++)
    for (let x = 0; x < 800; x++) {
      const i = (y * 800 + x) * 4;
      pixels[i] = 90 + Math.round(x / 8);
      pixels[i + 1] = 80 + Math.round(y / 5);
      pixels[i + 2] = 50 + Math.round(x / 12);
      pixels[i + 3] = 255;
    }
  const png = nativeImage
    .createFromBitmap(pixels, { width: 800, height: 400 })
    .toPNG();
  const wrap = (title: string, body: string) =>
    `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:17px/1.7 system-ui;max-width:760px;margin:50px auto;padding:0 24px;color:#202328;background:#faf9f6}h1{font-size:44px;line-height:1.1}small{color:#647074}input,textarea,[contenteditable]{display:block;width:90%;padding:14px;margin:16px 0;border:1px solid #aab0b5;border-radius:8px;font:inherit}button,a{cursor:pointer}img{width:100%;border-radius:12px}nav{display:flex;gap:20px}.scroller{width:300px;overflow:auto}.wide{width:1800px;background:linear-gradient(90deg,#ccd,#dcc);height:100px}</style><small>ONO · controlled browser fixture · local content</small>${body}`;
  const server = createServer((req, res) => {
    if (
      req.headers.host !== "127.0.0.1:" + req.socket.localPort ||
      req.method !== "GET" ||
      !req.url?.startsWith("/")
    ) {
      res.writeHead(400).end();
      return;
    }
    const path = req.url.split("?", 1)[0];
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (path === "/private.png") {
      if (!req.headers.cookie?.includes(`pagi_fixture=${token}`)) {
        res.writeHead(401);
        res.end("Sign in to the local fixture first.");
        return;
      }
      res.setHeader("Content-Type", "image/png");
      res.end(png);
      return;
    }
    if (path === "/image.png") {
      res.setHeader("Content-Type", "image/png");
      res.end(png);
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (path === "/auth") {
      res.setHeader(
        "Set-Cookie",
        `pagi_fixture=${token}; HttpOnly; SameSite=Lax; Path=/`,
      );
      res.end(
        wrap(
          "Private article · local fixture",
          '<h1>A quieter interface</h1><p>This article signs into a controlled local session. Its image requires the HttpOnly session cookie. No external account is being accessed.</p><img src="/private.png" alt="Locally authored gradient landscape"><p>Image: ONO original fixture, CC0. This tests actual authenticated bytes, not an authentication mock returned by the bridge.</p>',
        ),
      );
      return;
    }
    if (path === "/form") {
      res.end(
        wrap(
          "Writing room · input fixture",
          '<h1>Make room for words.</h1><p>Native input, selection and shortcuts should feel ordinary here.</p><input aria-label="Single line" placeholder="Write a line"><textarea aria-label="Notes" placeholder="Write a few notes"></textarea><div role="textbox" contenteditable="true" aria-label="Editable paragraph">Edit this paragraph.</div><button id="counter" onclick="this.textContent=String(Number(this.textContent)+1)">0</button><div class="scroller"><div class="wide">Horizontal content scrolling belongs to this page.</div></div><a href="/article">Read the article</a>',
        ),
      );
      return;
    }
    if (path === "/navigation") {
      res.end(
        wrap(
          "Paths · navigation fixture",
          `<h1>Every path stays yours.</h1><nav><a href="/article">Same window</a><a target="_blank" href="/article">New window</a><button onclick="history.pushState({},'', '/navigation#chapter');document.querySelector('h1').textContent='A new chapter'">Next chapter</button><button onclick="window.open('/article')">Open article</button></nav>`,
        ),
      );
      return;
    }
    res.end(
      wrap(
        "Ambient interfaces · local article",
        '<h1>The next interface is ambient.</h1><p>Designing digital spaces that recede so people can come forward.</p><img src="/image.png" alt="Locally authored gradient landscape">' +
          Array.from(
            { length: 20 },
            (_, i) =>
              `<h2>Chapter ${i + 1}</h2><p>A useful interface makes its context visible. Work keeps its place, even when attention moves elsewhere. This is locally authored test content, not a live research result.</p>`,
          ).join(""),
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Fixture server unavailable");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => server.close(),
  };
}
