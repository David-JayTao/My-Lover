import { defineConfig } from 'vite';

export default defineConfig({
  // Served from a folder / local server — absolute asset paths are correct.
  server: {
    host: '127.0.0.1',
    port: 5175,
    strictPort: true,
    watch: {
      // Windows + atomic-write editors: native fs.watch throws EBUSY when a
      // temp file disappears mid-registration and kills the whole server.
      // Stat polling is boring, cheap for a project this size, and never does.
      usePolling: true,
      interval: 380,
      ignored: ['**/qa/**', '**/scripts/**', '**/dist/**', '**/node_modules/**'],
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4175,
    strictPort: true,
  },
  build: {
    target: 'es2020',
    assetsInlineLimit: 0,
    cssCodeSplit: false,
  },
});
