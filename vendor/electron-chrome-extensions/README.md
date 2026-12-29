# ONO extension bridge

This is ONO's GPL-3.0-only fork of `electron-chrome-extensions@4.9.0`, by Samuel Maddock and contributors. The preferred TypeScript source was copied from upstream commit `927ac340c3c6cc462f636a50ccd9991df0cd2e12`, directory `packages/electron-chrome-extensions/src`. Original notices remain in `UPSTREAM-README.md`, `UPSTREAM-LICENSE.md` and the license texts. ONO uses the GPL option; it does not claim a Patron License.

ONO changes dated 4 October 2026 retain native Chrome runtime object identity and expose the same patched API object through Electron's `browser` alias, add actual isolated in-memory `storage.session` with quota/access checks and change events, correct extension-listener removal, filter active-window tab queries, implement context-menu updates against real menu state, remove bridge API payload logging, explicitly reject unsupported operations instead of silently succeeding, and build the source reproducibly with esbuild. No official 1Password source is included or modified. Native host trust/allowlisting belongs to ONO's adapter; the generic upstream host implementation must not be used directly for ONO's 1Password integration.

The initial compatibility research used the separately published `@iamevan` fork. Its compiled API behavior helped identify gaps, but the original preferred source could not be traced. This source-backed fork supplies the exact TypeScript ONO edits and builds; it is not presented as that publisher's original source.

On 23 October 2026, the worker IPC router also began handling the running event when Electron has not yet exposed the worker during starting. Worker wrappers are retained through running and released on stopping/stopped; popups retain their worker wrapper without overriding its runtime lifetime. Worker event IPC is deferred to the next event-loop turn after native startup callbacks. The three built-in autofill privacy settings gained read-only reads and event registration. They truthfully report `value: false` and `levelOfControl: not_controllable`, because ONO has no built-in address/card/password autofill store. Unsupported writes still throw. This allows the official iCloud Passwords worker to reach its native-helper request in the isolated compatibility probe; it does not implement Apple helper trust, pairing or autofill.

A subsequent 23 October retest found that the runtime patch replaced Electron's native `runtime.onInstalled` event with a bridge event that was never emitted. The bridge now preserves the native event and its install/update details so an extension can run its own migrations. This fixes an API compatibility defect; account-level 1Password popup readiness still requires acceptance on the affected profile.

On 28 October, the same unused override was removed for native `webRequest.onHeadersReceived`. Delivery now works, but Electron 44.2.0 reports `tabId: -1`; tab-filtered request handling is still incomplete. A separate account-dependent startup blocker was reproduced with the official 1Password functions: its saved-account initialization calls `privacy.services.passwordSavingEnabled.set({value: false})` or `.clear({})` before resolving the gate for popup and inline messages. ONO's synchronous errors aborted startup. All three absent autofill settings now complete idempotent disable/clear operations with callbacks or Promises, retaining `false / not_controllable` and emitting no fabricated change events. Unsupported enable requests remain rejected. Account-free native checks and the isolated official-function reproduction cover this fix; real signed-in autofill and Mac-app trust remain separate, unverified acceptance items.

From the ONO source root after `npm ci`:

```sh
node vendor/electron-chrome-extensions/build.mjs
node vendor/electron-chrome-extensions/build.mjs --check
```

The generated `dist/` is checked in so a locked local-file production dependency can be installed without development tools or network build scripts. `--check` rebuilds in memory and rejects drift. The existing upstream public declarations are in `types/`; new session-storage internals do not add public methods. The app's source archive includes this entire directory, its source, build script, licenses, and provenance.
