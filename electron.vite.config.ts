import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";
export default defineConfig({
  main: {
    build: {
      externalizeDeps: {
        exclude: [
          "@earendil-works/pi-agent-core",
          "@earendil-works/pi-ai",
          "@earendil-works/pi-schema",
        ],
      },
      rollupOptions: {
        input: {
          index: resolve("src/main/index.ts"),
          "banner-worker": resolve("src/main/banner-worker.ts"),
          "pi-worker": resolve("src/main/pi-worker.ts"),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].js",
          // ws exposes WebSocket directly. A generated namespace wrapper
          // can throw while enumerating inherited EventEmitter properties.
          interop: (id) => (id === "ws" ? "esModule" : "default"),
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          guest: resolve("src/preload/guest.ts"),
        },
        output: { format: "cjs", entryFileNames: "[name].js" },
      },
    },
  },
  renderer: {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "ono-dev-reload",
        apply: "serve",
        transformIndexHtml(html) {
          return html.replace(
            "connect-src 'self';",
            "connect-src 'self' ws://localhost:*;",
          );
        },
      },
    ],
  },
});
