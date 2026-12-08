# 08 — Restaurant & Kitchen (REST-001…007, KOT-001…004)

> Behaviour reference: `fe-reference/mocks/handlers/restaurant.ts` (+ `restaurant.test.ts`), the shared helpers `createKots`, `routedHere`, `freeTable`, `save` in `fe-reference/mocks/handlers/orders.ts`, and `fe-reference/mocks/delivery.ts`. Types: `fe-reference/types/order.ts` (`RestaurantTable`, `TransferTableRequest`, `Kot`, `KotListParams`, `SendToKitchenResponse`). Validation: `fe-reference/validation/order.ts` (`transferTableSchema`).
> Conventions are in **01–04**; the `Order` resource, order numbering (`DocumentSequence`), dispositions and stock effects are in **07-orders-and-sales.md**; delivery status rules are in **09-delivery.md**; kitchen stations (SET-008) and the per-location product station (`LocationProduct.stationId`, CAT-005) are owned by the settings/catalog modules.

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

KOT **creation** also happens from 07 (payment auto-send for takeaway/delivery; CANCEL tickets from item cancel / order cancel) and 09 (delivery status PREPARING) through the shared `KotService.createKots` defined here.

**Realtime.** The FE polls: KOT board every **5 s** (`KOTS_REFRESH_MS`), tables every **10 s** (`TABLES_REFRESH_MS`). No push is required for v1. See §9.6 for the recommended optional WebSocket gateway.

---

## 2. Feature gate & permissions

Guard building blocks (mock names):

- **seller** = `catalog.view` OR `pos.sale.create` (see 07 §2.1) — failure `403 FORBIDDEN {permission:'pos.sale.create'}`.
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

// PreparedDisposition (NOT_PREPARED | RESALE | WASTAGE | STAFF_MEAL) — defined in 07.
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
  number       String                 // "KOT-MAIN-000001" — DocumentSequence prefix "KOT-" (07 §3.7)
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
- `Order` columns used here: `tableId`, `tableName`, `billPrintedAt`, `openedByDeviceId`, `OrderLine.sentQuantity`, `totals` (07).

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

- `orders` = the tenant's orders with `tableId = table.id` and `status ∈ {OPEN, HELD}`, sorted by `createdAt` ascending. At most one unless `tenant.sharedTables` (07 R-04).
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

**Response `200`:** the updated `Order` (07 shape) with `table: {id, name}` of the new table.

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

The stale-bill rule (07 R-40) is unaffected (total unchanged), so a BILLING table stays BILLING at its new place.

**Transaction:** one transaction; lock the order. When tables are **not** shared, lock the target table row (`SELECT … FROM "RestaurantTable" WHERE id=? FOR UPDATE`) before the busy check so two transfers/creates can't both win (07 §9.4 — the old partial unique index can't be used because sharing is a tenant setting).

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
6. Delivery orders: delivery status → `PREPARING` (forward only — no-op if already at/after; history `by = user.displayName`) (09 R-…).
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

**Response `200`:** `Order` (with `billPrintedAt`). The FE then calls `GET /orders/:id/receipt` (07) which returns `copy: 'BILL'`, and may call `POST /orders/:id/receipt/print` (07) which returns `{printer, copy:'BILL'}` without counting/auditing.

**Errors:** `404`; `409 {status}` when not OPEN.

**Side effects:** `billPrintedAt`; audit. `billPrintedAt` is cleared automatically by any later save that changes `totals.total.amount` (07 R-40). Paying, cancelling or voiding frees the table regardless (status leaves OPEN/HELD).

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

**Delivery side effect (both `ready` and `complete`):** if the KOT's order is a DELIVERY order and **every** `SEND` KOT of that order is now READY or COMPLETED → the order's delivery status moves forward to `READY` (forward only, history `by: 'Kitchen'`), and the order is saved (09 R-…).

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

**R-01 Table state is derived (A-227).** FREE (no OPEN/HELD order), OCCUPIED (at least one bill not printed), BILLING (every bill on the table has `billPrintedAt`). Paying, cancelling or voiding a bill removes it from the table; the table is FREE once its last bill is closed (A-232). One open order per table unless the business shares tables (07 R-04).

**R-02 Dine-in needs a free table** at the current location (07 R-03) — or any table at the location when `tenant.sharedTables` is on. The table is fixed at save; it moves only via transfer (A-226, A-231).

**R-02a Shared tables (SET-001 `sharedTables`).** Off by default. On: several OPEN/HELD bills may sit on one table; `GET /tables` lists them oldest first; each bill is sent to the kitchen, billed, paid and transferred on its own; transfer must name the bill (`orderId`) when the table has more than one. Turning the setting off does not touch bills already open — it only stops new bills joining a busy table (and transfers onto one).

**R-03 Transfer (A-231).** Manager PIN for `restaurant.table.transfer` + reason (seeded reasons for it: `CUSTOMER_REQUEST`, `MANAGER_INSTRUCTION`, `OTHER`). Open (non-COMPLETED) KOTs of the order follow the order (their `table` changes). Completed tickets keep the old table name.

**R-04 Routing (A-111).** An item is **routed** at a location when its `LocationProduct.stationId` is set. Only routed items produce KOT items, count as `unsent` on the table card, and need a disposition when cancelled after sending (07 R-23).

