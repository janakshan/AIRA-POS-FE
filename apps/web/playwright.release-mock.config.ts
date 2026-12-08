import base from './playwright.config';
import { defineConfig } from '@playwright/test';

/**
 * Release test 2026-12-06: the mock e2e suite exactly as playwright.config.ts, but on its own
 * port (5178) with its own mock-mode server, so it never reuses the dev server on 5174 / 5173.
 */
const DIR = process.env.RELEASE_DIR ?? 'release-2026-12-07';
const PORT = 5178;
export default defineConfig({
  ...base,
  outputDir: `../../qa/${DIR}/mock-e2e/results`,
  reporter: [
    ['list'],
    ['json', { outputFile: `../../qa/${DIR}/mock-e2e/results.json` }],
    ['html', { outputFolder: `../../qa/${DIR}/mock-e2e/report`, open: 'never' }],
  ],
  use: { ...base.use, baseURL: `http://localhost:${PORT}` },
  testIgnore: ['**/live/**', '**/release/**'],
  webServer: {
    command: `pnpm exec vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 90_000,
    env: { VITE_API_MODE: 'mock' },
  },
});
