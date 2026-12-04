import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
// Two entries share one build into dist/, which the dashboard server serves: the scenario
// dashboard (index.html, served at /watch when hosted) and the hosted app (app.html).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/api': 'http://127.0.0.1:8080' },
  },
  build: {
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('index.html', import.meta.url)),
        app: fileURLToPath(new URL('app.html', import.meta.url)),
        setupGuide: fileURLToPath(new URL('setup-guide.html', import.meta.url)),
      },
    },
  },
});