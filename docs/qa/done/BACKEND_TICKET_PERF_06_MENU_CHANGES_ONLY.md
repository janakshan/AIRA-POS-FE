# Backend ticket PERF-06: let the till download only what changed in the menu and stock (and make the full menu lighter)

> **Status 2026-12-07:** **Fixed** in `d6505c4`; checked live, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5) (item 3, 8/8): ETag + 304 (3 ms, no body), weak form, ETag follows stock, `fields=pos`, `updatedSince` deltas incl. `active: false`, `imageUrl` > 2048 → 400. Deltas are full rows, not slim ones. Note: the full menu with stock is a little slower (p50 11.9 → 17.3 ms). Frontend side: ../done/FRONTEND_TICKET_PERF_09_MENU_SYNC.md.

|              |                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------- |
| Side         | **Backend**. Pairs with FRONTEND_TICKET_PERF_03 (background sync) and PERF_01 (after-sale bursts). |
| Priority     | **P3** at today's menu size; **P2** for menus of 1 000+ items                                      |
| Raised       | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F3)                  |
| Backend code | `pos_backend` `4139e43`, `src/modules/catalog/catalog.service.ts:289-383`                          |

## What the customer sees

The till re-downloads the whole menu with stock every 45 s and twice per sale (frontend tickets). With a
bigger menu this grows: more data on mobile, a slower first open of the day, and more work on a cheap tablet.

## Measured (local backend, `api-timing-296.json`, `api-timing-2016.json`, browser runs `big-*`)

| Menu size   | `GET /catalog/locations/:loc/products?include=stock` | Raw JSON          | Gzipped (browser)    | Pages |
| ----------- | ---------------------------------------------------- | ----------------- | -------------------- | ----- |
| 296 items   | 11.9 ms p50 / 12.8 ms p95                            | 251 KB            | 14 KB                | 1     |
| 2 016 items | 32.2 ms p50 / 37.9 ms p95                            | 850 KB (1st page) | 42.6 + 42.3 + 2.6 KB | 3     |

Server time is fine. The cost is size and frequency. The till at 2 016 items, 6× CPU: warm open 0.97 s (vs 0.48 s
at 296), cold open on Slow 4G 4.5 s (vs 3.5 s).

## Cause

- `updatedSince` is supported (`catalog.service.ts:318`), but it filters on the product / location row's
  `updatedAt`. **A sale or stock move changes `StockLevel`, not those rows**, so a delta request misses stock
  changes and the till can't rely on it for stock.
- Each row carries the **full Product** (`description`, `nameTranslations`, `imageUrl` as unbounded text,
  `codeLower`, `createdAt`, …), ~850 bytes per item. `imageUrl` has no length cap
  (`create-product.dto.ts:98-101`): a base64 image would make the menu huge.
- No `ETag` / `If-None-Match`: an unchanged menu is sent again in full.

## Fix

1. **Stock in the delta:** `updatedSince` should also return rows whose `StockLevel.updatedAt` (add it if
   missing) is newer. Or add `GET /catalog/locations/:loc/stock?since=` returning only
   `{ productId, onHand, stockStatus }` for changed rows.
2. **ETag** on the menu answer (hash of max(updatedAt) + count). Answer `304` to `If-None-Match`.
3. **Lean rows** for the till: `fields=pos` (or a separate `/pos/menu`) with only what the till shows / charges:
   id, code, name, translations, category, price fields, taxMode, station, enabled/isAvailable, quickPadOrder,
   onHand / stockStatus, barcodes. No description, no image body (URL only, length-capped).
4. Cap `imageUrl` length (or store images as files and send URLs).

## Expected gain

Background sync: ~88 KB → ~0–2 KB per sync at 2 016 items when nothing changed. Full menu: roughly −40–60 % size.

## How to verify

`node qa/perf/api-timing.mjs` (reads table): new delta / ETag requests. `node qa/perf/sale-perf.mjs --name verify
--cpu 6 --lines 30 --idle 100 --sales 1` with FRONTEND_TICKET_PERF_03: idle KB per sync.

## Risk

Low. A missed stock change in the delta would show a stale badge until the next full load. Keep a full reload
every N minutes as a safety net.
