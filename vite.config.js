import { resolve } from 'path';
import { defineConfig } from 'vite';

// Multi-page build: the marble-run studio (index.html) + the marketing
// landing page (landing.html, served at /landing on Vercel clean URLs).
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        landing: resolve(__dirname, 'landing.html'),
      },
    },
  },
});
