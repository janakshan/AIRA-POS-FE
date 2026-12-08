# P1-05 — Restaurant, KOT & Delivery

> Phase 1 subset of ../08-restaurant-and-kitchen.md (+ ../09-delivery.md). Full doc wins on any contradiction until Phase 1 is frozen.

| In for Phase 1                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Out for Phase 1                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Part A — Restaurant & kitchen (all 10 endpoints):** `GET /tables`, `POST /tables/:id/transfer`, `POST /orders/:id/send-kitchen`, `POST /orders/:id/bill`, `POST /orders/:id/release`, `GET /kots`, `GET /kots/:id`, `POST /kots/:id/start\|ready\|complete`. Shared tables (SET-001 `sharedTables`: `orders: TableOrder[]`, transfer `orderId`, `ORDER_REQUIRED`, `SAME_TABLE`, R-02a, T-08-02a, T-08-03a). `KotService.createKots` (used by P1-04 and Part B). | Table CRUD endpoints (none exist — tables are seeded, P1-12). The WebSocket gateway (Part A §9.6) stays an optional future item; polling is the Phase 1 mechanism. |
| **Part B — Delivery (all 5 endpoints):** `GET /deliveries`, `GET /deliveries/:id`, `GET /delivery-riders`, `POST /orders/:id/delivery-assign`, `POST /orders/:id/delivery-status`. `DeliveryStatusService` (used by P1-04 and Part A).                                                                                                                                                                                                                            | Rider cash settlement, failed-delivery state, zones, maps, customer notifications (already future in the source, A-280).                                           |
| Features on for Phase 1 tenants: `POS_RESTAURANT`, `KOT`, `TABLE_MANAGEMENT`, `DELIVERY` (and `HR`, so riders are real employees — P1-08).                                                                                                                                                                                                                                                                                                                        | Recipes: cancel-after-send dispositions post the product itself; `RESALE` creates a `PreparedItem` (P1-07). See the Part A R-13 Phase 1 note.                      |

Cross-references: `P1-NN` = another Phase 1 file (P1-04 = orders & sales, P1-07 = stock ledger, P1-08 = staff, P1-10 = settings, P1-12 = seed). Inside this file, "Part A" = restaurant & kitchen, "Part B" = delivery; a bare `§n` / `R-nn` / `T-…` refers to the part it appears in. Test IDs keep their source numbers (`T-08-…`, `T-09-…`).

---

# Part A — Restaurant & Kitchen (REST-001…007, KOT-001…004)

> Behaviour reference: `fe-reference/mocks/handlers/restaurant.ts` (+ `restaurant.test.ts`), the shared helpers `createKots`, `routedHere`, `freeTable`, `save` in `fe-reference/mocks/handlers/orders.ts`, and `fe-reference/mocks/delivery.ts`. Types: `fe-reference/types/order.ts` (`RestaurantTable`, `TransferTableRequest`, `Kot`, `KotListParams`, `SendToKitchenResponse`). Validation: `fe-reference/validation/order.ts` (`transferTableSchema`).
> Conventions are in **P1-01** and **P1-02**; the `Order` resource, order numbering (`DocumentSequence`), dispositions and stock effects are in **P1-04**; delivery status rules are in **Part B** of this file; kitchen stations (SET-008, P1-10) and the per-location product station (`LocationProduct.stationId`, CAT-005, P1-03) are owned by the settings/catalog modules.

---

## 1. Purpose & scope

Restaurant ordering uses the same POS screen and the same `Order` as retail, with an order type (A-226). This module adds:

- **Tables** (REST-001): a floor grid per location grouped by area; a table's state (FREE / OCCUPIED / BILLING) is **derived** from the open/held order(s) on it — never stored (A-227).
- **Shared tables** (SET-001 `sharedTables`, added 2026-10-19): when the business turns it on, several bills (orders) may be open on one dine-in table — different customers sharing it, each with their own bill. Off (default) = one open bill per table, as before.
- **Table transfer** (REST-004): move one of a table's bills to a free table (or any other table when tables are shared) with a manager PIN + reason; open kitchen tickets follow (A-231).
- **Send to kitchen** (KOT-001): every round sends each line's unsent quantity as **one KOT per kitchen station**; items without a station are marked sent without a ticket (A-228).
- **Table bill** (REST-007): print a pro-forma bill; the table shows "Bill printed" until the total changes or the order is closed (A-232).
- **Release** (REST-002): the waiter leaves the table; the order stays open, the terminal is free (A-233).
- **KOT board** (KOT-002…004): list tickets; kitchen staff move them NEW → PREPARING → READY → COMPLETED; CANCEL tickets are acknowledged straight from NEW (A-229, A-230).

**Endpoints (10):**

| #   | Method | Path                              |
| --- | ------ | --------------------------------- |
| 1   | GET    | `/api/v1/tables`                  |
| 2   | POST   | `/api/v1/tables/:id/transfer`     |
| 3   | POST   | `/api/v1/orders/:id/send-kitchen` |
| 4   | POST   | `/api/v1/orders/:id/bill`         |
| 5   | POST   | `/api/v1/orders/:id/release`      |
| 6   | GET    | `/api/v1/kots`                    |
| 7   | GET    | `/api/v1/kots/:id`                |
| 8   | POST   | `/api/v1/kots/:id/start`          |
| 9   | POST   | `/api/v1/kots/:id/ready`          |
| 10  | POST   | `/api/v1/kots/:id/complete`       |

KOT **creation** also happens from P1-04 (payment auto-send for takeaway/delivery; CANCEL tickets from item cancel / order cancel) and Part B (delivery status PREPARING) through the shared `KotService.createKots` defined here.

**Realtime.** The FE polls: KOT board every **5 s** (`KOTS_REFRESH_MS`), tables every **10 s** (`TABLES_REFRESH_MS`). No push is required for v1. See §9.6 for the recommended optional WebSocket gateway.

---

## 2. Feature gate & permissions

Guard building blocks (mock names):

- **seller** = `catalog.view` OR `pos.sale.create` (see P1-04 §2.1) — failure `403 FORBIDDEN {permission:'pos.sale.create'}`.
- **requireTableStaff** = feature `TABLE_MANAGEMENT` (else `403 FEATURE_NOT_ENABLED {feature:'TABLE_MANAGEMENT'}`), then `restaurant.table.manage` OR seller.
- **requireKitchenView** = feature `KOT` (else `403 FEATURE_NOT_ENABLED {feature:'KOT'}`), then `kot.view` OR seller.
- **KOT moves** = feature `KOT` + permission `kot.manage` (else `403 FORBIDDEN {permission:'kot.manage'}`).

All endpoints also require `X-Location-Id` (`@RequireLocation()`).

| Endpoint                        | Feature                                    | Permission                          | Sensitive action                                                        |
| ------------------------------- | ------------------------------------------ | ----------------------------------- | ----------------------------------------------------------------------- |
| `GET /tables`                   | `TABLE_MANAGEMENT`                         | `restaurant.table.manage` OR seller | —                                                                       |
| `POST /tables/:id/transfer`     | `TABLE_MANAGEMENT`                         | `restaurant.table.manage` OR seller | `restaurant.table.transfer` (employee perm `restaurant.table.transfer`) |
| `POST /orders/:id/send-kitchen` | `KOT` (checked **after** the seller check) | seller                              | —                                                                       |
| `POST /orders/:id/bill`         | — (none in the mock)                       | seller                              | —                                                                       |
| `POST /orders/:id/release`      | —                                          | seller                              | —                                                                       |
| `GET /kots`                     | `KOT`                                      | `kot.view` OR seller                | —                                                                       |
| `GET /kots/:id`                 | `KOT`                                      | `kot.view` OR seller                | —                                                                       |
| `POST /kots/:id/start`          | `KOT`                                      | `kot.manage`                        | —                                                                       |
| `POST /kots/:id/ready`          | `KOT`                                      | `kot.manage`                        | —                                                                       |
| `POST /kots/:id/complete`       | `KOT`                                      | `kot.manage`                        | —                                                                       |

Seeded roles: Waiter = `pos.sale.create`, `restaurant.table.manage`, `kot.view`, `catalog.view` (sees the board, cannot work it); Kitchen = `kot.view`, `kot.manage`, `inventory.view` (no seller rights → cannot read orders); Cashier = seller + `delivery.manage`; Manager/Owner = everything.

> **Decision for backend:** `POST /orders/:id/bill` has no feature gate in the mock. Recommend `@RequireFeature('POS_RESTAURANT')` is **not** added, to keep parity (any OPEN order can have a pro-forma bill); the FE only offers it for dine-in.

---

## 3. Data model (Prisma)

### 3.1 Enums

```prisma
enum KotKind {
  SEND     // new items for the kitchen
  CANCEL   // stop/cancel items already sent (red ticket)
}

enum KotStatus {
  NEW
  PREPARING
  READY
  COMPLETED  // served / picked up / acknowledged (CANCEL)
}

// PreparedDisposition (NOT_PREPARED | RESALE | WASTAGE | STAFF_MEAL) — defined in P1-04.
```

### 3.2 `RestaurantTable`

```prisma
model RestaurantTable {
  id          String   @id          // ULID ("tbl_T4" in the seed)
  tenantId    String
  locationId  String
  name        String                // "T4", unique per location
  area        String                // "Indoor" | "Outdoor" | "Bar" … free text grouping
  seats       Int
  sortOrder   Int      @default(0)  // display order (mock: insertion order)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  @@unique([tenantId, locationId, name])
  @@index([tenantId, locationId])
}
```

- There is **no stored status**: FREE/OCCUPIED/BILLING is derived (R-01).
- There are **no table-management endpoints** in the FE/mock (tables are seeded: Main has Indoor T1–T8 [T1–T4 2 seats, T5–T8 4 seats], Outdoor O1–O4 [4 seats], Bar B1–B3 [2 seats] — A-227). **Decision for backend:** provide seed/migration data or an admin-only CRUD later; not required by the FE.

### 3.3 `Kot` and `KotItem`

```prisma
model Kot {
  id           String     @id         // ULID ("kot_…")
  tenantId     String
  locationId   String
  number       String                 // "KOT-MAIN-000001" — DocumentSequence prefix "KOT-" (P1-04 §3.7)
  kind         KotKind
  orderId      String
  orderNumber  String                 // snapshot
  orderType    OrderType              // snapshot
  tableName    String?                // snapshot; updated on table transfer for non-COMPLETED tickets (API: table)
  stationId    String?                // KitchenStation id (always set in practice — see R-07)
  stationName  String                 // snapshot of the station name (falls back to stationId)
  status       KotStatus  @default(NEW)
  createdByUserId String
  createdByName   String               // API: createdBy
  createdAt    DateTime   @default(now())
  startedAt    DateTime?
  readyAt      DateTime?
  completedAt  DateTime?

  order  Order     @relation(fields: [orderId], references: [id])
  items  KotItem[]

  @@unique([tenantId, locationId, number])
  @@index([tenantId, locationId, status, createdAt])
  @@index([tenantId, locationId, stationId, status])
  @@index([tenantId, orderId])
}

model KotItem {
  id           String               @id
  tenantId     String
  kotId        String
  sortOrder    Int
  lineId       String               // OrderLine.id
  productId    String
  name         String               // line name snapshot
  quantity     Int
  note         String?              // the line's kitchen note at send time
  disposition  PreparedDisposition? // CANCEL tickets only

  kot Kot @relation(fields: [kotId], references: [id])

  @@index([tenantId, kotId])
}
```

API shape:

```ts
type KotStatus = 'NEW' | 'PREPARING' | 'READY' | 'COMPLETED';

interface Kot {
  id: string;
  number: string;
  kind: 'SEND' | 'CANCEL';
  orderId: string;
  orderNumber: string;
  orderType: 'RETAIL' | 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
  table: string | null;
  locationId: string;
  stationId: string | null;
  stationName: string;
  status: KotStatus;
  items: {
    lineId: string;
    productId: string;
    name: string;
    quantity: number;
    note?: string; // omitted when none
    disposition?: 'NOT_PREPARED' | 'RESALE' | 'WASTAGE' | 'STAFF_MEAL'; // CANCEL only
  }[];
  createdBy: string;
  createdAt: string;
  startedAt?: string;
  readyAt?: string;
  completedAt?: string;
}
```

### 3.4 Referenced (other modules)

