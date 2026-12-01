import { readFileSync } from 'fs';
import { resolve } from 'path';
import { defineConfig } from 'vite';

// Multi-page build: the marble-run studio (index.html) + the marketing
// landing page (landing.html, served at /landing on Vercel clean URLs).
//
// `base: './'` keeps every asset path relative. MakerLab serves each release
// from a versioned sub-path of https://<appId>.mwapps.com, so absolute
// "/assets/…" URLs would 404 there (see MAKERLAB.md).
//
// `npm run dev:makerlab` (vite --mode makerlab) serves on :5174 — the
// entryUrl in makerlab/config.json — with the same CSP the MakerLab host
// applies, so CSP problems show up locally.

function makerlabCsp() {
  const { csp = {} } = JSON.parse(readFileSync(resolve(__dirname, 'makerlab/config.json'), 'utf-8'));
  const merged = { 'script-src': "'self'", 'style-src': "'self'", 'img-src': "'self'", ...csp };
  return ["default-src 'none'", ...Object.entries(merged).map(([k, v]) => `${k} ${v}`)].join('; ');
}

export default defineConfig(({ mode }) => ({
  base: './',
  server: mode === 'makerlab'
    ? { port: 5174, strictPort: true, headers: { 'Content-Security-Policy': makerlabCsp() } }
    : {},
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        landing: resolve(__dirname, 'landing.html'),
      },
    },
  },
}));
