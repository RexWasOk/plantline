// End-to-end tests drive the production build against a freshly seeded database.
// Run `npm run build` first.
import { defineConfig, devices } from '@playwright/test';

const database =
  process.env.TEST_DATABASE_URL ?? 'postgres://plantline:plantline@localhost:5432/plantline_test';
const env = {
  DATABASE_URL: database,
  PORT: '3100',
  ERP_MOCK_PORT: '4100',
  ERP_BASE_URL: 'http://localhost:4100',
  ERP_API_KEY: 'e2e-key',
  DEMO_MODE: 'true',
  DEMO_PASSWORD: 'Plantline-Demo-1',
  JOBS_MODE: 'inprocess',
  LOG_LEVEL: 'error',
};

export default defineConfig({
  testDir: 'e2e',
  // Specs share one database and tell one story, so they run in order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:3100',
    trace: 'retain-on-failure',
    // The browser must agree with the server on today's date. CI machines run in UTC,
    // which is a day behind the plant for part of every day.
    timezoneId: 'Asia/Kolkata',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node dist/erp-mock/server.js',
      url: 'http://localhost:4100/health',
      env,
      reuseExistingServer: false,
    },
    {
      command: 'npx tsx packages/core/src/db/reset.cli.ts && node dist/api/server.js',
      url: 'http://localhost:3100/ready',
      env,
      reuseExistingServer: false,
    },
  ],
});
