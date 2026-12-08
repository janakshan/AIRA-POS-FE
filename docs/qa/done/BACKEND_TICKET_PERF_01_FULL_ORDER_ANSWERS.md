# Backend ticket PERF-01: answer the payment (and hold / resume) with the whole order, and let the till pay "what's due", so a cash sale needs 2 round trips instead of 6

> **Status 2026-12-07:** **Fixed (asks 1–3)** in `7172fe3`; checked live, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5) (item 2, 9/9): payment answer has `order` (= GET), pay without `amount`, hold / resume answer the full order, PUT lines has `delivery`. **Not done (optional): ask 4 (create + pay in one request) and 5 (receipt header in `/me`).** The create / PUT-lines answers still differ from GET (unsorted lines). Frontend side: ../done/FRONTEND_TICKET_PERF_08_PAY_ANSWER.md.

|              |                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| Side         | **Backend** (API answers). Pairs with **FRONTEND_TICKET_PERF_02** (the till stops reading back).      |
| Priority     | **P1**: the biggest single cause of a slow **Pay** on a mobile / weak connection                      |
| Raised       | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, findings F1–F2)                 |
| Backend code | `pos_backend` `4139e43`, `orders.controller.ts` / `orders.service.ts` (create :145-370, pay :667-892) |
| Frontend ref | `packages/api-client/src/real/orders.ts:59-116` (`thenGet`, `pay`), `:142-175` (`create`)             |

## What the customer sees

On a weak connection, **Pay** takes 1.8 s (Slow 4G) to 3.9 s (high latency) from the tap to the receipt,
while on the shop's local network it's 0.2 s. Almost all of that is waiting for requests that run one after
another.

## Measured (local backend, Chrome network throttling, 5 sales each, median)

| Connection            | Charge → receipt (modern) | Charge → receipt (classic) |
| --------------------- | ------------------------- | -------------------------- |
| none (localhost)      | 207 ms                    | 241 ms                     |
| wifi (20 ms)          | 326 ms                    | –                          |
| Fast 4G (60 ms)       | 830 ms                    | –                          |
| Slow 4G (150 ms)      | **1 847 ms**              | **1 355 ms**               |
| 3G (300 ms)           | 3 361 ms                  | see report                 |
| High latency (400 ms) | **3 866 ms**              | –                          |

The time grows by about **9 round trips** per sale ((3 866 − 207) / 400). Waterfall of one modern sale on
Slow 4G (`qa/perf/results/2026-12-06/net-slow4g-modern.json`), requests the cashier waits for:

| #   | Request                                             | Why it is there                                                                                                                | ms  |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --- |
| 1   | `POST /orders`                                      | save the sale                                                                                                                  | 196 |
| 2   | `GET /orders/:id`                                   | frontend only: the create answer **is** already the full order; FRONTEND_TICKET_PERF_02 drops this read (`real/orders.ts:174`) | 173 |
| 3   | `GET /orders/:id`                                   | `pay()` reads `amountDue` before paying (`real/orders.ts:88`)                                                                  | 385 |
| 4   | `POST /orders/:id/payments`                         | the payment                                                                                                                    | 187 |
| 5   | `GET /orders/:id`                                   | the payment answer isn't the full order (`real/orders.ts:114`)                                                                 | 172 |
| 6   | `GET /orders/:id` + `GET /pos-config/settings/:loc` | receipt (`real/orders.ts:329-331`)                                                                                             | 386 |

(Plus ~15 background refetches, FRONTEND_TICKET_PERF_01.)

## What the server should answer

1. **Already done for `POST /orders`** (checked in the code 2026-12-06): it answers the order reloaded after
   totals, with lines, payments, adjustments and delivery (`orders.service.ts:361-366`), the same as
   `GET /orders/:id` except that GET drops quantity-0 lines and sorts lines by `sortOrder` (:122-138). Nothing to
   do there. Still missing:
   - `POST /orders/:id/hold` and `/resume` answer only the order row, no lines (`tx.order.findFirst({ where })`,
     :618-640). Answer the same full order as GET.
   - `PUT /orders/:id/lines` answers lines, payments and adjustments but not `delivery` (~:560). Add it.
   - Optional: make create / lines answers identical to GET (filter quantity-0 lines, sort by `sortOrder`), so
     the till can use one mapper.
2. **`POST /orders/:id/payments`**: today it answers `{ payment, fullyPaid, kots, fromPrepared, stockWarnings }`
   (:888). The KOTs are already there. **Add `order`**: the full order as GET returns it (status PAID,
   `amountPaid`, `amountDue`, `changeAmount`). This removes the read-back after paying.
3. **Pay what's due without the till knowing it first**: accept `{ method: 'CASH', tenderedAmount }` with
   **no `amount`** (or `amount: 'DUE'`) and pay `min(tendered, amountDue)` / `amountDue` inside the transaction.
   The till then doesn't need read #3. It is also safer: the amount is decided under the order lock, not from a
   read made before it.
4. Optional, **one request for a counter sale**: `POST /orders` with `payment: { method, tenderedAmount }` →
   create and pay in one transaction, answer with the paid order. This is the common case (takeaway, pay now).
5. Optional: put the receipt header fields the till needs (`receiptHeader`, `receiptFooter`, printer name) in
   `/me` or `GET /pos-config/settings` once per session, so the receipt needs no extra call.

## Expected gain

Today: 6 round trips on the critical path. FRONTEND_TICKET_PERF_02 alone (no backend change) takes it to 3. With 2–3 here: **2** (create, pay). With 4:
**1**. On Slow 4G that's ~1.85 s → **~0.4–0.6 s**. At 400 ms latency, ~3.9 s → **~0.9–1.2 s**.

## How to verify

- API: `node qa/perf/api-timing.mjs`: the "sale" chain uses the new answers (2 steps).
- Till, once FRONTEND_TICKET_PERF_02 is in: `node qa/perf/sale-perf.mjs --name verify --net slow4g --sales 5` →
  charge → receipt median < 700 ms, and "API calls in charge" ≤ 3 before the receipt.

## Risk

Low for 1–2 (larger answers, same data). For 3–4, keep the Idempotency-Key semantics: a retry of the same
body must replay the saved answer (BACKEND_TICKET_IDEMPOTENCY.md, FRONTEND_TICKET_PAYMENT_RETRY.md). Keep the
old `amount` field working for older tills.
