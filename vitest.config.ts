import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html', 'lcov'],
      include: ['packages/*/src/**', 'apps/api/src/**', 'apps/functions/src/**'],
      exclude: ['**/*.cli.ts', '**/seed.ts'],
    },
    projects: [
      {
        test: {
          name: 'unit',
          include: ['packages/shared/test/**/*.test.ts', 'apps/functions/test/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          include: ['packages/core/test/**/*.test.ts', 'apps/api/test/**/*.test.ts'],
          globalSetup: ['packages/core/test/global-setup.ts'],
          // Every integration file shares one database, so files must not run in parallel.
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
      {
        plugins: [react()],
        test: { name: 'web', include: ['apps/web/test/**/*.test.tsx'], environment: 'jsdom' },
      },
    ],
  },
});
