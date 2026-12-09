# Frontend ticket OFFLINE-16: every till shows "Not ready"; non-tills listed as offline tills

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------ |
| Side     | **Frontend**                                                                                           |
| Priority | P2 (managers can't tell a working till from a broken one)                                              |
| Raised   | 2026-12-09                                                                                             |
| Found by | Offline sync page and panel in this run; bug 6 of the code review                                      |
| Code     | `features/offline/offline-store.ts:148` `isReady`; `offline-sync-page.tsx`; `real/sync.ts:278` `tills` |

## What happens

- `isReady = every(Boolean)` includes `persisted` and `installed`; a till in a normal Chrome tab is never "installed",
  so the panel says **"Not ready to sell offline yet"** and every heartbeat sends `offlineReady:{ok:false}`. On
  Settings → Offline sync **every till is "Not ready"**, including Till A–F which sold offline fine.
- The same list shows **Kitchen Display** and **QA Online Till** (not offline tills) as "Never · Not ready".

## Change

Ready = paired, allowed, appVersion, fresh, tillCode, pins; `persisted` / `installed` stay as warnings (ticket 08
decision). List only devices with `offlineTill` (or filter on the server).

## Acceptance

- [x] A paired, fresh till in a browser tab shows "Ready"; the Offline sync page shows "Ready" for it.
- [x] Only offline tills are listed.

## Fixed 2026-12-09 (verified)

"Browser keeps data" and "installed app" are advice, not ready checks; Offline sync lists only offline tills. Live `/sync/tills`: tills with a copy report ready.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
