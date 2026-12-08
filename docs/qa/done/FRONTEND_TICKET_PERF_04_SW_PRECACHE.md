# Frontend ticket PERF-04: after every deploy each till downloads 4.3 MB in the background, 1.3 MB of it never used

> **Status:** fixed (2026-12-07, A-414; merged into `feat/api-integration` 2026-12-08). Re-test: Precache 231 files / 4.26 MB → 224 files / 2.95 MB. See §11 of PERF_REPORT_2026-12-06.md.

> **Status 2026-12-07 (final, with backend 2c0b5e5):** re-tested on localhost: still holds — Pay 3 calls in all 26 scenarios, 0 failed sales, memory flat over 60 sales (see PERF_REPORT_2026-12-07.md). Final build 224 files / 3.03 MB. Stays here until `perf/frontend-fixes` is committed and merged.

|          |                                                                                   |
| -------- | --------------------------------------------------------------------------------- |
| Side     | **Frontend** (build config). No backend change.                                   |
| Priority | **P3**: only right after a deploy / first visit, but then on every till at once   |
| Raised   | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F8) |
| Code     | `apps/web/vite.config.ts:52-60` (`VitePWA` `workbox.globPatterns`)                |

## What the customer sees

The first sales after an update are slower on a weak connection. The service worker downloads the whole
precache list (231 files, **4.26 MB**) in the background while the cashier is already selling, and those
downloads share the connection with the sale's API calls.

## Measured (build of `fdc6025`, `vite build` in real mode)

| Precached file (real mode never loads it on the till) | Size         |
| ----------------------------------------------------- | ------------ |
| `browser-*.js`: MSW mock worker (mock mode only)      | 726 KB       |
| `guide-*.js` ×3 + guide page (public user guide)      | ~575 KB      |
| design system page, dev tools panel                   | ~40 KB       |
| **Total not needed for selling**                      | **~1.34 MB** |
| `i18n-ta`, `i18n-si` (needed only for that language)  | 588 KB       |

On Slow 4G (1.6 Mbit/s), 4.26 MB takes **~21 s of the full line**. On 3G (750 kbit/s), ~45 s.
Cold till open measured 3.5 s (Slow 4G) and 7.7 s (3G), before the precache download competes (report §A).

## Fix

- `workbox.globIgnores`: add `**/browser-*.js` (MSW). Better, keep MSW out of the real-mode build entirely:
  `import.meta.env.VITE_API_MODE === 'mock'` guard so the chunk isn't emitted.
- Leave the guide, design system and dev tools chunks out of the precache (`globIgnores`), and let them load
  on demand (runtime `CacheFirst` route if offline guide is wanted).
- Optional: precache only the active language's i18n chunk (runtime-cache the others).

## Expected gain

Precache 4.26 MB → ~2.9 MB (−32%). With i18n handled too, ~2.3 MB (−45%). About 7–20 s less background
download per till after a deploy on a mobile connection.

## How to verify

`pnpm --filter @rbp/web build` prints `precache N entries (X KiB)`. Then `node qa/perf/sale-perf.mjs --name verify
--net slow4g --cold 3 --sales 3`: cold open total KB and charge → receipt during the first minute.

## Risk

Low. The guide would need the network the first time it's opened offline. Mock mode is unaffected.
