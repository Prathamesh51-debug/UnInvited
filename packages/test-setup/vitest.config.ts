import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./src/fast-check.ts'],
    passWithNoTests: true,
  },
});