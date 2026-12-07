import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The viewer is built as one JS file and one CSS file so `crh export` can
// inline both into a single self-contained HTML page.
export default defineConfig({
  root: 'src/web',
  base: './',
  plugins: [react()],
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    modulePreload: { polyfill: false },
  },
});
