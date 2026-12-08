# Offline selling: frontend tickets

Plan: `docs/OFFLINE_MASTER_PLAN.md`. Backend tickets: `docs/qa/todo/backend/BACKEND_TICKET_OFFLINE_*.md`. Raised
2026-12-08.

| Ticket                                                                        | What                                                                                   | Depends on (backend) | Size      |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------- | --------- |
| [OFFLINE-00](../../done/FRONTEND_TICKET_OFFLINE_00_REFRESH_TIMEOUT.md) (done) | Refresh network error doesn't sign out; shorter till-write timeout (phase 0b)          | none                 | 1–2 days  |
| [OFFLINE-01](FRONTEND_TICKET_OFFLINE_01_IDS_NUMBERING_SETTINGS.md)            | Till-made ids, "Offline selling" setting, till code / offline till, last numbers       | 01                   | 3–4 days  |
| [OFFLINE-02](FRONTEND_TICKET_OFFLINE_02_TOTALS_CASES.md)                      | Shared totals cases                                                                    | 02                   | 2 days    |
| [OFFLINE-03](FRONTEND_TICKET_OFFLINE_03_NEW_POS_FEATURES.md)                  | Split payment, merge / split tables, open item, X report, day-end, return receipt      | 03, 04, 05, 06, 07   | 2–3 weeks |
| [OFFLINE-04](FRONTEND_TICKET_OFFLINE_04_LOCAL_COPY_CONNECTION.md)             | Local copy, app opens offline, connection monitor, offline PIN, staff switch-in, ready | 08, 09, 10           | 1.5 weeks |
| [OFFLINE-05](FRONTEND_TICKET_OFFLINE_05_OFFLINE_ENGINE_OUTBOX.md)             | Offline engine, local receipt / KOT, outbox, sync worker, Sync status                  | 11 (+ 01, 08, 10)    | 2–3 weeks |
| [OFFLINE-06](FRONTEND_TICKET_OFFLINE_06_OFFLINE_DAY_FEATURES.md)              | Returns, cash in / out, shifts, customers, customer payments, delivery offline         | 11, 06               | 1 week    |
| [OFFLINE-07](FRONTEND_TICKET_OFFLINE_07_SAFETY_REVIEW.md)                     | Heartbeat, guards, update guard, review screen, clean-up                               | 12, 11               | 1 week    |

Backend ticket numbers: 01 ids / times / numbering, 02 totals cases, 03 split payment, 04 merge / split tables,
05 open item, 06 X report / day-end, 07 return receipt, 08 snapshot / changes, 09 offline PIN, 10 device pairing /
key, 11 sync upload, 12 heartbeat / limits.

## Order

1. **OFFLINE-00 now** (useful today, no backend).
2. OFFLINE-01 and OFFLINE-02.
3. OFFLINE-03 alongside OFFLINE-04.
4. OFFLINE-05, then OFFLINE-06; OFFLINE-07 alongside 05–06.

Every ticket is built **contract first**: the API shape in `packages/api-client/src/endpoints.ts` and an MSW answer, so
the frontend doesn't wait for the backend; the `real/` adapter and its test follow when each backend ticket ships.
Until then the actions stay behind a `Capability` in `src/lib/integration.ts`, and the whole feature behind the tenant
setting "Offline selling" (D16).
