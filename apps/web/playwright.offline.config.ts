import { defineConfig, devices } from '@playwright/test';

/**
 * Offline selling end to end (2026-12-09) on the LOCAL backend only (localhost:3000, local seed
 * tenant). Runs against a production build served by `vite preview`, so the service worker and a
 * cold open without a connection are real. Build first:
 *   VITE_API_MODE=real VITE_ENABLE_DEVTOOLS=false pnpm exec vite build --outDir ../../qa/offline-2026-12-09/dist
 * Run: RELEASE_DIR=offline-2026-12-09 pnpm exec playwright test -c playwright.offline.config.ts
 */
process.env.RELEASE_DIR ??= 'offline-2026-12-09';
const DIR = process.env.RELEASE_DIR;
const PORT = 5176;

export default defineConfig({
  testDir: './e2e/offline',
  testMatch: /.*\.offline\.ts$/,
  outputDir: `../../qa/${DIR}/results`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: `../../qa/${DIR}/playwright-report`, open: 'never' }],
    ['json', { outputFile: `../../qa/${DIR}/results.json` }],
  ],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'on',
    video: 'retain-on-failure',
    locale: 'en-LK',
    timezoneId: 'Asia/Colombo',
    ...devices['Desktop Chrome'],
    viewport: { width: 1366, height: 768 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    serviceWorkers: 'allow',
  },
  webServer: {
    command: `pnpm exec vite preview --outDir ../../qa/${DIR}/dist --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
