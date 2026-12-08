# Frontend ticket PERF-03: the till re-downloads the whole menu and 10 settings lists every 45 s, even when nothing changed

> **Status:** fixed (2026-12-07, A-414; merged into `feat/api-integration` 2026-12-08). Re-test: Idle till 100 s: 6 requests / 39 KB instead of 22 / 64 KB; settings every 5 min, nothing while a write is running. See §11 of PERF_REPORT_2026-12-06.md.

> **Status 2026-12-07 (final, with backend 2c0b5e5):** re-tested on localhost: still holds — Pay 3 calls in all 26 scenarios, 0 failed sales, memory flat over 60 sales (see PERF_REPORT_2026-12-07.md). Stays here until `perf/frontend-fixes` is committed and merged.

|          |                                                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**. Uses BACKEND_TICKET_PERF_06 (menu "changed since"); part 1 needs nothing from the backend.                         |
| Priority | **P2**: background data use, and a burst that can land on top of a tap or a payment retry                                        |
| Raised   | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F3)                                                |
| Code     | `apps/web/src/features/pos/hooks/use-pos-live-sync.ts` (`POS_SYNC_MS` = 45 s, `invalidateQueries` on `catalog`, `pos`, `orders`) |
| Related  | FRONTEND_TICKET_PERF_01 (after-sale bursts), BACKEND_TICKET_PERF_06                                                              |

## What the customer sees

Mostly nothing, which is the intent. But every 45 s, and **right when the connection comes back**, the till
fires 11–13 requests at once. On a weak or metered line (mobile data), a tap or a payment retry that lands then
waits behind them. Data use adds up on mobile plans.

## Measured (idle till with a 30-line cart, 100 s; `longcart-modern.json`, `big-idle-modern.json`)

| Menu size   | Requests per sync    | Data per sync           | Per till per hour (80 syncs) |
| ----------- | -------------------- | ----------------------- | ---------------------------- |
| 296 items   | 11                   | ~32 KB gz               | ~880 requests, **~2.5 MB**   |
| 2 016 items | 13 (menu in 3 pages) | ~105 KB gz (88 KB menu) | ~1 040 requests, **~8.4 MB** |

Each sync: `/pos-config/settings`, `/pos-config/charge-types` **twice** (`pos.settings` in `real/orders.ts:475-480` loads charge types too, and the `pos.chargeTypes` query loads them again),
`/catalog/quick-pad`, `/catalog/categories`, `/pos-config/promotions`, `/pos-config/payment-methods`, three order
lists (`HELD pageSize=1`, `HELD pageSize=100`, `OPEN pageSize=100`) and the **full menu with stock**. Nearly all
answers are identical to the previous ones.

No long tasks while idle (6× CPU, 2 016 items). Parsing ~1.7 MB of JSON happens off the tap path.

On reconnect (`window 'online'`) the same burst fires immediately. In the flaky-connection run it landed in the
middle of the payment retry (`flaky-modern.json`, sale 1: 12 sync requests interleaved with `POST /orders`).

## Fix

1. **Without backend changes:**
   - Sync only what can change during a shift: stock (menu), order lists. Settings, charge types, promotions,
     payment methods, quick pad and categories every 5–10 min (or on focus), not every 45 s.
   - Remove the duplicate `charge-types` request: `pos.settings` (`real/orders.ts:475`) and `pos.chargeTypes` both call it. Share one cached result.
   - Merge `HELD pageSize=1` (count) and `HELD pageSize=100`. The count is the list's `total`.
   - On `online`: wait ~2 s, and skip the sync while a write is in flight (`queryClient.isMutating()`).
   - Skip the sync while a payment dialog is open.
2. **With BACKEND_TICKET_PERF_06:** ask for the menu with `updatedSince=<last sync>` (the server already supports
   it, `catalog.service.ts:318`) and merge the changed rows into the cache. Most syncs then download a few bytes
   instead of the full menu. Stock-only changes need the backend to bump `updatedAt` on stock moves, or a
   separate light stock endpoint (see that ticket).

## Expected gain

Per sync: 11–13 → 3–4 requests. Data: ~2.5–8.4 MB/hour → **< 0.3 MB/hour** with part 2. No burst on top of
a payment retry.

## How to verify

`node qa/perf/sale-perf.mjs --name verify --cpu 4 --lines 30 --idle 100 --sales 1`: `idle` block shows ≤ 4
requests per 45 s and ≤ 5 KB when nothing changed. Flaky run: no sync requests between Take and receipt.

## Risk

Low. Price / menu changes made in the back office reach the till within the slower interval (5–10 min)
unless a push or ETag check is added. Keep stock on 45 s.
