import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: at('./client'),
  // Relative, so the page also works in a subfolder, as on GitHub Pages.
  base: './',
  resolve: { alias: { '@shared': at('./shared') } },
  build: {
    outDir: at('./dist'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    // The licences of three.js and the fonts ask for their text in every copy. Settings links to this file.
    license: { fileName: 'licenses.txt' },
  },
  server: {
    port: 5173,
    fs: { allow: [at('.')] },
    proxy: { '/ws': { target: 'ws://localhost:8787', ws: true }, '/lan.json': 'http://localhost:8787' },
  },
});
