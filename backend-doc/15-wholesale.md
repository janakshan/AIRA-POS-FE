# 15 — Wholesale / Field Sales (WHO-001…006, FLOW-WHO-001, SCN-008)

> Module: `wholesale`. Behaviour reference: `fe-reference/mocks/handlers/wholesale.ts`, `fe-reference/mocks/wholesale.ts` (balance rules, ledger and VAT), `fe-reference/mocks/inventory.ts`, `fe-reference/mocks/db/wholesale-seed.ts`; tests: `fe-reference/mocks/handlers/wholesale.test.ts`.
> Contract: `fe-reference/types/wholesale.ts`, `fe-reference/validation/wholesale.ts` (+ `customer.ts` phone schema, `catalog.ts` `sensitiveActionSchema`), `fe-reference/api-client/endpoints.ts` (`wholesale.*`).
> Global conventions are defined in `01-architecture-and-conventions.md`, `02-auth-and-identity.md`, `03-access-control.md` and `04-audit-and-reasons.md`. The stock ledger and document numbering are in `11-inventory.md`. Locations (`type = VAN`) and `PosSettings` (tax rate/label per location) are in the settings/identity docs.

---

## 1. Purpose & scope

Field sales sell from a **van** to **external shops** (§2.4, §25, §26, A-268). The flow is:

