// The pages of the Electron app, built for the Rust app: node_modules/.bin/vite build -c native/ui/vite.config.mjs
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '..', '..', 'src');
const root = resolve(src, 'renderer');

export default defineConfig({
  root,
  base: './',
  resolve: {
    alias: {
      '@shared': resolve(src, 'shared'),
      '@renderer': root,
      '@main': resolve(src, 'main'),
    },
  },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: resolve(here, 'dist'),
    emptyOutDir: true,
    // AudioWorklet modules stay files: the CSP blocks data: URLs.
    assetsInlineLimit: (file) => (file.endsWith('.worklet.js') ? false : undefined),
    // The windows that the Rust app has, so far.
    rolldownOptions: {
      input: {
        assistant: resolve(root, 'assistant', 'index.html'),
        edgeGlow: resolve(root, 'edge-glow', 'index.html'),
        studio: resolve(root, 'studio', 'index.html'),
        dictation: resolve(root, 'dictation', 'index.html'),
      },
    },
  },
});
