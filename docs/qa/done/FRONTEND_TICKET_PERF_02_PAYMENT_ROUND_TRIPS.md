# Frontend ticket PERF-02: a cash sale waits for 6 round trips one after another; 4 of them are read-backs

> **Status:** fixed (2026-12-07, A-414; merged into `feat/api-integration` 2026-12-08). Re-test: Pay makes 3 calls instead of 21 (create, pay, one read of the paid order; the receipt uses that read). See §11 of PERF_REPORT_2026-12-06.md.

> **Status 2026-12-07 (final, with backend 2c0b5e5):** re-tested on localhost: still holds — Pay 3 calls in all 26 scenarios, 0 failed sales, memory flat over 60 sales (see PERF_REPORT_2026-12-07.md). **But:** this change added a regression: a bill already paid on another till now shows as paid here (see FRONTEND_TICKET_PAID_ELSEWHERE.md, P1) — fix that before merging. Stays here until `perf/frontend-fixes` is committed and merged.

|          |                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend** (`real/` adapter + receipt). 3 of the 4 read-backs need no backend change; BACKEND_TICKET_PERF_01 removes the 4th. |
| Priority | **P1**: Pay takes 1.8 s on Slow 4G and 3.9 s at 400 ms latency; it could be ~0.4–1.0 s                                          |
| Raised   | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F2)                                               |
| Code     | `packages/api-client/src/real/orders.ts:59-116, 142-175, 329-339`; `pos/components/receipt-dialog.tsx:56`                       |
| Related  | FRONTEND_TICKET_PERF_01 (reload bursts), ../../done/FRONTEND_TICKET_PAYMENT_RETRY.md (same `pay()` code)                        |

## What the customer sees

On a mobile or weak connection, the gap between **Take** and the receipt grows with every bit of network
delay: 0.2 s at the counter's local network, 0.8 s on Fast 4G, 1.8 s on Slow 4G, 3.4–3.9 s on 3G / high latency
(modern till). Classic is ~0.5 s faster because it shows "Paid" from the payment answer instead of loading a
receipt.

## Cause (critical path of one cash sale, Slow 4G waterfall from `net-slow4g-modern.json`)

| #   | Call (in order)                                              | Code                                          | ms  | Needed?                                                                                                    |
| --- | ------------------------------------------------------------ | --------------------------------------------- | --- | ---------------------------------------------------------------------------------------------------------- |
| 1   | `POST /orders`                                               | `real/orders.ts:143`                          | 196 | yes                                                                                                        |
| 2   | `GET /orders/:id`: read back after create                    | `real/orders.ts:174` `return get(created.id)` | 173 | **no, today**: the server already answers the full order (`orders.service.ts:361-366`; checked 2026-12-06) |
| 3   | `GET /orders/:id`: read `amountDue` before paying            | `real/orders.ts:88` in `pay()`                | 385 | no. The till just got the order in #1/#2 (and with BE PERF-01 §3 the server pays "what's due")             |
| 4   | `POST /orders/:id/payments`                                  | `real/orders.ts:98`                           | 187 | yes                                                                                                        |
| 5   | `GET /orders/:id`: read back after paying                    | `real/orders.ts:114` `return get(id)`         | 172 | no, if the payment answer has the order                                                                    |
| 6   | Receipt: `GET /orders/:id` + `GET /pos-config/settings/:loc` | `real/orders.ts:329-331` via `useReceipt`     | 386 | no. The order is #5; settings are already cached by `usePosSettings`                                       |

Read-backs #2, #3 and #5 also exist for `updateLines` (`real/orders.ts:177` reads first), `resume`, `hold`.

## Fix

1. **Today, without backend changes:**
   - `pay()`: use the `amountDue` of the order the till just saved (pass the order from `saveOrder`, or read the
     `orders.detail` cache) instead of `get(id)` first. A retry after an unknown outcome already skips the read and
     reuses the saved amount (the `unanswered` map, A-412). Keep a read only when the till has no fresh
     order (e.g. the earlier press's read-back was lost; the read then finds the order PAID, `:91`).
   - Receipt: `setQueryData(orders.receipt(id), …)` from the paid order + cached `posSettings`, so
     `useReceipt` has data at once. Or build the receipt view from the paid order directly.
   - `create`: map the `POST /orders` answer instead of `return get(created.id)` (#2). The server already returns
     the order reloaded after totals with lines, payments, adjustments and delivery. Filter quantity-0 lines and
     sort by `sortOrder` (GET does this, create doesn't). Same for `updateLines` (answer has lines, payments,
     adjustments; keep `delivery` from the cached order). This also fixes FRONTEND_TICKET_PERF_07.
   - This removes #2, #3 and #6: **−3 round trips** (~ −0.7 s on Slow 4G).
2. **With BACKEND_TICKET_PERF_01** (order in the payment / hold / resume answers): drop #5 and the `thenGet`
   reads for pay, hold, resume. Keep a fallback read when the answer has no `lines`
   (older server).
3. **With BACKEND_TICKET_PERF_01 §4** (create + pay in one request): the counter sale is one round trip.

## Expected gain

| Connection | Today (modern) | After 1   | After 1 + 2         |
| ---------- | -------------- | --------- | ------------------- |
| Slow 4G    | 1 847 ms       | ~1 100 ms | **~450–600 ms**     |
| 400 ms RTT | 3 866 ms       | ~2 500 ms | **~1 000–1 200 ms** |

(Also remove the bursts in FRONTEND_TICKET_PERF_01, or the remaining calls still queue behind them.)

## How to verify

`node qa/perf/sale-perf.mjs --name verify --net slow4g --sales 5` and `--net highlat`: charge → receipt median
and "API calls in charge". Budget: < 1.5 s on Slow 4G (today 1.85 s, fail at 3G / high latency).
`real-api.test.ts`: pay sends exactly one POST and no GET when the order is known.

## Risk

Medium. `pay()`'s pre-read also catches "another till already paid this" (`status === 'PAID'`). With the read
gone, the server's 409 `PAYMENT_EXCEEDS_DUE` / `INVALID_STATUS` must show "already paid" (already handled:
`STALE_ORDER_REASONS`). Coordinate with ../../done/FRONTEND_TICKET_PAYMENT_RETRY.md, which changes the same function.
