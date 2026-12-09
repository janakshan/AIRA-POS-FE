# Frontend ticket OFFLINE-18: after an offline reload, uploads start only ~80 s after the connection returns

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Side     | **Frontend**                                                                                                                         |
| Priority | P3                                                                                                                                   |
| Raised   | 2026-12-09                                                                                                                           |
| Found by | F-15, `e2e/offline/50-perf.offline.ts` (40 sales: drain 82 s; the server saved all 40 in 0.7 s)                                      |
| Code     | `features/offline/runtime.ts` `start()` (`wasOffline` / monitor subscribe), `packages/api-client/src/offline/connection.ts` recovery |

## What happens

40 sales offline → reload with no network (opens in 138 ms, 40 waiting kept) → cable back. The single upload request
went out ~80 s later; Postgres `syncedAt` for the 40 orders spans 08:44:18.39–19.11 (0.7 s). Without the reload the
till uploads within seconds (`10-sell`, `40-two-tills`: 6 sales in 2.0 s). Looks like "back online → syncNow" doesn't
fire after a start in the offline state, and the 60 s timer does it.

## Acceptance

- [x] `50-perf.offline.ts`: drain after an offline reload < 15 s for 40 sales.

## Fixed 2026-12-09 (verified)

Cause: after an offline reload the browser still said "online", so failed start-up requests marked the line unreliable and it had to prove itself for 60 s. Now a till that hasn't reached the server once since it opened comes back after one good probe (`connection.ts`), and the runtime reads `navigator.onLine` at start. e2e `50-perf` 40 sales: drain 12 s (was 80–82 s). Unit: `connection.test.ts`.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
