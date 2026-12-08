# Backend ticket PERF-07: the kitchen board answer grows forever when KOTs are never completed

> **Status 2026-12-07:** **Fixed** in `a2cd055`; checked live, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5) (item 4, 5/5): 12 h window, oldest first, limit 300 / max 500, bad `limit` / `from` → 400, `?orderId=` unlimited, hourly `kot.auto_complete` by System.

|              |                                                                                      |
| ------------ | ------------------------------------------------------------------------------------ |
| Side         | **Backend**. No frontend change needed (the kitchen screen already pages / filters). |
| Priority     | **P3**: grows slowly, but at a restaurant with no kitchen screen nothing ever closes |
| Raised       | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F10)   |
| Backend code | `pos_backend` `4139e43`, `src/modules/restaurant/restaurant.service.ts:730-769`      |

## Cause

`GET /kots` without `orderId` (kitchen board, polled) returns **every KOT with `status <> 'COMPLETED'`**,
with no date window, no limit and no paging (:749-753).

Since A-234, every paid takeaway or delivery order with kitchen items creates KOTs automatically, in the
payment request. A restaurant that prints KOTs and never bumps them on a kitchen screen (the Pilot restaurant
prints at the till, A-407/A-408) leaves them NEW forever. Nothing completes old KOTs: the only automatic close
is at `restaurant.service.ts:1469`, on a delivery status change.

So the board answer, and every poll of it, grows by one or more KOTs per kitchen sale.
`include: { items }` also hits the missing `KotItem(kotId)` index (PERF-02).

## Fix

- Default window: only KOTs from the last N hours (e.g. 12 h, or the current business day) unless `from` is
  given. Add `limit` / paging.
- A nightly job, or a setting "auto-complete KOTs older than X h", that marks them COMPLETED (audited as
  system).

## How to verify

Count the KOTs `GET /kots` returns at a location after a day of takeaway sales with no kitchen screen. It
should stay bounded.

## Risk

Low. A kitchen that really has a KOT open longer than the window would need the window raised in settings.
