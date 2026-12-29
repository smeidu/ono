# Shared Frame — current ONO identity

The Orbitron revision keeps the connected silhouette of the September 2026 Shared Frame mark. Each O shares one vertical stroke with the N. The master is a single compound path with two open counters and 180-degree rotational symmetry.

## Construction

Start from the [Orbitron font](https://fonts.google.com/specimen/Orbitron) at weight 630, the weight of ONO in website headlines. Remove the side bearings. Each glyph fits a 720-unit square. Set the left edges of O, N and O at 0, 596 and 1192, overlapping each pair by one 124-unit stem. Merge the outlines, keeping Orbitron’s outer curves and diagonal. The shared stems and counters are optically equalized to eliminate font rounding differences. The resulting SVG needs no installed font. The [Orbitron license](Orbitron-OFL.txt) is included here.

## Exports

- `logo-mark.svg` is the editable lime master (`#D7EE85`) with a 1912 × 720 viewBox. Allow one stroke width (124 units) around it.
- `menu-mark.svg` uses identical geometry in neutral gray. The global menu and welcome tour use it as a mask. The 26 × 10 px menu mask fits inside the 32 × 32 px button.
- `wordmark.svg`: a light-colored export of the ONO symbol. Shared Frame already spells **ONO**; the retired compound-name wordmark is no longer part of the current identity. App typography remains unchanged.
- `lockup.svg`: a compatibility export of the standalone lime ONO symbol. The app is always **ONO**. The website adds **by smeidu** in live text.
- `favicon.svg` shows lime on charcoal. The website uses ink on paper for its scalable icon, PNGs up to 512 px and multi-size `favicon.ico`. The 180 px Apple touch icon has an opaque background and extra space for the system mask.
- `preview.svg` / `preview.png`: production artwork and actual-size favicon comparison.
- `syne-OFL.txt`: original font license, retained verbatim.

Run `npm run brand:build` on macOS to regenerate app icons, the menu mark, favicons, previews and, when the separate website is present, website copies. All exports use the same master through `scripts/brand-mark.mjs`. The standalone website consumes the committed assets.

The macOS icon uses the established padded charcoal tile with a lime mark. At 64 px and below the same geometry occupies slightly more of the tile for optical clarity. Never tint the marketing or Dock icon gray; neutral treatment is only for the in-app global menu.

Use the human-left / bot-right treatment only for large communication pieces; keep the small identity mark's O counters empty. Earlier S-mark explorations, screenshots and recordings are historical and are not overwritten during the rollout. This document records visual usage, not a new trademark or asset license grant.

## Public design reference

The [Design site](https://ono.smeidu.com/design/) documents the current UI and brand. Edition 01 retains lime on charcoal as the core signature and defines ink on paper and white reverse for editorial communication, matching the light website. Exact geometry is preserved in all exports. Clear-space/composition guidance and poster/merchandise studies extend the system; they do not replace this master. The small neutral menu mark remains a functional app treatment, not the marketing signature.
