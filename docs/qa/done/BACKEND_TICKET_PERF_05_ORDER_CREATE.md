# Backend ticket PERF-05: POST /orders reads one after another and holds the order-number lock until commit

> **Status 2026-12-07:** **Fixed** in `adae04a`. Measured, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5): 10 tills at once, sale p50 73 → 52 ms, p95 113 → 95 ms, 0 errors.

|              |                                                                                   |
| ------------ | --------------------------------------------------------------------------------- |
| Side         | **Backend**. No frontend change.                                                  |
| Priority     | **P2**: noticed at busy times with several tills; small cost with one till        |
| Raised       | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F6) |
| Backend code | `pos_backend` `4139e43`, `src/modules/orders/orders.service.ts:145-370`           |
| Related      | PERF-04 (payment transaction), PERF-02 (indexes), PERF-03 (guard)                 |

## What the customer sees

At busy times, **Pay** / **Add to Table** / **Hold** on one till waits while another till at the same location
saves a sale. Every sale at a location takes the same order-number row lock.

## Cause

1. **Up to 8 reads one after another before the transaction** (:147-215): location (already loaded by the
   guard), tenant, posSettings, products + locationProducts, table, open order on the table, customer,
   `parcelChargeFor`. They don't depend on each other.
2. **The order-number lock is held until COMMIT** (:255). It is taken after `SET LOCAL statement_timeout`, the
   idempotency-key UPDATE and `checkStockAtSale` (:252), so everything after it runs under the lock.
   `documentNumberService.next` (`document-number.service.ts:20-28`) updates
   `DocumentSequence(tenantId,'ORDER',locationId)`. After it come: `order.create` with nested lines (one INSERT
   per line), an include read-back (3 queries), delivery, `attachAdjustments`, totals,
   `syncLineAmounts` (**one UPDATE per line**, `order-totals.sql.ts:51-56`), the audit insert and a final reload
   with 4 includes (:362). Every other till at the location waits on that row.
3. **The same order is read twice**: `order.create(… include: { lines, payments, adjustments })` (:309-313)
   and again at :362.

About 50 round trips for a 5-line takeaway with one adjustment (guard 9, idempotency 2, reads 5, transaction ~33, complete 1).

## Measured

`qa/perf/results/2026-12-06/api-timing-296.json` (local database on the same machine, 5 sales per till, all
tills at once): `POST /orders` p95 is **14 ms with 1 till, 18 ms with 3, 27 ms with 5, 66 ms with 10 (4.7×)**,
while `POST /payments` grows only 2.2×. Creating orders queues on the order-number row. Small locally; on a
remote database every statement held under the lock costs a network round trip.

## Fix

- `Promise.all` the independent pre-reads. Reuse the guard's location. Cache tenant currency and posSettings
  per location (short TTL).
- Take the order number **last**: create the order with a temporary number, do everything else, then
  `UPDATE "Order" SET number = next(...)` just before COMMIT. Or use a Postgres `SEQUENCE` per location.
- Drop the `include` on `order.create`. Read back once.
- `syncLineAmounts`: one `UPDATE "OrderLine" AS l SET … FROM (VALUES …) v WHERE l.id = v.id`.
- Use `createMany` for the lines.

## Expected gain

Single till: tens of ms less per sale on a local database, much more on a remote one. Several tills: the time a
sale waits for another till's sale drops from "the whole transaction" to "one UPDATE".

## How to verify

`node qa/perf/api-timing.mjs --tills 1,5,10`: the `POST /orders` p95 at 10 tills should come close to the
1-till value.

## Risk

Medium. Order numbers must stay gap-free and unique per location (unique index
`(tenantId, locationId, number)` stays). Test retries with the same Idempotency-Key.
