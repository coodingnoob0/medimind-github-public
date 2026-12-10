import { defineConfig, devices } from '@playwright/test';

// Runs against the live docker-compose stack (console SMS/voice drivers,
// email to test addresses read from the dev outbox). See README "Tests".
export default defineConfig({
  testDir: './tests',
  timeout: 420_000,
  // Generous: the dev VM is small (2 CPUs) and runs the whole stack.
  expect: { timeout: 60_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:5173',
    trace: 'retain-on-failure',
    actionTimeout: 60_000,
    navigationTimeout: 90_000,
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 860 } } },
  ],
});
