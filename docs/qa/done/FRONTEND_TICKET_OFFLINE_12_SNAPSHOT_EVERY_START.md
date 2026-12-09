# Frontend ticket OFFLINE-12: every app start takes a full snapshot and spends the till's 12-an-hour budget

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                                                       |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**                                                                                                          |
| Priority | **P1** (after ~12 reloads in an hour the till can't refresh its copy for an hour)                                     |
| Raised   | 2026-12-09                                                                                                            |
| Found by | 429 `RATE_LIMITED` on `/sync/snapshot` (`retryAfterSeconds` 3532) on Till A and Till B during the run                 |
| Code     | `features/offline/runtime.ts` `start()` → `syncNow({ snapshot: true })`; `real/sync.ts:364-427` (snapshot + ~15 GETs) |

## What happens

`start()` always calls `syncNow({ snapshot: true })`, so every page load / reload / second tab takes a **full
snapshot** (plus ~15 more GETs to rebuild the copy, X8). The server allows **12 snapshots an hour per till** and then
answers 429 with `retryAfterSeconds` ≈ 3,500. During this run two tills hit it within ~15 minutes of normal use
(reloads, a second tab). A till with a complete copy keeps selling, but its copy can't be refreshed for an hour;
a till without a complete copy can't sell offline at all (FRONTEND_TICKET_OFFLINE_09).

## Change

- On start, if the copy is fresh (`generatedAt` < 6 h and the cursor is known) use `/sync/changes`, not a snapshot.
- Send `If-None-Match` with the stored ETag (304 should not count against the limit: BACKEND_TICKET_OFFLINE_15).
- On 429 keep the old copy and show "Copy will update in N min" in the panel (today `lastError` is cleared for 429).

## Acceptance

- [x] 20 reloads in 10 minutes on one till: at most one snapshot request; no 429.

## Fixed 2026-12-09 (verified)

A start with a copy takes `/sync/changes`, not a snapshot (snapshot only when older than the limit or asked). Live: 6 reloads on till 98 → 0 snapshots, 6 changes, 1 heartbeat, no 429.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
