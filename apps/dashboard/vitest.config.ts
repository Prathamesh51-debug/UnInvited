import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: {
    alias: {
      '@uninvited/gateway/console-types': fileURLToPath(new URL('../../packages/gateway/src/console/types.ts', import.meta.url)),
      '@uninvited/scenarios/trace': fileURLToPath(new URL('../../packages/scenarios/src/trace.ts', import.meta.url)),
      // For test/hosted-contract.test.ts, which runs the real dashboard-server from source.
      '@uninvited/authority': fileURLToPath(new URL('../../packages/authority/src/index.ts', import.meta.url)),
      '@uninvited/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
      '@uninvited/demo-servers': fileURLToPath(new URL('../../packages/demo-servers/src/index.ts', import.meta.url)),
      '@uninvited/gateway/hosted': fileURLToPath(new URL('../../packages/gateway/src/hosted/index.ts', import.meta.url)),
      '@uninvited/gateway': fileURLToPath(new URL('../../packages/gateway/src/index.ts', import.meta.url)),
      '@uninvited/scenarios': fileURLToPath(new URL('../../packages/scenarios/src/index.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['test/**/*.test.{ts,tsx}'],
    passWithNoTests: true,
    setupFiles: ['../../packages/test-setup/src/fast-check.ts'],
  },
});