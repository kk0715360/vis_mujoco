import { defineConfig } from 'vite';

// Relative base so dist/ can be served from a domain root or any sub-path.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    // three.js alone is ~600 kB minified; one bundle keeps local preview loading simple.
    chunkSizeWarningLimit: 900,
  },
});
