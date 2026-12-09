# Frontend ticket OFFLINE-13: a drawer opened offline becomes a refused item for ever

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**                                                                                                         |
| Priority | P2 (red badge never clears; sign-out / Use here / location switch keep warning)                                      |
| Raised   | 2026-12-09                                                                                                           |
| Found by | bug 1 of the code review, confirmed live in `20-risks.offline.ts` (modern)                                           |
| Code     | `offline/engine.ts:1320-1327` (queues `drawerOpen`); `real/sync-upload.ts:406-412` (`UNSUPPORTED_KIND`, retry false) |

## What happens

Open drawer (PIN 2222 + reason) while offline → "Cash drawer opened (Suresh Perera)". Back online the panel shows
**"1 item the server refused: a manager should look at it · Drawer opened · The server does not take cash drawer
openings made offline yet · Send again"** and the header badge stays red. "Send again" fails the same way; there is
no way to discard it, so `useOfflineWaiting` never reaches 0 (`evidence/20-drawer-offline-panel.png`).

## Change

Until the backend takes the record (BACKEND_TICKET_OFFLINE_16): don't queue `drawerOpen` (keep it in the local audit
only) or let a manager **dismiss** a refused record with `retry:false`.

## Acceptance

- [x] Drawer opened offline → back online → badge 0, nothing refused.

## Fixed 2026-12-09 (verified)

BE-GAP until BACKEND_TICKET_OFFLINE_16: a `drawerOpen` record is sent to `POST /pos-config/drawer-events` (reason "Opened offline <at> · <name> · till record <id>"); network / 5xx retried, other 4xx shown as refused. Live: drawer opened offline on tills 93, 94, 97 → server `CashDrawerEvent` rows "Opened offline …", badge 0, nothing refused. Unit: `real-api.test.ts` (drawer upload).

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
