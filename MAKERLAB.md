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

## Paid plan (one plan: Pro = commercial license)

Generator type: **partial buyout**, with a single function point. Register it in the MakerLab console with exactly this key (prices in the config are ×1000):

| functionKey | Name | Price | What it gives |
| --- | --- | --- | --- |
| `commercial_eeee` | Maze Foundry Pro | $14.99 (`14990`) | Tile builder, custom board shapes (heart / hexagon / star / shield / uploaded SVG), text engraving on a side wall, **and** the commercial-use license (text = `permissionScope` in `makerlab/config.json`) |

`commercial_eeee` is MakerLab's reserved commercial-license key, so the host shows the purchase as "Commercial Use" and enforces the license itself. There is no separate `pro` key any more.

How the app uses it:

- The Labyrinth (square / circle) and the optional printed ball stay free. Designing and previewing Pro features is free too.
- `ensureAccess()` (`src/makerlab.js` → `sdk.requestAccess('commercial_eeee')`) runs before every **Generate** of a Pro design and again before **Export** of a Pro mesh. A cancelled payment is silent; nothing is ever unlocked in a `catch`.
- PRO badges and the "Get Pro" button are display only: they read `sdk.isUnlocked('commercial_eeee')` after `init()` and on `onPaymentChange`. The app keeps no paid flag of its own.
- The standalone site (outside MakerLab) has no paid tier; badges are hidden there.
- Ball: MakerLab 3MF exports send it as a second OBJ plate (`buffer: [board, ball]`, supports on for that plate); STL exports send it as a second artifact. The standalone site puts it in the same file, beside the board.
- `discountConfig` in `makerlab/config.json` is an expired, same-price placeholder: the local host simulator crashes without one. Leave discounts out in the real console unless you want one.
- The local simulator grants `requestAccess` straight away (no real payment); reload the host page to get back to the unpaid state.
