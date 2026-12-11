# Backend ticket OFFLINE-08: data down to the till (snapshot and changes feed)

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 3bb0315 (see below).

## Verified 2026-12-11 (read the code and tests at `pos_backend` 3bb0315; tests read, not run here)

**Done.** S1: the tenant copy and demo fill ask the tenant's tills for a new snapshot (`tenant-copy.ts:403`,
`prisma/demo-fill.ts:670`, `sync-util.ts:18-20`; tested in `test/api/mask.mjs`). Snapshot + changes = fresh snapshot
= fresh GETs after 13 parallel edits and deletes (`off08.mjs:112-152`). `If-None-Match` lists / `W/` / `*` in the limit
guard (`sync-util.ts:4-10`), an admin-asked snapshot is never 304 (`off08.mjs:52-61`). Owner decision: parallel reads
accepted. Follow-up: two live clean-up scripts have the same S1 gap, BACKEND_TICKET_OFFLINE_19.

## Re-check 2026-12-10 (read the code at `pos_backend` a988368; supersedes the older "Remaining" lists below)

**Still open: one code item, one test, one decision.** Done since 12-09: `cashShift` and `lastNumbers` in the feed,
snapshot limit 30/h with 304 not counted (OFFLINE-15), S2 (prune keeps the newest row → 410), S3 (sign-in no longer
sends `employee` / `me` changes).

- **Code (S1):** rows of a long transaction (the tenant copy runs up to 600 s, `tenant-copy.ts:429`) count as final
  after 10 s (`sync-data.service.ts:24-30`), so a till's cursor can move past them before they commit. Fix the safe
  cursor, or accept and force a resnapshot for tills of a copied tenant.
- **Test:** after parallel edits and deletes, snapshot + changes rebuild exactly the same JSON as fresh GETs.
- **Decision:** the snapshot runs ~18 reads in parallel outside a transaction (cursor taken first; the feed corrects
  anything that changed). Accept this instead of one REPEATABLE READ transaction?
- **Small:** `snapshot-throttler.guard.ts` compares `If-None-Match` exactly; the controller also accepts `W/` and
  lists. Compare the same way (the frontend sends the exact ETag, so it works today).

