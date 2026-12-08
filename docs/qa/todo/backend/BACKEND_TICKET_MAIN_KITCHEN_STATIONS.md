# Backend ticket: route every product to Main Kitchen (production data fix)

> **Status 2026-12-07:** **Follow-up fixed and checked live** on the local backend (`2c0b5e5`, `isDefault` + default station for new products, 3/3; frontend side ../frontend/FRONTEND_TICKET_DEFAULT_STATION.md). **The production data fix (Vinmeen → Main Kitchen) was run by the backend team on live; we don't access the live tenant, so it's not checked.** Move to done when the restaurant confirms one KOT per order.

|                |                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-111, A-228, A-389 (one KOT per kitchen station)                                                    |
| Priority       | **Medium**: client complaint, extra KOT slips on every order with drinks or short eats               |
| Raised         | 2026-12-05                                                                                           |
| Status         | **Open**: one-off data update on the **production** database, run by the backend team                |
| Server checked | `pos_backend` `4139e43` (`restaurant.service.ts` send-to-kitchen, `prisma/schema.prisma`, `seed.ts`) |
| Tenant         | `ten_01PILOT` (client's live restaurant). **Production: back up first, run in one transaction**      |

## Background

The client asked why drinks and short eats print on their own KOT, separate from the food.

Each product has a kitchen station at each location (`LocationProduct.stationId`). When items are
sent to the kitchen, the server makes **one KOT per station**
(`src/modules/restaurant/restaurant.service.ts` ~L525–545, `byStation` map). Items with no station
(`stationId = NULL`) are marked sent with no ticket.

At the client's location, products are spread across several stations (for example
`Main Kitchen` and `Bar / Beverages`), so one order prints several slips. The client has no kitchen
screen (Kitchen screen = off, A-389) and makes everything in one kitchen, so each extra slip is
just extra paper.

**The client wants:** every product on **Main Kitchen**, so each order prints **one KOT**.

No code change is needed. This is a data update only.

## Requested change

At each location of `ten_01PILOT` that has a **Main Kitchen** station, set `stationId` to that
station for **every sellable product** at that location (`Product.kind = 'ITEM'`). This includes:

- products now on another station (Bar / Beverages, …), and
- products with **no** station (`NULL`), so they also print on the KOT.

Ingredients (`kind = 'INGREDIENT'`) are left as they are. They are never sold, so they never reach a KOT.

Kitchen stations belong to one location, so a location with no Main Kitchen station (for example
`loc_BAKERY`, which has only `Bakery Counter`) is **not changed**. Tell us if those locations should
also get a single station.

### Step 1: look before changing (read-only)

```sql
-- Stations of the tenant. Confirm the Main Kitchen id for each location (in the seed it is
-- ks_KIT / code KIT at loc_MAIN; production may differ if the client renamed it).
SELECT id, "locationId", code, name, "printerName"
FROM "KitchenStation"
WHERE "tenantId" = 'ten_01PILOT'
ORDER BY "locationId", code;

-- How products are routed today, per location and station.
SELECT lp."locationId", COALESCE(ks.name, '(no station)') AS station, p.kind, COUNT(*) AS products
FROM "LocationProduct" lp
JOIN "Product" p ON p.id = lp."productId"
LEFT JOIN "KitchenStation" ks ON ks.id = lp."stationId"
WHERE lp."tenantId" = 'ten_01PILOT'
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;
```

**Stop and check with us if:** a location has no station named Main Kitchen, has more than one, or
the name is different (e.g. "Kitchen").

### Step 2: back up the current routing

```sql
CREATE TABLE "_bak_lp_station_20261205" AS
SELECT "tenantId", "locationId", "productId", "stationId"
FROM "LocationProduct"
WHERE "tenantId" = 'ten_01PILOT';
```

### Step 3: update (one transaction)

```sql
BEGIN;

UPDATE "LocationProduct" lp
SET "stationId" = ks.id,
    "updatedAt" = NOW()
FROM "KitchenStation" ks, "Product" p
WHERE lp."tenantId"   = 'ten_01PILOT'
  AND ks."tenantId"   = lp."tenantId"
  AND ks."locationId" = lp."locationId"
  AND ks.name         = 'Main Kitchen'      -- or ks.code = 'KIT', per step 1
  AND p.id            = lp."productId"
  AND p.kind          = 'ITEM'
  AND lp."stationId" IS DISTINCT FROM ks.id;

-- Check: at the changed locations, every ITEM must now be on Main Kitchen (expect 0 rows).
SELECT lp."locationId", lp."productId", lp."stationId"
FROM "LocationProduct" lp
JOIN "Product" p ON p.id = lp."productId"
JOIN "KitchenStation" ks
  ON ks."tenantId" = lp."tenantId" AND ks."locationId" = lp."locationId" AND ks.name = 'Main Kitchen'
WHERE lp."tenantId" = 'ten_01PILOT'
  AND p.kind = 'ITEM'
  AND lp."stationId" IS DISTINCT FROM ks.id;

COMMIT;   -- or ROLLBACK if the check returns rows or the update count is unexpected
```

Run it **outside service hours**, or between orders. A KOT that is already open keeps its station.
Only items sent after the update are affected.

### Rollback

```sql
UPDATE "LocationProduct" lp
SET "stationId" = b."stationId", "updatedAt" = NOW()
FROM "_bak_lp_station_20261205" b
WHERE lp."tenantId" = b."tenantId"
  AND lp."locationId" = b."locationId"
  AND lp."productId" = b."productId";
```

Drop the backup table after the client confirms (about a week).

## What changes for the client

- Every order prints **one KOT**, with food, drinks and short eats together.
- Items that had **no station** (e.g. bottled drinks, ready short eats) now print on the KOT too.
- **Dine-in before payment (A-328):** items with no station never blocked payment. Now every item
  does, so a dine-in sale must be sent with Add to Table / Send to kitchen before Cash / Pay. This
  only matters while "Send dine-in to the kitchen before payment" is on at the location.
- The **Bar / Beverages** station (and any other unused station) stays, with no products on it.
  The client can delete it in Settings → Printers & stations, or keep it.

## Things to watch

1. **New products start with no station.** `CatalogService` creates a `LocationProduct` with
   `stationId: dto.stationId ?? null` (`catalog.service.ts` ~L465). Products added later will print
   no KOT until someone picks Main Kitchen in Catalog → Location products. Tell the client, or ask
   for a follow-up: a per-location "default station for new products".
2. **Do not re-run `prisma/seed.ts` against production.** Its `LocationProduct` upsert for
   `ten_01PILOT` / `loc_MAIN` does `update: { stationId }` (`seed.ts` ~L537) and would put the old
   Main Kitchen / Bar / none routing back.
3. No migration, no deploy, no cache: the send-to-kitchen path reads `LocationProduct.stationId`
   each time, so the change takes effect on the next send.

## How to verify (after the update)

1. Read-only: re-run the step 1 routing query. Each changed location shows only `Main Kitchen` for
   `ITEM`.
2. At the till (client or support, not a test order in production unless the client agrees): a dine-in order
   with a kottu, a drink and a short eat → **Add to Table** prints **one** KOT listing all three.

Expected from the code: with every item on one station, `byStation` has a single entry, so each
send makes one KOT. (This was not tested live. Try it on the Dev tenant first if needed.)
