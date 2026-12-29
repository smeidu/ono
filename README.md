# ONO

<img src="assets/app-icon/ONO.png" width="80" alt="ONO app icon" />

ONO is an experimental desktop for macOS. A project keeps your browser tabs, documents, files and Pi agent conversations together. Open them side by side or arrange them on a canvas. Choose a [local model](docs/local-models.md) or connect a cloud provider in **Settings → Intelligence**.

[Website](https://ono.smeidu.com/) · [Mac alpha downloads](https://ono.smeidu.com/downloads/) · [License](LICENSE) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Build from source

Use an Apple Silicon Mac with macOS 26 or newer, Xcode Command Line Tools, Node.js 22.22 and npm. From the repository root:

```sh
npm ci
npm test
npm run typecheck
npm run build
```

The install fetches pinned dependencies and Electron. Building and running the tests requires no provider account, signing certificate or private repository. The `private` flag in `package.json` prevents accidental npm publication.

Quit any other ONO instance first. To try the app without opening your normal ONO profile, use a temporary data directory:

```sh
demo=$(mktemp -d)
ONO_RUNTIME_DIR="$demo/profile" ONO_CONTENT_DIR="$demo/content" npm run dev
```

Use a disposable project folder. Files you explicitly open or grant access to can be outside the temporary directory. **Plan** blocks agent writes. **Execute** permits changes subject to your permissions. Cloud providers receive the conversation and permitted context and may charge for use. Local inference does not make web browsing or cloud tools offline.

## Package a development copy

From a clean Git checkout, `ONO_ALLOW_ADHOC_SIGNING=1 npm run pack:mac` makes a local development ZIP under `release/macos-<version>/`. It has no hardened runtime or notarization. Use it only with disposable data, never for distribution or as a replacement for an official install. See [building and redistributing ONO](docs/licensing.md) for signing options and source archive details.

## Explore the code

- `src/main/` — Electron lifecycle, project storage, browser sessions, agent tools and provider connections.
- `src/preload/` and `src/shared/` — the renderer bridge and shared contracts.
- `src/renderer/` — React desktop, editor and browser interface.
- `tests/` and `scripts/` — tests, native checks and packaging.
- `vendor/electron-chrome-extensions/` — the [source-backed extension bridge](assets/third-party/extension-bridge/README.md). The optional 1Password extension is a separate product.

ONO's desktop application is licensed under **GPL-3.0-only**, without warranty. Third-party components retain their own licenses. The license does not grant trademark rights or imply endorsement. See [license scope and notices](docs/licensing.md) and the [roadmap](ROADMAP.md).
