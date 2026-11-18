import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['biscuit/**/*.test.ts', 'mcp/**/*.test.ts'],
    setupFiles: ['../packages/test-setup/src/fast-check.ts'],
    // Only if the Vitest ladder needs it (option name per the installed Vitest major):
    // execArgv: ['--experimental-wasm-modules'],
  },
});
