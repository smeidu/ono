# ONO macOS app icon

The approved Shared Frame ONO mark in lime (`#D7EE85`) sits on a padded charcoal tile. At 64 px and below the same master geometry fills slightly more of the tile for optical clarity. The icon remains lime; only the in-app global menu uses neutral gray.

- `ONO.icns` is the macOS application icon used by Electron Builder.
- `ONO.png` is the 1024 × 1024 transparent PNG export.
- `ONO.svg` is the generated vector artwork.
- `preview.png` shows light and dark backgrounds, plus actual-size samples.

The ICNS contains all ten standard 1× and 2× representations for 16, 32, 128, 256 and 512 points, through 1024 pixels. It uses the existing ICNS packaging pipeline.

## Regenerate

On macOS, run `npm run icon:build`, then `npm run pack` to include the icon in the `ONO.app` inside `release/macos-VERSION/ONO-VERSION-mac-ARCH.zip`. The generator requires the project's installed dependencies and Apple's `iconutil` command. The committed ICNS lets normal packaging run without regenerating artwork.

The generator is [scripts/build-app-icon.mjs](../../scripts/build-app-icon.mjs). It reads the approved [Shared Frame master](../brand/logo-mark.svg), retaining its geometry and color. Run `npm run brand:build` to regenerate both app icons and the website/menu derivatives.
