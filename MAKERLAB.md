# Maze Foundry on MakerLab

The same codebase runs as the standalone website and as a MakerLab App.
`src/env.js` decides at runtime: when the page is inside an iframe **and** has
an `?appId=` parameter (MakerLab adds `?appId=…&lang=…`), MakerLab mode is on.

| | Standalone site | MakerLab |
| --- | --- | --- |
| Export 3MF | Local 3MF download (gated by access code) | `sdk.export()` with `format: "obj"` + MTL. The host builds the 3MF |
| Export STL | Local STL download (gated) | `sdk.export()` with `format: "stl"` |
| Export quota / commercial license | n/a | Handled by the host. The app never blocks exports itself |
| Google sign-in, Save, Community, My mazes | On (if Supabase is configured) | Hidden. OAuth redirects are blocked by the iframe sandbox |
| Confirm dialogs | `window.confirm` | `sdk.dialog()` (native modals are blocked in the sandbox) |

SDK: `src/lib/index.js` + `index.d.ts` = MakerLab SDK **v1.1.0** (from
`Sample_Project-V1.1.0/lib`). Replace both files when MakerLab ships a newer SDK.

## Local testing

`makerlab/server.cjs` is the local host simulator from the MakerLab developer
kit. It's git-ignored, so copy it from `Sample_Project-*/server/server.cjs` on a
fresh clone.

```powershell
npm run dev:makerlab
```

```powershell
npm run makerlab:host
```

Then open http://localhost:8001. `dev:makerlab` serves on :5174 with the CSP
from `makerlab/config.json`, so CSP mistakes show up locally.

## Production config (Generator Management Platform)

- `appId`: `maze-foundry`
- `capabilities`: `["export", "dialog", "toast"]`. Add `requestAccess` only if you add paid features.
- `csp` (no `'unsafe-inline'`: the build has no inline scripts or style attributes):

```json
{
  "script-src": "'self'",
  "style-src": "'self' https://fonts.googleapis.com",
  "img-src": "'self' data: blob:",
  "font-src": "'self' https://fonts.gstatic.com",
  "connect-src": "'self'"
}
```

- `sandboxOverrides`: `allowScripts: true`, `allowSameOrigin: true`, everything else `false`.

## Release checklist

- [x] `base: "./"` in `vite.config.js`. `dist/index.html` uses `./assets/…` only
- [x] No `'unsafe-inline'` / `'unsafe-eval'` needed in production `script-src`
- [x] Exports go through `sdk.export()`. `EXPORT_USER_CANCELLED` is silent
- [x] OBJ is Z-up, in mm, one watertight object with per-face `usemtl` (2 materials max)
- [x] Build ≈ 1 MB JS (well under the 10 MB guideline)
- [ ] `npm run build`, then upload `dist/` on the Generator Management Platform
- [ ] Try export (3MF + STL) in MakerLab's online preview environment

## Paid features (Pro + commercial license)

Generator type: **partial buyout**. Two separate paid items (prices in the config are ×1000):

| functionKey | Name | Price | What it gives |
| --- | --- | --- | --- |
| `pro` (platform id `<appId>:pro`) | Maze Foundry Pro | $6.99 (`6990`) | Tile builder, custom board shapes (heart / hexagon / star / shield / uploaded SVG), text engraving on a side wall |
| `commercial_eeee` | Commercial License | $19.99 (`19990`) | Reserved MakerLab key — the right to sell prints. Sold and enforced by the host; licence text is the `permissionScope` HTML in `makerlab/config.json` |

MakerLab review rule (v1.1.0 was rejected for breaking it): the Pro gate must call `requestAccess('pro')` / `isUnlocked('pro')`. `commercial_eeee` is for the commercial license only and "does not grant … any other feature", so the app never reads it and owning it does **not** unlock Pro.

How the app uses it:

- The Labyrinth (square / circle) and the optional printed ball stay free. Designing and previewing Pro features is free too.
- `ensureAccess()` (`src/makerlab.js` → `sdk.requestAccess('pro')`) runs before every **Generate** of a Pro design and again before **Export** of a Pro mesh. A cancelled payment is silent; nothing is ever unlocked in a `catch`.
- PRO badges and the "Get Pro" button are display only: they read `sdk.isUnlocked('pro')` after `init()` and on `onPaymentChange`. The app keeps no paid flag of its own.
- The standalone site (outside MakerLab) has no paid tier; badges are hidden there.
- Ball: MakerLab 3MF exports send it as a second OBJ plate (`buffer: [board, ball]`, supports on for that plate); STL exports send it as a second artifact. The standalone site puts it in the same file, beside the board.
- `discountConfig` in `makerlab/config.json` is an expired, same-price placeholder: the local host simulator crashes without one. Leave discounts out in the real console unless you want one.
- The local simulator grants `requestAccess` straight away (no real payment); reload the host page to get back to the unpaid state.

## Export limits and the commercial license (what the app does *not* do)

Read from the MakerLab docs ("Commercial License and Export Quota", "Paid Features"):

- **Export quota is not app code.** The free-export limit is set on the MakerLab
  platform and enforced by the host on every `sdk.export()`. The app must not
  count or block exports itself; when the quota is used up the host shows its
  own dialog and the export ends with `EXPORT_USER_CANCELLED`, which the app
  treats as a silent stop (`exportArtifacts` in `src/makerlab.js`).
- **Only the commercial license lifts the quota.** Host rule: "User owns the
  commercial license → allowed; quota does not apply". Buying `pro` does not
  change the quota, and the app has no API to change that.
- **The commercial license also unlocks Pro here — owner's decision, against
  the docs.** The docs say "owning `commercial_eeee` does not grant any other
  feature", and V1.1.0 was rejected for commercial unlocking Pro. The app now
  checks `pro` first; if the user owns `commercial_eeee` instead, it shows Pro
  as unlocked and calls `requestAccess("commercial_eeee")` (host-verified, no
  payment window) before running a Pro feature. Users who own neither are
  offered Pro ($6.99). Expect review to question this; to turn it off set
  `COMMERCIAL_INCLUDES_PRO = false` in `src/makerlab.js`.

## Engraving placement

`engraveOpts.side` is `front | right | back | left | bottom`; `engraveOpts.pos`
is `{x, y}` in −1…1 (0,0 = the side's middle).

- **Sides work on every outline** (circle, heart, star…): `engraveWall` in
  `src/engrave.js` unrolls the outer wall into a strip (distance along the
  outline × height), cuts the letters there and folds the result back, one
  facet per outline edge, so the name follows the curve. `pos.x` is a fraction
  of half the perimeter from the side's anchor point; `pos.y` of half the height.
- **Underside**: `pos` is a fraction of the board's half width / depth.
- Letters are kept off very sharp points (star tips, the bottom of a heart) —
  the board is thinner than two cuts there.
- **Placing it**: in the 3D view, grab the name and drag it over the outer wall
  or the underside, or click any spot there (`Viewer.initNameDrag`, with
  `engravePick` / `engraveSpot` turning a point on the model into `side` + `pos`).
  The side buttons jump to that side and swing the camera round to it.