- `KitchenStation { id, tenantId, locationId, code, name, printerName }` — SET-008 (A-306). Seed at Main: `st_01KITCHEN` "Main Kitchen" (printer "Kitchen Printer 1"), `st_01BAR` "Beverage Bar" (printer "Bar Printer"); Bakery: `st_01BAKCOUNTER` "Bakery Counter".
- `LocationProduct.stationId` (nullable) — CAT-005 (A-111). Seed at Main: hot/cold drinks → Bar; bakery & short eats → none; everything else → Main Kitchen.
- `Order` columns used here: `tableId`, `tableName`, `billPrintedAt`, `openedByDeviceId`, `OrderLine.sentQuantity`, `totals` (P1-04).

---

## 4. Endpoints

Common: `Authorization`, `X-Location-Id` (required), `X-Device-Id` (optional), `Accept-Language`. Common errors (401, missing location 400, `LOCATION_NOT_ALLOWED` 403) are not repeated.

### 4.1 `GET /api/v1/tables`

REST-001: tables at the current location with their live state.

**Guards:** requireTableStaff. **Query params:** none.

**Response `200`:** `RestaurantTable[]` (plain array, not paginated), in table display order (mock: seed insertion order — **Decision for backend:** `ORDER BY sortOrder, area, name`).

```ts
interface RestaurantTable {
  id: string;
  locationId: string;
  name: string;
  area: string;
  seats: number;
  /** FREE = no bills; BILLING = every bill printed; OCCUPIED otherwise. */
  status: 'FREE' | 'OCCUPIED' | 'BILLING';
  /** Open/held bills on the table, oldest first (several only when the table is shared). */
  orders: TableOrder[];
}

interface TableOrder {
  id: string;
  number: string;
  customerName: string | null; // order.customer?.name ?? null — labels the bill on a shared table
  total: Money; // order.totals.total
  itemCount: number; // order.totals.itemCount
  openedAt: string; // order.createdAt
  createdBy: string; // order.createdBy
  unsent: number; // items waiting for the kitchen (routed lines only)
  billPrinted: boolean; // order.billPrintedAt != null
}
```

> **Breaking change vs the first edition of this doc (2026-10-15):** the single `order: {…} | null` field is replaced by `orders: TableOrder[]` (empty array when free). The FE reads only `orders`.

Derivation per table (R-01):

- `orders` = the tenant's orders with `tableId = table.id` and `status ∈ {OPEN, HELD}`, sorted by `createdAt` ascending. At most one unless `tenant.sharedTables` (P1-04 R-04).
- `status` = `FREE` if `orders` is empty; `BILLING` if **every** order has `billPrintedAt` set; else `OCCUPIED`.
- `unsent` (per order) = Σ over order lines whose product is **routed** at this location (`LocationProduct.stationId` not null) of `max(0, quantity − sentQuantity)`.

```json
[
  {
    "id": "tbl_T1",
    "locationId": "loc_01MAIN",
    "name": "T1",
    "area": "Indoor",
    "seats": 2,
    "status": "FREE",
    "orders": []
  },
  {
    "id": "tbl_T4",
    "locationId": "loc_01MAIN",
    "name": "T4",
    "area": "Indoor",
    "seats": 2,
    "status": "OCCUPIED",
    "orders": [
      {
        "id": "01JB3A…",
        "number": "MAIN-000007",
        "customerName": null,
        "total": { "amount": 237600, "currency": "LKR" },
        "itemCount": 6,
        "openedAt": "2026-10-15T12:04:10.000Z",
        "createdBy": "Kasun Perera",
        "unsent": 3,
        "billPrinted": false
      }
    ]
  },
  {
    "id": "tbl_O1",
    "locationId": "loc_01MAIN",
    "name": "O1",
    "area": "Outdoor",
    "seats": 4,
    "status": "BILLING",
    "orders": [
      {
        "id": "01JB3B…",
        "number": "MAIN-000008",
        "customerName": "Nimal Silva",
        "total": { "amount": 412500, "currency": "LKR" },
        "itemCount": 4,
        "openedAt": "2026-10-15T11:40:00.000Z",
        "createdBy": "Fathima Rizvi",
        "unsent": 0,
        "billPrinted": true
      }
    ]
  },
  {
    "id": "tbl_B2",
    "locationId": "loc_01MAIN",
    "name": "B2",
    "area": "Bar",
    "seats": 4,
    "status": "OCCUPIED",
    "orders": [
      {
        "id": "01JB3C…",
        "number": "MAIN-000009",
        "customerName": null,
        "total": { "amount": 120000, "currency": "LKR" },
        "itemCount": 2,
        "openedAt": "2026-10-15T12:10:00.000Z",
        "createdBy": "Kasun Perera",
        "unsent": 0,
        "billPrinted": true
      },
      {
        "id": "01JB3D…",
        "number": "MAIN-000010",
        "customerName": null,
        "total": { "amount": 64000, "currency": "LKR" },
        "itemCount": 1,
        "openedAt": "2026-10-15T12:15:00.000Z",
        "createdBy": "Kasun Perera",
        "unsent": 1,
        "billPrinted": false
      }
    ]
  }
]
```

**Errors**

| Code                | HTTP | details                          | When                                         |
| ------------------- | ---- | -------------------------------- | -------------------------------------------- |
| FEATURE_NOT_ENABLED | 403  | `{feature:'TABLE_MANAGEMENT'}`   | tenant lacks the feature                     |
| FORBIDDEN           | 403  | `{permission:'pos.sale.create'}` | neither `restaurant.table.manage` nor seller |

**Side effects:** none. Read-only; one query joining tables ⟕ open orders ⟕ lines ⟕ location products (avoid N+1).

---

### 4.2 `POST /api/v1/tables/:id/transfer`

REST-004: move one open bill on table `:id` to another table (A-231). The target must be free, unless the business shares tables (`tenant.sharedTables`), in which case any other table at the location may take it.

**Guards:** requireTableStaff + sensitive action `restaurant.table.transfer`.

**Request body**

```ts
interface TransferTableRequest {
  toTableId: string;
  /** Which bill to move when the table has several (shared table). Optional when it has one. */
  orderId?: string;
  verification: { verificationId: string; reasonCode: string; reasonComment?: string };
}
```

Validation (`transferTableSchema`): `toTableId` string min 1; `orderId` optional string min 1; `verification` = `sensitiveActionSchema` (`reasonCode` → `validation.reasonRequired`, `reasonComment` max 500 → `validation.commentMax`).

**Processing (exact order)**

1. requireTableStaff.
2. Parse body → `400`.
3. Find the tenant's orders with `tableId = :id` and status OPEN/HELD (`onTable`) → none → `409 CONFLICT {reason:'TABLE_FREE'}` ("No open order on this table"). (Mock does not check `:id` exists or belongs to this location; an unknown id behaves the same.)
4. Pick the bill: no `orderId` and `onTable.length > 1` → `409 CONFLICT {reason:'ORDER_REQUIRED'}` ("Choose which bill to move"). `orderId` given → the order in `onTable` with that id, not found → `409 CONFLICT {reason:'TABLE_FREE'}` ("That bill is not on this table"). No `orderId` and one bill → that bill.
5. `toTableId === :id` → `409 CONFLICT {reason:'SAME_TABLE'}` ("The bill is already on this table").
6. `freeTable(toTableId)`: target must exist in tenant **at the current location** → else `400 {fieldErrors:{tableId:'validation.tableRequired'}}` (note: the key is `tableId`, not `toTableId`); if `tenant.sharedTables` → accepted as is; otherwise the target must have no OPEN/HELD order → else `409 CONFLICT {tableId: toTableId, reason:'TABLE_OCCUPIED'}`.
7. Consume the verification for `restaurant.table.transfer` (428 / 403 `EMPLOYEE_NOT_AUTHORIZED {permission:'restaurant.table.transfer'}` / 400 reason).
8. Update the order: `tableId = to.id`, `tableName = to.name`. Other bills on the source table stay where they are.
9. Every KOT of this order with `status ≠ COMPLETED` → `tableName = to.name`.
10. Audit `restaurant.table.transfer`: `entity:'order'`, `entityId: order.id`, `entityLabel: "<order number> · table <from name> → <to name>"`, `before: {table: <from name>}`, `after: {table: <to name>}`, `verified`.

**Response `200`:** the updated `Order` (P1-04 shape) with `table: {id, name}` of the new table.

**Errors**

| Code                    | HTTP | details                                                                    | When                                                                         |
| ----------------------- | ---- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| FEATURE_NOT_ENABLED     | 403  | `{feature:'TABLE_MANAGEMENT'}`                                             |                                                                              |
| FORBIDDEN               | 403  | `{permission:'pos.sale.create'}`                                           |                                                                              |
| VALIDATION_FAILED       | 400  | fieldErrors                                                                | body invalid                                                                 |
| CONFLICT                | 409  | `{reason:'TABLE_FREE'}`                                                    | no open/held order on the source table, or `orderId` is not one of its bills |
| CONFLICT                | 409  | `{reason:'ORDER_REQUIRED'}`                                                | source table has several bills and no `orderId` was sent                     |
| CONFLICT                | 409  | `{reason:'SAME_TABLE'}`                                                    | `toTableId` equals `:id`                                                     |
| VALIDATION_FAILED       | 400  | `{fieldErrors:{tableId:'validation.tableRequired'}}`                       | target unknown / other location                                              |
| CONFLICT                | 409  | `{tableId, reason:'TABLE_OCCUPIED'}`                                       | target busy and tables are not shared                                        |
| VERIFICATION_REQUIRED   | 428  | `{action:'restaurant.table.transfer', permission, reason?}`                | missing/expired/used/wrong action                                            |
| EMPLOYEE_NOT_AUTHORIZED | 403  | `{permission:'restaurant.table.transfer', employee}`                       | e.g. waiter PIN                                                              |
| VALIDATION_FAILED       | 400  | `{fieldErrors:{reasonCode:'validation.reasonRequired'}}` / `reasonComment` | reason not offered for transfer / OTHER without comment                      |

The stale-bill rule (P1-04 R-40) is unaffected (total unchanged), so a BILLING table stays BILLING at its new place.

**Transaction:** one transaction; lock the order. When tables are **not** shared, lock the target table row (`SELECT … FROM "RestaurantTable" WHERE id=? FOR UPDATE`) before the busy check so two transfers/creates can't both win (P1-04 §9.4 — the old partial unique index can't be used because sharing is a tenant setting).

---

### 4.3 `POST /api/v1/orders/:id/send-kitchen`

KOT-001: send everything not yet sent; one KOT per kitchen station; each round is a new KOT (A-228, A-235).

**Guards:** seller, then feature `KOT`. **Body:** none.

**Processing**

