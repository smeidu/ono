# Electron extension bridge

ONO uses the GPL-3.0 licensing option for `electron-chrome-extensions`, originally authored by Samuel Maddock and contributors. The full GPL text is supplied as `LICENSE-GPL`. Upstream: <https://github.com/samuelmaddock/electron-browser-shell>.

The research probe initially used `@iamevan/electron-chrome-extensions@4.9.5`. Its npm archive contains generated JavaScript and declarations but no TypeScript source or source revision. The npm repository field points to upstream; this is not evidence that the fork has identical corresponding source. That research package must not be described as having verified preferred source merely because its bundled JavaScript is readable.

The shipped bridge is **`@ono/electron-chrome-extensions@4.9.0-ono.1`**, a local source-backed fork. Its upstream TypeScript source is from commit `927ac340c3c6cc462f636a50ccd9991df0cd2e12`. Unmodified upstream 4.9.0 does not start the current 1Password extension in Electron 44, so ONO adds explicit API-object/alias compatibility, real memory-only session storage and change events, listener cleanup and active-window tab filtering. The complete preferred source, exact provenance, original notices, ONO changes and reproducible build script are included at `vendor/electron-chrome-extensions/` in the ONO source archive. Generated distribution files are checked against that source during packaging.

The research fork is not a production dependency. The official 1Password extension itself is not part of this bridge or source notice.
