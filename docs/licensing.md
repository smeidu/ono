# ONO application license and source

Copyright © 2026 smeidu and ONO contributors.

The ONO desktop application source is licensed under the **GNU General Public License, version 3 only (GPL-3.0-only)**. You may use, study, modify and redistribute the covered application under that license. It is provided without warranty, including any implied warranty of merchantability or fitness for a particular purpose. Read the complete license in [LICENSE](../LICENSE).

## Scope

The grant covers ONO-owned application code in `src/`, application tests in `tests/`, build/check scripts in `scripts/`, application package manifests and configuration, these source-build instructions, the ONO-owned assets selected by `scripts/app-source-bundle.mjs`, and ONO's changes to the GPL extension bridge in `vendor/electron-chrome-extensions/`. Existing third-party notices and licenses continue to apply to their respective components.

This grant does not license the separate `website/`, internal planning/research/experiments/evidence, private operational files, signing material, credentials, user workspaces, or user data. ONO and smeidu names and logos remain project marks; copyright permission to use the supplied app assets does not grant trademark rights or imply endorsement. The GPL grant does not change GitHub repository visibility or publish the internal repository/history.

The official 1Password extension is a separate third-party product. It is obtained from the official distribution endpoint when the user chooses installation; its binary, account data and vaults are not included in ONO's source archive or relicensed by ONO. A 1Password account and its terms apply independently.

## Source supplied with a local build

Each locally packaged app contains `Contents/Resources/source/ONO-<version>-source.tar.gz`. In Finder, choose **Show Package Contents** on ONO.app and open `Contents/Resources/source`. The adjacent `source-manifest.json` records the exact ONO Git revision, version, archive checksum and checksums of each app source file. The ZIP therefore includes app and source together; no second download or repository access is needed for ONO's own source.

The export uses an explicit allowlist and refuses uncommitted app-source changes for official packaging. It excludes repository history, installed dependencies, generated apps, website/internal documents, user profiles, signing identities and secrets. Required dependency versions and integrity values are in `package-lock.json`; their license notices remain in the installed distributions. The extension bridge has additional provenance and source notes under `assets/third-party/extension-bridge/`.

## Build or modify the application

On macOS 26 or newer with Node.js/npm and Apple's command-line build tools installed:

```sh
mkdir ono-source
tar -xzf ONO-<version>-source.tar.gz -C ono-source
cd ono-source
npm ci
npm test
npm run typecheck
npm run build
npm run dev
```

Network access is needed for the versions pinned by the lockfile and Electron download. The development app and tests do not require ONO's signing certificate or any service credentials merely to compile. Live integrations need accounts configured by the person using the app.

To use the official packaging helper after modifying an unpacked source archive, initialize your own Git repository and commit the source so the generated manifest identifies your revision. Provide your own `ONO_MAC_SIGN_IDENTITY` certificate. For a deliberate local developer-only ad-hoc package, the helper supports `ONO_ALLOW_ADHOC_SIGNING=1 npm run pack`; this mode has no hardened runtime or notarization. Use it only with disposable data. All certificate-signed builds retain hardened runtime, and ONO test deliveries require a stable signing identity. No private signing key is distributed. Rebuilt packages have their own signature and are not represented as official ONO releases.

Reference: [GNU GPLv3, source and object-code distribution](https://www.gnu.org/licenses/gpl-3.0.html).
