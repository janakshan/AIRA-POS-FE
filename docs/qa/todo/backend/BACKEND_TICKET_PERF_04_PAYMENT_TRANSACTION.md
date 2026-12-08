# Backend ticket PERF-04: the payment transaction runs ~60 statements one by one while holding the order, stock and KOT-number locks

> **Status 2026-12-07:** **Partly fixed** in `6f31839` (fixes 1, 3, 4: batched stock movements, `createMany` KOT items, one UPDATE). **Open: fix 2 (KOTs after COMMIT).** Measured on the local backend (release test 2026-12-07): 10 tills at once, sale p50 73 → 52 ms, 0 errors.

|              |                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side         | **Backend**. No frontend change.                                                                                                                  |
| Priority     | **P2**: today's local numbers are small; it grows with bill size, tracked items, KOT stations and the number of tills, and with database distance |
| Raised       | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F6)                                                                 |
| Backend code | `pos_backend` `4139e43`, `orders.service.ts:667-892`; `inventory/stock.service.ts:194-314`; `restaurant/restaurant.service.ts:478-634`            |
| Related      | PERF-05 (create, same lock pattern), PERF-02 (indexes), PERF-08 (pool), A-234 (KOT on payment)                                                    |

## What the customer sees

When two or more tills pay at the same moment (lunch rush, a cashier and a waiter tablet), one payment waits for
the other. With a remote database, or a long bill of tracked items going to two kitchen stations, a payment
can take seconds, and past `TX_MAX_WAIT_MS` / the 8 s transaction timeout it fails with `503 SERVER_BUSY`.

## Measured (local backend, database on the same machine, `qa/perf/results/2026-12-06/api-timing-296.json`)

Whole sale on the server (create + 3 reads + pay), 5 sales per till, all tills at once:

| Tills at once | Sale p50 / p95 | `POST /orders` p95 | `POST /payments` p95 |
| ------------- | -------------- | ------------------ | -------------------- |
| 1             | 26 / 37 ms     | 14 ms              | 12 ms                |
| 3             | 31 / 46 ms     | 18 ms              | 16 ms                |
| 5             | 42 / 59 ms     | 27 ms              | 15 ms                |
| 10            | 73 / 113 ms    | **66 ms (4.7×)**   | 26 ms (2.2×)         |

No errors. These sales are the light case: one untracked product, no kitchen station, so no stock rows and
no KOT. A real bill of tracked drinks plus kitchen dishes takes the extra locks below, and every statement in
the transaction costs one database round trip.

## Cause (code review)

Inside one transaction, holding locks until COMMIT:

- **Order row** `FOR UPDATE` (:708-713).
- **Stock posting, 4 statements per line** (:819-832 → `stock.service.ts:294-314, 194-262`): `isTracked`
  (`product.findFirst`, already known from `checkStockAtSale` :138), `SELECT … FOR UPDATE` StockLevel, insert
  StockMovement, upsert StockLevel. The **StockLevel row of every tracked product on the bill** stays locked. Two
  tills selling the same bottled drink wait on each other.
- **KOTs for paid takeaway/delivery in the same transaction** (:836-853 → `restaurant.service.ts:478-634`):
  features (already in `ctx`), order reload (3), location (already known), per routed line `takePrepared`, per
  station the **KOT `DocumentSequence` row lock** + `kot.create` with nested items (one insert per item), one
  `orderLine.update` per unsent line, delivery status (4), audit.
- Loaded but not needed: `lines: { include: { product: true } }` (full product rows for `stockUnit`),
  `payments` (:668-671); `paymentMethodSetting.findMany` on every payment (:694-697).

Every transaction also starts with `SET LOCAL statement_timeout` and the idempotency-key UPDATE
(`prisma.service.ts:69-75`), 2 more statements.

About 70 round trips for a 5-line takeaway that becomes fully paid with 2 stations, ~60 of them inside the
transaction.

## Fix

1. Batch the stock posting: reuse products and levels from `checkStockAtSale`, one `createMany` for movements,
   one `UPDATE "StockLevel" … FROM (VALUES …)` for levels, as late in the transaction as possible.
2. Take the KOT number last (or a Postgres `SEQUENCE` per location). Better: create KOTs **after COMMIT** in a
   second short transaction, or through an outbox that the kitchen board / print path reads (the payment is
   final either way, A-234).
3. `kotItem.createMany`; one `UPDATE "OrderLine" SET "sentQuantity" = quantity WHERE id = ANY($1)`.
4. Use `ctx.features` / `ctx.location`; `select: { stockUnit: true }`; cache payment-method settings per
   tenant.

## Expected gain

Single till: tens of statements fewer per payment (small on a local database, large on a remote one). Busy
minute: the time one payment blocks another goes from "the whole transaction" to "a few UPDATEs". The
10-till `POST /orders` p95 should come close to the 1-till value (with PERF-05).

## How to verify

`node qa/perf/api-timing.mjs --tills 1,5,10`. Extend the sale there to a tracked product and a kitchen product
(the seed's Coca Cola / Chicken Kottu) for the heavy case. p95 at 10 tills within 2× of 1 till, no 503.

## Risk

Medium. Stock must stay exact under concurrency (keep the locked decrement, just batched). KOT-after-commit
needs a retry path if KOT creation fails after the payment is saved (outbox).