**R-05 One KOT per station per round (A-228).** `createKots(order, kind, items)` groups items by their station (in first-seen order of the input), creates one ticket per station, and skips items with no station. Each ticket gets its own number from the location's `KOT-` sequence (allocated in station order), so round 1 at Main with Kottu + Milk Tea + Fish Bun yields `KOT-MAIN-000001` (Main Kitchen) and `KOT-MAIN-000002` (Beverage Bar), and the next round starts at `000003`. CANCEL tickets use the same sequence.

**R-06 Ticket content.** Snapshot of `orderNumber`, `orderType`, `table` (table name or null), `stationName` (station name, falling back to the station id), each item's `lineId`, `productId`, line `name`, the quantity of **this round**, the line `note` (A-235, ≤120 chars) and, for CANCEL tickets, the `disposition`. `status = NEW`, `createdBy = user display name`.

**R-07 Sent quantities.** Sending marks **every** line `sentQuantity = quantity`, routed or not, so `quantity > sentQuantity` means "added since the last round". Later additions go in a new KOT.

**R-08 KOT creation triggers.**

- `POST /orders/:id/send-kitchen` (SEND).
- Payment of TAKEAWAY/DELIVERY orders with the `KOT` feature (SEND; 07 R-22, A-234).
- Delivery status moved to PREPARING or later while the order is OPEN/HELD (SEND; 09).
- Item cancel with sent units (CANCEL, one item with disposition; 07 §4.7).
- Order cancel with sent units (CANCEL, one ticket per station, all sent routed lines with `quantity = sentQuantity`, one disposition; 07 §4.8, A-230).

**R-09 KOT lifecycle (A-229).** NEW → PREPARING → READY → COMPLETED for SEND tickets (READY can be reached straight from NEW; COMPLETED only from READY). CANCEL tickets are acknowledged straight to COMPLETED from NEW/PREPARING/READY (A-230). Only `kot.manage` moves tickets; waiters see the board read-only. The board shows active tickets (non-COMPLETED) oldest first; tickets waiting ≥ 15 min are flagged late **by the FE** (A-229; no server field).

**R-10 Delivery readiness.** A delivery order becomes READY once all its SEND tickets are READY/COMPLETED (kitchen-driven, forward only). Conversely, the dispatcher marking a delivery READY/OUT_FOR_DELIVERY/DELIVERED forces its SEND tickets to READY/COMPLETED (09).

**R-11 Bill (A-232).** Only OPEN orders; doesn't count as the receipt's first print; becomes stale when the total changes (07 R-40).

**R-12 Release (A-233).** Clears `openedByDeviceId`; the order stays OPEN on the table; another terminal can then resume it (07 §4.5).

**R-13 No stock effect.** Sending, bills, transfers and KOT moves never move stock; only payment, dispositions, voids and returns do (07).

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

| From                  | Event                                      | To                                  | Kind   | Illegal →                                       |
| --------------------- | ------------------------------------------ | ----------------------------------- | ------ | ----------------------------------------------- |
| NEW                   | start                                      | PREPARING                           | any    | from PREPARING/READY/COMPLETED → `409 {status}` |
| NEW, PREPARING        | ready                                      | READY                               | any    | from READY/COMPLETED → `409 {status}`           |
| READY                 | complete                                   | COMPLETED                           | SEND   | from NEW/PREPARING/COMPLETED → `409 {status}`   |
| NEW, PREPARING, READY | complete                                   | COMPLETED                           | CANCEL | from COMPLETED → `409 {status}`                 |
| non-COMPLETED         | delivery → READY (09)                      | READY (skips tickets already READY) | SEND   | — (system move)                                 |
| non-COMPLETED         | delivery → OUT_FOR_DELIVERY/DELIVERED (09) | COMPLETED                           | SEND   | — (system move)                                 |

System moves (from 09) set `readyAt` / `completedAt` but not `startedAt`.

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

Item/order cancellations with dispositions that create CANCEL tickets use `pos.item.quantity.decrease`, `pos.item.remove`, `pos.order.cancel` (07 §7).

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

Route ownership: `/orders/:id/send-kitchen|bill|release` live in the restaurant module's controller (they are restaurant actions) but call `OrdersRepository` from 07. Avoid a circular Nest import by having `OrdersModule` export `OrdersRepository`/`OrderTypeService`, and `RestaurantModule` export `KotService`; use `forwardRef` where 07's payment needs `KotService.createKots`.

### 9.2 Cross-module dependencies

| Needs                                                          | From               | For                                             |
| -------------------------------------------------------------- | ------------------ | ----------------------------------------------- |
| `OrdersRepository.loadScoped/update`, stale-bill save, `toApi` | orders (07)        | send, bill, release, transfer                   |
| `DocumentSequence` (`KOT-` prefix)                             | orders (07)        | KOT numbers                                     |
| `DeliveryStatusService.advance(order, status, by)`             | delivery (09)      | PREPARING on send, READY when all tickets ready |
| `SensitiveActionService.consume`                               | auth (02/04)       | transfer                                        |
| `AuditService.record`                                          | audit (04)         | transfer, send, bill                            |
| `LocationProduct.stationId`, `KitchenStation`                  | catalog / settings | routing, station names                          |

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

Group the rows by table in the mapper: a table yields one row per open bill (or one row with null order columns when free). `status`: no bills → FREE; all `billPrintedAt` set → BILLING; else OCCUPIED. Customer name comes from the order's customer snapshot (07 `Order.customer`).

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