1. Load order at current location (404).
2. `status ∉ {OPEN, HELD}` → `409 CONFLICT {status}`.
3. `unsent` = lines with `quantity > sentQuantity` → items `{line, quantity: quantity − sentQuantity}`. Empty → `409 CONFLICT {reason:'NOTHING_TO_SEND'}`.
4. `kots = createKots(order, 'SEND', unsent)` (R-05…R-08). Lines without a station get **no** ticket but are still marked sent. If all unsent lines are unrouted, `kots = []` and the call still succeeds.
5. Every line: `sentQuantity = quantity`.
6. Delivery orders: delivery status → `PREPARING` (forward only — no-op if already at/after; history `by = user.displayName`) (Part B R-08).
7. Persist (stale-bill rule applies but totals don't change).
8. Audit `pos.order.send`: `entity:'order'`, `entityLabel: "<number>[ · <table name>] → kitchen · <name> ×<qty>, <name> ×<qty>"` (lists **all** unsent items, including unrouted ones), `before: null`, `after: {kots: ["<KOT number> (<station name>)", …]}`.

**Response `200`:**

```ts
interface SendToKitchenResponse {
  order: Order;
  kots: Kot[];
}
```

```json
{
  "order": {
    "id": "01JB3A…",
    "number": "MAIN-000007",
    "type": "DINE_IN",
    "table": { "id": "tbl_T4", "name": "T4" },
    "lines": [
      { "code": "K01", "quantity": 2, "sentQuantity": 2, "note": "Less spicy", "…": "…" },
      { "code": "D02", "quantity": 1, "sentQuantity": 1, "…": "…" },
      { "code": "S01", "quantity": 3, "sentQuantity": 3, "…": "…" }
    ],
    "…": "…"
  },
  "kots": [
    {
      "id": "01JB3C…",
      "number": "KOT-MAIN-000001",
      "kind": "SEND",
      "orderId": "01JB3A…",
      "orderNumber": "MAIN-000007",
      "orderType": "DINE_IN",
      "table": "T4",
      "locationId": "loc_01MAIN",
      "stationId": "st_01KITCHEN",
      "stationName": "Main Kitchen",
      "status": "NEW",
      "items": [
        {
          "lineId": "01JB3A…L1",
          "productId": "prd_01K01",
          "name": "Chicken Kottu",
          "quantity": 2,
          "note": "Less spicy"
        }
      ],
      "createdBy": "Kasun Perera",
      "createdAt": "2026-10-15T12:05:00.000Z"
    },
    {
      "id": "01JB3D…",
      "number": "KOT-MAIN-000002",
      "kind": "SEND",
      "orderId": "01JB3A…",
      "orderNumber": "MAIN-000007",
      "orderType": "DINE_IN",
      "table": "T4",
      "locationId": "loc_01MAIN",
      "stationId": "st_01BAR",
      "stationName": "Beverage Bar",
      "status": "NEW",
      "items": [
        { "lineId": "01JB3A…L2", "productId": "prd_01D02", "name": "Milk Tea", "quantity": 1 }
      ],
      "createdBy": "Kasun Perera",
      "createdAt": "2026-10-15T12:05:00.000Z"
    }
  ]
}
```

**Errors**

| Code                | HTTP | details                          | When                      |
| ------------------- | ---- | -------------------------------- | ------------------------- |
| FORBIDDEN           | 403  | `{permission:'pos.sale.create'}` | not a seller              |
| FEATURE_NOT_ENABLED | 403  | `{feature:'KOT'}`                |                           |
| NOT_FOUND           | 404  | —                                |                           |
| CONFLICT            | 409  | `{status}`                       | PAID / CANCELLED / VOIDED |
| CONFLICT            | 409  | `{reason:'NOTHING_TO_SEND'}`     | all lines already sent    |

Notes: no stock check, no stock movement (stock leaves at payment — A-245). The FE always saves (`PUT /orders/:id/lines` or `POST /orders`) right before calling this.

**Transaction:** one transaction (sequence numbers, KOT rows, line updates, delivery history, audit).

---

### 4.4 `POST /api/v1/orders/:id/bill`

REST-007: print the table bill before payment; the table shows BILLING (A-232).

**Guards:** seller. **Body:** none.

**Processing**

1. Load order (404). `status ≠ 'OPEN'` → `409 CONFLICT {status}` (HELD is refused).
2. `billPrintedAt = now` (re-printing just refreshes the timestamp).
3. Audit `pos.order.bill`: `entityLabel: "<number>[ · <table name>] bill · <formatted total>"`, `before: null`, `after: {total: Money}`.

**Response `200`:** `Order` (with `billPrintedAt`). The FE then calls `GET /orders/:id/receipt` (P1-04) which returns `copy: 'BILL'`, and may call `POST /orders/:id/receipt/print` (P1-04) which returns `{printer, copy:'BILL'}` without counting/auditing.

**Errors:** `404`; `409 {status}` when not OPEN.

**Side effects:** `billPrintedAt`; audit. `billPrintedAt` is cleared automatically by any later save that changes `totals.total.amount` (P1-04 R-40). Paying, cancelling or voiding frees the table regardless (status leaves OPEN/HELD).

---

### 4.5 `POST /api/v1/orders/:id/release`

REST-002 / A-233: the waiter leaves the table; the order stays open on the table and the terminal is free for another table.

**Guards:** seller. **Body:** none.

**Processing:** load order (404); `openedByDeviceId = null`; persist. **No** status check, **no** device check, **no** audit.

**Response `200`:** `Order`.

**Errors:** `404`.

> **Decision for backend:** the mock lets any device release any order in any status. Recommended hardening (FE-compatible): only change `openedByDeviceId` when status is OPEN/HELD (otherwise return the order unchanged). Do not 409 — the FE fires this in the background after clearing the till and only toasts errors.

---

### 4.6 `GET /api/v1/kots`

KOT-001/003 tickets for the kitchen board at the current location, **oldest first**.

**Guards:** requireKitchenView.

**Query params**

| Param              | Type              | Default | Rule                                                                                                 |
| ------------------ | ----------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `status`           | `KotStatus`       | —       | exact match                                                                                          |
| `stationId`        | string            | —       | exact match                                                                                          |
| `includeCompleted` | `'true'` \| other | false   | only the literal string `true` includes COMPLETED tickets; otherwise `status ≠ COMPLETED` is applied |

Note: `status=COMPLETED` without `includeCompleted=true` returns an empty list (both filters apply).

Sort: `createdAt ASC`. **Response `200`:** `Kot[]` (plain array, not paginated).

> **Decision for backend:** with `includeCompleted=true` the list grows without bound. Recommend limiting completed tickets to the current business day (tenant time zone) or the last 200; the FE uses `includeCompleted` only for a "recent" view.

**Errors:** `403 FEATURE_NOT_ENABLED {feature:'KOT'}`; `403 FORBIDDEN {permission:'pos.sale.create'}` (no `kot.view` and not a seller).

---

### 4.7 `GET /api/v1/kots/:id`

**Guards:** requireKitchenView. **Response `200`:** `Kot`. **Errors:** `404 NOT_FOUND` ("KOT not found") when not in tenant at the current location; feature/permission as 4.6.

---

### 4.8 `POST /api/v1/kots/:id/start`

### 4.9 `POST /api/v1/kots/:id/ready`

### 4.10 `POST /api/v1/kots/:id/complete`

KOT-003 lifecycle moves (A-229). **Body:** none. **Response `200`:** the updated `Kot`.

**Guards & check order (`moveKot`):** feature `KOT` → permission `kot.manage` → load KOT (404) → transition check.
_Exception (mock quirk):_ `complete` loads the KOT (404) **before** the feature/permission checks because it needs `kind` to pick the allowed source states. **Decision for backend:** check feature/permission first for all three (a 404 vs 403 ordering difference only).

| Endpoint                 | Allowed from                  | To          | Timestamp set       |
| ------------------------ | ----------------------------- | ----------- | ------------------- |
| `start`                  | `NEW` (any kind)              | `PREPARING` | `startedAt = now`   |
| `ready`                  | `NEW`, `PREPARING` (any kind) | `READY`     | `readyAt = now`     |
| `complete` (kind SEND)   | `READY`                       | `COMPLETED` | `completedAt = now` |
| `complete` (kind CANCEL) | `NEW`, `PREPARING`, `READY`   | `COMPLETED` | `completedAt = now` |

Illegal → `409 CONFLICT {status: <current status>}` ("KOT is <status>").

**Delivery side effect (both `ready` and `complete`):** if the KOT's order is a DELIVERY order and **every** `SEND` KOT of that order is now READY or COMPLETED → the order's delivery status moves forward to `READY` (forward only, history `by: 'Kitchen'`), and the order is saved (Part B R-08).

**Audit:** none (the mock does not audit KOT moves). **Decision for backend:** optional audit `kot.start|ready|complete` — not required by the FE.

**Errors**

| Code                | HTTP | details                     | When                                                 |
| ------------------- | ---- | --------------------------- | ---------------------------------------------------- |
| FEATURE_NOT_ENABLED | 403  | `{feature:'KOT'}`           |                                                      |
| FORBIDDEN           | 403  | `{permission:'kot.manage'}` | e.g. waiter                                          |
| NOT_FOUND           | 404  | —                           | not at this location                                 |
| CONFLICT            | 409  | `{status}`                  | illegal transition (e.g. complete a NEW SEND ticket) |

**Transaction:** one transaction (`UPDATE "Kot" SET status=… WHERE id=? AND status = ANY(?)` — 0 rows → reload and 409), plus the delivery update.

---

## 5. Business rules

**R-01 Table state is derived (A-227).** FREE (no OPEN/HELD order), OCCUPIED (at least one bill not printed), BILLING (every bill on the table has `billPrintedAt`). Paying, cancelling or voiding a bill removes it from the table; the table is FREE once its last bill is closed (A-232). One open order per table unless the business shares tables (P1-04 R-04).

**R-02 Dine-in needs a free table** at the current location (P1-04 R-03) — or any table at the location when `tenant.sharedTables` is on. The table is fixed at save; it moves only via transfer (A-226, A-231).

**R-02a Shared tables (SET-001 `sharedTables`).** Off by default. On: several OPEN/HELD bills may sit on one table; `GET /tables` lists them oldest first; each bill is sent to the kitchen, billed, paid and transferred on its own; transfer must name the bill (`orderId`) when the table has more than one. Turning the setting off does not touch bills already open — it only stops new bills joining a busy table (and transfers onto one).

**R-03 Transfer (A-231).** Manager PIN for `restaurant.table.transfer` + reason (seeded reasons for it: `CUSTOMER_REQUEST`, `MANAGER_INSTRUCTION`, `OTHER`). Open (non-COMPLETED) KOTs of the order follow the order (their `table` changes). Completed tickets keep the old table name.

**R-04 Routing (A-111).** An item is **routed** at a location when its `LocationProduct.stationId` is set. Only routed items produce KOT items, count as `unsent` on the table card, and need a disposition when cancelled after sending (P1-04 R-23).

**R-05 One KOT per station per round (A-228).** `createKots(order, kind, items)` groups items by their station (in first-seen order of the input), creates one ticket per station, and skips items with no station. Each ticket gets its own number from the location's `KOT-` sequence (allocated in station order), so round 1 at Main with Kottu + Milk Tea + Fish Bun yields `KOT-MAIN-000001` (Main Kitchen) and `KOT-MAIN-000002` (Beverage Bar), and the next round starts at `000003`. CANCEL tickets use the same sequence.

**R-06 Ticket content.** Snapshot of `orderNumber`, `orderType`, `table` (table name or null), `stationName` (station name, falling back to the station id), each item's `lineId`, `productId`, line `name`, the quantity of **this round**, the line `note` (A-235, ≤120 chars) and, for CANCEL tickets, the `disposition`. `status = NEW`, `createdBy = user display name`.

**R-07 Sent quantities.** Sending marks **every** line `sentQuantity = quantity`, routed or not, so `quantity > sentQuantity` means "added since the last round". Later additions go in a new KOT.

**R-08 KOT creation triggers.**

- `POST /orders/:id/send-kitchen` (SEND).
- Payment of TAKEAWAY/DELIVERY orders with the `KOT` feature (SEND; P1-04 R-22, A-234).
- Delivery status moved to PREPARING or later while the order is OPEN/HELD (SEND; Part B).
- Item cancel with sent units (CANCEL, one item with disposition; P1-04 §4.7).
- Order cancel with sent units (CANCEL, one ticket per station, all sent routed lines with `quantity = sentQuantity`, one disposition; P1-04 §4.8, A-230).

**R-09 KOT lifecycle (A-229).** NEW → PREPARING → READY → COMPLETED for SEND tickets (READY can be reached straight from NEW; COMPLETED only from READY). CANCEL tickets are acknowledged straight to COMPLETED from NEW/PREPARING/READY (A-230). Only `kot.manage` moves tickets; waiters see the board read-only. The board shows active tickets (non-COMPLETED) oldest first; tickets waiting ≥ 15 min are flagged late **by the FE** (A-229; no server field).

**R-10 Delivery readiness.** A delivery order becomes READY once all its SEND tickets are READY/COMPLETED (kitchen-driven, forward only). Conversely, the dispatcher marking a delivery READY/OUT_FOR_DELIVERY/DELIVERED forces its SEND tickets to READY/COMPLETED (Part B).

**R-11 Bill (A-232).** Only OPEN orders; doesn't count as the receipt's first print; becomes stale when the total changes (P1-04 R-40).

**R-12 Release (A-233).** Clears `openedByDeviceId`; the order stays OPEN on the table; another terminal can then resume it (P1-04 §4.5).

**R-13 No stock effect.** Sending, bills, transfers and KOT moves never move stock; only payment, dispositions, voids and returns do (P1-04).

> **Phase 1:** there are no recipes, so the dispositions carried on CANCEL tickets are applied by P1-04 R-23 through `StockService` (P1-07) on the product itself: `NOT_PREPARED` → no movement; `WASTAGE` / `STAFF_MEAL` → `WASTAGE|STAFF_MEAL −n` of the product; `RESALE` → creates a `PreparedItem` in the 4-hour resale queue (P1-07, `StockService.postPreparedDisposition`), and the next sale of that product consumes available prepared plates first (P1-04 R-20/R-21). Nothing in this module changes: `KotItem.disposition` is stored and shown exactly as above.

---

## 6. State machines

### 6.1 KOT

```mermaid
stateDiagram-v2
    [*] --> NEW: createKots (SEND or CANCEL)
    NEW --> PREPARING: POST /kots/:id/start
    NEW --> READY: POST /kots/:id/ready
    PREPARING --> READY: POST /kots/:id/ready
    READY --> COMPLETED: POST /kots/:id/complete
    NEW --> COMPLETED: complete (CANCEL only)
    PREPARING --> COMPLETED: complete (CANCEL only)
    NEW --> READY: delivery status READY (SEND, dispatcher)
    PREPARING --> READY: delivery status READY (SEND, dispatcher)
    NEW --> COMPLETED: delivery OUT_FOR_DELIVERY / DELIVERED (SEND)
    PREPARING --> COMPLETED: delivery OUT_FOR_DELIVERY / DELIVERED (SEND)
    READY --> COMPLETED: delivery OUT_FOR_DELIVERY / DELIVERED (SEND)
    COMPLETED --> [*]
```

| From                  | Event                                          | To                                  | Kind   | Illegal →                                       |
| --------------------- | ---------------------------------------------- | ----------------------------------- | ------ | ----------------------------------------------- |
| NEW                   | start                                          | PREPARING                           | any    | from PREPARING/READY/COMPLETED → `409 {status}` |
| NEW, PREPARING        | ready                                          | READY                               | any    | from READY/COMPLETED → `409 {status}`           |
| READY                 | complete                                       | COMPLETED                           | SEND   | from NEW/PREPARING/COMPLETED → `409 {status}`   |
| NEW, PREPARING, READY | complete                                       | COMPLETED                           | CANCEL | from COMPLETED → `409 {status}`                 |
| non-COMPLETED         | delivery → READY (Part B)                      | READY (skips tickets already READY) | SEND   | — (system move)                                 |
| non-COMPLETED         | delivery → OUT_FOR_DELIVERY/DELIVERED (Part B) | COMPLETED                           | SEND   | — (system move)                                 |

System moves (from Part B) set `readyAt` / `completedAt` but not `startedAt`.

### 6.2 Table (derived)

```mermaid
stateDiagram-v2
    [*] --> FREE
    FREE --> OCCUPIED: POST /orders type=DINE_IN tableId (OPEN or HELD)
    OCCUPIED --> BILLING: POST /orders/:id/bill
    BILLING --> OCCUPIED: a bill's total changes (stale bill) / new bill joins (shared)
    BILLING --> BILLING: bill again
    OCCUPIED --> OCCUPIED: new bill joins / one bill closes, others remain (shared)
    OCCUPIED --> FREE: last bill paid / cancelled / transferred away
    BILLING --> FREE: last bill paid / cancelled / transferred away
    FREE --> OCCUPIED: transfer in
```

With shared tables, OCCUPIED → BILLING happens only when the **last** unprinted bill is billed; paying one bill on a BILLING table leaves it BILLING while the others are all printed.

---

## 7. Sensitive actions used

| Action code                 | Employee permission         | Endpoint                    | Reasons offered (seed)                                           |
| --------------------------- | --------------------------- | --------------------------- | ---------------------------------------------------------------- |
| `restaurant.table.transfer` | `restaurant.table.transfer` | `POST /tables/:id/transfer` | `CUSTOMER_REQUEST`, `MANAGER_INSTRUCTION`, `OTHER` (comment ≥ 3) |

Item/order cancellations with dispositions that create CANCEL tickets use `pos.item.quantity.decrease`, `pos.item.remove`, `pos.order.cancel` (P1-04 §7).

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/restaurant.test.ts`)

Fixtures: Pilot tenant, Main Restaurant (`loc_01MAIN`, code MAIN), device `dev_01`. Users: `waiter@pilot.demo` (Kasun Perera, PIN 4444), `cashier@pilot.demo` (Fathima Rizvi), `manager@pilot.demo` (Suresh Kumar, PIN 2222), `kitchen@pilot.demo` (no device), `owner@pilot.demo`; Demo Grocery `cashier@grocery.demo` at `loc_02TOWN` (features `POS_RETAIL`, `INVENTORY` only). `ROUND_1` = Chicken Kottu ×2 note "Less spicy" (→ Main Kitchen), Milk Tea ×1 (→ Beverage Bar), Fish Bun ×3 (no station). `dineIn(table)` = `POST /orders {lines: ROUND_1, adjustmentIds:[], status:'OPEN', type:'DINE_IN', tableId}`.

### REST-001 tables

**T-08-01 Lists tables by area and derives their state from open orders.**

- Given waiter at Main, when `GET /tables`, then 15 tables, areas `{Indoor, Outdoor, Bar}`, all `FREE`.
- When `dineIn('tbl_T4')`, then the order has `type 'DINE_IN'`, `table {id:'tbl_T4', name:'T4'}`, sentQuantities `[0,0,0]`; `GET /tables` → T4 `{status:'OCCUPIED', orders:[{id, itemCount:6, unsent:3, billPrinted:false}]}` (Fish Bun has no station: only Kottu ×2 + Milk Tea ×1 are unsent).
- When `dineIn('tbl_T4')` again, then `409 CONFLICT {reason:'TABLE_OCCUPIED'}`.
- When `POST /orders` with `type:'DINE_IN'` and no `tableId`, then `400 VALIDATION_FAILED`.

**T-08-02 Prints the bill (BILLING), and paying frees the table.**

- Given cashier and `dineIn('tbl_O1')`, when `POST /orders/:id/bill`, then table O1 `status 'BILLING'`.
- When `GET /orders/:id/receipt`, then `{copy:'BILL', orderType:'DINE_IN', table:'O1'}`.
- When paid CASH tendered 500000, then O1 `{status:'FREE', orders:[]}`.

**T-08-02a Keeps several bills on a shared table, freeing it once every bill is paid.**

- Given cashier and the tenant's `sharedTables = true`, when `dineIn('tbl_O1')` twice (first, second), then O1 `status 'OCCUPIED'` and `orders.map(id) = [first.id, second.id]`.
- When `POST /orders/:first/bill`, then O1 is still `OCCUPIED`; when `POST /orders/:second/bill`, then O1 is `BILLING`.
- When `first` is paid (CASH 500000), then O1 `{status:'BILLING', orders:[{id: second.id}]}`; when `second` is paid, then O1 `{status:'FREE', orders:[]}`.

**T-08-03 Transfers a table with a manager PIN, and the kitchen tickets follow.**

- Given waiter, `dineIn('tbl_T1')` sent to the kitchen (2 KOTs), and `dineIn('tbl_T2')`,
- When the waiter PIN (4444) is verified for `restaurant.table.transfer`, then `403 EMPLOYEE_NOT_AUTHORIZED`.
- When transferring T1 → T2 with manager PIN, then `409 {reason:'TABLE_OCCUPIED'}`.
- When transferring T1 → `tbl_B1` with manager PIN, reason `CUSTOMER_REQUEST`, then `order.table = {id:'tbl_B1', name:'B1'}`; T1 is FREE; B1's `orders.map(id)` is `[order.id]`; the order's KOTs' `table` values are `['B1','B1']`.
- Then (owner) the newest `restaurant.table.transfer` audit has `entityLabel` containing `'T1 → B1'` and `employee.fullName 'Suresh Kumar'`.

**T-08-03a Moves one bill off a shared table, onto a table that already has one.**

- Given waiter, `sharedTables = true`, `a = dineIn('tbl_T1')`, `b = dineIn('tbl_T1')`, `c = dineIn('tbl_T2')`; manager PIN 2222 + reason `CUSTOMER_REQUEST` for each call.
- When transferring T1 → T2 without `orderId`, then `409 CONFLICT {reason:'ORDER_REQUIRED'}`.
- When transferring T1 → T1 with `orderId: b.id`, then `409 {reason:'SAME_TABLE'}`.
- When transferring T1 → T2 with `orderId: b.id`, then the order `{id: b.id, table:{id:'tbl_T2', name:'T2'}}`; T1 `orders = [a]`; T2 `orders = [b, c]` (oldest first: b was opened before c).

### KOT

**T-08-04 One KOT per station; each round only the new items.**

- Given waiter and `dineIn()` (T4), when `POST /orders/:id/send-kitchen`, then lines `[['K01',2],['D02',1],['S01',3]]` (code, sentQuantity) and kots `[['Main Kitchen', [['Chicken Kottu',2,'Less spicy']]], ['Beverage Bar', [['Milk Tea',1,undefined]]]]`; `kots[0]` = `{number:'KOT-MAIN-000001', kind:'SEND', orderType:'DINE_IN', table:'T4', status:'NEW', createdBy:'Kasun Perera'}`.
- When sending again, then `409 CONFLICT {reason:'NOTHING_TO_SEND'}`.
- When `PUT /orders/:id/lines` with Kottu 3 (others unchanged), then T4 `order.unsent = 1`; sending again returns exactly 1 KOT `{number:'KOT-MAIN-000003', items:[{name:'Chicken Kottu', quantity:1}]}`.

**T-08-05 NEW → PREPARING → READY → COMPLETED for kitchen staff only.**

- Given waiter sent `dineIn()`; when the waiter calls `POST /kots/:kitchenKot/start`, then `403 FORBIDDEN`.
- Given kitchen user (no device), when `GET /kots?stationId=st_01KITCHEN`, then ids = `[kitchenKot]`.
- When `complete` on the NEW ticket, then `409 CONFLICT`.
- When `start`, then `{status:'PREPARING', startedAt:<string>}`; `ready` → `READY`; `complete` → `COMPLETED`.
- Then `GET /kots` does not contain it; `GET /kots?includeCompleted=true` does.

**T-08-06 Cancelling sent food needs a disposition and sends a CANCEL ticket (SCN-004).**

- Given waiter sent `dineIn()`; when cancelling 1 Kottu (manager PIN `pos.item.quantity.decrease`, reason CUSTOMER_CHANGED) **without** disposition, then `400 VALIDATION_FAILED`.
- When cancelling 1 Kottu with `disposition:'STAFF_MEAL'`, then the Kottu line is `{quantity:1, sentQuantity:1}`; `GET /kots` contains a `kind:'CANCEL'` ticket `{stationName:'Main Kitchen', items:[{name:'Chicken Kottu', quantity:1, disposition:'STAFF_MEAL'}]}`.
- When `PUT /lines` adds Cheese Kottu ×1 (unsent) and it is removed with manager PIN `pos.item.remove` (no disposition), then there is still exactly 1 CANCEL ticket. Fish Bun still has `sentQuantity 3`.
- Given kitchen user, when `complete` on the CANCEL ticket (status NEW), then `COMPLETED`.

**T-08-07 Cancelling a whole order with sent food needs one disposition (A-230).**

- Given waiter sent `dineIn()` and cancelled 1 Fish Bun (no station → no disposition needed),
- When `POST /orders/:id/cancel` (manager PIN `pos.order.cancel`, reason CUSTOMER_CANCELLED) without disposition, then `400 VALIDATION_FAILED`.
- When cancelling with `disposition:'WASTAGE'`, then `status 'CANCELLED'`; the CANCEL tickets' items are exactly `[['Chicken Kottu',2,'WASTAGE'], ['Milk Tea',1,'WASTAGE']]` (2 items in total, no Fish Bun).

### Takeaway and delivery

**T-08-08 Delivery needs an address, becomes PREPARING when sent and READY when the kitchen is done.**

- Given cashier, when `POST /orders {…ROUND_1, type:'DELIVERY'}` without `delivery`, then `400 VALIDATION_FAILED`.
- When created with `delivery {address:'12 Galle Road, Colombo 3', phone:'0771234567'}`, then `delivery {status:'NEW', phone:'0771234567'}`.
- When a DELIVERY order is created for `cus_03` with address `'7 Hill Street, Kandy'`, then `GET /customers/cus_03` → `deliveryAddress '7 Hill Street, Kandy'`.
- When the first delivery order is sent to the kitchen, then `order.delivery.status 'PREPARING'`, and every KOT has `orderType 'DELIVERY'`, `table null`.
- Given kitchen user marks `kots[0]` ready, then (cashier) delivery status is still `PREPARING`; when `kots[1]` is marked ready, then delivery status is `READY`.
- When `POST /orders/:id/delivery-status {status:'PREPARING'}`, then `409 CONFLICT` (forward only).
- When `{status:'OUT_FOR_DELIVERY'}` without a rider, then `409 {reason:'RIDER_REQUIRED'}`; after `POST /orders/:id/delivery-assign {riderId:'emp_10'}` the same request succeeds with `delivery.status 'OUT_FOR_DELIVERY'`.

**T-08-09 Takeaway sends to the kitchen without a table; retail stays retail.**

- When cashier creates `{…ROUND_1, type:'TAKEAWAY'}`, then `{type:'TAKEAWAY', table:null, delivery:null}`; sending it returns 2 KOTs.
- Given another TAKEAWAY order (unsent), when paid by CARD, then every line has `sentQuantity = quantity` and `GET /kots` has 2 tickets for it.
- When an order is created with no `type`, then `type 'RETAIL'`.

**T-08-10 Off for tenants without the restaurant features.**

- Given `cashier@grocery.demo` at `loc_02TOWN`, when `GET /tables`, then `403 FEATURE_NOT_ENABLED`; when `GET /kots`, then `403 FEATURE_NOT_ENABLED`.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/restaurant/
  restaurant.module.ts
  tables.controller.ts           // GET /tables, POST /tables/:id/transfer
  tables.service.ts              // listWithState, transfer, freeTable (shared with orders)
  kitchen.controller.ts          // POST /orders/:id/send-kitchen | /bill | /release
  kitchen.service.ts             // sendToKitchen, bill, release
  kots.controller.ts             // GET /kots, GET /kots/:id, POST /kots/:id/start|ready|complete
  kots.service.ts                // createKots (exported), routedHere (exported), move
  dto/
    transfer-table.dto.ts
    list-kots.query.ts
  mappers/kot.mapper.ts, table.mapper.ts
  kots.gateway.ts                // optional, see 9.6
```

Route ownership: `/orders/:id/send-kitchen|bill|release` live in the restaurant module's controller (they are restaurant actions) but call `OrdersRepository` from P1-04. Avoid a circular Nest import by having `OrdersModule` export `OrdersRepository`/`OrderTypeService`, and `RestaurantModule` export `KotService`; use `forwardRef` where P1-04's payment needs `KotService.createKots`.

### 9.2 Cross-module dependencies

| Needs                                                          | From                               | For                                             |
| -------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------- |
| `OrdersRepository.loadScoped/update`, stale-bill save, `toApi` | orders (P1-04)                     | send, bill, release, transfer                   |
| `DocumentSequence` (`KOT-` prefix)                             | orders (P1-04)                     | KOT numbers                                     |
| `DeliveryStatusService.advance(order, status, by)`             | delivery (Part B)                  | PREPARING on send, READY when all tickets ready |
| `SensitiveActionService.consume`                               | auth / audit (P1-02)               | transfer                                        |
| `AuditService.record`                                          | audit (P1-02)                      | transfer, send, bill                            |
| `LocationProduct.stationId`, `KitchenStation`                  | catalog (P1-03) / settings (P1-10) | routing, station names                          |

### 9.3 `createKots` pseudo-code

```ts
async createKots(tx: Tx, ctx: Ctx, order: OrderRow, kind: 'SEND' | 'CANCEL',
                 items: { line: OrderLineRow; quantity: number; disposition?: PreparedDisposition }[]): Promise<KotApi[]> {
  const stationOf = await this.catalog.stationsFor(tx, ctx.tenantId, ctx.locationId, items.map(i => i.line.productId)); // Map<productId, stationId|null>
  const byStation = new Map<string, typeof items>();           // insertion order = first-seen station
  for (const item of items) {
    const stationId = stationOf.get(item.line.productId);
    if (!stationId) continue;                                  // not routed: no ticket
    byStation.set(stationId, [...(byStation.get(stationId) ?? []), item]);
  }
  const stations = await this.settings.kitchenStations(tx, ctx.tenantId, [...byStation.keys()]);
  const out: KotApi[] = [];
  for (const [stationId, group] of byStation) {
    const number = await this.numbering.next(tx, ctx, 'KOT-');  // KOT-MAIN-000001
    const kot = await tx.kot.create({ data: {
      id: ulid(), tenantId: ctx.tenantId, locationId: ctx.locationId, number, kind,
      orderId: order.id, orderNumber: order.number, orderType: order.type, tableName: order.tableName ?? null,
      stationId, stationName: stations.get(stationId)?.name ?? stationId, status: 'NEW',
      createdByUserId: ctx.userId, createdByName: ctx.userDisplayName,
      items: { create: group.map(({ line, quantity, disposition }, i) => ({
        id: ulid(), tenantId: ctx.tenantId, sortOrder: i, lineId: line.id, productId: line.productId,
        name: line.name, quantity, note: line.note ?? null, disposition: disposition ?? null })) },
    }, include: { items: true } });
    out.push(toKotApi(kot));
  }
  return out;
}
```

### 9.4 `moveKot` pseudo-code

```ts
const FROM = {
  start:    () => ['NEW'],
  ready:    () => ['NEW', 'PREPARING'],
  complete: (k: Kot) => (k.kind === 'CANCEL' ? ['NEW', 'PREPARING', 'READY'] : ['READY']),
} as const;
const TO = { start: 'PREPARING', ready: 'READY', complete: 'COMPLETED' } as const;
const STAMP = { start: 'startedAt', ready: 'readyAt', complete: 'completedAt' } as const;

async move(ctx: Ctx, id: string, op: 'start' | 'ready' | 'complete') {
  return this.prisma.$transaction(async (tx) => {
    const kot = await this.findScoped(tx, ctx, id);                     // 404
    const allowed = FROM[op](kot);
    if (!allowed.includes(kot.status)) throw conflict(`KOT is ${kot.status}`, { status: kot.status });
    const updated = await tx.kot.update({ where: { id }, data: { status: TO[op], [STAMP[op]]: new Date() }, include: { items: true } });
    if (TO[op] === 'READY' || TO[op] === 'COMPLETED') {
      const order = await tx.order.findUnique({ where: { id: kot.orderId }, include: { delivery: true } });
      if (order?.type === 'DELIVERY') {
        const sends = await tx.kot.findMany({ where: { orderId: order.id, kind: 'SEND' } });
        if (sends.every(k => k.status === 'READY' || k.status === 'COMPLETED'))
          await this.delivery.advance(tx, ctx, order, 'READY', 'Kitchen');   // forward only, history by 'Kitchen'
      }
    }
    return toKotApi(updated);
  });
}
```

### 9.5 Tables list query

```sql
SELECT t.*, o.id AS order_id, o.number, o."totalAmount", o.totals->>'itemCount' AS item_count,
       o."createdAt" AS opened_at, o."createdByName", o."billPrintedAt",
       o."customerName", COALESCE((SELECT SUM(GREATEST(0, l.quantity - l."sentQuantity"))
                 FROM "OrderLine" l JOIN "LocationProduct" lp
                   ON lp."productId" = l."productId" AND lp."locationId" = t."locationId" AND lp."tenantId" = t."tenantId"
                 WHERE l."orderId" = o.id AND lp."stationId" IS NOT NULL), 0) AS unsent
FROM "RestaurantTable" t
LEFT JOIN "Order" o ON o."tenantId" = t."tenantId" AND o."tableId" = t.id AND o.status IN ('OPEN','HELD')
WHERE t."tenantId" = $1 AND t."locationId" = $2
ORDER BY t."sortOrder", t.area, t.name, o."createdAt";
```

Group the rows by table in the mapper: a table yields one row per open bill (or one row with null order columns when free). `status`: no bills → FREE; all `billPrintedAt` set → BILLING; else OCCUPIED. Customer name comes from the order's customer snapshot (P1-04 `Order.customer`).

### 9.6 Recommended optional WebSocket gateway (future)

The FE polls `GET /kots` every 5 s and `GET /tables` every 10 s; this is sufficient for v1. For a later release, add a Socket.IO gateway (`@WebSocketGateway({ namespace: '/kitchen' })`):

- Auth with the same JWT on connect; join room `tenant:{tenantId}:location:{locationId}` (and optionally `station:{stationId}`), validating location access as `@RequireLocation()` does.
- Emit after commit: `kot.created` (full `Kot`), `kot.updated` (full `Kot`), `table.updated` (`RestaurantTable` for the affected table ids: create/sync/pay/cancel/bill/transfer/release).
- Use the transactional outbox pattern (or emit in an `afterCommit` hook) so clients never see uncommitted state; keep polling as the fallback. No FE change is needed until the FE subscribes.

### 9.7 Ambiguities summary (Decisions for backend)

1. Table display order (insertion order in the mock) — add `sortOrder` (§4.1).
2. No table CRUD endpoints — seed only (§3.2).
3. Transfer: unknown source table id → `TABLE_FREE`; target error key is `tableId`; same table → `SAME_TABLE` (checked before the target lookup) (§4.2).
4. `bill` has no feature gate (§2).
5. `release` has no status/device check and no audit (§4.5).
6. `includeCompleted=true` unbounded (§4.6).
7. `complete` checks 404 before 403 (§4.10).
8. KOT moves not audited (§4.10).

---

# Part B — Delivery (DEL-001…004, FLOW-DEL-001)

> Behaviour reference: `fe-reference/mocks/handlers/delivery.ts` (+ `delivery.test.ts`), `fe-reference/mocks/delivery.ts` (`DELIVERY_FLOW`, `isForward`, `withDeliveryStatus`), `fe-reference/mocks/db/delivery-seed.ts`, and the shared `payOrder` / `createKots` in `fe-reference/mocks/handlers/orders.ts`. Types: `fe-reference/types/order.ts` (`OrderDelivery`, `DeliveryStatus`, `DeliveryStatusRequest`, `DeliveryAssignRequest`, `DeliveryRider`, `DeliveryListParams`). Validation: `fe-reference/validation/order.ts` (`deliverySchema`, `deliveryStatusSchema`, `deliveryAssignSchema`).
> Conventions are in **P1-01** and **P1-02**. The `Order` resource, payment (`payOrder`), cancellation and stock are in **P1-04** (stock ledger in **P1-07**); KOTs are in **Part A** of this file. Status: **prototype model, to be finalised after approval** (A-278).

---

## 1. Purpose & scope

A delivery is a `DELIVERY` order (created by `POST /orders` with `type:'DELIVERY'` and `delivery {address, phone, instructions?}` — P1-04 §4.3) that carries a **delivery sub-record** with its own status, rider and timeline (A-278):

- statuses `NEW → CONFIRMED → PREPARING → READY → OUT_FOR_DELIVERY → DELIVERED`, plus `CANCELLED` reached only through order cancel (P1-04 §4.8);
- every status change is recorded on a timeline `{status, at, by}` (DEL-002);
- the **counter dispatches** (`delivery.manage`): confirm, send to the kitchen (PREPARING sends anything unsent), mark ready, assign a rider (A-279);
- **riders** (`delivery.deliver`) see only their own deliveries and can only take them out and mark them delivered, collecting cash or card at the door if unpaid — which pays the order through the normal POS payment (A-279, A-280);
- the delivery charge is the location's `DELIVERY` charge adjustment on the order (Rs 250 at Main) and appears in `totals.charges` (A-278).

**Endpoints (5):**

| #   | Method | Path                                 |
| --- | ------ | ------------------------------------ |
| 1   | GET    | `/api/v1/deliveries`                 |
| 2   | GET    | `/api/v1/deliveries/:id`             |
| 3   | GET    | `/api/v1/delivery-riders`            |
| 4   | POST   | `/api/v1/orders/:id/delivery-assign` |
| 5   | POST   | `/api/v1/orders/:id/delivery-status` |

Other places that change a delivery's status: `POST /orders/:id/send-kitchen` (→ PREPARING, Part A), payment of a DELIVERY order with auto-send (→ PREPARING, P1-04), KOT ready/complete when all SEND tickets are ready (→ READY, `by:'Kitchen'`, Part A), order cancel (→ CANCELLED, forced, P1-04).

**Realtime:** the FE polls deliveries and riders every **30 s**. No push needed.

Not in scope / future (A-280): rider cash settlement, failed-delivery state, zones, maps, customer notifications (SMS TBD), assigning riders from other locations.

---

## 2. Feature gate & permissions

**`deliveryContext`** (applied to all five endpoints):

1. Location required (`@RequireLocation()`).
2. Feature `DELIVERY` → else `403 FEATURE_NOT_ENABLED {feature:'DELIVERY'}`.
3. Caller must hold `delivery.manage` (**dispatcher**) or `delivery.deliver` (**rider**) → else `403 FORBIDDEN {permission:'delivery.manage'}`.
4. `dispatcher = has('delivery.manage')`; `riderId = has('delivery.deliver') ? tenantUser.employeeId ?? null : null`. A user with both is treated as a dispatcher (full access).

| Endpoint                           | Feature    | Permission                                                        | Rider restrictions                                            |
| ---------------------------------- | ---------- | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| `GET /deliveries`                  | `DELIVERY` | `delivery.manage` or `delivery.deliver`                           | rider sees only orders with `riderId = own employeeId`        |
| `GET /deliveries/:id`              | `DELIVERY` | `delivery.manage` or `delivery.deliver`                           | rider: own only, else `403 {reason:'NOT_ASSIGNED'}`           |
| `GET /delivery-riders`             | `DELIVERY` | `delivery.manage` or `delivery.deliver`                           | —                                                             |
| `POST /orders/:id/delivery-assign` | `DELIVERY` | **`delivery.manage`** (else `403 {permission:'delivery.manage'}`) | riders refused                                                |
| `POST /orders/:id/delivery-status` | `DELIVERY` | `delivery.manage` or `delivery.deliver`                           | rider: only `OUT_FOR_DELIVERY` / `DELIVERED`, own orders only |

Seeded roles (A-279): Cashier, Manager, Owner have `delivery.manage`; the **Delivery Rider** role has `dashboard.view` + `delivery.deliver` (demo `rider@pilot.demo`, Sameera Bandara, employee `emp_10`, PIN 8888). Waiters have neither (→ 403). Creating the delivery order itself uses the P1-04 seller guard + features `POS_RESTAURANT` + `DELIVERY`.

---

## 3. Data model (Prisma)

### 3.1 Enum

```prisma
enum DeliveryStatus {
  NEW
  CONFIRMED
  PREPARING
  READY
  OUT_FOR_DELIVERY
  DELIVERED
  CANCELLED
}
```

The forward flow is the ordered list `DELIVERY_FLOW = [NEW, CONFIRMED, PREPARING, READY, OUT_FOR_DELIVERY, DELIVERED]`; `CANCELLED` is **not** in it (index −1).

### 3.2 `OrderDelivery` (1:1 with `Order`)

```prisma
model OrderDelivery {
  orderId       String          @id              // = Order.id (DELIVERY orders only)
  tenantId      String
  locationId    String                           // denormalised from Order for list queries
  address       String          @db.VarChar(200)
  phone         String          @db.VarChar(20)  // as typed (not normalised in the mock)
  instructions  String?         @db.VarChar(200)
  status        DeliveryStatus  @default(NEW)
  riderId       String?                          // Employee id
  riderName     String?                          // snapshot of Employee.fullName at assignment
  assignedAt    DateTime?
  updatedAt     DateTime        @updatedAt

  order    Order                 @relation(fields: [orderId], references: [id])
  history  DeliveryStatusEvent[]

  @@index([tenantId, locationId, status])
  @@index([tenantId, locationId, riderId, status])
}

model DeliveryStatusEvent {
  id         String         @id                  // ULID
  tenantId   String
  orderId    String
  status     DeliveryStatus
  at         DateTime       @default(now())
  byName     String                              // user display name, or "Kitchen" for kitchen-driven READY
  byUserId   String?                             // null for system ("Kitchen")
  seq        Int                                 // order of events within the delivery

  delivery OrderDelivery @relation(fields: [orderId], references: [orderId])

  @@index([tenantId, orderId, seq])
}
```

API shape (embedded in `Order.delivery`):

```ts
interface OrderDelivery {
  address: string;
  phone: string;
  instructions?: string; // omitted when empty
  status: DeliveryStatus;
  riderId?: string; // omitted until assigned
  riderName?: string;
  assignedAt?: string;
  history?: { status: DeliveryStatus; at: string; by: string }[]; // oldest first; always present for new orders
}
```

Rider records are **Employees** (staff module, P1-08): `{ id, code, fullName, phone, isActive, locationIds[] }`, linked to a tenant user (sign-in) whose roles give the permissions (A-300). No delivery-specific rider table.

> **Phase 1:** the `Employee` table and its endpoints (`/staff/employees`) ship in Phase 1 (P1-08, feature `HR` on), so riders are real employees exactly as above. Attendance/roster do not exist in Phase 1 and play no part in the riders list.

### 3.3 `DeliveryRider` (computed response)

```ts
interface DeliveryRider {
  id: string; // employee id
  code: string; // employee code
  fullName: string;
  phone: string | null;
  active: number; // assigned deliveries in NEW, CONFIRMED, PREPARING, READY or OUT_FOR_DELIVERY
  outNow: number; // assigned deliveries in OUT_FOR_DELIVERY
}
```

---

## 4. Endpoints

Common: `Authorization`, `X-Location-Id` (required), `X-Device-Id` (optional — riders typically have none), `Accept-Language`. Common errors (401, missing location 400, `LOCATION_NOT_ALLOWED` 403, `FEATURE_NOT_ENABLED {feature:'DELIVERY'}` 403, `FORBIDDEN {permission:'delivery.manage'}` 403 when the caller has neither delivery permission) apply to all and are not repeated.

### 4.1 `GET /api/v1/deliveries`

DEL-001: a day's delivery orders at the current location; open deliveries always show.

**Query params**

| Param     | Type             | Default                               | Rule                                                                                                                                     |
| --------- | ---------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `date`    | `YYYY-MM-DD`     | today (server local date in the mock) | include orders whose `createdAt` local date = `date`, **plus every active delivery** (status not DELIVERED/CANCELLED) regardless of date |
| `status`  | `DeliveryStatus` | —                                     | `delivery.status = status`                                                                                                               |
| `riderId` | string           | —                                     | `delivery.riderId = riderId`                                                                                                             |

Filters, in order: tenant + current location + `type = 'DELIVERY'` + has delivery → (date match OR active) → if not dispatcher: `delivery.riderId = own employeeId` (a rider without an employee link sees nothing) → `status` → `riderId`. Sort `createdAt ASC`.

> **Decision for backend:** "local date" / "today" must use the tenant time zone (SET-001, A-303), not the server's. Invalid `date` strings simply match nothing in the mock; recommend `400 {fieldErrors:{date:'validation.invalid'}}`.

**Response `200`:** `Order[]` (full P1-04 `Order` objects, plain array, not paginated).

```json
[
  {
    "id": "ord_del_4",
    "number": "PH-MAIN-0004",
    "type": "DELIVERY",
    "status": "OPEN",
    "table": null,
    "locationId": "loc_01MAIN",
    "deviceId": null,
    "openedByDeviceId": null,
    "customer": { "id": "cus_08", "name": "Priyanka Rajapaksha", "phone": "+94788901234" },
    "delivery": {
      "address": "Flat 4B, Marine Drive Apartments, Wellawatte",
      "phone": "+94788901234",
      "instructions": "Gate code 2468",
      "status": "OUT_FOR_DELIVERY",
      "riderId": "emp_10",
      "riderName": "Sameera Bandara",
      "assignedAt": "2026-10-15T11:58:00.000Z",
      "history": [
        { "status": "NEW", "at": "2026-10-15T11:20:00.000Z", "by": "Fathima Rizvi" },
        { "status": "CONFIRMED", "at": "2026-10-15T11:28:00.000Z", "by": "Fathima Rizvi" },
        { "status": "PREPARING", "at": "2026-10-15T11:36:00.000Z", "by": "Fathima Rizvi" },
        { "status": "READY", "at": "2026-10-15T11:58:00.000Z", "by": "Kitchen" },
        { "status": "OUT_FOR_DELIVERY", "at": "2026-10-15T12:02:00.000Z", "by": "Sameera Bandara" }
      ]
    },
    "lines": [
      { "code": "K01", "name": "Chicken Kottu", "quantity": 1, "sentQuantity": 1, "…": "…" },
      { "code": "S03", "name": "Chicken Roll", "quantity": 2, "sentQuantity": 2, "…": "…" }
    ],
    "adjustments": [
      {
        "id": "adj_del_4",
        "kind": "CHARGE",
        "scope": "ORDER",
        "mode": "FIXED",
        "value": 25000,
        "chargeCode": "DELIVERY",
        "label": "Delivery",
        "status": "ACTIVE",
        "…": "…"
      }
    ],
    "totals": {
      "charges": [
        {
          "id": "adj_del_4",
          "code": "DELIVERY",
          "label": "Delivery",
          "amount": { "amount": 25000, "currency": "LKR" }
        }
      ],
      "…": "…"
    },
    "payments": [],
    "returns": [],
    "createdBy": "Fathima Rizvi",
    "createdAt": "2026-10-15T11:20:00.000Z"
  }
]
```

**Side effects:** none.

---

### 4.2 `GET /api/v1/deliveries/:id`

DEL-002: one delivery (a rider only their own).

**Processing:** deliveryContext → load order by id at current location (`404 NOT_FOUND`) → `order.delivery` null → `404 NOT_FOUND` ("Not a delivery order") → rider ownership (R-03).

**Response `200`:** `Order`.

| Code      | HTTP | details                   | When                                                                                           |
| --------- | ---- | ------------------------- | ---------------------------------------------------------------------------------------------- |
| NOT_FOUND | 404  | —                         | no order at this location, or the order has no delivery                                        |
| FORBIDDEN | 403  | `{reason:'NOT_ASSIGNED'}` | rider (non-dispatcher) and `delivery.riderId ≠ own employeeId` (or rider has no employee link) |

---

### 4.3 `GET /api/v1/delivery-riders`

DEL-003: riders at this location and what they're carrying.

**Riders** = employees of the tenant where:

- `isActive = true`,
- `locationIds` includes the current location,
- their linked sign-in (tenant user, status not INACTIVE) has `delivery.deliver` **and not** `delivery.manage` (dispatchers aren't listed as riders — A-279). An employee without an active linked sign-in has no permissions (A-002) and is never a rider.

Counts are over **all** delivery orders at the location (any date):

- `active` = deliveries assigned to the rider with status in `NEW, CONFIRMED, PREPARING, READY, OUT_FOR_DELIVERY`;
- `outNow` = those in `OUT_FOR_DELIVERY`.

Order: employee list order (mock: seed order). **Decision for backend:** `ORDER BY fullName`.

**Response `200`:** `DeliveryRider[]`

```json
[
  {
    "id": "emp_10",
    "code": "E010",
    "fullName": "Sameera Bandara",
    "phone": "+94771112233",
    "active": 2,
    "outNow": 1
  }
]
```

(`code`/`phone` values illustrative.)

Any caller passing deliveryContext (dispatcher or rider) may call it.

---

### 4.4 `POST /api/v1/orders/:id/delivery-assign`

DEL-003: assign or reassign a rider, until the order leaves the shop.

**Request body**

```ts
interface DeliveryAssignRequest {
  riderId: string;
}
```

Validation (`deliveryAssignSchema`): `riderId` string min 1 → `validation.riderRequired`.

**Processing (exact order)**

1. deliveryContext; caller must be a dispatcher → else `403 FORBIDDEN {permission:'delivery.manage'}`.
2. Load order at current location (404).
3. No delivery → `409 CONFLICT {type: order.type}` ("Not a delivery order").
4. `isForward(delivery.status, 'OUT_FOR_DELIVERY')` must be true, i.e. current status index < index of OUT_FOR_DELIVERY → else `409 CONFLICT {status: delivery.status}`.
5. Parse body → 400.
6. `riderId` must be in the location's rider list (§4.3) → else `400 VALIDATION_FAILED {fieldErrors:{riderId:'validation.riderRequired'}}` ("Not a rider here").
7. `before = delivery.riderName ?? null`; set `riderId`, `riderName = rider.fullName`, `assignedAt = now`.
8. Audit `delivery.assign`: `entity:'order'`, `entityId: order.id`, `entityLabel: "<number> → <rider name>[ (was <previous rider name>)]"`, `before: {rider: <previous name> | null}`, `after: {rider: <new name>}`.

Notes:

- **Mock quirk:** `CANCELLED` has index −1, so `isForward(CANCELLED, OUT_FOR_DELIVERY)` is true and a cancelled delivery can be (re)assigned. **Decision for backend:** also reject `delivery.status = CANCELLED` (and order status CANCELLED/VOIDED) with `409 {status}`. The FE never offers it.
- Order status (OPEN/PAID) is not checked — paid deliveries can be assigned.
- No status change, no history entry.

**Response `200`:** `Order`.

**Errors**

| Code              | HTTP | details                                              | When                                           |
| ----------------- | ---- | ---------------------------------------------------- | ---------------------------------------------- |
| FORBIDDEN         | 403  | `{permission:'delivery.manage'}`                     | rider / non-dispatcher                         |
| NOT_FOUND         | 404  | —                                                    |                                                |
| CONFLICT          | 409  | `{type}`                                             | not a delivery order                           |
| CONFLICT          | 409  | `{status}`                                           | already OUT_FOR_DELIVERY or DELIVERED          |
| VALIDATION_FAILED | 400  | `{fieldErrors:{riderId:'validation.riderRequired'}}` | empty riderId, or not a rider at this location |

**Transaction:** one transaction (update + audit).

---

### 4.5 `POST /api/v1/orders/:id/delivery-status`

DEL-004: move a delivery forward. PREPARING sends anything not yet sent to the kitchen; OUT_FOR_DELIVERY needs a rider; DELIVERED needs the order paid — or payment collected now. Cancelling goes through order cancel.

**Request body**

```ts
interface DeliveryStatusRequest {
  status:
    'NEW' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  /** DEL-004 collect on delivery (the order must be paid to be Delivered). */
  payment?: { method: 'CASH' | 'CARD'; tendered?: Money };
}
```

Validation (`deliveryStatusSchema`): `status` enum; `payment.method` `'CASH' | 'CARD'`; `payment.tendered` = `moneySchema` (int > 0, currency enum), optional.

**Processing (exact order — tests depend on it)**

1. deliveryContext.
2. Load order at current location (404).
3. No delivery → `409 CONFLICT {type}`.
4. Parse body → 400.
5. `from = delivery.status`, `to = status`. If `to === 'CANCELLED'` **or** `!isForward(from, to)` → `409 CONFLICT {from, to}` ("Can't move from X to Y"). Skipping steps is allowed (e.g. NEW → READY).
6. If not dispatcher and `to ∉ {OUT_FOR_DELIVERY, DELIVERED}` → `403 FORBIDDEN {permission:'delivery.manage'}`.
7. Rider ownership (non-dispatcher): `delivery.riderId` must equal own employeeId → else `403 FORBIDDEN {reason:'NOT_ASSIGNED'}`.
8. If `index(to) ≥ index(OUT_FOR_DELIVERY)` and no `riderId` → `409 CONFLICT {reason:'RIDER_REQUIRED'}` ("Assign a rider first").
9. If order `status ∈ {CANCELLED, VOIDED}` → `409 CONFLICT {status}`. _(A cancelled delivery has `from = CANCELLED` (index −1), which passes step 5 for any target; this step is what refuses it.)_
10. **Collect on delivery:** if `to === 'DELIVERED'` and order status ≠ PAID:
    - no `payment` → `409 CONFLICT {reason:'PAYMENT_REQUIRED'}` ("Collect payment first");
    - else `payOrder(ctx, order, {method, tendered?})` — the full P1-04 payment (requires order status OPEN → a HELD order gives `409 {status}`; method enabled; CASH tendered ≥ total → `400 tenderedShort`; CARD simulated auth; stock re-check `409 OUT_OF_STOCK`; stock movements; customer `lastOrderAt`; audit `pos.order.pay`). Payment `createdBy` = the caller (e.g. the rider). Since the order is DELIVERY, `payOrder` auto-sends any unsent items to the kitchen (with `KOT` feature) and advances to PREPARING (no-op when already later).
    - If the order is already PAID, a supplied `payment` is ignored.
11. **Kitchen send on PREPARING or later:** if `index(to) ≥ index(PREPARING)` and the tenant has `KOT` and the order (after step 10) is OPEN or HELD and some line has `quantity > sentQuantity` → `createKots(order, 'SEND', unsent)` (Part A) and set every line `sentQuantity = quantity`. (If the order is PAID, nothing is sent here.)
12. Set delivery `status = to` and append history `{status: to, at: now, by: user.displayName}` (forward-only helper; only the **target** status is recorded when steps are skipped).
13. Persist.
14. **Dispatcher overrides the kitchen:** if `index(to) ≥ index(READY)`, for every `SEND` KOT of the order that is not COMPLETED:
    - `to = READY` → set `READY`, `readyAt = now` (tickets already READY untouched);
    - `to = OUT_FOR_DELIVERY | DELIVERED` → set `COMPLETED`, `completedAt = now`.
15. Audit `pos.delivery.status`: `entity:'order'`, `entityLabel: "<number> delivery <from> → <to>[ · paid <method lower-case> at the door]"` (suffix when a payment was supplied and the order was not already paid), `before: {status: from}`, `after: {status: to}`.

**Response `200`:** `Order` (if paid at the door: `status 'PAID'`, new SALE payment, `paidAt`).

Example request (rider at the door):

```json
{
  "status": "DELIVERED",
  "payment": { "method": "CASH", "tendered": { "amount": 500000, "currency": "LKR" } }
}
```

**Errors**

| Code              | HTTP | details                                                                                   | When                                                  |
| ----------------- | ---- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| NOT_FOUND         | 404  | —                                                                                         | order not at this location                            |
| CONFLICT          | 409  | `{type}`                                                                                  | not a delivery order                                  |
| VALIDATION_FAILED | 400  | fieldErrors                                                                               | body invalid                                          |
| CONFLICT          | 409  | `{from, to}`                                                                              | `to` is CANCELLED or not forward of `from`            |
| FORBIDDEN         | 403  | `{permission:'delivery.manage'}`                                                          | rider asking for NEW/CONFIRMED/PREPARING/READY        |
| FORBIDDEN         | 403  | `{reason:'NOT_ASSIGNED'}`                                                                 | rider, not their delivery                             |
| CONFLICT          | 409  | `{reason:'RIDER_REQUIRED'}`                                                               | OUT_FOR_DELIVERY/DELIVERED with no rider              |
| CONFLICT          | 409  | `{status}`                                                                                | order CANCELLED/VOIDED (also from `payOrder` if HELD) |
| CONFLICT          | 409  | `{reason:'PAYMENT_REQUIRED'}`                                                             | DELIVERED, unpaid, no payment                         |
| VALIDATION_FAILED | 400  | `{fieldErrors:{tendered:'validation.tenderedShort'}}` / `{method:'validation.methodOff'}` | from `payOrder`                                       |
| CONFLICT          | 409  | `{reason:'OUT_OF_STOCK', items}`                                                          | from `payOrder`                                       |

**Side effects:** delivery status + history; optional payment (P1-04 side effects incl. stock); optional SEND KOTs and line `sentQuantity`; KOT status overrides; audit `pos.delivery.status` (and `pos.order.pay` when paid here).

**Transaction:** one transaction for everything above (payment, stock, KOTs, delivery, audits).

---

## 5. Business rules

**R-01 A delivery is an order (A-278).** Created by `POST /orders` with `type:'DELIVERY'`: needs features `POS_RESTAURANT` + `DELIVERY`, `delivery.address` (5–200 chars, `validation.addressRequired`), `delivery.phone` (9–20 chars, `validation.phoneInvalid`), optional `instructions` (≤200). Initial `status:'NEW'`, `history:[{status:'NEW', at, by: creator}]`. The customer's delivery address is remembered (P1-04 R-12, A-236). The delivery charge is a normal `CHARGE`/`DELIVERY` sale adjustment attached by the POS (A-298). On `PUT /orders/:id/lines`, a supplied `delivery` merges address/phone/instructions into the existing record (status, rider, history kept).

**R-02 Forward only (A-234, A-278).** `isForward(from, to) = index(to) > index(from)` over `DELIVERY_FLOW`. Every automatic or manual move goes forward; skipping is allowed; moving to the same status is refused. `CANCELLED` is reached only via order cancel (P1-04 §4.8), which forces it (even from OUT_FOR_DELIVERY) and records it in history. Nothing leaves CANCELLED (the order-status check refuses it). DELIVERED is terminal.

**R-03 Rider scoping (A-279).** A rider (has `delivery.deliver`, not `delivery.manage`) sees only deliveries with `riderId = own employeeId`, may only set `OUT_FOR_DELIVERY` and `DELIVERED`, only on their own deliveries, and cannot assign. Dispatchers can do everything. A rider is identified by the `employeeId` linked to their sign-in.

**R-04 Riders list (A-279).** Active employees working at the location whose sign-in can deliver but not dispatch.

**R-05 Assignment (A-280).** A rider can be assigned/changed while the delivery is before OUT_FOR_DELIVERY. Audited `delivery.assign` with the previous rider.

**R-06 Rider required (A-280).** OUT_FOR_DELIVERY and DELIVERED require an assigned rider (`409 RIDER_REQUIRED`).

**R-07 Paid before delivered (A-280).** DELIVERED requires the order PAID, or `payment` (CASH/CARD only) collected in the same call through the standard P1-04 payment — stock moves at that moment. Riders have no device, so rider cash doesn't count in any counter drawer (A-280, P1-04 §9.5).

> **Phase 1:** "stock moves" = `StockService` (P1-07): `assertCanSell` re-check (`409 OUT_OF_STOCK`), then `SALE −qty` of each sold product (available `PreparedItem` plates consumed first). There is never an active recipe, so no ingredient consumption is posted. T-09-02's "Chicken Kottu on-hand is 2 lower" holds as written.

**R-08 Kitchen integration (A-234, A-279).**

- PREPARING (or any later target) sends anything unsent to the kitchen as SEND KOTs (if `KOT` feature and the order is still unpaid OPEN/HELD).
- `POST /orders/:id/send-kitchen` and payment auto-send also move the delivery to PREPARING (forward only).
- When the kitchen marks the last SEND ticket READY/COMPLETED, the delivery becomes READY with history `by:'Kitchen'` (Part A R-10).
- When the dispatcher marks READY, open SEND tickets become READY; OUT_FOR_DELIVERY/DELIVERED complete them ("the dispatcher's word wins").

**R-09 Timeline (DEL-002).** Every status change appends `{status, at, by}`; `by` = the acting user's display name, or `"Kitchen"` for kitchen-driven READY. Assignment does not add a history entry.

**R-10 Day view (DEL-001).** The list shows the selected day's deliveries plus every still-active delivery from earlier days.

**R-11 Numbering.** Deliveries created through the POS use the normal invoice sequence (`MAIN-000001`, P1-04 R-05). The seed's phone orders use `PH-MAIN-0001…0006` (4 digits) so POS numbers still start at 000001 — seed-only, no `PH-` sequence is needed.

**R-12 Sales history quick button.** The POS sales-history quick status button stops at READY; dispatching happens on the Deliveries screen (A-280). Server rules are the same for both.

---

## 6. State machine

```mermaid
stateDiagram-v2
    [*] --> NEW: POST /orders type=DELIVERY
    NEW --> CONFIRMED: delivery-status (dispatcher)
    NEW --> PREPARING: delivery-status / send-kitchen / pay auto-send
    CONFIRMED --> PREPARING: delivery-status (dispatcher) / send-kitchen / pay auto-send
    PREPARING --> READY: delivery-status (dispatcher) / all SEND KOTs ready (Kitchen)
    READY --> OUT_FOR_DELIVERY: delivery-status (dispatcher or own rider; rider required)
    OUT_FOR_DELIVERY --> DELIVERED: delivery-status (paid or payment collected)
    NEW --> CANCELLED: POST /orders/:id/cancel (forced)
    CONFIRMED --> CANCELLED: order cancel
    PREPARING --> CANCELLED: order cancel
    READY --> CANCELLED: order cancel
    OUT_FOR_DELIVERY --> CANCELLED: order cancel (if unpaid)
    DELIVERED --> [*]
    CANCELLED --> [*]
```

(Any forward skip, e.g. NEW → READY or CONFIRMED → OUT_FOR_DELIVERY, is also allowed via `delivery-status`, subject to the rider/payment guards.)

| From                                       | To               | Who                                                 | Guards                            | Side effects                              |
| ------------------------------------------ | ---------------- | --------------------------------------------------- | --------------------------------- | ----------------------------------------- |
| NEW                                        | CONFIRMED        | dispatcher                                          | —                                 | history                                   |
| NEW/CONFIRMED                              | PREPARING        | dispatcher; or system (send-kitchen, pay auto-send) | —                                 | unsent → SEND KOTs (KOT feature, unpaid)  |
| ≤PREPARING                                 | READY            | dispatcher; or Kitchen                              | —                                 | open SEND KOTs → READY (dispatcher)       |
| ≤READY                                     | OUT_FOR_DELIVERY | dispatcher or assigned rider                        | rider assigned                    | open SEND KOTs → COMPLETED                |
| ≤OUT_FOR_DELIVERY                          | DELIVERED        | dispatcher or assigned rider                        | rider assigned; paid or `payment` | payment + stock (P1-04); KOTs → COMPLETED |
| any non-DELIVERED (order unpaid OPEN/HELD) | CANCELLED        | order cancel (PIN `pos.order.cancel`)               | P1-04 §4.8                        | forced; history                           |

Illegal transitions:

| Attempt                                                           | Error                                |
| ----------------------------------------------------------------- | ------------------------------------ |
| backwards or same status, or `to = CANCELLED` via delivery-status | `409 {from, to}`                     |
| any move on a CANCELLED/VOIDED order                              | `409 {status}`                       |
| OUT_FOR_DELIVERY/DELIVERED without rider                          | `409 {reason:'RIDER_REQUIRED'}`      |
| DELIVERED unpaid without payment                                  | `409 {reason:'PAYMENT_REQUIRED'}`    |
| rider → NEW/CONFIRMED/PREPARING/READY                             | `403 {permission:'delivery.manage'}` |
| rider on someone else's delivery                                  | `403 {reason:'NOT_ASSIGNED'}`        |
| assign at/after OUT_FOR_DELIVERY                                  | `409 {status}`                       |

Order cancel is only possible while the order is OPEN/HELD (P1-04), so a delivered (paid) order can't be cancelled; a paid-but-undelivered delivery can only be voided (P1-04 §4.9), which does **not** change the delivery status. **Decision for backend:** on void of a DELIVERY order, also force the delivery to CANCELLED (FE-compatible; the mock leaves it unchanged).

---

## 7. Sensitive actions used

None directly. Cancelling a delivery = order cancel with `pos.order.cancel` (P1-04 §7). Collecting payment at the door needs no PIN.

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/delivery.test.ts`)

Fixtures (seed, A-278…A-280): Main Restaurant `loc_01MAIN`, DELIVERY charge Rs 250 (`25000`). Seeded phone orders (created by dispatcher "Fathima Rizvi", `deviceId null`, one Rs 250 DELIVERY charge each):

- `PH-MAIN-0001` NEW, unpaid (cus_05; Chicken Kottu ×2, Iced Coffee ×2);
- `PH-MAIN-0002` CONFIRMED, unpaid (cus_06; Cheese Kottu ×1, Fish Bun ×4);
- `PH-MAIN-0003` READY, paid CARD, rider Sameera;
- `PH-MAIN-0004` OUT_FOR_DELIVERY, unpaid (cash on delivery), rider Sameera, instructions "Gate code 2468";
- `PH-MAIN-0005/0006` DELIVERED earlier today.
  Rider `emp_10` Sameera Bandara (`rider@pilot.demo`, no device). Cashier `cashier@pilot.demo` (dispatcher), waiter, Demo Grocery owner at `loc_02TOWN` with `dev_06`.

**T-09-01 Lists today's deliveries with charge, rider and timeline (DEL-001, SCN-009).**

- Given cashier, when `GET /deliveries`, then the statuses include `NEW, CONFIRMED, READY, OUT_FOR_DELIVERY, DELIVERED`.
- The OUT_FOR_DELIVERY one is `{status:'OPEN', delivery:{riderName:'Sameera Bandara', instructions:'Gate code 2468'}}`, `totals.charges[0] = {code:'DELIVERY', amount:{amount:25000}}`, history statuses `['NEW','CONFIRMED','PREPARING','READY','OUT_FOR_DELIVERY']`.
- When `GET /delivery-riders`, then exactly `[{id:'emp_10', fullName:'Sameera Bandara', outNow:1, …}]`.

**T-09-02 Confirms, sends to the kitchen, assigns, and collects at the door (FLOW-DEL-001).**

- Given cashier and `PH-MAIN-0001` (NEW),
- When `delivery-status {status:'CONFIRMED'}`, then `delivery.status 'CONFIRMED'`.
- When `{status:'PREPARING'}`, then every line has `sentQuantity = quantity` and `GET /kots` contains a ticket for the order.
- When `{status:'READY'}`, then OK.
- When `{status:'OUT_FOR_DELIVERY'}` with no rider, then `409 {reason:'RIDER_REQUIRED'}`.
- When `delivery-assign {riderId:'emp_10'}`, then `delivery {riderId:'emp_10', riderName:'Sameera Bandara'}`.
- Record Chicken Kottu on-hand at Main.
- Given the rider (no device), when `{status:'OUT_FOR_DELIVERY'}`, then OK; when `{status:'DELIVERED'}` without payment, then `409 {reason:'PAYMENT_REQUIRED'}`.
- When `{status:'DELIVERED', payment:{method:'CASH', tendered:{amount:500000, currency:'LKR'}}}`, then the order is `{status:'PAID', delivery:{status:'DELIVERED'}}`, `payments[0] = {method:'CASH', createdBy:'Sameera Bandara', …}`, last history entry `{status:'DELIVERED', by:'Sameera Bandara'}`.
- Then (cashier) Chicken Kottu on-hand at Main is 2 lower (stock left at payment).

**T-09-03 Riders only see/touch their own deliveries; dispatch steps stay with the counter.**

- Given the rider, when `GET /deliveries`, then every item has `delivery.riderId = 'emp_10'`.
- Given `PH-MAIN-0002` (CONFIRMED), when the rider posts `{status:'PREPARING'}`, then `403 FORBIDDEN`; when the rider posts `delivery-assign {riderId:'emp_10'}`, then `403 FORBIDDEN`.
- Given a waiter, when `GET /deliveries`, then `403 FORBIDDEN`.
- Given the Demo Grocery owner at `loc_02TOWN`, when `GET /deliveries`, then `403 FEATURE_NOT_ENABLED`.

**T-09-04 Cancelling the order cancels the delivery.**

- Given cashier and `PH-MAIN-0002`, when `POST /orders/:id/cancel` with manager PIN 2222 for `pos.order.cancel`, reason `CUSTOMER_CANCELLED` (no kitchen food sent yet → no disposition), then `delivery.status 'CANCELLED'` and the last history entry has `status 'CANCELLED'`.
- When `delivery-status {status:'PREPARING'}` on it, then `409 CONFLICT`.

Related restaurant test (Part A T-08-08): delivery becomes PREPARING on send, READY only when **both** kitchen tickets are ready; `PREPARING` after `READY` → `409`; OUT_FOR_DELIVERY needs a rider.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/delivery/
  delivery.module.ts
  deliveries.controller.ts        // GET /deliveries, GET /deliveries/:id, GET /delivery-riders
  delivery-actions.controller.ts  // POST /orders/:id/delivery-assign, POST /orders/:id/delivery-status
  delivery.service.ts             // list, get, riders, assign, changeStatus
  delivery-status.service.ts      // DELIVERY_FLOW, isForward, advance(), force() — exported (used by P1-04 / Part A)
  delivery-access.guard.ts        // deliveryContext → req.delivery = { dispatcher, riderId }
  dto/
    delivery-assign.dto.ts
    delivery-status.dto.ts
    list-deliveries.query.ts
```

### 9.2 Cross-module dependencies

| Needs                                                                          | From                           | For                                 |
| ------------------------------------------------------------------------------ | ------------------------------ | ----------------------------------- |
| `OrdersRepository` (load scoped, update, toApi)                                | orders (P1-04)                 | everything                          |
| `OrdersService.payOrder(tx, ctx, order, input)`                                | orders (P1-04)                 | collect at the door                 |
| `KotService.createKots`, KOT status updates                                    | restaurant (Part A)            | PREPARING send, dispatcher override |
| `EmployeesRepository` + `PermissionsService.forEmployee(tenantId, employeeId)` | staff (P1-08) / access (P1-02) | riders list and validation          |
| `AuditService.record`                                                          | audit (P1-02)                  | assign, status                      |

`DeliveryStatusService` is a dependency **of** P1-04 (cancel → CANCELLED, pay auto-send → PREPARING) and Part A (send → PREPARING, kitchen → READY); keep it free of dependencies on those modules to avoid cycles.

### 9.3 Status helper (verbatim logic)

```ts
export const DELIVERY_FLOW: DeliveryStatus[] = [
  'NEW', 'CONFIRMED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED',
];

export const isForward = (from: DeliveryStatus, to: DeliveryStatus) =>
  DELIVERY_FLOW.indexOf(to) > DELIVERY_FLOW.indexOf(from);   // CANCELLED → -1

/**
 * Move a delivery to `status`, recording who and when (DEL-002 timeline). Automatic updates
 * (kitchen, payment) only ever move forward; `force` is for cancellation.
 */
async advance(tx: Tx, orderId: string, status: DeliveryStatus, by: { name: string; userId: string | null }, force = false) {
  const d = await tx.orderDelivery.findUnique({ where: { orderId } });
  if (!d) return;                                           // not a delivery order → no-op
  if (!force && !isForward(d.status, status)) return;       // silently ignore non-forward automatic moves
  const seq = await tx.deliveryStatusEvent.count({ where: { orderId } });
  await tx.orderDelivery.update({ where: { orderId }, data: { status } });
  await tx.deliveryStatusEvent.create({ data: { id: ulid(), tenantId: d.tenantId, orderId, status, byName: by.name, byUserId: by.userId, seq } });
}
```

### 9.4 `changeStatus` pseudo-code

```ts
async changeStatus(ctx: Ctx, access: { dispatcher: boolean; riderId: string | null }, id: string, dto: DeliveryStatusDto) {
  return this.prisma.$transaction(async (tx) => {
    let order = await this.orders.loadScoped(tx, ctx, id, { lock: true });              // 404
    if (!order.delivery) throw conflict('Not a delivery order', { type: order.type });
    const from = order.delivery.status, to = dto.status;
    if (to === 'CANCELLED' || !isForward(from, to)) throw conflict(`Can't move from ${from} to ${to}`, { from, to });
    if (!access.dispatcher && !['OUT_FOR_DELIVERY', 'DELIVERED'].includes(to))
      throw forbidden('Missing permission delivery.manage', { permission: 'delivery.manage' });
    if (!access.dispatcher && (!access.riderId || order.delivery.riderId !== access.riderId))
      throw forbidden('Not your delivery', { reason: 'NOT_ASSIGNED' });
    const idx = (s: DeliveryStatus) => DELIVERY_FLOW.indexOf(s);
    if (idx(to) >= idx('OUT_FOR_DELIVERY') && !order.delivery.riderId) throw conflict('Assign a rider first', { reason: 'RIDER_REQUIRED' });
    if (order.status === 'CANCELLED' || order.status === 'VOIDED') throw conflict(`Order is ${order.status}`, { status: order.status });
    const wasPaid = order.status === 'PAID';
    if (to === 'DELIVERED' && !wasPaid) {
      if (!dto.payment) throw conflict('Collect payment first', { reason: 'PAYMENT_REQUIRED' });
      order = await this.ordersService.payOrder(tx, ctx, order, { method: dto.payment.method, tendered: dto.payment.tendered });
    }
    if (idx(to) >= idx('PREPARING') && ctx.features.has('KOT') && (order.status === 'OPEN' || order.status === 'HELD')) {
      const unsent = order.lines.filter(l => l.quantity > l.sentQuantity).map(line => ({ line, quantity: line.quantity - line.sentQuantity }));
      if (unsent.length) { await this.kots.createKots(tx, ctx, order, 'SEND', unsent); await this.orders.markAllSent(tx, order.id); }
    }
    await this.status.advance(tx, order.id, to, { name: ctx.userDisplayName, userId: ctx.userId });
    if (idx(to) >= idx('READY')) await this.kots.overrideSendTickets(tx, order.id, to === 'READY' ? 'READY' : 'COMPLETED');
    await this.audit.record(tx, ctx, { action: 'pos.delivery.status', entity: 'order', entityId: order.id,
      entityLabel: `${order.number} delivery ${from} → ${to}${dto.payment && !wasPaid ? ` · paid ${dto.payment.method.toLowerCase()} at the door` : ''}`,
      before: { status: from }, after: { status: to } });
    return this.orders.toApi(await this.orders.reload(tx, order.id));
  });
}
```

`overrideSendTickets(orderId, 'READY')` = `UPDATE "Kot" SET status='READY', "readyAt"=now() WHERE "orderId"=? AND kind='SEND' AND status IN ('NEW','PREPARING')`; `'COMPLETED'` = `UPDATE … SET status='COMPLETED', "completedAt"=now() WHERE … AND status <> 'COMPLETED'`.

### 9.5 Riders query

```ts
const employees = await tx.employee.findMany({
  where: { tenantId, isActive: true, locationIds: { has: locationId } },
});
const riders = [];
for (const e of employees) {
  const perms = await this.permissions.forEmployee(tenantId, e.id); // via linked active tenant user's roles; empty if none
  if (perms.has('delivery.deliver') && !perms.has('delivery.manage')) riders.push(e);
}
// counts: one GROUP BY over OrderDelivery where tenantId, locationId, riderId IN (...), status IN (...)
```

### 9.6 Ambiguities summary (Decisions for backend)

1. Local date / "today" → tenant time zone; invalid `date` handling (§4.1).
2. Riders list ordering (§4.3).
3. Assigning a CANCELLED delivery is allowed by the mock — reject it (§4.4).
4. Voiding a paid DELIVERY order leaves the delivery status unchanged — consider forcing CANCELLED (§6).
5. Phone is stored as typed (not normalised to E.164) on the delivery record (§3.2) — keep as typed; the customer module normalises customer phones.

---

## Open questions

None new for Phase 1. The source's "Decisions for backend" (Part A §9.7, Part B §9.6) stand as written.
