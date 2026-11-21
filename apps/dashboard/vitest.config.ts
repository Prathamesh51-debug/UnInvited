import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: {
    alias: {
      '@uninvited/scenarios/trace': fileURLToPath(new URL('../../packages/scenarios/src/trace.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['test/**/*.test.{ts,tsx}'],
    passWithNoTests: true,
    setupFiles: ['../../packages/test-setup/src/fast-check.ts'],
  },
});