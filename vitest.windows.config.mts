import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// The checks that run against the real Windows adapters (`npm run verify:windows`). Every one of them is skipped unless it is
// run on Windows with BEEKEEPER_WINDOWS_VERIFY=1. They share the desktop of the person who runs them, so one file runs at a time.
export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@main': resolve('src/main'),
      '@renderer': resolve('src/renderer'),
    },
  },
  test: {
    name: 'windows',
    environment: 'node',
    include: ['tests/windows/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
