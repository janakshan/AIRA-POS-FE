# Frontend ticket: default kitchen station; "No station" can't be saved

|          |                                                                                                                       |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**. Server done: MAIN_KITCHEN_STATIONS follow-up (`pos_backend` `2c0b5e5`).                                 |
| Priority | **P2**: picking "No station" for a product is silently ignored; new products go to the default station                |
| Raised   | 2026-12-07, handover item 12                                                                                          |
| Code     | `packages/api-client/src/real/catalog.ts:194-200` (`stationId: body.stationId === null ? undefined : body.stationId`) |

> **Status 2026-12-07 (evening):** **Fixed; merged into `feat/api-integration` 2026-12-08.** `real/catalog.ts` now sends `stationId: null` for "No station" and leaves the field out when the picker wasn't changed (on a first setup the server then picks the default station). Test: `real-api.test.ts`. Live on localhost (`live/fixes-2026-12-07.live.ts`): Ceylon Tea `ks_KIT` → saved as no station → restored. Not done (optional): a "Default for new products" switch in Settings → Printers & stations.

## Server (checked live 2026-12-07, `api/handover-results.json` item 12, 3/3 pass)

- Stations carry `isDefault`, one per location (local Pilot: KIT default). `POST` / `PATCH /catalog/kitchen-stations`
  accept `isDefault`.
- `PUT /catalog/products/{id}/locations/{loc}` on a product's first setup: no `stationId` → the default station;
  `stationId: null` → no station on purpose; a chosen id wins. Products already set up never change.

## Problem

The adapter turns `null` ("No station" picked) into "not sent". On a first setup that now means **the default
station**, and on an existing product it means **keep the old station**, so "No station" can never be saved.

## Fix

- Send `stationId` only when the picker was touched; send `null` when "No station" was picked.
- Optional: "Default for new products" switch per station in Settings → Printers & stations; preselect the default
  station in the product form.