**shop** → **products** (wholesale price + van stock) → **invoice** (goods leave the van as `SALE`; part paid now, the rest on the shop's credit) → **collections** (money received, applied FIFO) → **returns** (PIN + reason; goods back into the van, credited to the balance) → **share / print** (recorded) → **void** (same day, manager PIN).

Shops are **separate from POS customers**. They never appear in the POS customer picker or in CUS-001 totals, and wholesale debt is tracked separately from retail credit (A-268).

Also covered:

- **Routes** (WHO-006): a named list of shops in stop order, with weekdays, a van and a rep's name. There is a per-day overview.
- **Shop statement** (WHO-002) with a running balance.
- **Wholesale price list** (A-310), edited by owner/manager.

Out of scope (A-273, A-276): PDF invoices, server-side SMS/WhatsApp, GPS/check-in, route editing, rep assignment, discounts on wholesale invoices, and daily load/unload transfers. The van is loaded with ordinary INV-005 transfers (A-269).

> **Prototype marker (A-268):** the source gives intent only. Fields, statuses and rules below are prototype assumptions; implement them exactly.

---

## 2. Feature gate & permissions

| Endpoint(s)                                                                                    | Feature(s)                        | Permission (signed-in user)                                     | Sensitive action                                                     |
| ---------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------- |
| `GET /wholesale/routes`, `GET /wholesale/routes/:id/overview`                                  | `WHOLESALE`                       | `wholesale.manage`                                              | —                                                                    |
| `GET/POST /wholesale/shops`, `GET/PUT /wholesale/shops/:id`, `GET /wholesale/shops/:id/ledger` | `WHOLESALE`                       | `wholesale.manage`                                              | —                                                                    |
| `GET /wholesale/products`                                                                      | `WHOLESALE`                       | `wholesale.manage`                                              | —                                                                    |
| `GET /wholesale/invoices`, `GET /wholesale/invoices/:id`                                       | `WHOLESALE`                       | `wholesale.manage`                                              | —                                                                    |
| `POST /wholesale/invoices`                                                                     | **`FIELD_SALES` and `WHOLESALE`** | `wholesale.manage`                                              | —                                                                    |
| `POST /wholesale/invoices/:id/share`, `/print`                                                 | `WHOLESALE`                       | `wholesale.manage`                                              | —                                                                    |
| `POST /wholesale/invoices/:id/void`                                                            | `WHOLESALE`                       | `wholesale.manage`                                              | `wholesale.void` (the approving employee needs `wholesale.void`)     |
| `GET/POST /wholesale/collections`                                                              | `WHOLESALE`                       | `wholesale.manage`                                              | —                                                                    |
| `GET /wholesale/returns`, `GET /wholesale/returns/:id`                                         | `WHOLESALE`                       | `wholesale.manage`                                              | —                                                                    |
| `POST /wholesale/returns`                                                                      | `WHOLESALE`                       | `wholesale.manage`                                              | `wholesale.return` (the approving employee needs `wholesale.manage`) |
| `GET /wholesale/prices`, `PUT /wholesale/prices/:productId`                                    | `WHOLESALE`                       | **`wholesale.prices`** (`wholesale.manage` is **not** required) | —                                                                    |

Guard order:

- Invoice create: `FIELD_SALES` feature → `wholesale.manage` → `WHOLESALE` feature.
- Everything else: feature → permission → body → lookups.

A feature miss → 403 `FEATURE_NOT_ENABLED` (`details.feature`). A permission miss → 403 `FORBIDDEN` (`details.permission`).

Seed roles (A-270):

| Role                                                 | wholesale.manage | wholesale.prices | wholesale.void | Locations                                                                  |
| ---------------------------------------------------- | ---------------- | ---------------- | -------------- | -------------------------------------------------------------------------- |
| Owner                                                | ✓                | ✓                | ✓              | all (incl. Van 1)                                                          |
| Manager                                              | ✓                | ✓                | ✓              | Main, Bakery (**not** the van, so they cannot sell; 403 `LOCATION_ACCESS`) |
| Field Sales Rep (`rep@pilot.demo`, Dinesh, PIN 7777) | ✓                | ✗                | ✗              | Van 1 only                                                                 |
| Cashier / others                                     | ✗                | ✗                | ✗              | —                                                                          |

### Van resolution (location scoping)

**`vanFor(shop, requested?)`** is used by invoice create and by unlinked returns:

1. `id = requested ?? route(shop.routeId).vanLocationId ?? (currentLocation.type === 'VAN' ? currentLocation.id : undefined) ?? first tenant location of type VAN`.
2. No id → 400 `VALIDATION_FAILED` "No van to sell from" (no fieldErrors).
3. Access to the id → 403 `FORBIDDEN` `details = { reason: "LOCATION_ACCESS", locationId }`.
4. The location's type must be `VAN`. Otherwise → 400 `VALIDATION_FAILED` `fieldErrors: { locationId: "validation.vanRequired" }`.

**`vanParam(url)`** is used by `GET /wholesale/products`: `?locationId` ?? current location if it is a VAN ?? the first tenant VAN. No id → 400 "No van". Access is checked (403). The type is **not** checked.

---

## 3. Data model

```prisma
enum WholesalePaymentMethod {
  CASH
  BANK_TRANSFER
  CHEQUE
}

enum ShareChannel {
  SHARE
  WHATSAPP
  COPY
}

enum ReturnCondition {
  GOOD
  DAMAGED
  EXPIRED
  WASTAGE
}

enum AllocationSource {
  COLLECTION
  RETURN
}

/// WHO-006. Seed/admin only; no API to create or edit routes (A-276).
model WholesaleRoute {
  id            String   @id                      // ULID (seed: rte_A, rte_B)
  tenantId      String
  code          String                            // RT-A
  name          String
  /// Weekdays the route runs: 0 = Sunday … 6 = Saturday.
  days          Int[]
  vanLocationId String                            // Location.type = VAN
  repName       String
  shops         WholesaleShop[]

  @@unique([tenantId, code])
}

/// WHO-001/002. Separate from Customer (A-268).
model WholesaleShop {
  id               String    @id                 // ULID
  tenantId         String
  code             String                        // SHP-001 (3 digits)
  name             String    @db.VarChar(80)
  /// lower(trim(name)) for the case-insensitive uniqueness rule.
  nameKey          String
  ownerName        String?   @db.VarChar(80)
  address          String?   @db.VarChar(200)
  area             String?   @db.VarChar(60)
  routeId          String?
  stopOrder        Int                           // visit order on the route
  creditLimitAmount Int                          // minor units; 0 = no limit
  currency         String    @db.Char(3)         // tenant currency
  paymentTermsDays Int                           // 0..120
  notes            String?   @db.VarChar(500)
  isActive         Boolean   @default(true)
  createdAt        DateTime
  /// Owed before the system started (minor units). Seed/import only; no API (see Decision 6).
  openingBalance   Int       @default(0)
  openingAt        DateTime                      // = createdAt when no opening balance
  phones           WholesaleShopPhone[]
  route            WholesaleRoute? @relation(fields: [routeId], references: [id])

  @@unique([tenantId, code])
  @@unique([tenantId, nameKey])
  @@index([tenantId, routeId, stopOrder])
}

model WholesaleShopPhone {
  id       String  @id                           // ULID
  tenantId String
  shopId   String
  number   String                                // E.164 (+94771100101)
  label    String? @db.VarChar(20)
  primary  Boolean
  position Int
  shop     WholesaleShop @relation(fields: [shopId], references: [id], onDelete: Cascade)

  @@unique([tenantId, number])                   // a phone belongs to one shop in the tenant
}

/// Tenant wholesale price list (A-310), VAT inclusive.
model WholesalePrice {
  tenantId      String
  productId     String                           // Product.kind = ITEM
  priceAmount   Int                              // minor units, > 0
  updatedAt     DateTime?                        // null for seeded/imported prices never changed via API
  updatedByName String?

  @@id([tenantId, productId])
}

/// WHO-003. Never edited, never deleted. Voided in place (A-311).
model WholesaleInvoice {
  id                 String   @id               // ULID
  tenantId           String
  number             String                     // WIN-000001
  shopId             String
  shopName           String                     // snapshot
  shopPhone          String?                    // primary phone snapshot
  routeId            String?                    // shop.routeId at sale time
  locationId         String                     // the van
  totalAmount        Int
  taxAmount          Int                        // VAT contained in total (rule W-6)
  taxLabel           String
  taxRateBps         Int
  currency           String   @db.Char(3)
  paidNowAmount      Int?                       // null when nothing paid now
  paidNowMethod      WholesalePaymentMethod?
  creditAmount       Int                        // total − paidNow
  dueDate            String   @db.Char(10)      // YYYY-MM-DD local
  creditWarning      Boolean
  balanceBeforeAmount Int
  balanceAfterAmount  Int
  note               String?  @db.VarChar(200)
  createdByName      String
  at                 DateTime
  // void (A-311)
  voidedAt           DateTime?
  voidedByName       String?
  voidApprovedByName String?
  voidApprovedByEmployeeId String?
  voidReasonCode     String?
  voidReasonLabel    String?
  voidReasonComment  String?
  voidRefundMethod   WholesalePaymentMethod?
  voidRefundAmount   Int?
  lines              WholesaleInvoiceLine[]
  shares             WholesaleInvoiceShare[]
  prints             WholesaleInvoicePrint[]

  @@unique([tenantId, number])
  @@index([tenantId, shopId, at])
  @@index([tenantId, routeId, at])
}

model WholesaleInvoiceLine {
  id               String  @id
  tenantId         String
  invoiceId        String
  productId        String
  code             String                       // snapshot
  name             String                       // snapshot
  unit             StockUnit
  quantity         Int
  unitPriceAmount  Int                          // wholesale price at sale time (frozen, A-310)
  lineTotalAmount  Int                          // unitPrice × quantity
  returnedQuantity Int     @default(0)          // incremented by linked returns
  position         Int
  invoice          WholesaleInvoice @relation(fields: [invoiceId], references: [id])

  @@unique([invoiceId, productId])
}

model WholesaleInvoiceShare {
  id        String       @id
  tenantId  String
  invoiceId String
  channel   ShareChannel
  at        DateTime
  byName    String
  invoice   WholesaleInvoice @relation(fields: [invoiceId], references: [id])
}

model WholesaleInvoicePrint {
  id        String   @id
  tenantId  String
  invoiceId String
  at        DateTime
  byName    String
  invoice   WholesaleInvoice @relation(fields: [invoiceId], references: [id])
}

/// WHO-004
model WholesaleCollection {
  id                String                 @id
  tenantId          String
  number            String                         // COL-000001
  shopId            String
  shopName          String
  routeId           String?
  amount            Int
  currency          String                 @db.Char(3)
  method            WholesalePaymentMethod
  reference         String?                @db.VarChar(40)
  balanceAfterAmount Int
  note              String?                @db.VarChar(200)
  receivedByName    String
  at                DateTime

  @@unique([tenantId, number])
  @@index([tenantId, shopId, at])
}

/// WHO-005
model WholesaleReturn {
  id                String   @id
  tenantId          String
  number            String                        // WRN-000001
  shopId            String
  shopName          String
  routeId           String?
  invoiceId         String?
  invoiceNumber     String?
  locationId        String                        // the van the goods went back into
  creditAmount      Int
  currency          String   @db.Char(3)
  balanceAfterAmount Int
  reasonCode        String
  reasonLabel       String
  reasonComment     String?
  approvedByName    String                        // employee whose PIN approved
  approvedByEmployeeId String
  recordedByName    String
  at                DateTime
  lines             WholesaleReturnLine[]

  @@unique([tenantId, number])
  @@index([tenantId, shopId, at])
}

model WholesaleReturnLine {
  id               String          @id
  tenantId         String
  returnId         String
  productId        String
  code             String
  name             String
  unit             StockUnit
  quantity         Int
  condition        ReturnCondition
  unitCreditAmount Int
  lineCreditAmount Int
  position         Int
  ret              WholesaleReturn @relation(fields: [returnId], references: [id])

  @@unique([returnId, productId, condition])
}

/// Where a collection's / return's money went, as stored at creation time (rule W-10).
model WholesaleAllocation {
  id            String           @id
  tenantId      String
  shopId        String
  source        AllocationSource
  collectionId  String?
  returnId      String?
  /// Invoice id, or the literal "OPENING" for the shop's opening balance.
  targetId      String
  /// Invoice number, or "Opening balance".
  targetNumber  String
  amount        Int
  position      Int

  @@index([tenantId, shopId])
  @@index([tenantId, targetId])
}
```

Field notes:

- All money is integer **minor units**. The API wraps amounts as `Money = { amount, currency }`, where currency is the tenant currency.
- Derived (never stored): shop `outstanding`, `overdue`, `overLimit`, `lastVisitAt`; invoice `balance`, `status`; route `shopCount`. See rules W-8…W-12.
- `WholesaleInvoice.status` is derived: `VOIDED` if `voidedAt` is set; otherwise `OPEN` if the balance > 0, else `PAID`.
- Numbers: `WIN-`, `COL-` and `WRN-` come from the tenant document sequence (`11-inventory.md`): `${prefix}-${String(n).padStart(6,'0')}`, one counter per (tenant, prefix). The seed has 11 invoices, so the next is `WIN-000012`.
- Shop `code` = `SHP-` + 3-digit zero-padded (number of tenant shops + 1). **Decision for backend:** use a `SHP` sequence instead of `count + 1` to stay safe under concurrency, keeping 3-digit padding.
- Movements posted:
  - Invoice: `SALE` (−qty, van, ref `{WHOLESALE_INVOICE, id, number}`, note = shop name).
  - Void: `RETURN` (+qty, ref `{WHOLESALE_INVOICE, id, number}`, `approvedBy`, note `"Invoice voided · <shop>"`).
  - Return: `RETURN` (+qty, ref `{WHOLESALE_RETURN, id, number}`, note `"<shop> · <condition lower-cased>"`), then for non-GOOD lines `WASTAGE` (−qty, same ref, `reason = {code: condition, label}`, `approvedBy`).

---

## 4. Endpoints

Common headers: `Authorization`, `X-Location-Id`, `X-Device-Id` (audit), `Accept-Language`. **No list in this module is paginated**: the responses are arrays, or `{items, summary}` for shops (frontend parity).

Shared TS:

```ts
type CurrencyCode = 'LKR' | 'USD' | 'INR';
interface Money {
  amount: number;
  currency: CurrencyCode;
}
type StockUnit = 'pcs' | 'portion' | 'pack';
interface CustomerPhone {
  number: string;
  label?: string;
  primary: boolean;
} // number in E.164
type WholesalePaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';
interface SensitiveActionContext {
  verificationId: string;
  reasonCode: string;
  reasonComment?: string;
}
```

### 4.1 `GET /api/v1/wholesale/routes`

- Guards: `WHOLESALE`, `wholesale.manage`.
- Response `200`: `WholesaleRoute[]`, in stored order. **Decision for backend:** order by `code`.

```ts
interface WholesaleRoute {
  id: string;
  code: string;
  name: string;
  days: number[]; // 0 = Sunday … 6 = Saturday
  vanLocationId: string;
  repName: string;
  shopCount: number; // ACTIVE shops on the route
}
```

```json
[
  {
    "id": "rte_A",
    "code": "RT-A",
    "name": "Route A — Town & Market",
    "days": [1, 3, 5, 0],
    "vanLocationId": "loc_01VAN1",
    "repName": "Dinesh Kumar",
    "shopCount": 4
  }
]
```

### 4.2 `GET /api/v1/wholesale/routes/:id/overview` — WHO-006

- Guards: as 4.1.
- Query: `date?` (YYYY-MM-DD, default local today).
  - The mock does not validate it. **Decision for backend:** validate the regex, else 400 `fieldErrors.date = validation.dateRequired`.
- A route not in the tenant → 404 "Route not found".
- Response `200`:

```ts
interface RouteOverview {
  route: WholesaleRoute;
  date: string;
  scheduled: boolean; // route.days includes the weekday of `date`
  stops: {
    shop: WholesaleShop; // full derived view (4.3)
    visited: boolean;
    sales: Money; // Σ total of LIVE invoices that day
    collected: Money; // Σ collections that day
    returns: Money; // Σ return credit that day
    invoiceIds: string[]; // LIVE invoices that day
  }[];
  totals: {
    sales: Money;
    cashAtSale: Money;
    collected: Money;
    creditGiven: Money;
    returns: Money;
    visited: number;
  };
  van: {
    locationId: string;
    name: string;
    items: { productId: string; name: string; unit: StockUnit; onHand: number }[];
  };
}
```

Computation:

- `stops` = the route's **active** shops, sorted by `stopOrder` ascending.
- A document is "on the day" when `localDate(doc.at) === date` (tenant timezone).
- `visited` = the shop has at least one invoice (**including voided**), collection or return on the day (A-276, A-311: a voided invoice is a visit but not a sale).
- `totals.sales` = Σ stop.sales. `cashAtSale` = Σ `paidNow.amount` of live invoices. `creditGiven` = Σ `credit` of live invoices. `collected` and `returns` = Σ over the stops. `visited` = the count of visited stops.
- `van.items` = the wholesale product list at `route.vanLocationId` (same as 4.8, `onHand` clamped ≥ 0). `name` = the location name.
- The user's access to the van is not checked here.

### 4.3 `GET /api/v1/wholesale/shops` — WHO-001

- Guards: as 4.1.
- Query:

| Param     | Type                            | Meaning                                                                                                                                                                                           |
| --------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search`  | string                          | Trim, lower-case. A shop matches if `name`, `code`, `ownerName` or `area` contains it, **or** (when the search is phone-like, `^[\d\s+().-]+$`) one of its phones matches the digits (rule W-15). |
| `routeId` | string                          | exact                                                                                                                                                                                             |
| `balance` | `OWES \| OVER_LIMIT \| OVERDUE` | `outstanding > 0` / `overLimit` / `overdue > 0`                                                                                                                                                   |

- Inactive shops **are included**.
- Sort: `routeId` (null as `""`) asc, then `stopOrder` asc, then `name` asc.
- `summary` is computed over the shops **after** the `routeId` and `search` filters but **before** the `balance` filter:
  - `shops` = count
  - `outstanding` = Σ `max(0, outstanding)`
  - `overdue` = Σ overdue
  - `overLimit` = count with `overLimit`

```ts
interface WholesaleShop {
  id: string;
  code: string;
  name: string;
  ownerName?: string;
  phones: CustomerPhone[];
  address?: string;
  area?: string;
  routeId: string | null;
  stopOrder: number;
  creditLimit: Money;
  paymentTermsDays: number;
  notes?: string;
  isActive: boolean;
  createdAt: string;
  outstanding: Money; // W-8 (may be negative = credit in the shop's favour)
  overdue: Money; // W-11
  overLimit: boolean; // creditLimit > 0 && outstanding > creditLimit
  lastVisitAt: string | null; // latest `at` of any invoice (incl. voided), collection, return
}
interface WholesaleShopListResponse {
  items: WholesaleShop[];
  summary: { shops: number; outstanding: Money; overdue: Money; overLimit: number };
}
```

```json
{
  "items": [
    {
      "id": "shp_001",
      "code": "SHP-001",
      "name": "Lakshmi Stores",
      "ownerName": "Lakshmi Devi",
      "phones": [{ "number": "+94771100101", "primary": true }],
      "address": "12 Temple Road",
      "area": "Town",
      "routeId": "rte_A",
      "stopOrder": 1,
      "creditLimit": { "amount": 2500000, "currency": "LKR" },
      "paymentTermsDays": 14,
      "notes": "Takes bread daily; pays on Fridays.",
      "isActive": true,
      "createdAt": "2026-09-15T03:30:00.000Z",
      "outstanding": { "amount": 2466000, "currency": "LKR" },
      "overdue": { "amount": 0, "currency": "LKR" },
      "overLimit": false,
      "lastVisitAt": "2026-10-10T…"
    }
  ],
  "summary": {
    "shops": 8,
    "outstanding": { "amount": 9000000, "currency": "LKR" },
    "overdue": { "amount": 1200000, "currency": "LKR" },
    "overLimit": 0
  }
}
```

(The summary numbers are illustrative.)

### 4.4 `GET /api/v1/wholesale/shops/:id`

- Guards: as 4.1. A shop not in the tenant → 404 "Shop not found". Response: `WholesaleShop`.

### 4.5 `GET /api/v1/wholesale/shops/:id/ledger` — WHO-002 statement

- Guards: as 4.1. 404 as 4.4.
- Response `200`: `ShopLedgerEntry[]`, oldest first, with a running balance (rule W-13).

```ts
type ShopLedgerKind = 'OPENING' | 'INVOICE' | 'COLLECTION' | 'RETURN' | 'VOID';
interface ShopLedgerEntry {
  id: string;
  kind: ShopLedgerKind;
  number: string | null;
  refId: string | null;
  description: string;
  amount: Money; // + owed, − paid/credited
  balance: Money; // running
  at: string;
  voided?: boolean; // INVOICE rows later voided
}
```

### 4.6 `POST /api/v1/wholesale/shops`

- Guards: as 4.1.
- Body:

```ts
interface WholesaleShopRequest {
  name: string;
  ownerName?: string;
  phones: { number: string; label?: string; primary: boolean }[];
  address?: string;
  area?: string;
  routeId?: string | null;
  creditLimit: number; // minor units
  paymentTermsDays: number;
  notes?: string;
  isActive?: boolean;
}
```

zod (`wholesaleShopSchema`):

| Field              | Rule                                                                                                                                                                                                                  | Error key                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `name`             | trim, min 2, max 80                                                                                                                                                                                                   | `validation.nameMin`, `validation.nameMax` |
| `ownerName`        | optional, trim, max 80                                                                                                                                                                                                |                                            |
| `phones`           | array min 1 (`validation.phoneRequired`), max 5 (`validation.phonesMax`); exactly one `primary` (`validation.onePrimary`, path `phones`); no duplicate number (`validation.phoneDuplicate`, path `phones.<i>.number`) |                                            |
| `phones[i].number` | trim, min 1 (`validation.phoneRequired`), normalised to E.164 via `normalizePhone`; invalid → `validation.phoneInvalid`                                                                                               |                                            |
| `phones[i].label`  | optional, trim, max 20                                                                                                                                                                                                |                                            |
| `address`          | optional, trim, max 200                                                                                                                                                                                               |                                            |
| `area`             | optional, trim, max 60                                                                                                                                                                                                |                                            |
| `routeId`          | optional, nullable, string min 1                                                                                                                                                                                      |                                            |
| `creditLimit`      | number (`validation.amountRequired`), int, ≥ 0 (`validation.quantityNotNegative`), ≤ 100000000                                                                                                                        |                                            |
| `paymentTermsDays` | int 0..120                                                                                                                                                                                                            |                                            |
| `notes`            | optional, trim, max 500                                                                                                                                                                                               |                                            |
| `isActive`         | optional boolean                                                                                                                                                                                                      |                                            |

Processing:

1. Validate the body (phones normalised, e.g. `"0771100199"` → `"+94771100199"`).
2. If `routeId` is set, it must be a tenant route. Otherwise → 400 `fieldErrors: { routeId: "validation.required" }`.
3. **Uniqueness** (W-14). Both checks run, and all clashes are reported together as **409 `CONFLICT`**, message "A shop with this name or phone already exists", `details.fieldErrors`:
   - The name matches (trim + `toLocaleLowerCase`) any other tenant shop → `name: "validation.shopNameTaken"`.
   - The **first** phone (by index) whose number is on any other tenant shop → `"phones.<i>.number": "validation.shopPhoneTaken"`.
4. `code = SHP-<count+1, 3 digits>`.
5. `stopOrder` = `max(0, stopOrder of tenant shops whose routeId === body.routeId) + 1`.
   - In the mock, an **omitted** `routeId` matches no shop (undefined ≠ null) → 1. An explicit `null` counts the shops with no route.
6. `creditLimit` in the tenant currency, `isActive = body.isActive ?? true`, `createdAt = now`, `openingBalance = 0`, `openingAt = now`.
7. Audit `wholesale.shop.create`, entity `wholesale-shop`, label `"<code> <name>"`, `before = null`, `after = record`.

- Response **201**: `WholesaleShop` (outstanding 0).

### 4.7 `PUT /api/v1/wholesale/shops/:id`

- Guards: as 4.1. Body: same schema as 4.6 (a full replace).
- Processing:
  1. Find → 404.
  2. Validate.
  3. Uniqueness excluding self (409 as 4.6).
  4. Replace `name`, `ownerName`, `phones`, `address`, `area`, `routeId` (`body.routeId ?? null`), `creditLimit`, `paymentTermsDays`, `notes`. Omitted optional text fields are **cleared**. `isActive = body.isActive ?? existing`.
  5. `code`, `stopOrder`, `createdAt` and the opening fields are kept.
  6. Audit `wholesale.shop.update`, before/after records.
- The mock does **not** validate `routeId` on update, and does **not** recompute `stopOrder` when the route changes. **Decision for backend:** validate `routeId` as on create (400 `fieldErrors.routeId = validation.required`). When `routeId` changes, put the shop at the end of the new route (`max + 1`).
- Response `200`: `WholesaleShop`.

### 4.8 `GET /api/v1/wholesale/products`

- Guards: as 4.1. Query: `locationId?` (`vanParam`).
- Response `200`: `WholesaleProduct[]`. One entry per product in the tenant's wholesale price list, sorted by `code`.

```ts
interface WholesaleProduct {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  price: Money; // wholesale, VAT inclusive
  retailPrice: Money; // product.basePrice
  onHand: number; // max(0, ledger on hand at the van)
}
```

### 4.9 `GET /api/v1/wholesale/prices` — A-310

- Guards: `WHOLESALE`, **`wholesale.prices`**.
- Query: `search?`, a case-insensitive substring of `name` or `code`.
- Rows: tenant products with `kind = ITEM` that are active **or** already have a wholesale price. Sorted by `code`.

```ts
interface WholesalePriceRow {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  retailPrice: Money;
  price: Money | null; // null = not sold wholesale
  updatedAt: string | null; // last change via PUT (from the price row / last audit)
  updatedBy: string | null;
}
```

### 4.10 `PUT /api/v1/wholesale/prices/:productId`

- Guards: `WHOLESALE`, `wholesale.prices`.
- Body: `{ price: number }`. zod `wholesalePriceSchema`: number (`validation.amountRequired`), int, ≥ 1 (`validation.amountPositive`), ≤ 100000000.
- Processing:
  1. Validate the body (**before** the product lookup).
  2. The product must be a tenant product with `kind = ITEM` (inactive allowed). Otherwise → 404 "Product not found".
  3. If the new price differs from the current one (or there is none):
     - Upsert the price row, setting `updatedAt` and `updatedByName`.
     - Audit `wholesale.price.update`, entity `product`, `entityId = productId`, label `"<code> <name> · wholesale price"`, `before = Money | null`, `after = Money`.
  4. Same price → no write, no audit.
- Response `200`: `WholesalePriceRow`.
- Side effects (A-310):
  - Existing invoices keep their line prices.
  - The next invoice uses the new price.
  - A return linked to an invoice is still credited at that invoice's price.
  - Giving a product its first price puts it on the van product list.
  - There is no way to remove a product from the list.
  - No PIN is needed.

### 4.11 `GET /api/v1/wholesale/invoices`

- Guards: as 4.1.
- Query: `shopId?`, `routeId?` (the invoice's stored routeId), `date?` (YYYY-MM-DD local, `localDate(at) === date`), `status?` (`OPEN | PAID | VOIDED`, matched on the **derived** status).
- Sort: `at` desc.
- Response `200`: `WholesaleInvoice[]`:

```ts
interface WholesaleInvoiceLine {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  quantity: number;
  unitPrice: Money;
  lineTotal: Money;
  returnedQuantity: number;
}
interface WholesaleInvoiceVoid {
  at: string;
  voidedBy: string;
  approvedBy: string;
  reason: { code: string; label: string; comment?: string };
  refunded: { method: WholesalePaymentMethod; amount: Money } | null;
}
interface WholesaleInvoice {
  id: string;
  number: string;
  shopId: string;
  shopName: string;
  shopPhone: string | null;
  routeId: string | null;
  locationId: string;
  lines: WholesaleInvoiceLine[];
  total: Money;
  tax: Money;
  taxLabel: string;
  taxRateBps: number;
  paidNow: { method: WholesalePaymentMethod; amount: Money } | null;
  credit: Money;
  balance: Money; // derived (W-12); 0 when voided
  status: 'OPEN' | 'PAID' | 'VOIDED'; // derived
  dueDate: string;
  creditWarning: boolean;
  balanceBefore: Money;
  balanceAfter: Money;
  shares: { channel: 'SHARE' | 'WHATSAPP' | 'COPY'; at: string; by: string }[];
  prints: { at: string; by: string }[];
  note?: string;
  createdBy: string;
  at: string;
  voided?: WholesaleInvoiceVoid;
}
```

### 4.12 `GET /api/v1/wholesale/invoices/:id`

- Guards: as 4.1. 404 "Invoice not found". Response: `WholesaleInvoice`.

### 4.13 `POST /api/v1/wholesale/invoices` — WHO-003 sell from the van

- Guards: `FIELD_SALES` → `wholesale.manage` → `WHOLESALE`.
- Body:

```ts
interface WholesaleInvoiceRequest {
  shopId: string;
  locationId?: string; // the van; default: the shop's route van
  lines: { productId: string; quantity: number }[];
  paidNow: number; // minor units taken now (0 = all on credit)
  method?: WholesalePaymentMethod;
  note?: string;
}
```

zod (`wholesaleInvoiceSchema`):

| Field                | Rule                                       | Error key                                                      |
| -------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| `shopId`             | string min 1                               | `validation.shopRequired`                                      |
| `locationId`         | optional string min 1                      |                                                                |
| `lines`              | array min 1                                | `validation.invoiceEmpty`                                      |
| `lines[i].productId` | string min 1                               |                                                                |
| `lines[i].quantity`  | int ≥ 1 ≤ 100000                           | `quantityRequired`/`wholeUnits`/`quantityPositive`             |
| `paidNow`            | int ≥ 0 ≤ 100000000                        | `validation.amountRequired` / `validation.quantityNotNegative` |
| `method`             | optional enum                              |                                                                |
| `note`               | optional, trim, max 200                    |                                                                |
| superRefine          | a product repeated → `lines.<i>.productId` | `validation.lineTwice`                                         |
| superRefine          | `paidNow > 0 && !method` → `method`        | `validation.methodRequired`                                    |

Processing order:

1. Validate the body.
2. Find the shop → 404.
3. `!shop.isActive` → **409 `CONFLICT`** `details.reason = "SHOP_INACTIVE"`.
4. `van = vanFor(shop, body.locationId)` (400 / 403 / 400 `validation.vanRequired`).
5. For each line, the product must have a wholesale price. Otherwise → 400 `fieldErrors: { "lines.<i>.productId": "validation.itemRequired" }`. Build the line with `unitPrice = price`, `lineTotal = price × quantity`, `returnedQuantity = 0`, and the product snapshot.
6. `assertInStock(van, lines)` → **409 `CONFLICT`** `{ reason: "OUT_OF_STOCK", items: [{productId, name, onHand}] }` (A-269).
7. `total = Σ lineTotal`. If `paidNow > total` → **400** `fieldErrors: { paidNow: "validation.paidTooMuch" }`.
8. `taxRateBps = PosSettings(van).taxRateBps ?? 0`, `taxLabel = PosSettings(van).taxLabel ?? "VAT"`, `tax = includedTax(total, taxRateBps)` (W-6).
9. `before = outstanding(shop)` (W-8), `credit = total − paidNow`, `after = before + credit`.
10. `creditWarning = credit > 0 && shop.creditLimit > 0 && after > shop.creditLimit` (A-272; allowed and flagged, no PIN).
11. `number = nextNumber('WIN')`, `at = now`, `dueDate = localDate(at + paymentTermsDays days)`.
    - `paidNow = paidNow > 0 ? { method: method ?? 'CASH', amount } : null`
    - `shopPhone` = the primary phone, else null
    - `routeId = shop.routeId`
    - `locationId = van`
    - `createdBy = user`
12. For each line, post `SALE` of `−quantity` at the van, ref `{WHOLESALE_INVOICE, id, number}`, note = shop name, `at` = the invoice `at`.
13. Insert the invoice and its lines.
14. Audit `wholesale.invoice.create`, entity `wholesale-invoice`, label `"<WIN-…> · <shop> · <total/100> (<credit/100> on credit)"` with the suffix `" · over credit limit"` if `creditWarning`, `before = {outstanding: before}`, `after = {outstanding: after}`.

- Response **201**: `WholesaleInvoice` (derived balance and status).
- Transaction: steps 6–14 atomic, with ledger locks on (product, van).
- Note: the frontend's "Continue anyway" tick (A-272) is client-side only. The server does not require any flag.

Example response:

```json
{
  "id": "win_01J…",
  "number": "WIN-000012",
  "shopId": "shp_001",
  "shopName": "Lakshmi Stores",
  "shopPhone": "+94771100101",
  "routeId": "rte_A",
  "locationId": "loc_01VAN1",
  "lines": [
    {
      "productId": "prd_01B03",
      "code": "B03",
      "name": "Sandwich Bread (450g)",
      "unit": "pcs",
      "quantity": 10,
      "unitPrice": { "amount": 18000, "currency": "LKR" },
      "lineTotal": { "amount": 180000, "currency": "LKR" },
      "returnedQuantity": 0
    },
    {
      "productId": "prd_01S01",
      "code": "S01",
      "name": "…",
      "unit": "pcs",
      "quantity": 20,
      "unitPrice": { "amount": 9500, "currency": "LKR" },
      "lineTotal": { "amount": 190000, "currency": "LKR" },
      "returnedQuantity": 0
    }
  ],
  "total": { "amount": 370000, "currency": "LKR" },
  "tax": { "amount": 56441, "currency": "LKR" },
  "taxLabel": "VAT",
  "taxRateBps": 1800,
  "paidNow": { "method": "CASH", "amount": { "amount": 100000, "currency": "LKR" } },
  "credit": { "amount": 270000, "currency": "LKR" },
  "balance": { "amount": 270000, "currency": "LKR" },
  "status": "OPEN",
  "dueDate": "2026-10-29",
  "creditWarning": true,
  "balanceBefore": { "amount": 2466000, "currency": "LKR" },
  "balanceAfter": { "amount": 2736000, "currency": "LKR" },
  "shares": [],
  "prints": [],
  "createdBy": "Dinesh Kumar",
  "at": "2026-10-15T05:10:00.000Z"
}
```

Errors:

| Status | code                | details                                | When                                                                                                                                   |
| ------ | ------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 403    | FEATURE_NOT_ENABLED | feature                                | no FIELD_SALES or WHOLESALE                                                                                                            |
| 403    | FORBIDDEN           | permission / `reason: LOCATION_ACCESS` | no `wholesale.manage`; van not allowed (e.g. manager)                                                                                  |
| 400    | VALIDATION_FAILED   | fieldErrors                            | schema; no price (`lines.i.productId`); `paidNow: validation.paidTooMuch`; `locationId: validation.vanRequired`; "No van to sell from" |
| 404    | NOT_FOUND           | —                                      | shop                                                                                                                                   |
| 409    | CONFLICT            | `reason: SHOP_INACTIVE`                | inactive shop                                                                                                                          |
| 409    | CONFLICT            | `reason: OUT_OF_STOCK`, items          | van short                                                                                                                              |

### 4.14 `POST /api/v1/wholesale/invoices/:id/share` — A-273

- Guards: as 4.1.
- Body: `{ channel: 'SHARE' | 'WHATSAPP' | 'COPY' }` (zod `shareInvoiceSchema`).
- Processing:
  1. Find → 404.
  2. Validate.
  3. Append `{channel, at: now, by: user}` to `shares`.
  4. Audit `wholesale.invoice.share`, label `"<number> · <channel lower> · <shop>"`, `before = null`, `after = {channel}`.
- Response `200`: `WholesaleInvoice`.
- The server sends nothing. The client builds the text, share sheet or `wa.me` link.
- The mock does **not** block sharing a voided invoice; the UI hides the action (A-311 "can't be shared again"). **Decision for backend:** reject with 409 `CONFLICT` `reason: "INVOICE_VOIDED"`.

### 4.15 `POST /api/v1/wholesale/invoices/:id/print`

- Guards: as 4.1. No body.
- Processing:
  1. Find → 404.
  2. Append `{at, by}` to `prints`.
  3. Audit action `wholesale.invoice.print` the first time, `wholesale.invoice.reprint` after that, with label `"<number> · <shop>"` and before/after null.
- Response `200`: `WholesaleInvoice`.
- Printing a voided invoice is allowed (the printed copy shows Voided, A-311).

### 4.16 `POST /api/v1/wholesale/invoices/:id/void` — A-311

- Guards: as 4.1, plus the sensitive action `wholesale.void`.
- Body: `{ verification: SensitiveActionContext }` (zod `voidWholesaleInvoiceSchema` → `sensitiveActionSchema`: `verificationId` min 1; `reasonCode` min 1 `validation.reasonRequired`; `reasonComment` optional trim max 500 `validation.commentMax`).

Processing order (the state checks run **before** body validation and PIN consumption):

1. Find → 404.
2. Already voided → 409 `CONFLICT` `reason: "ALREADY_VOIDED"`, message "Invoice is already voided".
3. Any return linked to the invoice, or any line with `returnedQuantity > 0` → 409 `reason: "HAS_RETURNS"` ("Invoice has returns — record a return instead").
4. `localDate(invoice.at) !== localDate(now)` → 409 `reason: "NOT_TODAY"` ("Only today's invoices can be voided — record a return instead").
5. Validate the body.
6. `SensitiveActionService.consume(ctx, verification, 'wholesale.void')` → 428 / 403 `EMPLOYEE_NOT_AUTHORIZED` / 400 (reason not applicable; OTHER without a comment).
7. `before = outstanding(shop)`.
8. Set the void fields: `at = now`, `voidedBy = user`, `approvedBy = employee.fullName`, `reason = verified.reason`, `refunded = invoice.paidNow` (null if nothing was paid).
9. For each line, post `RETURN` of `+quantity` at `invoice.locationId`, ref `{WHOLESALE_INVOICE, invoice.id, invoice.number}` (the kind is **not** `VOID`), note `"Invoice voided · <shop>"`, `approvedBy`, `at = now`.
10. `after = outstanding(shop)` (the voided invoice is excluded).
11. Audit `wholesale.invoice.void`, entity `wholesale-invoice`, label `"<number> voided · <shop> · <total/100>"` with `" (<refunded/100> refunded)"` when paid, `before = {status: "ISSUED", outstanding: before}`, `after = {status: "VOIDED", outstanding: after, refunded: <minor units>}`, with `verified`.

- Response `200`: `WholesaleInvoice` with `status: "VOIDED"`, `balance: 0` and `voided`.
- Side effects:
  - Stock goes back into the van.
  - The invoice's credit leaves the balance.
  - Money previously allocated to the invoice is re-applied, by derivation, to the shop's other open items FIFO; any excess is credit in the shop's favour (W-10).
  - Excluded from sales and route totals.
  - It still counts as a visit.
  - The statement keeps the INVOICE row (`voided: true`) and adds a VOID row.
- Who can void: any user with `wholesale.manage` can call the endpoint, but the PIN must come from an employee holding `wholesale.void` (owner or manager; not a rep).

### 4.17 `GET /api/v1/wholesale/collections`

- Guards: as 4.1.
- Query: `shopId?`, `routeId?`, `date?` (local day equality), `days?` (`at >= start of local day (today − days)`).
  - In the mock, a non-numeric `days` produces an invalid date and a 500. **Decision for backend:** validate an int ≥ 0, else 400 `fieldErrors.days`.
- Sort: `at` desc.
- Response `200`: `WholesaleCollection[]`:

```ts
interface WholesaleCollection {
  id: string;
  number: string;
  shopId: string;
  shopName: string;
  routeId: string | null;
  amount: Money;
  method: WholesalePaymentMethod;
  reference?: string;
  allocations: { invoiceId: string; invoiceNumber: string; amount: Money }[]; // invoiceId "OPENING" for the opening balance
  balanceAfter: Money;
  note?: string;
  receivedBy: string;
  at: string;
}
```

### 4.18 `POST /api/v1/wholesale/collections` — WHO-004

- Guards: as 4.1.
- Body:

```ts
interface WholesaleCollectionRequest {
  shopId: string;
  amount: number; // minor units
  method: WholesalePaymentMethod;
  reference?: string;
  note?: string;
}
```

zod (`wholesaleCollectionSchema`):

| Field       | Rule                    | Error key                                                |
| ----------- | ----------------------- | -------------------------------------------------------- |
| `shopId`    | string min 1            | `validation.shopRequired`                                |
| `amount`    | int ≥ 1 ≤ 100000000     | `validation.amountRequired`, `validation.amountPositive` |
| `method`    | enum                    |                                                          |
| `reference` | optional, trim, max 40  |                                                          |
| `note`      | optional, trim, max 200 |                                                          |

Processing:

1. Validate.
2. Find the shop → 404.
3. `before = outstanding(shop)`. If `amount > before` → **400** `fieldErrors: { amount: "validation.amountTooHigh" }`, `details.outstanding = before` (A-274: it cannot exceed what is owed; if the shop owes ≤ 0, any amount fails).
4. `allocations = allocate(openItems(shop), amount)`: FIFO, oldest first, **no preferred invoice** for collections (W-10).
5. `number = nextNumber('COL')`, `balanceAfter = before − amount`, `receivedBy = user`, `at = now`, `routeId = shop.routeId`.
6. Audit `wholesale.collection.create`, **entity `wholesale-shop`**, `entityId = shop.id`, label `"<COL-…> · <shop> · <amount/100> <method lower>"`, `before = {outstanding: before}`, `after = {outstanding: before − amount}`.

- Response **201**: `WholesaleCollection`.
- No stock movements and no PIN. The location the money was taken at is not recorded.

### 4.19 `GET /api/v1/wholesale/returns`

- Guards: as 4.1.
- Query: `shopId?`, `routeId?`, `days?` (as 4.17; no `date` filter).
- Sort: `at` desc.
- Response `200`: `WholesaleReturn[]`:

```ts
interface WholesaleReturnLine {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  quantity: number;
  condition: 'GOOD' | 'DAMAGED' | 'EXPIRED' | 'WASTAGE';
  unitCredit: Money;
  lineCredit: Money;
}
interface WholesaleReturn {
  id: string;
  number: string;
  shopId: string;
  shopName: string;
  routeId: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  locationId: string;
  lines: WholesaleReturnLine[];
  credit: Money;
  allocations: { invoiceId: string; invoiceNumber: string; amount: Money }[];
  balanceAfter: Money;
  reason: { code: string; label: string; comment?: string };
  approvedBy: string;
  recordedBy: string;
  at: string;
}
```

### 4.20 `GET /api/v1/wholesale/returns/:id`

- Guards: as 4.1. 404 "Return not found".
- Response `200`: `WholesaleReturnDetail = WholesaleReturn & { movements: StockMovement[] }`. `movements` holds every movement with ref `{WHOLESALE_RETURN, id}`, in insertion order.

### 4.21 `POST /api/v1/wholesale/returns` — WHO-005

- Guards: as 4.1, plus the sensitive action `wholesale.return`.
- Body:

```ts
interface WholesaleReturnRequest {
  shopId: string;
  invoiceId?: string;
  lines: {
    productId: string;
    quantity: number;
    condition: 'GOOD' | 'DAMAGED' | 'EXPIRED' | 'WASTAGE';
  }[];
  verification: SensitiveActionContext;
}
```

zod (`wholesaleReturnSchema`):

| Field                | Rule                                                            | Error key                                          |
| -------------------- | --------------------------------------------------------------- | -------------------------------------------------- |
| `shopId`             | string min 1                                                    | `validation.shopRequired`                          |
| `invoiceId`          | optional string min 1                                           |                                                    |
| `lines`              | array min 1                                                     | `validation.returnEmpty`                           |
| `lines[i].productId` | string min 1                                                    |                                                    |
| `lines[i].quantity`  | int ≥ 1 ≤ 100000                                                | `quantityRequired`/`wholeUnits`/`quantityPositive` |
| `lines[i].condition` | enum                                                            |                                                    |
| superRefine          | the same `(productId, condition)` twice → `lines.<i>.productId` | `validation.lineTwice`                             |
| `verification`       | `sensitiveActionSchema`                                         |                                                    |

Processing order:

1. Validate.
2. Find the shop → 404.
3. If `invoiceId` is given, find the invoice → 404 "Invoice not found".
4. If the invoice is for another shop → 400 `fieldErrors: { invoiceId: "validation.required" }`.
5. If the invoice is voided → **409 `CONFLICT`** `reason: "INVOICE_VOIDED"`.
6. `van = invoice ? invoice.locationId : vanFor(shop)`. Then check location access to `van` (403 `LOCATION_ACCESS`).
7. **Cap (linked only)**: `wanted[productId]` = Σ quantity over **all conditions**. For each line i (in order):
   - The product is not on the invoice, **or** `wanted[productId] > line.quantity − line.returnedQuantity` → 400 `fieldErrors: { "lines.<i>.quantity": "validation.invoiceReturnTooMany" }`.
   - An unlinked return has **no** quantity cap.
8. Unit credit = the invoice line's `unitPrice` (linked and the product is on the invoice), else the **current** wholesale price. None → 400 `fieldErrors: { "lines.<i>.productId": "validation.itemRequired" }`. `lineCredit = unit × quantity`.
9. `SensitiveActionService.consume(ctx, verification, 'wholesale.return')` → 428 / 403 / 400. The approving employee needs `wholesale.manage`. The reasons come from the WHO group plus general ones (W-17).
10. `credit = Σ lineCredit`, `before = outstanding(shop)`.
11. `allocations = allocate(openItems(shop), credit, preferId = invoice?.id)`: the linked invoice first, then FIFO (W-10).
12. `number = nextNumber('WRN')`, `balanceAfter = before − credit` (**may go negative**: credit in the shop's favour), `reason = verified.reason`, `approvedBy = employee.fullName`, `recordedBy = user`, `routeId = shop.routeId`, `locationId = van`.
13. Movements, for each line **in order**:
    - `RETURN` +qty at the van, ref `{WHOLESALE_RETURN, id, number}`, note `"<shop> · <condition lower>"`.
    - If `condition !== 'GOOD'`: `WASTAGE` −qty, same ref, `reason = {code: condition, label: {DAMAGED: "Damaged", EXPIRED: "Expired", WASTAGE: "Wastage"}[condition]}`, `approvedBy`.
14. If linked: for each line, `invoiceLine.returnedQuantity += quantity`.
15. Audit `wholesale.return.create`, **entity `wholesale-shop`**, `entityId = shop.id`, label `"<WRN-…> · <shop> · <name> ×<qty> <condition lower>, …"`, `before = {outstanding: before}`, `after = {outstanding: before − credit}`, with `verified`.

- Response **201**: `WholesaleReturnDetail`.
- Transaction: steps 9–15 atomic.

---

## 5. Business rules

- **W-1 (A-268)** Shops are separate records, not POS customers. Wholesale debt is separate from retail credit.
- **W-2 (A-269)** A van is a stock location (`type = VAN`). An invoice cannot take more than is in the van (409 `OUT_OF_STOCK`). Sales post `SALE` referencing the invoice. Vans are loaded via INV-005 transfers.
- **W-3 (A-270)** Selling requires access to the van location. The manager has no van, so a manager's invoice create gets 403 `FORBIDDEN` (`LOCATION_ACCESS`).
- **W-4 (A-271)**
  - Prices come from the tenant wholesale price list and are VAT **inclusive**.
  - There are no discounts.
  - An invoice records what was paid at the shop (one method: cash, bank transfer or cheque). `paidNow ≤ total`. The rest is credit, due after the shop's payment terms (`dueDate = localDate(at) + terms days`).
  - Invoices cannot be edited.
- **W-5 (A-272) Credit limit**:
  - `creditWarning = credit > 0 && limit > 0 && balanceAfter > limit`.
  - Going over the limit is allowed. The invoice is flagged and the audit label notes it. **No PIN.**
  - `limit = 0` means no limit.
  - `overLimit` (shop) = `limit > 0 && outstanding > limit`.
- **W-6 VAT extraction** from a VAT-inclusive total (port it exactly; `Math.round` is half-up for positive values):
  ```ts
  export const includedTax = (total: number, bps: number) =>
    bps > 0 ? Math.round((total * bps) / (10_000 + bps)) : 0;
  // 370_000 @ 1800 bps → 370000*1800/11800 = 56440.68 → 56_441
  ```
  The tax rate and label are taken from the **van's** `PosSettings` (`taxRateBps`, `taxLabel`), with defaults `0` and `"VAT"`. Tax is computed on the invoice total, not per line.
- **W-7 (A-273)**
  - Share records `{channel, at, by}`. Print records `{at, by}`; the first is audited as `print`, later ones as `reprint`.
  - There is no server-side sending and no PDF.
- **W-8 (A-274) Outstanding** = `openingBalance + Σ credit of LIVE (not voided) invoices − Σ collections.amount − Σ returns.credit`. It may be negative (credit in the shop's favour).
- **W-9 Open items** = the opening balance (if > 0; id `"OPENING"`, number `"Opening balance"`, `at = openingAt`, `dueDate = localDate(openingAt) + terms`) plus every live invoice (`amount = credit`), sorted by `at` ascending. `remaining = amount − allocated(item)`. Only `remaining > 0` items are open.
- **W-10 Allocation**:
  - At creation, collections are allocated FIFO over the open items. Returns are allocated to the **linked invoice first**, then FIFO.
  - The stored allocations are the source of truth, with one exception: **allocations pointing to a voided invoice are "loose"**. At read time, the loose total is re-applied FIFO over the live items, oldest first, up to each item's unpaid amount (A-311). Whatever is left over is unallocated credit (it shows in `outstanding` as a negative balance).
  - Return credit in excess of the open items is **not** allocated at creation and is **not** re-applied to later invoices in the mock: such an invoice shows its full balance while the shop's outstanding is lower. **Decision for backend:** keep the mock behaviour for parity, or treat `Σ credits − Σ stored allocations` as loose too (recommended; it keeps Σ invoice balances = outstanding).
- **W-11 Overdue** = Σ `remaining` of open items whose `dueDate < today` (local; string compare of YYYY-MM-DD).
- **W-12 Invoice balance/status**:
  - Voided → balance 0, `VOIDED`.
  - Otherwise `balance = max(0, credit − allocated(invoice))` (W-10). `OPEN` if balance > 0, else `PAID`. An invoice fully paid at the shop (credit 0) is `PAID`.
- **W-13 Statement** (WHO-002). The rows are built, then sorted by `at` ascending, then given a running balance starting at 0:
  - `OPENING` (if `openingBalance ≠ 0`): id `"<shopId>:opening"`, number null, description `"Balance brought forward"`, `+openingBalance`, `at = openingAt`.
  - `INVOICE` for **every** invoice, voided included: id = invoice id, number, refId, description `"Invoice, part paid at the shop"` if `paidNow > 0`, else `"Invoice on credit"`, amount `+credit`, `voided: true` if voided. Cash paid at the shop never appears as its own line (A-274).
  - `VOID` for voided invoices: id `"<invoiceId>:void"`, number = the invoice number, refId = invoice id, description `"Invoice voided · <reason label>"`, amount `−credit`, `at = voidedAt`.
  - `COLLECTION`: description `"Collection · <method with the first '_' replaced by a space, lower-cased>"` (e.g. "Collection · bank transfer"), amount `−amount`.
  - `RETURN`: description `"Return · <reason label>"`, amount `−credit`.
  - The final running balance equals `outstanding`.
- **W-14 (WHO-001) Uniqueness**: within a tenant, a shop name (trim, case-insensitive) and every phone number (E.164) belong to one shop. A clash → **409 CONFLICT** with `details.fieldErrors` (`name: validation.shopNameTaken`, `phones.<i>.number: validation.shopPhoneTaken`). Updating a shop does not clash with itself. Inactive shops count too.
- **W-15 Phone search**: when the search string matches `^[\d\s+().-]+$`, take `digits` = its digits. A phone matches if `digits.length >= 3` **and** (`e164.includes(digits)` **or** `("0" + e164.slice(3)).includes(digits)`). The local form assumes a 2-digit country code after `+` (Sri Lanka `+94`). Examples: `"077 110 0105"`, `"0771100105"`, `"771100105"` and `"+94 77 110 0105"` all match `+94771100105`.
- **W-16 (A-275) Returns**:
  - Employee PIN `wholesale.return` (anyone with `wholesale.manage`) and a reason.
  - Linked to an invoice: the cap is invoiced − already returned (summed across conditions), credited at the invoice price, against that invoice first.
  - Unlinked: credited at today's price, no cap.
  - Every item goes back into the van as `RETURN`. `DAMAGED`, `EXPIRED` and `WASTAGE` then go out as `WASTAGE`, so only `GOOD` stock can be resold.
  - A voided invoice cannot take returns (409 `INVOICE_VOIDED`).
- **W-17 Reasons**:
  - `wholesale.return`: `DAMAGED`, `EXPIRED`, `SPOILED`, `UNSOLD` + general (`MANAGER_INSTRUCTION`, `OTHER` with a comment).
  - `wholesale.void`: `CUSTOMER_CHANGED`, `WRONG_ITEM_SOLD`, `PAYMENT_ERROR`, `DUPLICATE_SALE` + general.
  - See `04-audit-and-reasons.md`.
- **W-18 (A-311) Void**:
  - Same local day only, once, and only with no returns linked. Manager-level PIN (`wholesale.void`) and a reason.
  - Stock back as `RETURN`, the credit leaves the balance, the cash paid is recorded as refunded (same method).
  - The invoice is kept and marked VOIDED.
  - Excluded from the sales report, location sales and route totals, but counted as a visit and in `lastVisitAt`.
  - Cannot be shared again (Decision, 4.14). Cannot take returns.
- **W-19 (A-276) Route visit**: a stop is visited on a day when the shop had an invoice (incl. voided), collection or return that day. `scheduled` = the route's `days` include the date's weekday.
- **W-20 (A-310)** Changing the price list needs `wholesale.prices` (owner, manager; not reps). Every change is audited old → new. Same-price saves are not audited. Price > 0.
- **W-21 Numbering**: `WIN-NNNNNN`, `COL-NNNNNN` and `WRN-NNNNNN` per tenant (6 digits). `SHP-NNN` (3 digits). Route codes are seed data (`RT-A`).
- **W-22 Local day**: every "today" / `date` / same-day comparison uses the local date. The mock uses the browser's timezone. **Decision for backend:** use the tenant timezone (`Tenant.timezone`).

---

## 6. State machines

### 6.1 Invoice

```mermaid
stateDiagram-v2
    [*] --> OPEN: POST /invoices (credit > 0)
    [*] --> PAID: POST /invoices (credit = 0)
    OPEN --> PAID: collections / return credits cover it (derived)
    OPEN --> VOIDED: POST /void (same day, no returns, PIN)
    PAID --> VOIDED: POST /void (same day, no returns, PIN)
    VOIDED --> [*]
```

`OPEN`/`PAID` are derived from allocations. Because collections and returns are never reversed, an invoice's balance can only fall: re-application after voiding a _different_ invoice only adds money. So PAID never goes back to OPEN. `VOIDED` is terminal.

| From                          | Event                            | To     | Error when illegal                                 |
| ----------------------------- | -------------------------------- | ------ | -------------------------------------------------- |
| OPEN/PAID                     | void, same local day, no returns | VOIDED | —                                                  |
| VOIDED                        | void                             | —      | 409 `ALREADY_VOIDED`                               |
| OPEN/PAID with returns        | void                             | —      | 409 `HAS_RETURNS`                                  |
| OPEN/PAID from an earlier day | void                             | —      | 409 `NOT_TODAY`                                    |
| VOIDED                        | linked return                    | —      | 409 `INVOICE_VOIDED`                               |
| any                           | share / print                    | same   | (Decision: share on VOIDED → 409 `INVOICE_VOIDED`) |

Check precedence on void: `ALREADY_VOIDED` → `HAS_RETURNS` → `NOT_TODAY` → body → PIN.

### 6.2 Shop

`isActive` true ⇄ false via PUT. An inactive shop cannot be invoiced (409 `SHOP_INACTIVE`). It is hidden from route stops and `shopCount`, but stays in lists and can still take collections and returns (the mock does not block them).

---

## 7. Sensitive actions used

| Action code        | Approving employee permission | PIN | Reason | Endpoint                            |
| ------------------ | ----------------------------- | --- | ------ | ----------------------------------- |
| `wholesale.return` | `wholesale.manage`            | yes | yes    | `POST /wholesale/returns`           |
| `wholesale.void`   | `wholesale.void`              | yes | yes    | `POST /wholesale/invoices/:id/void` |

Call `SensitiveActionService.consume(ctx, verification, actionCode)` (`04-audit-and-reasons.md`). It returns `{employee:{id,code,fullName}, reason:{code,label,comment?}, permission}`, and the audit event stores all three.

The credit-limit override needs **no** PIN (A-272). Price changes need **no** PIN (A-310).

---

## 8. Acceptance tests

Seed: Van 1 `loc_01VAN1` (type VAN, tax 1800 bps "VAT").

Routes:

- `rte_A` RT-A, days [1,3,5,0], shops SHP-001…004
- `rte_B` RT-B, days [2,4,6], shops SHP-005…008

Shops: 8 in total.

- `shp_001` Lakshmi Stores: limit 2,500,000, outstanding 2,466,000, terms 14
- `shp_006` Sea View Stores: overdue
- `shp_007` Nimal Traders: new, no history
- `shp_008` Station Canteen: overdue

Wholesale prices (minor units): B01 29,000; B02 20,000; B03 bread 18,000; S01 bun 9,500; S03 12,000.

Van stock: bread 40, bun 80, etc.

Users: rep (Dinesh, PIN 7777, Van 1 only); manager (Suresh, PIN 2222, Main + Bakery); owner (Nirmala, PIN 1111). Next invoice number: `WIN-000012`.

**AT-WHO-01 seeded balances, limits, overdue, route of the day**

- Given the rep,
- When `GET /wholesale/shops`,
- Then there are 8 items.
  - Lakshmi = `{outstanding: 2_466_000, creditLimit: 2_500_000, overLimit: false}`.
  - Sea View `overdue > 0`. Nimal `lastVisitAt = null`. `summary.overdue > 0`.
  - `?balance=OVERDUE` includes SHP-006 and SHP-008.
- And each of `search = "077 110 0105"`, `"0771100105"`, `"771100105"`, `"+94 77 110 0105"` returns exactly `[SHP-005]`.
- And `search = "ruwan"` (owner name) and `search = "SHP-001"` each return exactly 1 shop.
- And Lakshmi's ledger ends with `balance = 2_466_000` and contains INVOICE, COLLECTION and RETURN rows.
- And the route whose `days` includes today's weekday has an overview with `scheduled = true`, stops with stopOrders `[1,2,3,4]`, and `van.items` bread onHand = 40.

**AT-WHO-02 sell, credit, over-limit warning, ledger, share/print**

- Given the rep,
- When `POST /wholesale/invoices {shopId: shp_001, lines: [bread 10, bun 20], paidNow: 100_000, method: CASH}`,
- Then 201 `{number: "WIN-000012", total: 370_000, credit: 270_000, balance: 270_000, status: OPEN, creditWarning: true, balanceBefore: <before>, balanceAfter: before + 270_000, locationId: VAN}` and `tax.amount = 56_441`.
- And van bread −10, Lakshmi owes +270_000, and `overLimit = true`.
- And the newest bread movement at the van = `{type: SALE, quantity: −10, reference: {kind: WHOLESALE_INVOICE, number: <WIN>}}`.
- When share `{channel: WHATSAPP}` and then print,
- Then `shares.channel = [WHATSAPP]` and `prints.length = 1`.

**AT-WHO-03 collections FIFO**

- Given the rep and Sea View's OPEN invoices sorted by `at` ascending,
- When collecting `oldest.balance + 50_000` in CASH,
- Then `allocations.invoiceId = [oldest.id, second.id]`, `balanceAfter = before − oldest.balance − 50_000`, and the oldest invoice is `PAID`.
- When collecting `before × 10` → 400 `VALIDATION_FAILED`.

**AT-WHO-04 returns: restock good, waste the rest, cap, PIN**

- Given the rep and Lakshmi's newest invoice (with bread),
- When returning `{invoiceId, lines: [bread 2 GOOD, bread 3 EXPIRED], verification: PIN 7777 + EXPIRED}`,
- Then `credit = 5 × unitPrice`, `approvedBy = "Dinesh Kumar"`, `invoiceNumber = invoice.number`, and `movements = [[RETURN, 2], [RETURN, 3], [WASTAGE, −3]]`.
- And van bread +2, buns unchanged, owed −5×price, `allocations[0].invoiceId = invoice.id`, and the invoice's bread line has `returnedQuantity = 5`.
- When returning bread `line.quantity` GOOD against the same invoice → 400 `VALIDATION_FAILED`.
- When an unlinked return uses `verificationId: "nope"` → 428 `VERIFICATION_REQUIRED`.

**AT-WHO-05 van stock limit and paid-too-much**

- Given the rep,
- When invoicing Nimal for bread 999 → 409 `{reason: OUT_OF_STOCK}`.
- When invoicing bread 1 with `paidNow 999_999` CASH → 400 `VALIDATION_FAILED`.

**AT-WHO-06 access**

- The grocery owner → `GET /wholesale/shops` 403 `FEATURE_NOT_ENABLED`.
- A cashier → 403 `FORBIDDEN`.
- The manager at Main → `GET /shops` has 8 items, but `POST /invoices` → 403 `FORBIDDEN` (no van).

**AT-WHO-07 create shop at the end of the route**

- Given the rep,
- When `POST /wholesale/shops {name: "Beach Kiosk", phones: [{number: "0771100199", primary: true}], routeId: "rte_B", creditLimit: 500_000, paymentTermsDays: 7}`,
- Then 201 `{code: "SHP-009", stopOrder: 5, phones: [{number: "+94771100199"}], outstanding: 0}`.

**AT-WHO-08 duplicate name/phone**

- Given the rep,
- When creating a shop named Lakshmi's name upper-cased, with Lakshmi's phone in local form (`"0" + number.slice(3)`),
- Then 409 `CONFLICT` `fieldErrors = {name: validation.shopNameTaken, "phones.0.number": validation.shopPhoneTaken}`.
- When `name: "Lakshmi Two"` uses the same phone → `fieldErrors["phones.0.number"] = validation.shopPhoneTaken`.
- When Lakshmi is updated with her own unchanged data → 200 `{id: shp_001}`.

**AT-WHO-09 price list (A-310)**

- Given the rep:
  - `GET /wholesale/prices` → 403 `FORBIDDEN`; `PUT /prices/bread {19_000}` → 403.
  - Invoice Nimal bread 1 → `unitPrice = 18_000`.
- Given the owner:
  - The bread row = `{price: 18_000, retailPrice: number, updatedAt: null}`. Some row has `price = null`.
  - `search = "sandwich"` → `[bread]`.
  - `PUT {price: 0}` → 400 `fieldErrors.price = validation.amountPositive`.
  - `PUT {19_000}` → `{price: 19_000, updatedBy: <name>}`, and the newest `wholesale.price.update` audit = `{entityId: bread, before.amount: 18_000, after.amount: 19_000}`.
- Given the manager: `PUT {18_500}` succeeds.
- Given the rep again: the old invoice still has 18_000, `GET /products?locationId=VAN` shows bread at 18_500, and a new invoice uses 18_500.

**AT-WHO-10 void**

- Given the owner records the wholesale channel of today's sales report,
- And the rep sells Nimal bread 10 with 50_000 CASH → `credit = 130_000`, and Nimal owes +130_000,
- And the route sales total (overview for today) is recorded.
- When the PIN verify for `wholesale.void` uses 7777 (rep) → 403 `EMPLOYEE_NOT_AUTHORIZED`.
- When the owner voids with `verificationId "nope"` → 428.
- When the owner voids with PIN 1111 + `WRONG_ITEM_SOLD`,
- Then `{status: VOIDED, balance: 0, total: 180_000, voided: {approvedBy: "Nirmala Rajan", reason.code: WRONG_ITEM_SOLD, refunded: {method: CASH, amount: 50_000}}}`.
- And the van's bread is restored, and Nimal's owed is restored.
- And the newest van bread movement = `{type: RETURN, quantity: 10, reference: {kind: WHOLESALE_INVOICE, number}}`.
- And `GET /invoices?shopId=Nimal&status=VOIDED` = `[invoice.id]`.
- And the ledger = `[[INVOICE, 130_000, voided true], [VOID, −130_000, false]]`, with the last balance = the owed amount before.
- And the newest `wholesale.invoice.void` audit has `entityId = invoice.id`, `employee.fullName = "Nirmala Rajan"`, `reason.code = WRONG_ITEM_SOLD`.
- And the sales report's wholesale channel `{invoices, total}` equals the earlier figures, and the route sales = after-sale − 180_000.
- When it is voided again → 409 `ALREADY_VOIDED`.
- When the rep posts a linked return on it → 409 `INVOICE_VOIDED`.

**AT-WHO-11 void only today and with no returns**

- Given an old Lakshmi invoice with no returns, and a new Nimal invoice (bread 2, on credit) with a linked return of 1 GOOD (PIN 7777, UNSOLD),
- When the manager voids the old one with a bogus verification → 409 `NOT_TODAY`. (The state checks come before the PIN.)
- When the manager voids the new one → 409 `HAS_RETURNS`.

**AT-WHO-12 money on a voided invoice is re-applied FIFO**

- Given the rep sells Nimal bread 10 on credit (`first`), collects 100_000 CASH, and sells bread 2 on credit (`second`, credit 36_000, OPEN),
- When the manager voids `first` with PIN 2222,
- Then `second` = `{status: PAID, balance: 0}` and Nimal owes −64_000.
- When the rep sells bread 5 on credit (`third`),
- Then `third.balance = 90_000 − 64_000` and Nimal owes 26_000.

Additional tests the backend must add:

- **AT-WHO-13** Invoice for an inactive shop → 409 `SHOP_INACTIVE`.
- **AT-WHO-14** Invoice line for a product without a wholesale price → 400 `fieldErrors["lines.0.productId"] = validation.itemRequired`.
- **AT-WHO-15** Invoice with `locationId` = a non-VAN location the user can access → 400 `fieldErrors.locationId = validation.vanRequired`.
- **AT-WHO-16** Return linked to another shop's invoice → 400 `fieldErrors.invoiceId`.
- **AT-WHO-17** `includedTax(0, 1800) = 0`; `includedTax(118, 1800) = 18`; `includedTax(x, 0) = 0`.
- **AT-WHO-18** The second print is audited as `wholesale.invoice.reprint`.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/wholesale/
  wholesale.module.ts
  controllers/routes.controller.ts        // GET /wholesale/routes, /routes/:id/overview
  controllers/shops.controller.ts         // /wholesale/shops*, /shops/:id/ledger
  controllers/products.controller.ts      // GET /wholesale/products
  controllers/prices.controller.ts        // GET/PUT /wholesale/prices*
  controllers/invoices.controller.ts      // /wholesale/invoices* (create, share, print, void)
  controllers/collections.controller.ts
  controllers/returns.controller.ts
  services/balance.service.ts             // outstanding, openItems, allocate, allocated, invoiceView, ledger (pure core + loaders)
  services/van.service.ts                 // vanFor, vanParam
  services/*.service.ts
  domain/tax.ts                           // includedTax
  dto/*.ts                                // zod ported from fe-reference/validation/wholesale.ts (+ phone schema)
```

Dependencies:

- `PrismaService`
- `InventoryService` (`postMovement`, `assertInStock`, `onHandMany`, `nextNumber`)
- `SensitiveActionService`
- `AuditService`
- `LocationAccessService`
- `SettingsService` (PosSettings by location: `taxRateBps`, `taxLabel`)
- `PhoneService.normalize` (shared with customers)

Export `WholesaleReadService` (live invoices by day and location) for the **reports** module: wholesale is an "Other channels" line excluding voided invoices (A-287, A-289, A-311).

### 9.2 Balance core (port verbatim, pure functions over loaded rows)

```ts
export const OPENING_ID = 'OPENING';

interface Item {
  id: string;
  number: string;
  at: string;
  dueDate: string;
  amount: number;
}
export interface OpenItem {
  id: string;
  number: string;
  at: string;
  dueDate: string;
  remaining: number;
}

function itemsOf(shop, liveInvoices): Item[] {
  const items: Item[] = [];
  if (shop.openingBalance > 0)
    items.push({
      id: OPENING_ID,
      number: 'Opening balance',
      at: shop.openingAt,
      dueDate: addDays(shop.openingAt, shop.paymentTermsDays),
      amount: shop.openingBalance,
    });
  for (const i of liveInvoices)
    items.push({
      id: i.id,
      number: i.number,
      at: i.at,
      dueDate: i.dueDate,
      amount: i.creditAmount,
    });
  return items.sort((a, b) => a.at.localeCompare(b.at));
}

/** Stored allocations count where they point; allocations to voided invoices are re-applied FIFO. */
function allocated(
  items: Item[],
  allocations: { targetId: string; amount: number }[],
): Map<string, number> {
  const live = new Set(items.map((i) => i.id));
  const paid = new Map<string, number>();
  let loose = 0;
  for (const a of allocations) {
    if (live.has(a.targetId)) paid.set(a.targetId, (paid.get(a.targetId) ?? 0) + a.amount);
    else loose += a.amount;
  }
  for (const i of items) {
    if (loose <= 0) break;
    const take = Math.min(loose, i.amount - (paid.get(i.id) ?? 0));
    if (take > 0) {
      paid.set(i.id, (paid.get(i.id) ?? 0) + take);
      loose -= take;
    }
  }
  return paid;
}

export function openItems(items: Item[], paid: Map<string, number>): OpenItem[] {
  return items
    .map(({ amount, ...i }) => ({ ...i, remaining: amount - (paid.get(i.id) ?? 0) }))
    .filter((x) => x.remaining > 0);
}

/** A preferred invoice first (returns), then FIFO. */
export function allocate(items: OpenItem[], amount: number, preferId?: string | null) {
  const ordered = preferId
    ? [...items.filter((i) => i.id === preferId), ...items.filter((i) => i.id !== preferId)]
    : items;
  const out: { targetId: string; targetNumber: string; amount: number }[] = [];
  let left = amount;
  for (const i of ordered) {
    if (left <= 0) break;
    const take = Math.min(left, i.remaining);
    if (take > 0) {
      out.push({ targetId: i.id, targetNumber: i.number, amount: take });
      left -= take;
    }
  }
  return out;
}

export const outstandingOf = (shop, liveInvoices, collections, returns) =>
  shop.openingBalance +
  sum(liveInvoices, (i) => i.creditAmount) -
  sum(collections, (c) => c.amount) -
  sum(returns, (r) => r.creditAmount);

export function overdueOf(open: OpenItem[], today: string) {
  return open.filter((i) => i.dueDate < today).reduce((s, i) => s + i.remaining, 0);
}

export function invoiceBalance(invoice, paid: Map<string, number>) {
  if (invoice.voidedAt) return { balance: 0, status: 'VOIDED' as const };
  const balance = Math.max(0, invoice.creditAmount - (paid.get(invoice.id) ?? 0));
  return { balance, status: balance > 0 ? ('OPEN' as const) : ('PAID' as const) };
}

export const includedTax = (total: number, bps: number) =>
  bps > 0 ? Math.round((total * bps) / (10_000 + bps)) : 0;

/** YYYY-MM-DD `days` after an instant, in the tenant timezone. */
export const addDays = (at: string, days: number, tz: string) =>
  localDate(addCalendarDays(at, days, tz), tz);
```

The API returns allocations as `{ invoiceId: targetId, invoiceNumber: targetNumber, amount: Money }`.

### 9.3 Transactions & concurrency

- Invoice create, void, collection create and return create each run in **one** transaction.
- Take a per-shop advisory lock (`pg_advisory_xact_lock(hash(tenantId, shopId))`) before computing `outstanding` and the open items, so two collections cannot both pass the "≤ owed" check and allocations stay consistent.
- Ledger movements use the inventory locking rules (per product+location).
- Void: lock the invoice row `FOR UPDATE` and re-check `voidedAt IS NULL` inside the transaction.
- Linked return: lock the invoice row and re-check the `returnedQuantity` cap inside the transaction.
- The sensitive-action verification is consumed in the same transaction (rolled back on failure).

### 9.4 Performance

Shop list and route overview derive balances for many shops. Load all live invoices, collections, returns and allocations for the tenant (or the route's shops) in batched queries, then compute in memory with the pure functions above. Do not run N+1 queries per shop.

### 9.5 Decisions for backend (summary)

1. Share on a VOIDED invoice → 409 `INVOICE_VOIDED` (the mock allows it; A-311 and the UI say no).
2. Validate `routeId` on shop update, and move `stopOrder` to the end when the route changes.
3. Use a `SHP` sequence for shop codes (mock: count + 1).
4. Validate the `days` and `date` query params (the mock 500s on a bad `days`).
5. Excess return credit beyond the open items: keep the mock behaviour (not re-applied) or treat it as loose (recommended).
6. Opening balances and routes have no API (seed only). Provide an import/admin path.
7. Use the tenant timezone for every local-day comparison (void same-day, `date` filters, `dueDate`, overdue, overview).
8. Routes list order: sort by `code`.
9. Keep `FORBIDDEN` + `details.reason = "LOCATION_ACCESS"` (not `LOCATION_NOT_ALLOWED`) when the van/body location is not allowed; the tests expect `FORBIDDEN`.
