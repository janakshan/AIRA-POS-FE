# Offline selling: backend tickets

All from `docs/OFFLINE_MASTER_PLAN.md` (2026-12-08), checked against `pos_backend` 2c0b5e5. Each ticket defines the
exact API contract; the frontend builds against MSW mocks of these shapes until the backend ships.

| Ticket                                                                                                                                     | Phase | Depends on                 | Size      |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----- | -------------------------- | --------- |
| [OFFLINE-01 Till-made ids, times, origin, per-till numbers](../../done/BACKEND_TICKET_OFFLINE_01_IDS_TIMES_NUMBERING.md) (done 2026-12-11) | 1     | none                       | ~1 week   |
| [OFFLINE-02 Shared totals test cases](../../done/BACKEND_TICKET_OFFLINE_02_TOTALS_CASES.md) (done 2026-12-11)                              | 2     | none                       | ~2 days   |
| [OFFLINE-03 Split / mixed payment in one request](../../done/BACKEND_TICKET_OFFLINE_03_SPLIT_PAYMENT.md) (done 2026-12-09)                 | 3     | 01                         | 1–2 days  |
| [OFFLINE-04 Merge bills and split a bill](../../done/BACKEND_TICKET_OFFLINE_04_MERGE_SPLIT_TABLES.md) (done 2026-12-09)                    | 3     | 01                         | 3–4 days  |
| [OFFLINE-05 Open item](../../done/BACKEND_TICKET_OFFLINE_05_OPEN_ITEM.md) (done 2026-12-11)                                                | 3     | 01                         | 2–3 days  |
| [OFFLINE-06 X report and location day-end](../../done/BACKEND_TICKET_OFFLINE_06_X_REPORT_DAY_END.md) (done 2026-12-11)                     | 3     | 01, 12                     | 4–5 days  |
| [OFFLINE-07 Return receipts](../../done/BACKEND_TICKET_OFFLINE_07_RETURN_RECEIPT.md) (done 2026-12-09)                                     | 3     | none                       | ~1 day    |
| [OFFLINE-08 Snapshot and changes feed](../../done/BACKEND_TICKET_OFFLINE_08_SNAPSHOT_CHANGES.md) (done 2026-12-11)                         | 4     | 01, 09, 10                 | ~1 week   |
| [OFFLINE-09 Offline PIN check](../../done/BACKEND_TICKET_OFFLINE_09_OFFLINE_PIN.md) (done 2026-12-11)                                      | 4     | none                       | 1–2 days  |
| [OFFLINE-10 Device pairing and device key](../../done/BACKEND_TICKET_OFFLINE_10_DEVICE_PAIRING_KEY.md) (done 2026-12-09)                   | 4     | 01                         | 2–3 days  |
| [OFFLINE-11 Upload offline work and the review list](../../done/BACKEND_TICKET_OFFLINE_11_SYNC_UPLOAD.md) (done 2026-12-11)                | 5–6   | 01, 02, 04, 05, 08, 09, 10 | 2–3 weeks |
| [OFFLINE-12 Heartbeat, limits, per-device rate limit](../../done/BACKEND_TICKET_OFFLINE_12_HEARTBEAT_LIMITS.md) (done 2026-12-11)          | 7     | 10                         | 2–3 days  |

| [OFFLINE-13 Upload after offline selling is turned off](../../done/BACKEND_TICKET_OFFLINE_13_UPLOAD_WHEN_SELLING_OFF.md) (done 2026-12-10) | E2E | 11, 12 | 1 day |
| [OFFLINE-14 Offline PIN check for existing staff](../../done/BACKEND_TICKET_OFFLINE_14_OFFLINE_PIN_BACKFILL.md) (done 2026-12-10) | E2E | 09 | 1 day |
| [OFFLINE-15 Shifts + last numbers in the changes feed; snapshot limit](../../done/BACKEND_TICKET_OFFLINE_15_FEED_SHIFT_NUMBERS_SNAPSHOT.md) (done 2026-12-10) | E2E | 08 | 2–3 days |
| [OFFLINE-16 Drawer openings made offline](../../done/BACKEND_TICKET_OFFLINE_16_DRAWER_OPEN_UPLOAD.md) (done 2026-12-10) | E2E | 11 | 1 day |
| [OFFLINE-17 Code-review findings](../../done/BACKEND_TICKET_OFFLINE_17_CODE_REVIEW.md) (done 2026-12-10) | E2E | — | 1 week incl. tests |
| [OFFLINE-18 Existing records' ids in uploads](../../done/BACKEND_TICKET_OFFLINE_18_EXISTING_IDS_IN_UPLOAD.md) (done 2026-12-10) | E2E | 06 | 0.5 day |
| [OFFLINE-19 Follow-ups from the 2026-12-11 re-check](../../done/BACKEND_TICKET_OFFLINE_19_FOLLOW_UPS.md) (done 2026-12-11) | E2E | 02, 08 | 0.5 day + decision |

**2026-12-09 offline E2E** (`docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`): 03, 04, 07, 10 checked live and moved to
done; the rest have a "Re-check 2026-12-09" section; 13–17 are new. **2026-12-10:** 13–18 done (`pos_backend`
a988368), checked in code and on the local backend (`real/offline-13-18.live.test.ts`), frontend integrated (A-435). **2026-12-11:** 01, 02, 05, 06, 08, 11, 12 verified in code and tests at
`pos_backend` 3bb0315 and moved to done; 09 done after the user accepted the approver rule; 19 done (877adcb). All backend offline tickets are done.

Total (first 12): roughly 9–11 weeks of backend work.

## Recommended order

1. **01 and 02** first: everything else needs till-made ids, real times and per-till numbers.
2. **03, 04, 05, 07** (small, useful online on their own), and **10** (pairing), in parallel.
3. **09 + 08** (data down to the till).
4. **11** (upload), the largest; start the apply-function split early, since it doesn't change online behaviour.
5. **06 and 12** together (the day-end waits for the heartbeat's pending counts).

All tests on the local backend and the Dev tenant only.
