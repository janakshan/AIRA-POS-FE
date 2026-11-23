import { defineConfig } from 'vitest/config';

/** Live API smoke (LIVE_API_URL=…); never part of `pnpm test`. */
export default defineConfig({
  test: {
    include: ['live/**/*.live.ts'],
    testTimeout: 15 * 60_000,
    fileParallelism: false,
  },
});
