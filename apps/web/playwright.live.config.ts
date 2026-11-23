import { defineConfig, devices } from '@playwright/test';

const PORT = 5175;

/**
 * Real-mode E2E against the live backend (VITE_API_PROXY_TARGET in .env, or the shell).
 * Run: pnpm --filter @rbp/web e2e:live — writes ../../qa/e2e/.
 */
export default defineConfig({
  testDir: './e2e/live',
  testMatch: /.*\.live\.ts$/,
  outputDir: '../../qa/e2e/results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: '../../qa/e2e/report', open: 'never' }],
    ['json', { outputFile: '../../qa/e2e/results.json' }],
  ],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-LK',
    timezoneId: 'Asia/Colombo',
    ...devices['Desktop Chrome'],
    viewport: { width: 1366, height: 768 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  webServer: {
    command: `pnpm exec vite --port ${PORT} --strictPort --mode development`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 90_000,
    env: { VITE_API_MODE: 'real' },
  },
});
