# Frontend ticket PERF-08: take the order from the payment answer; pay "what's due" (2 round trips per cash sale)

|          |                                                                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend** (`real/` adapter). Server done: BACKEND_TICKET_PERF_01 asks 1–3 (`pos_backend` `7172fe3`). Follows FRONTEND_TICKET_PERF_02.           |
| Priority | **P2**: Pay is 0.8 s on Slow 4G today; this removes one of its three round trips                                                                   |
| Raised   | 2026-12-07, handover item 2                                                                                                                        |
| Code     | `packages/api-client/src/real/orders.ts:126-165` (`pay`: `amount` sent, then `getRow(id)` "BE-GAP PERF_01 §2"), hold / resume (`:223`, `:325-335`) |

> **Status 2026-12-07 (evening):** **Fixed; merged into `feat/api-integration` 2026-12-08.** `pay()` sends `{ method, tenderedAmount }` / `{ method }` / `{ method, reference }` (no amount), reads nothing before paying and takes the receipt from `answer.order` (one read only on an older server without it). Paid elsewhere: the server's 409 `INVALID_STATUS` → one read → `ALREADY_PAID` (FRONTEND_TICKET_PAID_ELSEWHERE kept). Hold and resume use their answers. Tests: `real-api.test.ts` (9). Live on localhost: one POST per payment, no order read, change right, paying again → ALREADY_PAID; hold / resume from the answers. Perf: see PERF_REPORT_2026-12-07 §6.

## Server (checked live 2026-12-07, `api/handover-results.json` item 2, 9/9 pass)

- `POST /orders/:id/payments` answers `{ payment, fullyPaid, kots, fromPrepared, stockWarnings, order }`; `order`
  equals `GET /orders/:id`. An idempotent replay returns the same answer, `order` included.
- `amount` is optional: CASH with `tenderedAmount` takes `min(tendered, due)` (below the due = part payment); CARD /
  BANK_TRANSFER / CREDIT without it take exactly the due. With `amount`, behaviour is unchanged (409
  `PAYMENT_EXCEEDS_DUE`).
- `POST /hold` and `/resume` answer the full order; `PUT /orders/:id/lines` now includes `delivery`.
- The create and PUT-lines answers still use unsorted `lines` with zero-quantity lines (not exactly GET): keep the
  mapper tolerant there.

## Fix

- `pay`: send `{ method, tenderedAmount }` (CASH) or `{ method }` and no `amount`; no read before paying
  (the `takeFresh` / `get(id)` step goes), no read after: use `answer.order` for the cart and the receipt.
- Keep the A-412 retry rule: a retry sends the same body with the same key.
- hold / resume: use the answer instead of `get(id)` (`:171` "the hold answer has no lines" is no longer true).
- Watch FRONTEND_TICKET_PAID_ELSEWHERE: without `amount`, paying a bill already paid elsewhere gives a payment of 0.
- Re-run `qa/perf` (expected: Pay = 2 calls; about 0.5–0.6 s on Slow 4G, ~0.9 s at 400 ms latency).
