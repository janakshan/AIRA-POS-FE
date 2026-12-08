import { defineConfig, devices } from '@playwright/test';

const DIR = process.env.RELEASE_DIR ?? 'release-2026-12-07';
const PORT = 5175;

/**
 * Release test 2026-12-06: a restaurant day on the LOCAL backend only (VITE_API_PROXY_TARGET must be
 * http://localhost:3000). Serial, one worker, own port, everything recorded.
 * Run: pnpm --filter @rbp/web exec playwright test -c playwright.release.config.ts
 * Output: ../../qa/<RELEASE_DIR>/ (default release-2026-12-07).
 */
export default defineConfig({
  testDir: './e2e/release',
  testMatch: /.*\.release\.ts$/,
  outputDir: `../../qa/${DIR}/results`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: `../../qa/${DIR}/playwright-report`, open: 'never' }],
    ['json', { outputFile: `../../qa/${DIR}/results.json` }],
  ],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'on',
    screenshot: 'on',
    video: 'on',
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
    env: { VITE_API_MODE: 'real', VITE_ENABLE_DEVTOOLS: 'false' },
  },
});
