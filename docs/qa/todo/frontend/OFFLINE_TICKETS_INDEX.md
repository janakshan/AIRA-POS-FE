# Offline selling: frontend tickets

Plan: `docs/OFFLINE_MASTER_PLAN.md`. Backend tickets: `docs/qa/todo/backend/BACKEND_TICKET_OFFLINE_*.md`. Raised
2026-12-08.

| Ticket                                                                                                | What                                                                                   | Depends on (backend) | Size      |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------- | --------- |
| [OFFLINE-00](../../done/FRONTEND_TICKET_OFFLINE_00_REFRESH_TIMEOUT.md) (done)                         | Refresh network error doesn't sign out; shorter till-write timeout (phase 0b)          | none                 | 1–2 days  |
| [OFFLINE-01](../../done/FRONTEND_TICKET_OFFLINE_01_IDS_NUMBERING_SETTINGS.md) (done)                  | Till-made ids, "Offline selling" setting, till code / offline till, last numbers       | 01                   | 3–4 days  |
| [OFFLINE-02](../../done/FRONTEND_TICKET_OFFLINE_02_TOTALS_CASES.md) (done 2026-12-11)                 | Shared totals cases                                                                    | 02                   | 2 days    |
| [OFFLINE-03](../../done/FRONTEND_TICKET_OFFLINE_03_NEW_POS_FEATURES.md) (done)                        | Split payment, merge / split tables, open item, X report, day-end, return receipt      | 03, 04, 05, 06, 07   | 2–3 weeks |
| [OFFLINE-04](../../done/FRONTEND_TICKET_OFFLINE_04_LOCAL_COPY_CONNECTION.md) (done; PINs: backend 14) | Local copy, app opens offline, connection monitor, offline PIN, staff switch-in, ready | 08, 09, 10           | 1.5 weeks |
| [OFFLINE-05](../../done/FRONTEND_TICKET_OFFLINE_05_OFFLINE_ENGINE_OUTBOX.md) (done)                   | Offline engine, local receipt / KOT, outbox, sync worker, Sync status                  | 11 (+ 01, 08, 10)    | 2–3 weeks |
| [OFFLINE-06](../../done/FRONTEND_TICKET_OFFLINE_06_OFFLINE_DAY_FEATURES.md) (done)                    | Returns, cash in / out, shifts, customers, customer payments, delivery offline         | 11, 06               | 1 week    |
| [OFFLINE-07](../../done/FRONTEND_TICKET_OFFLINE_07_SAFETY_REVIEW.md) (done)                           | Heartbeat, guards, update guard, review screen, clean-up                               | 12, 11               | 1 week    |
| [OFFLINE-08](../../done/FRONTEND_TICKET_OFFLINE_08_BACKEND_DECISIONS.md) (done)                       | Follow the backend's decisions: merge clash, permissions, pairing, heartbeat answer    | 04, 10, 11, 12       | 1 week    |
| [OFFLINE-09](../../done/FRONTEND_TICKET_OFFLINE_09_NO_COPY_SILENT_PAY.md) (done)                      | No complete copy → Pay does nothing, banner says sales go on                           | —                    | 1–2 days  |
| [OFFLINE-10](../../done/FRONTEND_TICKET_OFFLINE_10_DUPLICATE_NUMBERS.md) (done)                       | Offline sale reuses an online sale's number on the same till                           | 15                   | 1–2 days  |
| [OFFLINE-11](../../done/FRONTEND_TICKET_OFFLINE_11_SHIFT_NOT_IN_COPY.md) (done)                       | Shift opened online unknown offline: cash in/out/close fail, sales lose their shift    | 15                   | 2 days    |
| [OFFLINE-12](../../done/FRONTEND_TICKET_OFFLINE_12_SNAPSHOT_EVERY_START.md) (done)                    | Snapshot on every start uses the 12/h budget                                           | 15                   | 1 day     |
| [OFFLINE-13](../../done/FRONTEND_TICKET_OFFLINE_13_DRAWER_OPEN_REFUSED.md) (done)                     | Drawer opened offline refused for ever                                                 | 16                   | ½ day     |
| [OFFLINE-14](../../done/FRONTEND_TICKET_OFFLINE_14_ADD_DEVICE_TILL_CODE.md) (done)                    | Add device drops till code / Offline till                                              | none                 | ½ day     |
| [OFFLINE-15](../../done/FRONTEND_TICKET_OFFLINE_15_HEARTBEAT_FIELDS.md) (done)                        | Heartbeat: empty deviceId, no lastUploadAt, no throttle                                | none                 | ½ day     |
| [OFFLINE-16](../../done/FRONTEND_TICKET_OFFLINE_16_READY_STATUS.md) (done)                            | Every till "Not ready"; non-tills listed                                               | none                 | ½ day     |
| [OFFLINE-17](../../done/FRONTEND_TICKET_OFFLINE_17_SIGN_OUT_WARNING.md) (done)                        | Sign-out hides "not uploaded" when sales are unpaid                                    | none                 | ¼ day     |
| [OFFLINE-18](../../done/FRONTEND_TICKET_OFFLINE_18_SLOW_UPLOAD_AFTER_RELOAD.md) (done)                | Upload ~80 s late after an offline reload                                              | none                 | ½ day     |
| [OFFLINE-19](../../done/FRONTEND_TICKET_OFFLINE_19_X_REPORT_OFFLINE.md) (done)                        | X report offline shows "Something went wrong"                                          | none                 | 1 day     |
| [OFFLINE-20](../../done/FRONTEND_TICKET_OFFLINE_20_A11Y_OFFLINE_PAGES.md) (done)                      | a11y on Offline sync / Day end                                                         | none                 | ¼ day     |
| [OFFLINE-21](../../done/FRONTEND_TICKET_OFFLINE_21_CODE_REVIEW.md) (done 2026-12-11) (6, 8, 9 open)   | Code-review findings to reproduce                                                      | 17                   | 1 week    |

**2026-12-09 offline E2E** (`docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`): none of 01–08 is done yet (each has a
"Re-check 2026-12-09" section); 09–21 were raised by it.

**2026-12-09 fixes:** 09–20 fixed and verified (unit tests + e2e on the fix build, evidence in
`qa/offline-2026-12-09-fix/`), moved to `done/`. 21: everything except 6, 8, 9 (they need the backend). Still failing
only because of backend tickets: offline selling turned off → upload 403 (BACKEND 13), cashier PIN switch-in offline
(BACKEND 14).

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

**2026-12-11:** 21 #8 (till totals on uploads) done; every frontend offline ticket is done.
