# Frontend ticket OFFLINE-11: a shift opened online is unknown to the till offline (cash in/out and close fail, sales lose their shift)

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**                                                                                                                             |
| Priority | **P1** (cash-up wrong, drawer can't be closed offline)                                                                                   |
| Raised   | 2026-12-09                                                                                                                               |
| Found by | F-07, `e2e/offline/30-day.offline.ts`                                                                                                    |
| Code     | `offline/pull.ts:32` (`currentShift` only from the snapshot); `real/sync.ts` WHOLE_FEED (no shift entity); `offline/engine.ts:1450-1545` |

## What happens

1. The till opens (snapshot taken), then the manager opens the cash shift **online** (SFT-MAIN-97-000001).
2. The connection drops. Shifts page offline: Cash sales stay **+ LKR 0.00** after an offline sale.
3. Cash in Rs 1,000 / Cash out Rs 200 / Close shift → toast **"This was changed by someone else. Refresh and try
   again."** (`evidence/30-cash-in-out-offline.png`, `30-shift-closed-offline.png`). Nothing is queued.
4. Back online: the panel says "Everything is uploaded"; on the server the shift is still OPEN, no cash events, and
   the two offline sales have **`shiftId: null`** (MAIN-97-000001, -000002). The X report of the shift shows
   0 sales.

The copy only gets `currentShift` from a full snapshot (every 6 h or app start); the changes feed has no shift entity.

## Change

- When the till opens / closes a shift online, write it into the copy at once (the answer of the write), and
- (backend, BACKEND_TICKET_OFFLINE_15) carry `cashShift` changes in `/sync/changes`, applied to `currentShift`.
- An offline cash event / close for a shift the copy doesn't know must say so clearly, not "changed by someone else".

## Acceptance

- [x] `30-day.offline.ts` "Day offline: cash in, cash out, sale, close the shift, open the next": passes; the server
      shows shift 1 CLOSED with the cash events and variance 0, shift 2 OPEN, each sale in its shift.

## Fixed 2026-12-09 (verified)

The till reads the server's current shift on every sync (unless shift records wait to upload) and keeps its own shift through a snapshot; shift writes go through the offline wrap. Shift records upload in time order (shift epoch). The Shifts page reloads expected cash after each payment. e2e `30-day` "Day offline: cash in, cash out, sale, close, open next" passes on till 99: both shifts on the server, each sale in its own shift, closed shift variance 0, no `SHIFT_OVERLAP`.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
