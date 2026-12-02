import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: {
    alias: {
      '@uninvited/authority': fileURLToPath(new URL('../authority/src/index.ts', import.meta.url)),
      '@uninvited/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
      '@uninvited/demo-servers': fileURLToPath(new URL('../demo-servers/src/index.ts', import.meta.url)),
      '@uninvited/gateway/attack-support': fileURLToPath(new URL('../gateway/src/attack-support.ts', import.meta.url)),
      '@uninvited/gateway': fileURLToPath(new URL('../gateway/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['../test-setup/src/fast-check.ts'],
    testTimeout: 30000,
    passWithNoTests: true,
  },
});