# Frontend ticket PERF-07: a connection drop during Pay leaves a second, unpaid copy of the sale

> **Status:** fixed (2026-12-07, A-414; merged into `feat/api-integration` 2026-12-08). Re-test: Drop at Pay: one PAID order, no OPEN duplicate (modern MAIN-000694, classic MAIN-000695); flaky line 0 failed sales (was 2). See §11 of PERF_REPORT_2026-12-06.md.

> **Status 2026-12-07 (final, with backend 2c0b5e5):** re-tested on localhost: still holds — Pay 3 calls in all 26 scenarios, 0 failed sales, memory flat over 60 sales (see PERF_REPORT_2026-12-07.md). Final: offline-keys MAIN-001253 (modern) and MAIN-001254 (classic) — one PAID order each, no duplicate. Stays here until `perf/frontend-fixes` is committed and merged.

|          |                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend** (`real/` adapter). No backend change needed: the create answer is already the full order.                                                            |
| Priority | **P1**: phantom unpaid sales in Current Sales and the sign-out warning; on dine-in it could hold a table                                                          |
| Raised   | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F11)                                                                                |
| Code     | `packages/api-client/src/real/orders.ts:142-175` (`create` = POST + `get(created.id)`); `pos/hooks/use-sale-actions.ts:72-127` (`saveOrder`, `linkOrder` at :119) |
| Related  | ../../done/BACKEND_TICKET_IDEMPOTENCY.md, ../../done/FRONTEND_TICKET_PAYMENT_RETRY.md (same "answer lost" family), A-412                                          |

## What the customer sees

The line drops for a few seconds while the cashier presses **Take** / **Exact**. The till says "You're offline…" /
"Can't reach the server". The cashier presses it again once the line is back, and the sale is paid (one payment,
the money is right). But **Current Sales and the sign-out "unpaid sales" warning now show an extra OPEN sale**
with the same items, which nobody will ever pay.

## Steps (local backend, `qa/perf/offline-keys.mjs`)

1. Takeaway, 1 × PERF Item 0001, Pay → Exact → **Take**.
2. Drop the connection right after the tap (Chrome offline), 10 s.
3. Line back. Press **Take** again.

## Actual (log `qa/perf/results/2026-12-06/offline-keys-modern-0.json`)

```
3.01s  POST /orders  key 61cc015d…  → 201  MAIN-000364     ← saved, and the answer ARRIVED
       (line drops: the read-back GET /orders/:id fails)
14.58s POST /orders  key 1849e492…  → 201  MAIN-000365     ← new key, new order
14.90s POST /orders/…365/payments   → 201
Server: MAIN-000365 PAID, MAIN-000364 OPEN
```

The same happened in every offline / flaky run: MAIN-000189, 191, 193 (modern), 196, 198 (classic), 201 (flaky),
each next to its paid twin.

## Cause

`realOrders.create` is **two requests**: `POST /orders`, then `return get(created.id)` (the create answer isn't
the full order: **wrong**, checked in `pos_backend` 2026-12-06: `orders.service.ts:361-366` returns the order reloaded after totals with lines, payments, adjustments and delivery). The POST succeeds and its answer arrives. Then the read-back fails. `create` rejects, so
`saveOrder` never calls `cart.linkOrder(order)`, and **the till forgets the order the server just made**.

On the retry the client correctly sends a **new** Idempotency-Key (the first POST _was_ answered, so its outcome
isn't "unknown", `client.ts:139`). The server correctly makes a new order. Neither side's idempotency is wrong;
the order id is lost between the two requests.

The same shape exists in `updateLines` (GET before PUT), `resume`, `hold` and `pay` (`return get(id)` after the
POST). For `pay` this is now handled in the working tree (../../done/FRONTEND_TICKET_PAYMENT_RETRY.md, not yet committed): `unanswered` is cleared before the read-back (`real/orders.ts:113`), so the next press reads the order, sees PAID and shows it (`:91`). One edge case is left: a **part** cash payment whose read-back fails is posted again as a second part payment. The `create` half (this ticket) is not changed.

## Fix

1. In `create` (and the other `thenGet` writes): once the write's answer has an `id`, **never lose it**. If the
   read-back fails, return or keep what the POST answered (`{ id, number, status }`) and link it to the draft, then
   load the rest on the next step. E.g. `linkOrder` from the POST answer before the read-back, or put the created
   id on the draft first (`useCartStore.getState()...`) so the retry goes to `updateLines(id)` instead of a new
   `create`.
2. Simplest fix: **drop the read-back** in `create` and map the POST answer (it is already the full order;
   filter quantity-0 lines, sort by `sortOrder`). Then there is no second request to lose. Same as
   FRONTEND_TICKET_PERF_02 fix 1.
3. Safety net: when the till starts a new `create` while the previous one for this draft **got an answer**, reuse
   that order.

## How to verify

`node qa/perf/offline-keys.mjs --mode modern` and `--mode classic`: "orders created in this run" must be
**one** order, PAID. `node qa/perf/sale-perf.mjs --name verify --net fast4g --offline-at-charge 10 --sales 3`, then
`GET /orders?status=OPEN` has no new PERF orders. Unit test in `real-api.test.ts`: POST /orders 201, then GET
/orders/:id network error → `create` resolves with the id (or the draft is linked).

## Risk

Low to medium. Make sure a draft linked from a partial answer still shows the right totals (they are reloaded on
the next step).
