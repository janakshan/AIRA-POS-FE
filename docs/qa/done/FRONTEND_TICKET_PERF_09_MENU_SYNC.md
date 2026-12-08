# Frontend ticket PERF-09: background menu sync with ETag / lean rows / deltas

|          |                                                                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Side     | **Frontend**. Server done: BACKEND_TICKET_PERF_06 (`pos_backend` `d6505c4`). Follows FRONTEND_TICKET_PERF_03.                                          |
| Priority | **P3** at today's menu (296 items, 229 KB); **P2** for 1 000+ items or mobile data                                                                     |
| Raised   | 2026-12-07, handover item 3                                                                                                                            |
| Code     | `packages/api-client/src/real/catalog.ts:160-170` (`/catalog/locations/:loc/products`), `features/pos/hooks/use-pos-live-sync.ts` (`POS_SYNC_MS` 45 s) |

> **Status 2026-12-07 (evening):** **Fixed; merged into `feat/api-integration` 2026-12-08.** The client sends `If-None-Match` and passes a 304 back as "keep your copy" (`ifNoneMatch` / `onResponse` options, `client.ts`); `locationProducts.list` keeps each menu page with its ETag and asks with `fields=pos` (the till only; management screens keep every field). Chose ETag over `updatedSince` deltas: no merge logic, and the ETag follows stock. Tests: `client.test.ts`, `real-api.test.ts`. Live on localhost: second read 304 in 1–3 ms (first 13–18 ms); after a sale of Chicken Kottu the next read is 200 with 21 → 20. In the browser (production build via the proxy): every re-check is a 304 of ~1 KB instead of ~229 KB. Not done: the 400 for a too-long image URL on the product form.

## Server (checked live 2026-12-07, `api/handover-results.json` item 3, 8/8 pass)

- Every answer has an `ETag`; `If-None-Match` → **304, no body** (3–4 ms vs 16–20 ms and 229 KB). Weak `W/"…"`
  accepted. The ETag changes after a sale of a stock-tracked item (with `include=stock`).
- `fields=pos`: no `description` / `codeLower` / `tenantId` / `createdAt`; barcodes `{ code, position }`; `imageUrl`
  only a real link. Every row has `active`. Saves ~12% at today's menu.
- `updatedSince` + `include=stock`: only the changed products (2 of 296 after two sales), and products deactivated
  since then with `active: false`.
- Product save with `imageUrl` > 2048 characters → 400.

## Fix

- Every 45 s: `?include=stock&fields=pos` with `If-None-Match` (keep the last ETag per location); 304 = keep the cache.
  Check the client doesn't set `cache: 'no-store'` and the service worker doesn't cache `/api` (otherwise send the
  header by hand).
- Or `updatedSince=<last sync>` and merge; drop rows with `active: false`.
- A full reload every few minutes as a safety net. Map lean rows (`barcodes` objects, missing `description`).
- Product form: show the 400 for a too-long image URL on the field.