|              |                                                                                       |
| ------------ | ------------------------------------------------------------------------------------- |
| Frontend ref | plan §5.3; `packages/api-client/src/real/*` mappers (reused for snapshot rows)        |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §5.3, §10.5; phase 4                                    |
| Priority     | High (offline can't start without it)                                                 |
| Raised       | 2026-12-08                                                                            |
| Depends on   | OFFLINE-01 (till code, lastNumbers), OFFLINE-09 (PIN checks), OFFLINE-10 (device key) |
| Size         | about 1 week                                                                          |

## Background

- The till reads its data through many separate GETs (catalogue, quick pad, tables, settings, customers…) and keeps
  none of it between reloads (ADR-013).
- `catalog.service.ts:318-324` already gives products changed since a time (`updatedSince`), but nothing else has a
  change feed, and `updatedAt` can't catch everything:
  - KitchenStation, ChargeType, Promotion, PaymentMethodSetting, Reason, ProductBarcode and CustomerPhone have no
    `updatedAt`;
  - ProductBarcode, EmployeeLocation and role links are hard-deleted; RestaurantTable, Customer and KitchenStation
    have no `isActive`;
  - two transactions can commit out of order, so "changed since 10:00:00" can skip a row.
- No Postgres triggers exist in the 28 migrations.

## Ask

All `/sync/*` endpoints accept the device key (`X-Device-Key`, OFFLINE-10) or a user token, and only serve a device
with `offlineTill = true` in a tenant with `offlineSelling = true`; otherwise `403 OFFLINE_NOT_ALLOWED`.

### Change tracking

- Table `SyncChange(seq BIGSERIAL PRIMARY KEY, tenantId, locationId NULL, entity TEXT, entityId TEXT, op TEXT
('upsert'|'delete'), at timestamptz default now())`, index `(tenantId, seq)`.
- `AFTER INSERT OR UPDATE OR DELETE` triggers append one row per changed row on: Product, LocationProduct,
  ProductBarcode, Category, KitchenStation, QuickPadLayout, RestaurantTable, PaymentMethodSetting, ChargeType,
  Promotion, Reason, PosSettings, Tenant (receipt / business fields), Location, Employee, EmployeeLocation, role links,
  Customer, CustomerPhone, StockLevel, Order (open orders only: insert/update while `OPEN`/`HELD`, and the update that
  leaves those states as a `delete` of entity `openOrder`), Device (own device's till code / offline flag).
- `locationId` is filled when the row belongs to one location (LocationProduct, RestaurantTable, PosSettings,
  StockLevel, Order, QuickPadLayout, ChargeType); null = the whole tenant.
- Kept 14 days (daily prune, same style as the error-journal prune).

### `GET /sync/snapshot?locationId=loc_…`

Read in one `REPEATABLE READ` transaction; gzip; `ETag` (cursor + schema version). Each array holds **exactly the item
shape its existing endpoint returns**, so the frontend reuses its mappers:

```jsonc
{
  "schemaVersion": 1,
  "cursor": "184467", // the highest SyncChange.seq visible to this transaction, as a string
  "generatedAt": "2026-12-08T02:30:00.000Z",
  "catalogVersion": "2026-12-08T02:30:00.000Z#184467",
  "me": {
    /* GET /me for the signed-in user of the request, or for the shop account the device was paired by */
  },
  "till": {
    "deviceId": "dev_…",
    "tillCode": "01",
    "offlineTill": true,
    "lastNumbers": {
      "ORDER": 120,
      "KOT": 301,
      "RETURN": 12,
      "CUSTOMER_PAYMENT": 45,
      "CASH_SHIFT": 7,
    },
  },
  "products": [
    /* GET /catalog/locations/:locationId/products items (active only, with barcodes, order-type prices, station) */
  ],
  "categories": [/* GET /catalog/categories items */],
  "kitchenStations": [/* GET /catalog/kitchen-stations items */],
  "quickPad": {/* GET /catalog/quick-pad/:locationId */},
  "tables": [/* GET /tables/:locationId items, without the live orders */],
  "paymentMethods": [/* GET /pos-config/payment-methods items */],
  "chargeTypes": [/* GET /pos-config/charge-types/:locationId items */],
  "promotions": [/* GET /pos-config/promotions items */],
  "reasons": [/* GET /reasons items */],
  "posSettings": {/* GET /pos-config/settings/:locationId */},
  "business": {/* GET /settings/business (receipt header fields) */},
  "employees": [
    {
      "id": "emp_…",
      "code": "E004",
      "fullName": "Kasun Perera",
      "jobTitle": "Cashier",
      "isActive": true,
      "locationIds": ["loc_…"],
      "permissions": ["pos.sale.create", "pos.invoice.void"], // from the employee's login roles, for approverMustHold
      "offlinePinCheck": "$argon2id$v=19$m=65536,t=3,p=1$…$…", // OFFLINE-09; null when not set yet
    },
  ],
  "customers": [/* GET /customers items, all of the tenant (phones, outstanding) */],
  "stock": [{ "productId": "prd_…", "onHand": 42, "unit": "pcs", "at": "…" }],
  "openOrders": [/* GET /orders/:id for every OPEN or HELD order of the location */],
  "currentShift": {/* GET /staff/cash-shifts/current for this device, or null */},
}
```

- `employees` holds employees with access to this location only. `offlinePinCheck` appears **only here** and in the
  changes feed for offline tills, never in any other response.
- `customers` is the whole tenant (D8). Expect up to ~50,000 rows; gzip keeps it to a few MB.

### `GET /sync/changes?locationId=loc_…&since=184467&limit=500`

```jsonc
{
  "cursor": "184912",
  "hasMore": false,
  "changes": [
    {
      "seq": "184470",
      "entity": "product",
      "id": "prd_…",
      "op": "upsert",
      "data": {/* same shape as in the snapshot */},
    },
    { "seq": "184471", "entity": "productBarcode", "id": "…", "op": "delete", "data": null },
    {
      "seq": "184480",
      "entity": "openOrder",
      "id": "ord_…",
      "op": "upsert",
      "data": {/* Order */},
    },
    { "seq": "184481", "entity": "openOrder", "id": "ord_…", "op": "delete", "data": null },
    {
      "seq": "184490",
      "entity": "employee",
      "id": "emp_…",
      "op": "upsert",
      "data": {/* employees[] item */},
    },
    {
      "seq": "184500",
      "entity": "stock",
      "id": "prd_…",
      "op": "upsert",
      "data": { "productId": "prd_…", "onHand": 41, "unit": "pcs", "at": "…" },
    },
  ],
}
```

- `entity` values: `product`, `category`, `kitchenStation`, `quickPad`, `table`, `paymentMethod`, `chargeType`,
  `promotion`, `reason`, `posSettings`, `business`, `employee`, `customer`, `stock`, `openOrder`, `till`. A change in
  a child table (barcode, phone, employee location, role link) is sent as an `upsert` of its parent (product,
  customer, employee) with the full current data.
- Only changes for this location or the whole tenant; filtered by the tenant.
- **Late commits:** only rows with `at < now() - 2 s` are returned, and the till asks from a little before its cursor;
  applying a change twice is harmless (upsert / delete by id).
- `410 RESNAPSHOT` (`{ "code": "RESNAPSHOT" }`) when `since` is older than the kept window or the schema version
  changed. The till then takes a new snapshot.

## Acceptance

- After random edits, deletes (barcodes, employee locations) and price changes in parallel transactions, snapshot +
  changes rebuild exactly the same data as fresh GETs (test compares JSON).
- A barcode deleted on the server disappears from the till's copy.
- An order paid on another device leaves `openOrders` (a `delete` of `openOrder`).
- `offlinePinCheck` never appears in `GET /staff/employees`, `GET /me` or any other non-sync answer.
- A device without `offlineTill` gets `403 OFFLINE_NOT_ALLOWED`.
- A cursor older than 14 days gets `410 RESNAPSHOT`.

## Example (local backend, Dev tenant only)

```bash
curl -s --compressed "http://localhost:3000/api/v1/sync/snapshot?locationId=$DEV_LOCATION" \
  -H "X-Device-Key: $DEV_DEVICE_KEY" | head -c 400
curl -s "http://localhost:3000/api/v1/sync/changes?locationId=$DEV_LOCATION&since=$CURSOR&limit=500" \
  -H "X-Device-Key: $DEV_DEVICE_KEY"
```

## Frontend side

The till stores the snapshot in IndexedDB (Dexie), applies changes every 45 s while online, and starts from the copy
when the server can't be reached (plan §5.3, blocker B1). It maps rows with the existing `real/` mappers. Until this
ships, offline selling stays off in real mode; the frontend is built and tested against MSW handlers of this exact
contract.

## Re-check 2026-12-09 (offline E2E run on local `pos_backend` 21199ea, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: snapshot + changes work for fresh tills. Remaining: no `cashShift` / `lastNumbers` in the changes feed; snapshot limit (12/h) hit by normal reloads; 304 should not count (BACKEND_TICKET_OFFLINE_15); not one REPEATABLE READ transaction; S1–S3; JSON-comparison test.
