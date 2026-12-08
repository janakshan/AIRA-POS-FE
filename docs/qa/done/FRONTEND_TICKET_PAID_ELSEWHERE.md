# Frontend ticket: a bill already paid on another till shows "Paid · Cash · Balance 0" on this till as if it took the money

|          |                                                                                                                                                                               |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend** (`real/` adapter). Introduced on branch `perf/frontend-fixes` (not committed yet), with FRONTEND_TICKET_PERF_02 (A-414).                                         |
| Priority | **P1 before merging the perf branch**: the money on the server is right (one payment), but the cashier is told this till was paid and may give change or count the cash twice |
| Raised   | 2026-12-07, release test (`40-mistakes.release.ts`, "IDEMPOTENCY_ALREADY_SAVED and PAYMENT_EXCEEDS_DUE messages", A-412)                                                      |
| Code     | `packages/api-client/src/real/orders.ts:135-138` (`if (order.status === 'PAID') return order;` in `pay`)                                                                      |

> **Status 2026-12-07 (evening):** **Fixed; merged into `feat/api-integration` 2026-12-08.** `real/orders.ts` `pay()` refuses a PAID order with 409 `details.reason: ALREADY_PAID` (no POST) unless this till has an unanswered try for it; the till says "This bill is already paid (LKR 825.00). Nothing more was taken on this till…" without "try again" (`use-payment.ts`, locale `errorReasons.ALREADY_PAID` en/ta/si). Tests: `real-api.test.ts` (2), `use-error-message.test.tsx`. Live on localhost: `40-mistakes` MAIN-001330 passes, 1 payment on the server. The release check was tightened: it no longer passes on the cash success screen.

## Steps (local backend)

1. Cashier opens an unpaid takeaway from Current Sales → Cash Pay. The cash box is open.
2. Another till pays the same bill (the test does it with `POST /orders/:id/payments`).
3. This cashier presses **Exact**.

**Actual:** the success screen: "Paid · Net Total LKR 825.00 · Cash LKR 825.00 · Balance LKR 0.00", Print / Close
(dry run `MAIN-000867`, `qa/release-2026-12-07/dry-run/evidence/40-exceeds-due.png`). The server has one payment,
from the other till.

**Before the perf branch (2026-12-06, MAIN-000072):** refused: "This was changed by someone else… Payment didn't go
through". Clear, though it didn't say the bill was paid.

**Expected:** "This bill was already paid (LKR 825.00 cash, POS Terminal 2, 3:36 PM). Nothing was taken on this
till." and the bill closes, with no cash-success screen.

## Cause

`pay()` reads the order first (no fresh copy from this till) and returns it when it is `PAID`. The comment says
this covers "this till's earlier try went through". That case is already handled by `unanswered` (the retry reuses
the amount and the Idempotency-Key, and the server replays its answer), so the shortcut only matters when another
till paid.

## Fix

- Keep the shortcut only when this till sent a payment for the order (an entry in `unanswered`, or a payment on the
  order whose idempotency key / device is this till's). Otherwise throw a `PAID_ELSEWHERE` error (or reuse
  `PAYMENT_EXCEEDS_DUE` with `details.reason: 'ALREADY_PAID'`) and show the message above with the payment's
  method, amount, device and time from the order.
- With BACKEND PERF-01 (pay without `amount`) the server would answer a paid bill with a payment of 0. Check that
  case too when doing FRONTEND_TICKET_PERF_08.
- Test: `40-mistakes` "paid on another till first" must pass; unit test in `real-api.test.ts`.
