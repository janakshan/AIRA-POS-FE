# Frontend ticket PERF-01: every sale reloads the whole menu, stock and order lists twice, in the middle of the payment

> **Status:** fixed (2026-12-07, A-414; merged into `feat/api-integration` 2026-12-08). Re-test: Pay on Slow 4G 1.85 s → 0.83 s; no reload during Pay, one reload after the receipt (3 requests). See §11 of PERF_REPORT_2026-12-06.md.

> **Status 2026-12-07 (final, with backend 2c0b5e5):** re-tested on localhost: still holds — Pay 3 calls in all 26 scenarios, 0 failed sales, memory flat over 60 sales (see PERF_REPORT_2026-12-07.md). Stays here until `perf/frontend-fixes` is committed and merged.

|          |                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| Side     | **Frontend**. No backend change needed (BACKEND_TICKET_PERF_06 makes the menu reload cheaper).               |
| Priority | **P1**: on a mobile connection it adds ~0.5 s to each payment and loads the till after every sale            |
| Raised   | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F1)                            |
| Code     | `apps/web/src/features/pos/api/orders.ts:80-112` (`useInvalidateOrders` :80-94, `useOrderMutation` :102-112) |
| Related  | FRONTEND_TICKET_PERF_02 (payment round trips), PERF_03 (45 s sync)                                           |

## What the customer sees

**Pay** is slower than it needs to be on a weak connection, and right after a sale the till is busy. On a
low-end tablet the next first tap can feel sticky (report §E).

## Cause

`useOrderMutation` calls `useInvalidateOrders()` on the success of **every** order write. That invalidates
**six whole query families**:

```ts
(orders.all, customers.all, audit.all, inventory.all, catalog.all, reports.all);
```

`catalog.all` includes the **full location menu with stock** (`/catalog/locations/:loc/products?include=stock`,
all pages), categories and the quick pad. Every one that is on screen refetches at once.

A cash sale runs **two** order writes (`useCreateOrder` in `saveOrder`, then `usePayOrder`), so this happens
**twice per sale**, and the first burst lands **between create and pay**, on the same connection as the
payment's own requests.

## Measured (`qa/perf/results/2026-12-06/*.json`)

One modern cash sale (2 items) makes **21 API calls before the receipt shows**. Only 6 are the sale itself.
The rest is two identical bursts:

```
GET /catalog/quick-pad/loc_MAIN
GET /orders?status=HELD&pageSize=1
GET /orders?status=HELD&pageSize=100
GET /orders?status=OPEN&pageSize=100
GET /catalog/categories
GET /catalog/locations/loc_MAIN/products?pageSize=1000&include=stock   ← whole menu (296 items: 14 KB gz / 257 KB JSON)
GET /orders/:id
```

On Slow 4G the payment's own `GET /orders/:id` took **385 ms instead of 173 ms** because it queued behind the
burst (`net-slow4g-modern.json`, sale 3). Same for the receipt read after the payment (371–386 ms vs 172 ms).
With 2 016 products the menu answer is ~6× bigger (88 KB gz in 3 pages, report §F), and it's downloaded twice per sale.

## Fix

1. **Invalidate what the write changed, after the sale is finished**:
   - create / update lines / hold: `orders.lists` (OPEN/HELD counts) and `orders.detail(id)` only. Not the
     catalog, inventory, reports or audit.
   - pay: also stock, but **only for the products on the bill**. Patch `onHand` in the cached
     `locationProducts` with `setQueryData` from the paid lines (untracked products: nothing), or mark the
     catalog stale with `refetchType: 'none'` so it reloads at the next background sync (PERF-03) instead of now.
   - `reports`, `audit`, `customers`: `refetchType: 'none'` (marked stale, reloaded when a screen that shows them
     opens). The till never shows them.
2. **Don't invalidate between create and pay.** `saveOrder('OPEN')` followed by `pay` is one user action. Skip
   the create's invalidation when the next step is a payment (e.g. a `silent` flag on the mutation, or
   invalidate in `usePayment.paid()` once).
3. Put the receipt's order into the cache from the payment answer
   (`setQueryData(orders.detail(id), order)`), so the receipt dialog doesn't fetch it (with PERF_02).

## Expected gain

Requests per cash sale: **21 → 4–6**. No full-menu download per sale (~14 KB gzipped / 257 KB parsed now, ~6×
that at 2 000 items). On Slow 4G the payment path loses ~400 ms of queueing (charge → receipt ≈ −20–25 %
before PERF_02).

## How to verify

`node qa/perf/sale-perf.mjs --name verify --net slow4g --sales 5`: "API calls in charge" ≤ 8, no
`/catalog/locations/…/products` request between the tap on Take and 8 s after the receipt; charge → receipt
median lower than 1 847 ms (report value).
Unit: a test on `useOrderMutation` that a pay success doesn't invalidate `catalog.all`.

## Risk

Medium. Stock badges and "out of stock" blocking on the till rely on fresh `onHand`. Patch it locally from the
paid lines (exact for this till). Other tills' sales still arrive with the background sync (45 s), as today
between sales.
