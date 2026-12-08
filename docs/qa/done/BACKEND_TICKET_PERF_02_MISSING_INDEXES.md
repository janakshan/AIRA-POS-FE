# Backend ticket PERF-02: order lines, KOT items and sale adjustments are read without a usable index

> **Status 2026-12-07:** **Fixed** in `d137e1e` (4 indexes, built concurrently; optional `LocationProduct` index not added). Measured, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5): `GET /orders/:id` p50 3.2 → 2.1 ms (`qa/perf/results/2026-12-07/final-api-timing.json`).

|              |                                                                                   |
| ------------ | --------------------------------------------------------------------------------- |
| Side         | **Backend** (database schema / Prisma migration). No frontend change.             |
| Priority     | **P1**: it slows every sale screen a little more every day the restaurant trades  |
| Raised       | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F4) |
| Backend code | `pos_backend` `4139e43`, `prisma/schema.prisma:932, 1052, 1209`                   |
| Customer     | "App is slow sometimes, mostly in sale"                                           |
| Related      | BACKEND_TICKET_PERF_03 (auth guard), BACKEND_TICKET_PERF_04 (payment transaction) |

## What the customer sees

Opening a sale, paying, Current Sales, the KOT check after a sale. Each of these reads one order with its
lines. On a database with months of sales these reads get slower over time, even though each order is small.

## Cause

Prisma 5 (no `relationJoins` preview feature) loads an `include` as a separate query:
`SELECT … FROM "OrderLine" WHERE "orderId" IN ($1)`. This query has **no `tenantId`**. The only indexes on
these tables **start with `tenantId`**:

| Model          | Indexes today (`schema.prisma`)                                               | Query the API runs                          |
| -------------- | ----------------------------------------------------------------------------- | ------------------------------------------- |
| OrderLine      | `(tenantId, orderId)`, `(tenantId, productId)` (:1052-1053)                   | `WHERE "orderId" IN (…) [AND quantity > 0]` |
| KotItem        | `(tenantId, kotId)` (:1209)                                                   | `WHERE "kotId" IN (…)`                      |
| SaleAdjustment | `(tenantId, orderId, status)`, `(tenantId, locationId, createdAt)` (:932-933) | `WHERE "orderId" IN (…)`                    |

Before Postgres 18 (skip scan), Postgres can't seek a composite index on its second column. It scans the
table or the whole index, and those tables grow with every sale and every KOT.

Also run without `tenantId`, through the raw client:

- `src/common/utils/sale-adjustments.ts:51-54`: `tx.orderLine.findMany({ where: { orderId, quantity: { gt: 0 } } })`
  (runs via `attachAdjustments` in POST /orders (:333) and PUT /lines (:514) when the sale has adjustments;
  not in payment).
- `orders.service.ts:517-519` (PUT /orders/:id/lines).

Endpoints affected: `GET /orders/:id`, `GET /orders?status=…` (it loads `lines.quantity` for every row,
`orders.service.ts:100`), `POST /orders`, `PUT /orders/:id/lines`, `POST /orders/:id/payments`,
`GET /kots?orderId=…`, send-to-kitchen.

The OPEN/HELD lists (`orders.service.ts:79-107`) filter `tenantId, locationId, status` and sort by
`createdAt DESC`. The index `(tenantId, locationId, status, type)` covers the filter but not the sort.

## Measured

On the local backend (~360 orders) `GET /orders/:id` is 3.2 ms p50 and `GET /kots?orderId` 2.2 ms (`api-timing-296.json`), so the test can't show growth. The scan depends
on table size. **Please confirm on a copy of production data:**

```sql
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM "OrderLine" WHERE "orderId" = '<a recent order id>';
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM "KotItem"   WHERE "kotId"   = '<a recent kot id>';
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM "SaleAdjustment" WHERE "orderId" = '<id>';
```

A `Seq Scan` or a full `Index Scan` over `(tenantId, …)` with large `rows removed` confirms it.

## Fix

```prisma
model OrderLine      { … @@index([orderId]) }
model KotItem        { … @@index([kotId, sortOrder]) }
model SaleAdjustment { … @@index([orderId]) }
model Order          { … @@index([tenantId, locationId, status, createdAt(sort: Desc)]) }
// optional: model LocationProduct { … @@index([locationId, productId]) }
```

Create them with `CREATE INDEX CONCURRENTLY` on the live database (a Prisma migration with a raw SQL step) so
no till is blocked while the index builds.

Also: in `GET /orders` use the stored `totals.itemCount` instead of loading every line (`orders.service.ts:100`).

## Expected gain

Order, KOT and adjustment reads go back to constant time (well under 5 ms each) however long the restaurant
has traded. A sale makes about 10 such reads (see PERF-04), so the saving per sale grows with the data.

## How to verify

1. The `EXPLAIN` above shows `Index Scan using "OrderLine_orderId_idx"`.
2. `node qa/perf/api-timing.mjs`: `GET /orders/:id` p95 unchanged or lower on a large data copy.
3. `node qa/perf/sale-perf.mjs --name verify --net none --sales 10`: charge → receipt median ≤ the value
   in the report.

## Risk

Low. Adding indexes doesn't change results. Writes get a little slower: one more index entry per line and KOT item.
