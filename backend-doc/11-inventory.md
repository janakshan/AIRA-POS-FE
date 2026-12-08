# 11 — Inventory & the Stock Ledger (INV-001…006) — CANONICAL

> **This is the canonical specification of the stock ledger.** Orders (07), restaurant/KOT cancel (08), recipes & prepared items (13), bakery production (14), purchasing (12), wholesale (17) and staff meals (16) **must** post stock through the `InventoryService` defined in §9.2 and must not write `StockMovement` / `StockLevel` rows themselves.
>
> Conventions (prefix, headers, error envelope, pagination, money, IDs, transactions, audit, sensitive actions) are in `01-architecture-and-conventions.md`, `02-auth-and-identity.md`, `03-access-control.md`, `04-audit-and-reasons.md` and are not redefined here.
>
> **Behaviour reference (source of truth):**
>
> - `fe-reference/api-client/endpoints.ts` → `inventory.*`, `stockMovements.*`, `stockAdjustments.*`, `stockTransfers.*`
> - `fe-reference/types/inventory.ts`, `fe-reference/types/sensitive-actions.ts`
> - `fe-reference/validation/inventory.ts`, `fe-reference/validation/catalog.ts` (`sensitiveActionSchema`)
> - `fe-reference/mocks/inventory.ts` (ledger helpers: `onHand`, `onHandIndex`, `statusOf`, `trackedPairs`, `levelFor`, `locationStock`, `postMovement`, `assertInStock`, `nextInventoryNumber`)
> - `fe-reference/mocks/handlers/inventory.ts` + `inventory.test.ts`
> - Posting call sites: `mocks/recipes.ts`, `mocks/handlers/{orders,purchasing,production,recipes,wholesale,staff}.ts`
> - Seeds: `mocks/db/inventory-seed.ts`, `production-seed.ts`, `purchasing-seed.ts`, `wholesale-seed.ts`, `staff-seed.ts`
> - `fe-reference/ASSUMPTIONS.md` A-243…A-249 (inventory), A-250/A-253 (purchase), A-255…A-259 (recipes), A-260…A-267 (bakery), A-269/A-275 (wholesale), A-284/A-312 (staff meals), A-289 (stock report)

---

## 1. Purpose & scope

| Screen  | What it needs                                                                                                                |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| INV-001 | Stock overview per location (or "all my locations") with OK/LOW/OUT status, search, category/status filters, summary counts. |
| INV-002 | One item at every location the user can access + its 20 most recent movements.                                               |
| INV-003 | The stock ledger (movement history) with filters.                                                                            |
| INV-004 | Stock adjustments (Count / Add / Remove / Wastage / Staff meal) with employee PIN + reason (FLOW-INV-001).                   |
| INV-005 | Stock transfers between locations: Dispatch → Receive (or Cancel while in transit).                                          |
| INV-006 | Low/out-of-stock list across the user's locations; set minimum stock per item & location.                                    |

Plus the **ledger engine** used by every other module: posting movements, the on-hand balance, the no-negative rule, the stock check used by sales, OK/LOW/OUT status, and the per-tenant document numbering for `ADJ- TRF- PO- GRN- PLN- BAT- WIN- COL- WRN- SML- SFT-`.

**Stock is a ledger (A-243):** on hand for (product, location) is **always** the sum of that pair's movements. There is no user-editable quantity. Every change is a `StockMovement` with a type, signed whole-unit quantity, reference, who did it, who approved it and why.

Out of scope: POS-side "stock" on location products (`LocationStock`) is served by the catalog (05) using `InventoryService.getLocationStock()`; made-to-order "can make" figures are in 13; the REP-004 stock report is in 15.

---

## 2. Feature gate & permissions

Every endpoint in this document:

1. `JwtAuthGuard`
2. `@RequireLocation()` — **`X-Location-Id` is required** for every inventory endpoint (mock: `resolveContext(request, { requireLocation: true })`). Missing → `400 VALIDATION_FAILED` "X-Location-Id header is required". Not allowed → `403 LOCATION_NOT_ALLOWED { locationId }`.
3. `@RequireFeature('INVENTORY')` → `403 FEATURE_NOT_ENABLED { feature: 'INVENTORY' }`.
4. `@RequirePermission(...)` → `403 FORBIDDEN { permission }`.

| Endpoint                                         | Permission                                                                                                            |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `GET /inventory`                                 | `inventory.view`                                                                                                      |
| `GET /inventory/low-stock`                       | `inventory.view`                                                                                                      |
| `GET /inventory/:productId`                      | `inventory.view`                                                                                                      |
| `PATCH /inventory/:productId/levels/:locationId` | `inventory.adjust`                                                                                                    |
| `GET /stock-movements`                           | `inventory.view`                                                                                                      |
| `GET /stock-adjustments`                         | `inventory.view`                                                                                                      |
| `POST /stock-adjustments`                        | `inventory.adjust` (user) **+** sensitive action `inventory.adjust` (employee PIN, employee needs `inventory.adjust`) |
| `GET /stock-transfers`                           | `inventory.view`                                                                                                      |
| `GET /stock-transfers/:id`                       | `inventory.view`                                                                                                      |
| `POST /stock-transfers`                          | `inventory.transfer`                                                                                                  |
| `POST /stock-transfers/:id/receive`              | `inventory.transfer`                                                                                                  |
| `POST /stock-transfers/:id/cancel`               | `inventory.transfer`                                                                                                  |

Seeded roles: Owner/Manager all three; Cashier and Kitchen `inventory.view` only; Field Sales Rep `inventory.view` + `inventory.transfer` (A-270).

### Location access check ("my locations")

`myLocationIds = ctx.locations.map(l => l.id)` (the user's allowed, active locations — 01 §5). Where this doc says **require location access** for a body/query/path location:

```ts
if (!myLocationIds.includes(locationId))
  throw new ApiException('FORBIDDEN', 403, 'No access to that location', {
    reason: 'LOCATION_ACCESS',
    locationId,
  });
```

> The mock uses `FORBIDDEN` + `reason: 'LOCATION_ACCESS'` here (not `LOCATION_NOT_ALLOWED`, which is reserved for the `X-Location-Id` header). Tests assert `code: 'FORBIDDEN'`. Keep it.

---

## 3. Data model (Prisma)

### 3.1 Enums

```prisma
enum StockUnit {               // how an item is counted; whole units only (A-244)
  pcs
  portion
  pack
}

enum StockMovementType {
  OPENING
  SALE
  RETURN
  TRANSFER_OUT
  TRANSFER_IN
  WASTAGE
  STAFF_MEAL
  ADJUSTMENT
  PURCHASE
  PRODUCTION_CONSUMPTION
  PRODUCTION_OUTPUT
}

enum StockReferenceKind {
  OPENING
  ORDER
  RETURN
  VOID
  ADJUSTMENT
  TRANSFER
  KOT_CANCEL
  GOODS_RECEIPT
  PRODUCTION_BATCH
  WHOLESALE_INVOICE
  WHOLESALE_RETURN
  STAFF_MEAL
}

enum StockAdjustmentKind {
  COUNT
  ADD
  REMOVE
  WASTAGE
  STAFF_MEAL
}

enum StockTransferStatus {
  IN_TRANSIT
  RECEIVED
  CANCELLED
}
```

`Product.stockUnit StockUnit?` (null = `pcs`) and `Product.kind` (`ITEM` | `INGREDIENT`) live on the catalog `Product` model (05). Stock-only ingredients (`kind = INGREDIENT`, A-255) use the same ledger.

> ⚠ `01-architecture-and-conventions.md` §10 says "ingredients use decimal units (see 13)". The mock and A-255/A-262 use **whole units everywhere** (`int` quantities, zod `.int()`). This doc uses `Int`. **Decision for backend:** keep `Int` unless 13 explicitly changes it.

### 3.2 `StockMovement` — the ledger (append-only)

```prisma
model StockMovement {
  id            String             @id                       // stm_<ulid>
  seq           BigInt             @default(autoincrement()) // global posting order; tie-break for equal `at`
  tenantId      String
  productId     String
  locationId    String
  type          StockMovementType
  quantity      Int                                          // signed: + into stock, − out. Never 0.
  balanceAfter  Int                                          // on hand at (product, location) right after this movement
  // Snapshots at posting time (history reads right after renames)
  productName   String
  productCode   String
  unit          StockUnit
  // Reference to the business document
  referenceKind   StockReferenceKind
  referenceId     String?                                    // null allowed (e.g. prepared-queue consumption)
  referenceNumber String?                                    // human number (MAIN-000123, ADJ-000003, TRF-…, GRN-…) or a label
  // Why / who
  reasonCode     String?
  reasonLabel    String?
  reasonComment  String?
  approvedBy     String?                                     // employee fullName (PIN approver), snapshot
  approvedByEmployeeId String?
  note           String?
  createdBy      String                                      // user displayName, snapshot
  createdByUserId String?
  at             DateTime           @default(now()) @db.Timestamptz(3)

  @@index([tenantId, productId, locationId, at, seq])
  @@index([tenantId, locationId, at, seq])
  @@index([tenantId, type, at])
  @@index([tenantId, referenceKind, referenceId])
}
```

Rows are **never updated or deleted**. Corrections are new movements.

API shape (verbatim `fe-reference/types/inventory.ts`):

```ts
export interface StockMovement {
  id: string;
  productId: string;
  productName: string;
  productCode: string;
  unit: StockUnit;
  locationId: LocationId;
  type: StockMovementType;
  /** + into stock, − out of stock. Whole units. */
  quantity: number;
  /** On hand at this location right after the movement. */
  balanceAfter: number;
  reference: { kind: StockReferenceKind; id: string | null; number: string | null };
  reason?: { code: string; label: string; comment?: string };
  /** Employee whose PIN approved it (adjustments). */
  approvedBy?: string;
  note?: string;
  createdBy: string;
  at: IsoDateTime;
}
```

Mapping: `reason` present only when `reasonCode` is set (`comment` key only when set); `approvedBy` / `note` keys omitted when null; `tenantId`, `seq`, `*UserId`, `*EmployeeId` never exposed.

### 3.3 `StockLevel` — materialized balance + settings (RECOMMENDATION)

The mock derives on hand by summing movements on every read and keeps `minStock` in a separate settings map keyed `productId:locationId`. **Recommendation:** one row per (tenant, product, location) that holds both the materialized balance and the minimum, updated **in the same transaction** as each movement, under a row lock:

```prisma
model StockLevel {
  tenantId       String
  productId      String
  locationId     String
  onHand         Int       @default(0)       // == Σ StockMovement.quantity for the pair (invariant)
  minStock       Int       @default(0)       // 0 = no low-stock alert
  hasSetting     Boolean   @default(false)   // true once minStock was ever set (mock: a stockSettings entry exists)
  lastMovementAt DateTime? @db.Timestamptz(3)
  updatedAt      DateTime  @updatedAt

  @@id([tenantId, productId, locationId])
  @@index([tenantId, locationId])
}
```

- A `StockLevel` row exists for a pair **iff** the pair ever had a movement **or** a min-stock setting. Together with enabled `LocationProduct` rows this gives the "tracked pairs" (§5 rule 6).
- `onHand` must always equal the ledger sum. Add a nightly/CI consistency check: `SELECT … FROM StockLevel l WHERE l.onHand <> (SELECT COALESCE(SUM(quantity),0) FROM StockMovement m WHERE …)` must return no rows.
- **Concurrency:** every posting does `SELECT … FROM "StockLevel" WHERE (tenantId, productId, locationId) = (…) FOR UPDATE` (after an `INSERT … ON CONFLICT DO NOTHING` to create the row), reads `onHand`, validates, inserts the movement with `balanceAfter = onHand + quantity`, and updates `onHand`. When several pairs are posted in one transaction, lock them in a **deterministic order** (`ORDER BY productId, locationId`) to avoid deadlocks.

### 3.4 `StockAdjustment` (INV-004)

```prisma
model StockAdjustment {
  id          String              @id          // adj_<ulid>
  tenantId    String
  number      String                           // ADJ-000001 (per tenant)
  productId   String
  productName String                           // snapshot
  unit        StockUnit
  locationId  String
  kind        StockAdjustmentKind
  quantity    Int                              // as entered: counted qty for COUNT, else units added/removed
  before      Int
  after       Int
  movementId  String @unique
  reasonCode  String
  reasonLabel String
  reasonComment String?
  approvedBy  String                           // employee fullName
  approvedByEmployeeId String
  createdBy   String                           // user displayName
  createdByUserId String
  at          DateTime            @db.Timestamptz(3)  // == movement.at

  @@unique([tenantId, number])
  @@index([tenantId, locationId, at])
}
```

```ts
export type StockAdjustmentKind = 'COUNT' | 'ADD' | 'REMOVE' | 'WASTAGE' | 'STAFF_MEAL';

export interface StockAdjustment {
  id: string;
  number: string;
  productId: string;
  productName: string;
  unit: StockUnit;
  locationId: LocationId;
  kind: StockAdjustmentKind;
  /** What was entered: the counted quantity for COUNT, else the units added/removed. */
  quantity: number;
  before: number;
  after: number;
  movementId: string;
  reason: { code: string; label: string; comment?: string };
  approvedBy: string;
  createdBy: string;
  at: IsoDateTime;
}
```

Bakery finished-goods write-offs (14, A-265) also create `StockAdjustment` rows (kind `WASTAGE`) with the same `ADJ-` sequence.

### 3.5 `StockTransfer` (INV-005)

```prisma
model StockTransfer {
  id             String              @id       // trf_<ulid>
  tenantId       String
  number         String                        // TRF-000001 (per tenant)
  fromLocationId String
  toLocationId   String
  status         StockTransferStatus @default(IN_TRANSIT)
  note           String?                       // ≤200
  dispatchedBy   String
  dispatchedByUserId String
  dispatchedAt   DateTime            @db.Timestamptz(3)
  receivedBy     String?
  receivedByUserId String?
  receivedAt     DateTime?           @db.Timestamptz(3)
  cancelledBy    String?
  cancelledByUserId String?
  cancelledAt    DateTime?           @db.Timestamptz(3)
  lines          StockTransferLine[]

  @@unique([tenantId, number])
  @@index([tenantId, fromLocationId, dispatchedAt])
  @@index([tenantId, toLocationId, dispatchedAt])
  @@index([tenantId, status])
}

model StockTransferLine {
  id               String  @id               // trl_<ulid>
  transferId       String
  position         Int
  productId        String
  code             String                     // snapshot
  name             String                     // snapshot
  unit             StockUnit
  quantity         Int                        // sent, ≥1
  receivedQuantity Int?                       // set on receive (0..quantity)
  transfer         StockTransfer @relation(fields: [transferId], references: [id], onDelete: Cascade)

  @@unique([transferId, productId])
}
```

```ts
export type StockTransferStatus = 'IN_TRANSIT' | 'RECEIVED' | 'CANCELLED';

export interface StockTransferLine {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  quantity: number;
  receivedQuantity?: number;
}

/** INV-005 Dispatch → Receive. Stock leaves at dispatch and arrives at receipt. */
export interface StockTransfer {
  id: string;
  number: string;
  fromLocationId: LocationId;
  toLocationId: LocationId;
  status: StockTransferStatus;
  lines: StockTransferLine[];
  note?: string;
  dispatchedBy: string;
  dispatchedAt: IsoDateTime;
  receivedBy?: string;
  receivedAt?: IsoDateTime;
  cancelledBy?: string;
  cancelledAt?: IsoDateTime;
}
```

Optional keys are omitted when null. `receivedQuantity` is present on every line once RECEIVED, absent before.

### 3.6 Read models

```ts
export type StockStatus = 'OK' | 'LOW' | 'OUT';

/** One item at one location, derived from its movements. */
export interface StockLevel {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  categoryId: string;
  locationId: LocationId;
  onHand: number;
  /** 0 = no low-stock alert. */
  minStock: number;
  status: StockStatus;
  lastMovementAt: IsoDateTime | null;
}

export interface InventoryListResponse extends Paginated<StockLevel> {
  summary: { tracked: number; low: number; out: number };
}

/** INV-002 */
export interface InventoryItemDetail {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  categoryId: string;
  levels: StockLevel[];
  recent: StockMovement[];
}

/** Carried on POS location products (null = not tracked here). */
export interface LocationStock {
  onHand: number;
  minStock: number;
  unit: StockUnit;
  status: StockStatus;
  /** REC: made to order from a recipe — `onHand` is how many can be made (incl. prepared). */
  madeToOrder?: boolean;
  /** REC-005 prepared units ready to resell at this location. */
  prepared?: number;
  /** The ingredient that runs out first. */
  limitedBy?: string;
}
```

`StockLevel.code/name/unit/categoryId` come from the **current** `Product` (not snapshots); `unit = product.stockUnit ?? 'pcs'`.

### 3.7 Document sequences

Uses the shared `DocumentSequence` table from 01 §11. See §5 rule 12 for the prefixes owned by this ledger.

---

### 3.8 The ledger engine (canonical rules)

#### 3.8.1 Movement types — sign, meaning and who posts each

| Type                     | Sign | Meaning (FE label)          | Posted by (module · trigger · reference kind)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENING`                | +    | Opening stock               | **Seed / data migration only** (no endpoint). Ref `OPENING`. Classified as "adjusted" in REP-004 (A-289).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SALE`                   | −    | Sold                        | **07 Orders** · order paid (`postSaleStock`, non-recipe lines, prepared units first) · `ORDER` (id = order id, number = invoice no.). **17 Wholesale** · invoice created from the van · `WHOLESALE_INVOICE`. **The only type allowed to take on hand below zero** (§3.8.3).                                                                                                                                                                                                                                                                                                                       |
| `RETURN`                 | +    | Returned                    | **07** · return of a paid order (non-recipe lines) · `RETURN` (id/number = the return `RTN-…`). **07** · invoice void: whole sale back (non-recipe lines) and recipe ingredients back · `VOID` (id/number = the order). **16 Staff** · staff meal void: every STAFF_MEAL movement of the meal reversed, with reason + approvedBy · `VOID` (meal id / `SML-…`). **17** · wholesale invoice void (approvedBy) · `WHOLESALE_INVOICE`; wholesale shop return · `WHOLESALE_RETURN`.                                                                                                                    |
| `TRANSFER_OUT`           | −    | Transferred out             | **11** · transfer dispatch, at the sender · `TRANSFER`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `TRANSFER_IN`            | +    | Transferred in              | **11** · transfer receive at the destination (received qty > 0 only) · `TRANSFER`; transfer cancel, back at the **sender** · `TRANSFER`.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `WASTAGE`                | −    | Wasted                      | **11** · adjustment kind `WASTAGE` · `ADJUSTMENT`. **07** · return with `restock: false` (RETURN then WASTAGE) · `RETURN`. **08/13** · KOT cancel disposition `WASTAGE` (recipe dish → its ingredients) · `KOT_CANCEL`. **13** · prepared item disposed (not STAFF_MEAL), non-recipe items only · `ADJUSTMENT` (id = prepared item id, number = `"Prepared queue"`). **14 Bakery** · batch rejects at completion (with reason) · `PRODUCTION_BATCH`; finished-goods write-off (PIN) · `ADJUSTMENT` (`ADJ-…`). **17** · shop return with condition ≠ GOOD (after the RETURN) · `WHOLESALE_RETURN`. |
| `STAFF_MEAL`             | −    | Staff meal                  | **11** · adjustment kind `STAFF_MEAL` · `ADJUSTMENT`. **08/13** · KOT cancel disposition `STAFF_MEAL` · `KOT_CANCEL`. **13** · prepared item disposed as STAFF_MEAL · `ADJUSTMENT` ("Prepared queue"). **16** · staff meal recorded (non-recipe lines; recipe dishes post their ingredients as STAFF_MEAL) · `STAFF_MEAL` (meal id / `SML-…`).                                                                                                                                                                                                                                                    |
| `ADJUSTMENT`             | ±    | Adjusted                    | **11** · adjustment kinds `COUNT` (difference), `ADD` (+), `REMOVE` (−) · `ADJUSTMENT`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `PURCHASE`               | +    | Received from supplier      | **12 Purchasing** · goods receipt (GRN), one per item received · `GOODS_RECEIPT` (GRN id / `GRN-…`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `PRODUCTION_CONSUMPTION` | −    | Used in recipe / production | **07 via 13** · order paid: recipe dish ingredients (after prepared units) · `ORDER`. **08/13** · KOT cancel disposition `RESALE` for a recipe dish · `KOT_CANCEL`. **13** · prepared item made extra · `ADJUSTMENT` (id `null`, number `"Prepared queue"`). **14** · batch start, raw materials (actual used) · `PRODUCTION_BATCH`.                                                                                                                                                                                                                                                              |
| `PRODUCTION_OUTPUT`      | +    | Produced                    | **14** · batch completion: good + rejected units in (rejects then leave as WASTAGE) · `PRODUCTION_BATCH`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Reference kinds (`StockReferenceKind`): `OPENING`, `ORDER`, `RETURN`, `VOID`, `ADJUSTMENT`, `TRANSFER`, `KOT_CANCEL`, `GOODS_RECEIPT`, `PRODUCTION_BATCH`, `WHOLESALE_INVOICE`, `WHOLESALE_RETURN`, `STAFF_MEAL`. `reference.id` / `reference.number` may be `null` (e.g. `{ kind: 'ADJUSTMENT', id: null, number: 'Prepared queue' }`).

Reversal lookups use the reference: a void finds the order's `PRODUCTION_CONSUMPTION` movements with `reference.kind='ORDER' AND reference.id=orderId`; a staff-meal void finds the meal's movements with `reference.kind='STAFF_MEAL' AND reference.id=mealId` (index `[tenantId, referenceKind, referenceId]`).

#### 3.8.2 On hand

```
onHand(tenant, product, location) = Σ quantity of StockMovement where (tenant, product, location)
```

With the recommended `StockLevel` table this is `StockLevel.onHand` (0 when no row). Each movement stores `balanceAfter = onHand before + quantity` at posting time.

**Invariant (QA M14):** for every pair, walking its movements ordered by `(at, seq)`, `balanceAfter_n = balanceAfter_{n-1} + quantity_n` (starting at 0), no movement has `quantity = 0`, and the last `balanceAfter` = on hand.

> Callers that pass a back-dated `at` (seeds, wholesale passes `at` = the invoice time = now) must not break the invariant. **Rule:** `at` passed to `postMovement` must be ≥ the pair's `lastMovementAt`; otherwise post with `now`. (The mock seed re-computes `balanceAfter` after sorting; the backend seed must insert in time order.)

#### 3.8.3 Negative-stock rule (exact, from `postMovement`)

```ts
const before = onHand(pair);
const after = before + input.quantity;
if (after < 0 && input.type !== 'SALE') {
  throw CONFLICT 409 'Not enough stock' { reason: 'INSUFFICIENT_STOCK', productId, onHand: before };
}
```

- **Only `SALE` may take on hand below zero.** Every other type (including `PRODUCTION_CONSUMPTION`, `STAFF_MEAL`, `WASTAGE`, `TRANSFER_OUT`, `ADJUSTMENT`) is refused with `INSUFFICIENT_STOCK` if it would make on hand negative.
- Why SALE is exempt: sales are already guarded by `assertInStock` (§3.8.4) at save and again at payment ("Nothing can take stock below zero except sales already paid for"). With the row locks in §3.3, `assertInStock` + `postMovement` in the same transaction make a negative sale impossible in practice; the exemption only avoids failing a payment that already passed its check.
- Positive movements never fail.
- Endpoints in this module pre-check and return friendlier errors (`VALIDATION_FAILED validation.belowZero` for adjustments, `CONFLICT OUT_OF_STOCK` for transfers) before `postMovement` would throw.

#### 3.8.4 Stock check for selling / consuming (`assertInStock`)

```ts
/** Block selling more than is on hand (at 0 it can't be sold, no override — A-245). Lines for the same product are summed. */
assertInStock(locationId, lines: { productId; quantity; name? }[]):
  wanted = Σ quantity per productId
  short = [productId, quantity] in wanted where quantity > 0 && quantity > onHand(productId, locationId)
  if short not empty:
    throw CONFLICT 409
      message: `Not enough stock: ${short.map(s => `${s.name} (${max(s.onHand,0)} left)`).join(', ')}`
      details: { reason: 'OUT_OF_STOCK',
                 items: short.map(s => ({ productId, name: product.name ?? productId, onHand: max(onHand, 0) })) }
```

Exact `details` shape (tests assert `items: [{ productId: 'prd_01R03', onHand: 3 }]`):

```json
{
  "reason": "OUT_OF_STOCK",
  "items": [{ "productId": "prd_01R03", "name": "Fish Rice & Curry", "onHand": 3 }]
}
```

> ⚠ `01-architecture-and-conventions.md` §7.2 documents `items: [{productId, name, requested, available}]`. The mock and the FE tests use **`{ productId, name, onHand }`**. **Decision for backend:** send `{ productId, name, onHand }` (you may additionally include `requested`); fix 01 §7.2.

Callers: orders (save/update/pay via `assertCanSell` in 13, which expands recipe dishes into ingredient needs first), staff meals (16), wholesale invoices (17, at the van), bakery batch start (14, raw materials), prepared item "made extra" (13). Transfers use their own identical check (see §4.10 step 5).

> **Decision for backend (ambiguity):** the mock calls the sales stock check even if a tenant does not have the `INVENTORY` feature (both seeded tenants have it). A tenant without `INVENTORY` would have on hand 0 for everything and could sell nothing. Recommended: orders skip `assertInStock` and `postMovement` when the tenant lacks `INVENTORY` (catalog already returns `stock: null` then).

#### 3.8.5 Status (OK / LOW / OUT) and minimum stock

```ts
export const statusOf = (onHand: number, minStock: number): StockStatus =>
  onHand <= 0 ? 'OUT' : minStock > 0 && onHand <= minStock ? 'LOW' : 'OK';
```

- `minStock` per (product, location), default 0 = no LOW alert (A-249). At or below the minimum → LOW; at 0 (or negative) → OUT.
- Made-to-order dishes (active recipe) are **not** tracked as finished stock; their POS stock is computed by 13 (`madeToOrder: true`, `minStock: 0`, status OUT if can-make ≤ 0 else OK).

#### 3.8.6 Tracked pairs (which rows INV-001 lists)

Port of `trackedPairs(tenantId, locationIds)` — the union of:

1. every **enabled** `LocationProduct` row of the tenant at one of `locationIds` (everything sold is tracked, A-244);
2. every min-stock setting (`StockLevel.hasSetting`) for a tenant product at one of `locationIds` (a new ingredient is tracked before it moves);
3. every pair with at least one movement at one of `locationIds` (e.g. Central Store holding stock it doesn't sell);

**excluding** any product that has an **active recipe** (made to order, A-256). Products not belonging to the tenant are dropped.

Each pair becomes a `StockLevel` via `levelFor` (product fields + onHand + minStock + status + lastMovementAt = max `at` of the pair's movements, or null).

#### 3.8.7 Document numbering (per tenant)

Port of `nextInventoryNumber(ctx, prefix)`:

```ts
key = `${prefix}:${tenantId}`;
next = (seq[key] ?? 0) + 1;
seq[key] = next;
return `${prefix}-${String(next).padStart(6, '0')}`; // ADJ-000001
```

| Prefix | Document                                                       | Module | Seeded last value (pilot tenant) → next |
| ------ | -------------------------------------------------------------- | ------ | --------------------------------------- |
| `ADJ`  | Stock adjustment (incl. bakery write-offs)                     | 11, 14 | 2 → `ADJ-000003` (A-267)                |
| `TRF`  | Stock transfer                                                 | 11     | 1 → `TRF-000002`                        |
| `PO`   | Purchase order                                                 | 12     | 6 → `PO-000007`                         |
| `GRN`  | Goods receipt                                                  | 12     | 2 → `GRN-000003`                        |
| `PLN`  | Production plan                                                | 14     | seed count                              |
| `BAT`  | Production batch                                               | 14     | seed count                              |
| `WIN`  | Wholesale invoice                                              | 17     | seed count                              |
| `COL`  | Wholesale collection                                           | 17     | seed count                              |
| `WRN`  | Wholesale return                                               | 17     | seed count                              |
| `SML`  | Staff meal                                                     | 16     | seed count                              |
| `SFT`  | Cash shift                                                     | 16     | seed count                              |
| `PAY`  | Customer payment (10; separate code path, same format & scope) | 10     | 0 → `PAY-000001`                        |

- **Scope: per tenant** (not per location). **Format:** `<PREFIX>-` + at least 6 digits, zero-padded (`padStart(6,'0')`, so 1,000,000 becomes `PRE-1000000`).
- Gap-free, allocated inside the caller's transaction (01 §11: `DocumentSequence(tenantId, scope='TENANT', key=prefix)` + `UPDATE … RETURNING`).
- Not covered here: invoice / return / KOT numbers are **per location** (07/08); supplier codes `SUP-###` are count-based (12).

---

## 4. Endpoints

Summary (12 endpoints):

| #    | Method & path                                           | Screen                 |
| ---- | ------------------------------------------------------- | ---------------------- |
| 4.1  | `GET /api/v1/inventory`                                 | INV-001                |
| 4.2  | `GET /api/v1/inventory/low-stock`                       | INV-006                |
| 4.3  | `GET /api/v1/inventory/:productId`                      | INV-002                |
| 4.4  | `PATCH /api/v1/inventory/:productId/levels/:locationId` | INV-006 min stock      |
| 4.5  | `GET /api/v1/stock-movements`                           | INV-003                |
| 4.6  | `GET /api/v1/stock-adjustments`                         | INV-004                |
| 4.7  | `POST /api/v1/stock-adjustments`                        | INV-004 / FLOW-INV-001 |
| 4.8  | `GET /api/v1/stock-transfers`                           | INV-005                |
| 4.9  | `GET /api/v1/stock-transfers/:id`                       | INV-005                |
| 4.10 | `POST /api/v1/stock-transfers`                          | INV-005 dispatch       |
| 4.11 | `POST /api/v1/stock-transfers/:id/receive`              | INV-005 receive        |
| 4.12 | `POST /api/v1/stock-transfers/:id/cancel`               | INV-005 cancel         |

(12 routes.) **Route order:** declare `GET /inventory/low-stock` before `GET /inventory/:productId`.

"Newest first" in this module = `ORDER BY at DESC, seq DESC` (the mock reverses posting order then stable-sorts by time, so movements at the same instant show the later-posted first).

---

### 4.1 `GET /api/v1/inventory` (INV-001)

Guards: §2 + `inventory.view`.

Query (`InventoryListParams`):

| Param              | Type       | Default         | Rule                                                                                                                                                               |
| ------------------ | ---------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `locationId`       | string     | `X-Location-Id` | A location id, or the literal `all` = every location in `myLocationIds`. A specific id must pass **location access** (403 `FORBIDDEN {reason:'LOCATION_ACCESS'}`). |
| `search`           | string     | —               | trim, lowercase; match `name` or `code` (lowercased `includes`).                                                                                                   |
| `status`           | `LOW\|OUT` | —               | exact match on computed status (mock compares any string; `OK` would also work).                                                                                   |
| `categoryId`       | string     | —               | exact match on product category.                                                                                                                                   |
| `page`, `pageSize` | int        | 1 / 25          | standard                                                                                                                                                           |

Algorithm:

```ts
const locations = param === 'all' ? myLocationIds : [param ?? ctx.currentLocation.id];
const all = trackedPairs(tenant, locations)
  .map(levelFor)
  .filter(Boolean)
  .sort((a, b) => a.name.localeCompare(b.name) || a.locationId.localeCompare(b.locationId));
const items = all.filter(search && status && categoryId);
return {
  ...paginate(items),
  summary: {
    tracked: all.length,
    low: all.filter((l) => l.status === 'LOW').length,
    out: all.filter((l) => l.status === 'OUT').length,
  },
};
```

`summary` is computed over `all` (location scope only — **before** search/status/category filters).

Response `200` — `InventoryListResponse`:

```json
{
  "items": [
    {
      "productId": "prd_01R03",
      "code": "R03",
      "name": "Fish Rice & Curry",
      "unit": "portion",
      "categoryId": "cat_01RICE",
      "locationId": "loc_01MAIN",
      "onHand": 3,
      "minStock": 5,
      "status": "LOW",
      "lastMovementAt": "2026-10-15T06:00:00.000Z"
    }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 41,
  "summary": { "tracked": 41, "low": 2, "out": 1 }
}
```

Errors: 400 (missing header), 401, 403 `LOCATION_NOT_ALLOWED` (header), 403 `FEATURE_NOT_ENABLED`, 403 `FORBIDDEN {permission}`, 403 `FORBIDDEN {reason:'LOCATION_ACCESS', locationId}` (param).

---

### 4.2 `GET /api/v1/inventory/low-stock` (INV-006)

Guards: §2 + `inventory.view`. No params.

Returns a **plain array** (`StockLevel[]`, not paginated) of every tracked pair in **all** `myLocationIds` with `status !== 'OK'`, sorted:

```ts
rows.sort(
  (a, b) =>
    Number(b.status === 'OUT') - Number(a.status === 'OUT') || // OUT first
    b.minStock - b.onHand - (a.minStock - a.onHand),
); // then biggest shortfall first
```

(Ties keep the name/location order of §4.1.) The dashboard's `lowStockItems` (DASH-001) is the count of non-OK tracked pairs at the **current** location — same computation (see 15/dashboard).

Errors: as 4.1 (no param errors).

---

### 4.3 `GET /api/v1/inventory/:productId` (INV-002)

Guards: §2 + `inventory.view`.

- Product must belong to the tenant → else `404 NOT_FOUND` "Item not found". (Any kind, including ingredients.)
- `levels` = §3.8.6 tracked pairs over `myLocationIds`, filtered to this product, sorted by `locationId`'s name-order as in 4.1 (same product → effectively by `locationId` asc). A made-to-order dish returns `levels: []`.
- `recent` = the product's movements at `myLocationIds`, newest first, **max 20**.

Response `200` — `InventoryItemDetail`:

```json
{
  "productId": "prd_01B03",
  "code": "B03",
  "name": "Sandwich Bread (450g)",
  "unit": "pcs",
  "categoryId": "cat_01BAKERY",
  "levels": [
    {
      "productId": "prd_01B03",
      "code": "B03",
      "name": "Sandwich Bread (450g)",
      "unit": "pcs",
      "categoryId": "cat_01BAKERY",
      "locationId": "loc_01BAKERY",
      "onHand": 24,
      "minStock": 30,
      "status": "LOW",
      "lastMovementAt": "2026-10-15T02:00:00.000Z"
    },
    {
      "productId": "prd_01B03",
      "…": "…",
      "locationId": "loc_01MAIN",
      "onHand": 60,
      "minStock": 0,
      "status": "OK",
      "lastMovementAt": "…"
    }
  ],
  "recent": [
    {
      "id": "stm_…",
      "productId": "prd_01B03",
      "productName": "Sandwich Bread (450g)",
      "productCode": "B03",
      "unit": "pcs",
      "locationId": "loc_01BAKERY",
      "type": "WASTAGE",
      "quantity": -6,
      "balanceAfter": 24,
      "reference": { "kind": "ADJUSTMENT", "id": "adj_seed_1", "number": "ADJ-000001" },
      "reason": { "code": "EXPIRED", "label": "Expired" },
      "approvedBy": "Suresh Kumar",
      "createdBy": "Suresh Kumar",
      "at": "2026-10-15T02:00:00.000Z"
    }
  ]
}
```

Errors: §2 errors + `404 NOT_FOUND`.

---

### 4.4 `PATCH /api/v1/inventory/:productId/levels/:locationId` (INV-006 minimum stock)

Guards: §2 + `inventory.adjust`. **No PIN** (configuration; audited — A-249).

Path: `productId`, `locationId` (must pass **location access**).

Body (verbatim): `export interface SetMinStockRequest { minStock: number; }`

| Field      | Rule                                | i18n key                                                                                                                                          |
| ---------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minStock` | required number, integer, 0..100000 | missing → `validation.quantityRequired`; non-int → `validation.wholeUnits`; <0 → `validation.quantityNotNegative`; >100000 → `validation.invalid` |

Processing:

1. Location access (403).
2. Validate (400).
3. Product must belong to the tenant → else `404 NOT_FOUND` "Item not found". (The mock writes the setting first and 404s afterwards — **backend must check first** so nothing is written for an unknown product.)
4. `before = current minStock ?? 0`; upsert `StockLevel { minStock, hasSetting: true }` (creating the row makes the pair tracked even with no movements).
5. Audit: `action: 'inventory.min-stock'`, `entity: 'product'`, `entityId: productId`, `entityLabel: `${name} @ ${locationName} minimum ${before} → ${minStock}``, `before: { minStock: before }`, `after: { minStock }`.

Response `200` — the `StockLevel` for that pair (with the new status).

```json
{
  "productId": "prd_01S01",
  "code": "S01",
  "name": "Fish Bun",
  "unit": "pcs",
  "categoryId": "cat_01SHORT",
  "locationId": "loc_01MAIN",
  "onHand": 70,
  "minStock": 90,
  "status": "LOW",
  "lastMovementAt": "2026-10-15T08:10:00.000Z"
}
```

Errors: §2 errors; 403 `LOCATION_ACCESS`; 400 `VALIDATION_FAILED`; 404 `NOT_FOUND`.

Transaction: one tx (upsert + audit).

---

### 4.5 `GET /api/v1/stock-movements` (INV-003)

Guards: §2 + `inventory.view`.

Query (`StockMovementListParams`):

| Param              | Rule                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `productId`        | exact                                                                                             |
| `locationId`       | exact; must pass **location access**. Absent → all `myLocationIds`.                               |
| `type`             | `StockMovementType`, exact                                                                        |
| `from`             | ISO timestamp lower bound, inclusive (`at >= from`). Mock compares strings; parse as a timestamp. |
| `page`, `pageSize` | standard (FE uses up to 100)                                                                      |

Sort newest first. Response `200` — `Paginated<StockMovement>`.

```json
{
  "items": [
    {
      "id": "stm_…",
      "productId": "prd_01R03",
      "productName": "Fish Rice & Curry",
      "productCode": "R03",
      "unit": "portion",
      "locationId": "loc_01MAIN",
      "type": "SALE",
      "quantity": -2,
      "balanceAfter": 1,
      "reference": { "kind": "ORDER", "id": "ord_…", "number": "MAIN-000231" },
      "createdBy": "Fathima Rizvi",
      "at": "2026-10-15T08:21:00.000Z"
    }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 37
}
```

Errors: §2 errors; 403 `LOCATION_ACCESS`.

---

### 4.6 `GET /api/v1/stock-adjustments` (INV-004)

Guards: §2 + `inventory.view`.

Query (`StockAdjustmentListParams`): `locationId?`, `page`, `pageSize`. Absent `locationId` → adjustments at `myLocationIds`. Sort newest first (`at DESC`).

> The mock does **not** check access for an explicit `locationId` here (it filters by it directly). **Decision for backend:** apply the location access check (403 `LOCATION_ACCESS`) for consistency with 4.5.

Response `200` — `Paginated<StockAdjustment>`.

---

### 4.7 `POST /api/v1/stock-adjustments` (INV-004, FLOW-INV-001)

FLOW: item → kind → quantity → employee PIN → reason → stock movement → audit (A-247).

Guards: §2 + `inventory.adjust`. Sensitive action **`inventory.adjust`** (employee permission `inventory.adjust`; PIN + reason).

Body (verbatim):

```ts
export interface CreateStockAdjustmentRequest {
  locationId: string;
  productId: string;
  kind: StockAdjustmentKind;
  quantity: number;
  note?: string;
  verification: { verificationId: string; reasonCode: string; reasonComment?: string };
}
```

Validation (`stockAdjustmentSchema`):

| Field                         | Rule                                           | i18n key                                                                                                          |
| ----------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `locationId`                  | string, min 1                                  | `validation.invalid`                                                                                              |
| `productId`                   | string, min 1                                  | `validation.itemRequired`                                                                                         |
| `kind`                        | enum `COUNT\|ADD\|REMOVE\|WASTAGE\|STAFF_MEAL` | `validation.invalid`                                                                                              |
| `quantity`                    | number, integer, 0..100000                     | missing → `validation.quantityRequired`; non-int → `validation.wholeUnits`; <0 → `validation.quantityNotNegative` |
| `quantity` (kind ≠ COUNT)     | ≥ 1                                            | `validation.quantityPositive`                                                                                     |
| `note`                        | optional, trim, ≤200                           | `validation.invalid`                                                                                              |
| `verification`                | **required** object                            | `validation.invalid`                                                                                              |
| `verification.verificationId` | string, min 1                                  | `validation.invalid`                                                                                              |
| `verification.reasonCode`     | string, min 1                                  | `validation.reasonRequired`                                                                                       |
| `verification.reasonComment`  | optional, trim, ≤500                           | `validation.commentMax`                                                                                           |

Processing (exact order — port of the handler):

```ts
1. validate body                                   -> 400 VALIDATION_FAILED
2. require location access(input.locationId)       -> 403 FORBIDDEN { reason: 'LOCATION_ACCESS', locationId }
3. product = tenant product(input.productId)       -> 404 NOT_FOUND 'Item not found'
4. lock StockLevel(product, location) FOR UPDATE; before = onHand
5. delta = kind === 'COUNT' ? quantity - before
         : kind === 'ADD'   ? +quantity
         :                    -quantity            // REMOVE, WASTAGE, STAFF_MEAL
6. if (delta === 0)        -> 400 VALIDATION_FAILED { fieldErrors: { quantity: 'validation.noStockChange' } }   // "Count matches stock"
7. if (before + delta < 0) -> 400 VALIDATION_FAILED { fieldErrors: { quantity: 'validation.belowZero' }, onHand: before }
8. verified = SensitiveActionService.consume(tx, ctx, input.verification, 'inventory.adjust')
     // 428 VERIFICATION_REQUIRED (missing/expired/used/other action), 403 EMPLOYEE_NOT_AUTHORIZED,
     // 400 VALIDATION_FAILED { reasonCode: 'validation.reasonRequired' } if the reason doesn't apply to inventory.adjust,
     // 400 VALIDATION_FAILED { reasonComment: 'validation.commentRequired' } for "Other" without comment
9. id = newId('adj'); number = nextNumber('ADJ')   // ADJ-000003
10. movement = postMovement(tx, {
      productId, locationId, quantity: delta,
      type: kind === 'WASTAGE' ? 'WASTAGE' : kind === 'STAFF_MEAL' ? 'STAFF_MEAL' : 'ADJUSTMENT',
      reference: { kind: 'ADJUSTMENT', id, number },
      reason: verified.reason, approvedBy: verified.employee.fullName, note? })
11. insert StockAdjustment { id, number, productId, productName, unit, locationId, kind,
      quantity: input.quantity, before, after: movement.balanceAfter, movementId: movement.id,
      reason: verified.reason, approvedBy: verified.employee.fullName,
      createdBy: ctx.user.displayName, at: movement.at }
12. audit { action: 'inventory.adjust', entity: 'product', entityId: product.id,
      entityLabel: `${number} · ${product.name} @ ${locationName} · ${kind.replace('_',' ').toLowerCase()} ${before} → ${after}`,
      before: { onHand: before }, after: { onHand: after, kind }, verified }
```

(`kind.replace('_', ' ')` replaces the first underscore only: `STAFF_MEAL` → `staff meal`.) Validation errors in steps 1–7 happen **before** the verification is consumed (the PIN can be reused after fixing the input).

Seeded reasons that apply to `inventory.adjust` (A-247): `DAMAGED`, `STOCK_COUNT`, `EXPIRED`, `SPOILED`, `FOUND`, `STAFF_MEAL`, plus the global `MANAGER_INSTRUCTION`, `OTHER` (comment required). A POS-only reason like `LOYAL_CUSTOMER` → 400.

Response `201` — `StockAdjustment`:

```json
{
  "id": "adj_01JAB…",
  "number": "ADJ-000003",
  "productId": "prd_01S01",
  "productName": "Fish Bun",
  "unit": "pcs",
  "locationId": "loc_01MAIN",
  "kind": "WASTAGE",
  "quantity": 2,
  "before": 72,
  "after": 70,
  "movementId": "stm_01JAB…",
  "reason": { "code": "EXPIRED", "label": "Expired" },
  "approvedBy": "Suresh Kumar",
  "createdBy": "Suresh Kumar",
  "at": "2026-10-15T08:40:00.000Z"
}
```

Errors:

| Code                      | HTTP | details                                                               | When                                                                                                                                  |
| ------------------------- | ---- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_FAILED`       | 400  | `{fieldErrors}`                                                       | schema; `quantity: validation.noStockChange`; `quantity: validation.belowZero` (+ `onHand`); reason not applicable / comment required |
| `FORBIDDEN`               | 403  | `{permission}` / `{reason:'LOCATION_ACCESS', locationId}`             | user lacks `inventory.adjust` / no access to location                                                                                 |
| `NOT_FOUND`               | 404  | —                                                                     | product                                                                                                                               |
| `VERIFICATION_REQUIRED`   | 428  | `{action:'inventory.adjust', permission:'inventory.adjust', reason?}` | bad/expired/used/mismatched verification                                                                                              |
| `EMPLOYEE_NOT_AUTHORIZED` | 403  | `{employee, permission}`                                              | approver lacks `inventory.adjust`                                                                                                     |
| `CONFLICT`                | 409  | `{reason:'INSUFFICIENT_STOCK', productId, onHand}`                    | only on a race the lock should prevent                                                                                                |

Transaction: one tx — lock, checks, consume verification, number, movement, adjustment row, audit.

---

### 4.8 `GET /api/v1/stock-transfers` (INV-005)

Guards: §2 + `inventory.view`.

Query (`StockTransferListParams`):

| Param              | Rule                                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `direction`        | `in` → `toLocationId = X-Location-Id`; `out` → `fromLocationId = X-Location-Id`; absent/other → `fromLocationId ∈ myLocationIds OR toLocationId ∈ myLocationIds`. |
| `status`           | `IN_TRANSIT\|RECEIVED\|CANCELLED`, exact                                                                                                                          |
| `page`, `pageSize` | standard                                                                                                                                                          |

Sort: `dispatchedAt DESC`. Response `200` — `Paginated<StockTransfer>`.

---

### 4.9 `GET /api/v1/stock-transfers/:id`

Guards: §2 + `inventory.view`. Tenant's transfer → `200 StockTransfer`; else `404 NOT_FOUND` "Transfer not found".

> The mock returns any transfer of the tenant, even between locations the user can't access. **Decision for backend:** return 404 unless `fromLocationId` or `toLocationId` ∈ `myLocationIds` (matches the list scope).

---

### 4.10 `POST /api/v1/stock-transfers` — dispatch (INV-005)

Guards: §2 + `inventory.transfer`. Not a sensitive action.

Body (verbatim):

```ts
export interface CreateStockTransferRequest {
  fromLocationId: string;
  toLocationId: string;
  lines: { productId: string; quantity: number }[];
  note?: string;
}
```

Validation (`stockTransferSchema`):

| Field                             | Rule                                 | i18n key                                                                                |
| --------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------- |
| `fromLocationId`, `toLocationId`  | string, min 1                        | `validation.invalid`                                                                    |
| `toLocationId` ≠ `fromLocationId` |                                      | `toLocationId: validation.sameLocation`                                                 |
| `lines`                           | array, min 1                         | `lines: validation.transferEmpty`                                                       |
| `lines[i].productId`              | string, min 1; each product **once** | duplicate → `lines.<i>.productId: validation.itemTwice`                                 |
| `lines[i].quantity`               | int, 1..100000                       | `validation.quantityRequired` / `validation.wholeUnits` / `validation.quantityPositive` |
| `note`                            | optional, trim, ≤200                 | `validation.invalid`                                                                    |

Processing (order):

```ts
1. validate                                              -> 400
2. require location access(fromLocationId)               -> 403 FORBIDDEN { reason: 'LOCATION_ACCESS' }
   // NOTE: the sender need NOT be the current X-Location-Id (mock), only an accessible location.
3. toLocationId must be a location of the tenant         -> 400 VALIDATION_FAILED { fieldErrors: { toLocationId: 'validation.required' } }
   // destination need not be one of the user's locations; mock does not check isActive (Decision: refuse inactive with the same error)
4. each line's product must belong to the tenant         -> 404 NOT_FOUND 'Item not found'
   snapshot { productId, code, name, unit: stockUnit ?? 'pcs', quantity }
5. lock StockLevel(from, each product) FOR UPDATE
   short = lines where quantity > onHand(product, from)
   if short -> 409 CONFLICT 'Not enough stock to send'
               { reason: 'OUT_OF_STOCK', items: short.map(l => ({ productId, name, onHand })) }
6. id = newId('trf'); number = nextNumber('TRF')
7. for each line: postMovement { productId, locationId: from, type: 'TRANSFER_OUT', quantity: -quantity,
                                 reference: { kind: 'TRANSFER', id, number }, note: `To ${toLocationName}` }
8. insert StockTransfer { status: 'IN_TRANSIT', lines, note?, dispatchedBy: user.displayName, dispatchedAt: now }
9. audit { action: 'inventory.transfer.dispatch', entity: 'stock-transfer', entityId: id,
           entityLabel: `${number} · ${fromName} → ${toName} · ${lines.map(l => `${l.name} ×${l.quantity}`).join(', ')}`,
           before: null, after: <StockTransfer JSON> }
```

Stock leaves the sender **now**; it is not at the destination until received (A-248).

Response `201` — `StockTransfer`:

```json
{
  "id": "trf_01JAB…",
  "number": "TRF-000002",
  "fromLocationId": "loc_01STORE",
  "toLocationId": "loc_01BAKERY",
  "status": "IN_TRANSIT",
  "lines": [
    {
      "productId": "prd_01B03",
      "code": "B03",
      "name": "Sandwich Bread (450g)",
      "unit": "pcs",
      "quantity": 30
    },
    { "productId": "prd_01B01", "code": "B01", "name": "…", "unit": "pcs", "quantity": 10 }
  ],
  "note": "Morning run",
  "dispatchedBy": "Nirmala Rajan",
  "dispatchedAt": "2026-10-15T05:00:00.000Z"
}
```

Errors: §2; 400 `VALIDATION_FAILED`; 403 `LOCATION_ACCESS`; 404 `NOT_FOUND`; 409 `CONFLICT {reason:'OUT_OF_STOCK', items}`.

Transaction: one tx.

---

### 4.11 `POST /api/v1/stock-transfers/:id/receive` (INV-005)

Guards: §2 + `inventory.transfer`.

Body (verbatim): `export interface ReceiveStockTransferRequest { lines: { productId: string; receivedQuantity: number }[]; }`

Validation (`receiveTransferSchema`): `lines` array (may be **empty**); each `productId` string min 1; `receivedQuantity` int 0..100000 (`validation.quantityRequired` / `validation.wholeUnits` / `validation.quantityNotNegative`).

Processing (order — body is validated **after** the location/state checks):

```ts
1. transfer = tenant transfer(id)                                       -> 404 'Transfer not found'
2. require location access(transfer.toLocationId)                       -> 403 { reason: 'LOCATION_ACCESS' }
3. if (ctx.currentLocation.id !== transfer.toLocationId)                -> 403 FORBIDDEN 'Transfers are received at the destination'
                                                                           { reason: 'NOT_DESTINATION', locationId: toLocationId }
4. if (transfer.status !== 'IN_TRANSIT')                                -> 409 CONFLICT `Transfer is ${status}` { status }
5. validate body                                                        -> 400
6. for each transfer line (in transfer order):
     got = input.lines.find(x => x.productId === line.productId)?.receivedQuantity ?? line.quantity   // default: all of it
     if (got > line.quantity) -> 400 VALIDATION_FAILED 'More than was sent' { fieldErrors: { lines: 'validation.moreThanSent' } }
     line.receivedQuantity = got
   // input lines for products not on the transfer are ignored
7. for each line with receivedQuantity > 0:
     postMovement { productId, locationId: toLocationId, type: 'TRANSFER_IN', quantity: receivedQuantity,
                    reference: { kind: 'TRANSFER', id, number }, note: `From ${fromName}` }
8. status = 'RECEIVED', receivedBy = user.displayName, receivedAt = now
9. short = lines where receivedQuantity < quantity
   audit { action: 'inventory.transfer.receive', entity: 'stock-transfer', entityId: id,
           entityLabel: `${number} received at ${toName}` + (short.length ? ` · ${short.map(l => `${l.name} ${l.quantity - l.receivedQuantity} short`).join(', ')}` : ''),
           before: { status: 'IN_TRANSIT' }, after: { status: 'RECEIVED', lines } }
```

Shortages are recorded on the transfer and in the audit and are **not added back anywhere** (lost in transit, A-248).

> 409 details are `{ status }` with **no** `reason` in the mock. **Decision for backend:** send `{ reason: 'INVALID_STATE', status }` (01 §7.2); the FE only checks the code.

Response `200` — the updated `StockTransfer` (every line has `receivedQuantity`).

Errors: §2; 404; 403 `LOCATION_ACCESS` / `NOT_DESTINATION`; 409 `CONFLICT`; 400 `VALIDATION_FAILED`.

Transaction: one tx; lock the transfer row (`FOR UPDATE`) at step 1 so two receivers can't both receive.

---

### 4.12 `POST /api/v1/stock-transfers/:id/cancel` (INV-005)

Guards: §2 + `inventory.transfer`. **No body.**

```ts
1. transfer = tenant transfer(id)                                   -> 404
2. require location access(transfer.fromLocationId)                 -> 403 { reason: 'LOCATION_ACCESS' }
3. if (ctx.currentLocation.id !== transfer.fromLocationId)          -> 403 FORBIDDEN 'Transfers are cancelled by the sender'
                                                                       { reason: 'NOT_SENDER', locationId: fromLocationId }
4. if (transfer.status !== 'IN_TRANSIT')                            -> 409 CONFLICT { status }   (Decision: add reason 'INVALID_STATE')
5. for each line: postMovement { productId, locationId: fromLocationId, type: 'TRANSFER_IN', quantity: +line.quantity,
                                 reference: { kind: 'TRANSFER', id, number }, note: 'Transfer cancelled — back to stock' }
6. status = 'CANCELLED', cancelledBy = user.displayName, cancelledAt = now
7. audit { action: 'inventory.transfer.cancel', entity: 'stock-transfer', entityId: id,
           entityLabel: `${number} cancelled`, before: { status: 'IN_TRANSIT' }, after: { status: 'CANCELLED' } }
```

Response `200` — the updated `StockTransfer`.

---

## 5. Business rules

1. **Ledger only** (A-243): stock changes only through movements; on hand = Σ movements per (product, location). No endpoint sets a quantity directly (a count posts the difference).
2. **Whole units** (A-244): quantities are integers; unit per product: `portion` (dishes), `pcs` (short eats, bakery, drinks — default), `pack` (grocery).
3. **Every sold product is tracked** (A-244), except dishes with an active recipe, which are made to order (A-256): their sale consumes ingredients (`PRODUCTION_CONSUMPTION`).
4. **Stock leaves at payment** (A-245): saving/sending an unpaid order holds no stock. At 0 an item cannot be sold, no override. Server re-checks at save and at payment (`409 OUT_OF_STOCK`).
5. **No negative stock** except `SALE` (§3.8.3).
6. **Tracked pairs** (§3.8.6): enabled location products ∪ min-stock settings ∪ anything that ever moved, minus made-to-order dishes.
7. **Status**: OUT at ≤ 0; LOW at ≤ min (min > 0); else OK (A-249).
8. **Minimum stock** per item & location, `inventory.adjust`, no PIN, audited (A-249).
9. **Adjustments** (A-247): PIN (`inventory.adjust`) + inventory reason; a count records the difference; zero change refused (`validation.noStockChange`); below zero refused (`validation.belowZero`); numbered `ADJ-` per tenant; audited with employee and reason.
10. **Returns/voids** (A-246): returns restock by default (`RETURN`); `restock:false` posts `RETURN` then `WASTAGE`; a void posts `RETURN` for the whole sale (ref `VOID`), and recipe ingredients come back on void but **not** on a refund/return (cooked food never goes back, A-257).
11. **Transfers** (A-248): Dispatch (needs `inventory.transfer` + access to the sender) → stock leaves now (`TRANSFER_OUT`); Receive only **at** the destination (current location must be the destination) with confirmed quantities (`TRANSFER_IN`, default = all sent, never more than sent); shortages recorded, not restocked; Cancel only **by** the sender while `IN_TRANSIT` (stock returns as `TRANSFER_IN` at the sender). Numbered `TRF-`. Vans are loaded by transfers too (A-269); bakery goods reach shops by transfers (A-261).
12. **Numbering** (§3.8.7): `PREFIX-000001`, per tenant, gap-free, inside the transaction.
13. **Lists newest first**; ties by later posting first.
14. **Audit**: every write above is audited (`inventory.min-stock`, `inventory.adjust`, `inventory.transfer.dispatch|receive|cancel`). Movements posted by other modules are audited by **those** modules' actions.

---

## 6. State machines

### 6.1 Stock transfer

```mermaid
stateDiagram-v2
    [*] --> IN_TRANSIT: POST /stock-transfers (TRANSFER_OUT at sender)
    IN_TRANSIT --> RECEIVED: POST /:id/receive at destination (TRANSFER_IN at destination, received qty)
    IN_TRANSIT --> CANCELLED: POST /:id/cancel at sender (TRANSFER_IN back at sender, full qty)
    RECEIVED --> [*]
    CANCELLED --> [*]
```

| From                 | Action            | To         | Who / where                                                                     | Illegal → error                                                                              |
| -------------------- | ----------------- | ---------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| —                    | dispatch          | IN_TRANSIT | `inventory.transfer`, access to sender                                          | —                                                                                            |
| IN_TRANSIT           | receive           | RECEIVED   | `inventory.transfer`, access to destination, **current location = destination** | other location → 403 `NOT_DESTINATION`                                                       |
| IN_TRANSIT           | cancel            | CANCELLED  | `inventory.transfer`, access to sender, **current location = sender**           | other location → 403 `NOT_SENDER`                                                            |
| RECEIVED / CANCELLED | receive or cancel | —          | —                                                                               | 409 `CONFLICT` "Transfer is RECEIVED" `{ status }` (+ recommended `reason: 'INVALID_STATE'`) |

### 6.2 Stock status (derived, per pair)

```mermaid
stateDiagram-v2
    OK --> LOW: onHand ≤ minStock (minStock > 0)
    LOW --> OUT: onHand ≤ 0
    OK --> OUT: onHand ≤ 0
    OUT --> LOW: onHand > 0 and ≤ minStock
    OUT --> OK: onHand > minStock or minStock = 0
    LOW --> OK: onHand > minStock or minStock set to 0
```

---

## 7. Sensitive actions used

| Action code        | Permission the approving employee needs | Used by                   | Reasons (seed, `appliesTo` contains `inventory.adjust`)                                                                  |
| ------------------ | --------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `inventory.adjust` | `inventory.adjust`                      | `POST /stock-adjustments` | `DAMAGED`, `STOCK_COUNT`, `EXPIRED`, `SPOILED`, `FOUND`, `STAFF_MEAL`, `MANAGER_INSTRUCTION`, `OTHER` (comment ≥3 chars) |

Consumed via `SensitiveActionService.consume(tx, ctx, verification, 'inventory.adjust')` (03 §5); the returned `{ employee, reason }` populates `approvedBy` / `reason` on the movement and adjustment and `verified` on the audit event.

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/inventory.test.ts`)

Seed (pilot tenant `ten_01PILOT`, A-249/A-267/A-277): Main has Fish Rice & Curry `prd_01R03` = 3 (min 5, LOW, unit portion), Egg Pastry `prd_01S05` = 2 (min 10, LOW, pcs), Vegetable Roti `prd_01S02` = 0 (min 20, OUT); Sandwich Bread `prd_01B03`: Bakery 24 (min 30, LOW), Main 60, Central Store 60, Van 1 40. Users: owner (all locations), manager (Main + Bakery; PIN 2222, `inventory.adjust`), cashier (Main; PIN 3333; `inventory.view` only). `ADJ` last = 2, `TRF` last = 1. Default header `X-Location-Id: loc_01MAIN`, `X-Device-Id: dev_01` unless stated.

### INV-001/002/003 — stock from the ledger

**T1 — list per location with status and summary.** Given manager at Main, When `GET /inventory?pageSize=100`, Then every item has `locationId 'loc_01MAIN'`; code `R03` = `{onHand 3, minStock 5, status LOW, unit portion}`; `S05` = `{onHand 2, status LOW, unit pcs}`; `S02` = `{onHand 0, status OUT}`; `summary` ⊇ `{low: 2, out: 1}`.

- `GET /inventory?status=LOW` → codes (sorted) `['R03', 'S05']`.
- `GET /inventory?locationId=all&search=bread` → `locationId`s `['loc_01BAKERY', 'loc_01MAIN']` (manager sees Main + Bakery).
- `GET /inventory?locationId=loc_01STORE` → `403 FORBIDDEN`.

**T2 — on hand equals Σ movements; history.** Given owner, `GET /inventory/prd_01B03` → `levels` `[locationId, onHand, status]` = `[['loc_01BAKERY',24,'LOW'], ['loc_01MAIN',60,'OK'], ['loc_01STORE',60,'OK'], ['loc_01VAN1',40,'OK']]`; Σ of all pages of `GET /stock-movements?productId=prd_01B03&locationId=loc_01BAKERY&pageSize=100` quantities = 24; `recent` types include `WASTAGE`, `TRANSFER_IN`, `TRANSFER_OUT`, `OPENING`. `GET /stock-movements?type=SALE&productId=prd_01K01` → non-empty, first `reference.number` matches `/^(OLD|HX)-/`.

**T3 — seed invariant (QA M14).** For the seed's movements sorted by `at` (ties in insertion order), per `(tenant, product, location)`: `balanceAfter = previous + quantity`, no `quantity = 0`. Final balances: R03@Main 3, S05@Main 2, S02@Main 0, B03@Bakery 24.

### INV-004 — adjustment (FLOW-INV-001)

**T4 — PIN, reason, movement, audit.** Given manager at Main, `before = onHand(prd_01S01 @ Main)`:

- `POST /stock-adjustments { locationId: 'loc_01MAIN', productId: 'prd_01S01', kind: 'WASTAGE', quantity: 2, verification: { verificationId: 'nope', reasonCode: 'EXPIRED' } }` → `428 VERIFICATION_REQUIRED`.
- `POST /employee-verifications { pin: '3333', action: 'inventory.adjust' }` → `403 EMPLOYEE_NOT_AUTHORIZED` (cashier).
- Same adjustment with a valid manager verification but `reasonCode: 'LOYAL_CUSTOMER'` → `400 VALIDATION_FAILED`.
- With manager PIN 2222 + `EXPIRED` → 201 `{ number: 'ADJ-000003', before, after: before − 2, approvedBy: 'Suresh Kumar', reason: { code: 'EXPIRED' } }`. Newest movement for (S01, Main) = `{ type: 'WASTAGE', quantity: -2, balanceAfter: before − 2, reference: { kind: 'ADJUSTMENT', number: 'ADJ-000003' }, approvedBy: 'Suresh Kumar' }`.
- `kind: 'COUNT', quantity: 70` with `STOCK_COUNT` → `{ before: before − 2, after: 70 }`; level onHand 70; ledger Σ = 70.
- `{ productId: 'prd_01R03', kind: 'REMOVE', quantity: 4 }` (on hand 3) with `DAMAGED` → `400 VALIDATION_FAILED`, `details.fieldErrors = { quantity: 'validation.belowZero' }`.
- Given owner: `GET /audit-events?action=inventory.adjust` first item: `entityLabel` contains `'ADJ-000004 · Fish Bun @ Main Restaurant · count'`, `employee.fullName 'Suresh Kumar'`, `reason.code 'STOCK_COUNT'`. `GET /stock-adjustments` first `number = 'ADJ-000004'`.

**T5 — minimum stock.** Given manager: `PATCH /inventory/prd_01S01/levels/loc_01MAIN { minStock: 90 }` → `{ minStock: 90, status: 'LOW' }`; `GET /inventory/low-stock` codes contain `S01`; `GET /dashboard/summary` → `lowStockItems = 4`. Given cashier: `GET /inventory` → `total > 0`; `PATCH …/levels/loc_01MAIN { minStock: 1 }` → `403 FORBIDDEN`.

### Sales on the ledger (07 + this engine)

**T6 — deduct at payment, refuse overselling, restock returns and voids.** Given cashier at Main:

- `POST /orders { lines: [{ productId: 'prd_01R03', quantity: 4 }], status: 'OPEN' }` → `409 CONFLICT`, `details = { reason: 'OUT_OF_STOCK', items: [{ productId: 'prd_01R03', onHand: 3 }] }` (subset match).
- `POST /orders { lines: [{ prd_01S02 × 1 }] }` → `details.reason 'OUT_OF_STOCK'`.
- Save `{ prd_01R03 × 2 }` → on hand still 3. Pay `{ method: 'CARD' }` → on hand 1; newest movement for R03 = `{ type: 'SALE', quantity: -2, reference: { number: <invoice no.> } }`.
- Return 1 (restock default) → on hand 2. Return 1 with `restock: false` → on hand still 2; newest two movements `[['WASTAGE', -1], ['RETURN', 1]]`.
- Pay `{ prd_01S01 × 5 }` → on hand `bunsBefore − 5`; void it (PIN 2222 `pos.invoice.void`, `WRONG_ITEM_SOLD`) → on hand back to `bunsBefore`; ledger Σ = `bunsBefore`.

**T7 — cancelled prepared food (SCN-004).** Waiter saves DINE_IN on `tbl_T5` with `{ prd_01K01 × 3 }`, sends to kitchen; manager reads Chicken Kottu on hand = `before`; waiter cancels 1 with `disposition: 'STAFF_MEAL'` (PIN 2222, `pos.item.quantity.decrease`, `CUSTOMER_CHANGED`); manager reads on hand = `before − 1`; newest K01 movement = `{ type: 'STAFF_MEAL', quantity: -1, reference: { kind: 'KOT_CANCEL' } }`.

**T8 — live stock on POS location products.** Given cashier: `GET /location-products` → `S02.stock ⊇ { onHand: 0, status: 'OUT' }`; `R03.stock ⊇ { onHand: 3, status: 'LOW' }`.

### INV-005 — transfers

**T9 — dispatch and receive with shortage.** Given owner at `loc_01STORE` (no device):

- `POST /stock-transfers { from: STORE, to: BAKERY, lines: [{ prd_01B03, 61 }] }` → `details.reason 'OUT_OF_STOCK'`.
- `POST /stock-transfers { from: STORE, to: BAKERY, lines: [{ prd_01B03, 30 }, { prd_01B01, 10 }], note: 'Morning run' }` → `{ number: 'TRF-000002', status: 'IN_TRANSIT', dispatchedBy: 'Nirmala Rajan' }`; B03 @ Store = 30; B03 @ Bakery still 24; `GET /stock-transfers?direction=out` first id = this transfer.
- Owner (still at Store) `POST /stock-transfers/<id>/receive { lines: [] }` → `403 FORBIDDEN { reason: 'NOT_DESTINATION' }`.
- Given manager at `loc_01BAKERY`: `GET /stock-transfers?direction=in&status=IN_TRANSIT` → `total 1`; receive `{ lines: [{ prd_01B03, 29 }, { prd_01B01, 10 }] }` → `{ status: 'RECEIVED', receivedBy: 'Suresh Kumar' }`; B03 @ Bakery = `{ onHand: 53, status: 'OK' }`; receiving again → `409 CONFLICT`.
- Given owner: `GET /audit-events?action=inventory.transfer.receive` first `entityLabel` contains `'Sandwich Bread (450g) 1 short'`.

**T10 — cancel and access.** Given manager at Main:

- `POST /stock-transfers { from: STORE, to: MAIN, lines: [{ prd_01S01, 5 }] }` → `403 FORBIDDEN` (no access to Store).
- Dispatch `{ from: MAIN, to: BAKERY, lines: [{ prd_01S01, 5 }] }` → S01 @ Main = before − 5; `POST /stock-transfers/<id>/cancel` → `status 'CANCELLED'`; S01 @ Main = before.
- Given cashier: dispatch `{ from: MAIN, to: BAKERY, [{ prd_01S01, 1 }] }` → `403 FORBIDDEN`.

Additional backend tests (engine):

- `postMovement` with a non-SALE type taking stock below 0 → `409 { reason: 'INSUFFICIENT_STOCK', productId, onHand }`; with `SALE` → succeeds with negative `balanceAfter`.
- Two concurrent payments for the last unit → exactly one succeeds, the other `409 OUT_OF_STOCK`.
- `StockLevel.onHand` equals the ledger sum for every pair after a randomized sequence of operations.
- Missing `X-Location-Id` on any inventory endpoint → `400 VALIDATION_FAILED`; tenant without INVENTORY → `403 FEATURE_NOT_ENABLED { feature: 'INVENTORY' }`.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/inventory/
  inventory.module.ts                 # exports InventoryService
  inventory.service.ts                # THE ledger engine (public API below)
  stock-levels.service.ts             # list/detail/low-stock/min-stock reads & writes (INV-001/002/006)
  stock-movements.controller.ts       # GET /stock-movements
  inventory.controller.ts             # /inventory routes (low-stock BEFORE :productId)
  stock-adjustments.controller.ts
  stock-adjustments.service.ts
  stock-transfers.controller.ts
  stock-transfers.service.ts
  location-access.ts                  # requireLocationAccess(ctx, id) → FORBIDDEN LOCATION_ACCESS
  stock.mapper.ts                     # Prisma → StockMovement / StockLevel / StockTransfer JSON
  dto/
    inventory-list.query.dto.ts
    stock-movement-list.query.dto.ts
    stock-adjustment-list.query.dto.ts
    create-stock-adjustment.dto.ts
    set-min-stock.dto.ts
    stock-transfer-list.query.dto.ts
    create-stock-transfer.dto.ts
    receive-stock-transfer.dto.ts
  inventory.e2e-spec.ts
  inventory.service.spec.ts           # engine unit tests (negative rule, locking, invariant)
```

Dependencies: `PrismaService`, `RequestContext` (ALS), `AuditService`, `SensitiveActionService`, `DocumentNumberService`, `CatalogReadService` (products, location products), `RecipesReadService` (active-recipe product ids — 13; inject lazily with `forwardRef` to avoid a cycle, since 13 also uses `InventoryService`).

### 9.2 `InventoryService` — public API (used by every module)

```ts
import type { Prisma } from '@prisma/client';

export type Tx = Prisma.TransactionClient;

export interface StockReference {
  kind: StockReferenceKind;
  id: string | null;
  number: string | null;
}

export interface PostMovementInput {
  productId: string;
  locationId: string;
  type: StockMovementType;
  /** Signed whole units; must not be 0. */
  quantity: number;
  reference: StockReference;
  reason?: { code: string; label: string; comment?: string };
  /** Employee who approved with a PIN (fullName snapshot) + id. */
  approvedBy?: { employeeId: string; fullName: string };
  note?: string;
  /** Default now(); must be ≥ the pair's lastMovementAt. */
  at?: Date;
  /** Default: ctx.user.displayName / ctx.user.id. */
  createdBy?: { userId: string | null; displayName: string };
}

export interface StockLine {
  productId: string;
  quantity: number;
  name?: string;
}

@Injectable()
export class InventoryService {
  /** Append one movement. Locks the StockLevel row, applies the negative-stock rule (§3.8.3),
   *  writes balanceAfter, updates StockLevel.onHand/lastMovementAt. Throws 409 INSUFFICIENT_STOCK. */
  postMovement(tx: Tx, input: PostMovementInput): Promise<StockMovement>;

  /** Same as postMovement for many inputs; locks all pairs first in (productId, locationId) order. */
  postMovements(tx: Tx, inputs: PostMovementInput[]): Promise<StockMovement[]>;

  /** 409 OUT_OF_STOCK if any summed line exceeds on hand at the location. Locks the pairs (FOR UPDATE)
   *  so a following postMovement in the same tx sees the same balance. */
  assertInStock(tx: Tx, locationId: string, lines: StockLine[]): Promise<void>;

  /** On hand for one pair (0 when no row). Pass tx to read under the caller's lock. */
  getOnHand(
    tx: Tx | PrismaService,
    tenantId: string,
    productId: string,
    locationId: string,
  ): Promise<number>;

  /** On hand + lastMovementAt for many pairs in one query (replaces the mock's onHandIndex). */
  getOnHandIndex(
    db: Tx | PrismaService,
    tenantId: string,
    filter?: { locationIds?: string[]; productIds?: string[] },
  ): Promise<
    Map<
      string /* `${productId}:${locationId}` */,
      { onHand: number; minStock: number; lastMovementAt: Date | null }
    >
  >;

  /** OK / LOW / OUT. */
  statusOf(onHand: number, minStock: number): StockStatus;

  /** §3.8.6 */
  trackedPairs(
    db: Tx | PrismaService,
    tenantId: string,
    locationIds: string[],
  ): Promise<{ productId: string; locationId: string }[]>;

  /** StockLevel JSON for a pair, or null if the product isn't the tenant's. */
  getLevel(
    db: Tx | PrismaService,
    tenantId: string,
    productId: string,
    locationId: string,
  ): Promise<StockLevel | null>;

  /** Compact stock for POS location products (05). Made-to-order dishes are delegated to 13. */
  getLocationStock(
    db: Tx | PrismaService,
    tenantId: string,
    productId: string,
    locationId: string,
  ): Promise<LocationStock>;

  /** Movements of one reference (for reversals): e.g. ('ORDER', orderId, 'PRODUCTION_CONSUMPTION'). */
  findByReference(
    tx: Tx,
    tenantId: string,
    kind: StockReferenceKind,
    id: string,
    type?: StockMovementType,
  ): Promise<StockMovement[]>;

  /** Next per-tenant number: ADJ | TRF | PO | GRN | PLN | BAT | WIN | COL | WRN | SML | SFT → `${prefix}-000001`. */
  nextNumber(
    tx: Tx,
    tenantId: string,
    prefix: 'ADJ' | 'TRF' | 'PO' | 'GRN' | 'PLN' | 'BAT' | 'WIN' | 'COL' | 'WRN' | 'SML' | 'SFT',
  ): Promise<string>;
}
```

### 9.3 `postMovement` pseudo-code

```ts
async postMovement(tx: Tx, input: PostMovementInput): Promise<StockMovement> {
  const ctx = this.requestContext.get();
  const tenantId = ctx.tenant.id;
  if (!Number.isSafeInteger(input.quantity) || input.quantity === 0)
    throw new Error(`Invalid movement quantity ${input.quantity}`);           // programming error → 500

  // 1. ensure + lock the balance row
  await tx.$executeRaw`
    INSERT INTO "StockLevel" ("tenantId","productId","locationId","onHand","minStock","hasSetting","updatedAt")
    VALUES (${tenantId}, ${input.productId}, ${input.locationId}, 0, 0, false, now())
    ON CONFLICT DO NOTHING`;
  const [level] = await tx.$queryRaw<{ onHand: number; lastMovementAt: Date | null }[]>`
    SELECT "onHand", "lastMovementAt" FROM "StockLevel"
    WHERE "tenantId" = ${tenantId} AND "productId" = ${input.productId} AND "locationId" = ${input.locationId}
    FOR UPDATE`;

  // 2. negative-stock rule (only SALE may go below zero)
  const before = level.onHand;
  const after = before + input.quantity;
  if (after < 0 && input.type !== 'SALE')
    throw new ApiException('CONFLICT', 409, 'Not enough stock',
      { reason: 'INSUFFICIENT_STOCK', productId: input.productId, onHand: before });

  // 3. snapshot product
  const product = await tx.product.findFirst({ where: { id: input.productId, tenantId },
    select: { name: true, code: true, stockUnit: true } });
  const at = input.at && (!level.lastMovementAt || input.at >= level.lastMovementAt) ? input.at : new Date();

  // 4. append + update balance
  const row = await tx.stockMovement.create({ data: {
    id: newId('stm'), tenantId, productId: input.productId, locationId: input.locationId,
    type: input.type, quantity: input.quantity, balanceAfter: after,
    productName: product?.name ?? input.productId, productCode: product?.code ?? '', unit: product?.stockUnit ?? 'pcs',
    referenceKind: input.reference.kind, referenceId: input.reference.id, referenceNumber: input.reference.number,
    reasonCode: input.reason?.code, reasonLabel: input.reason?.label, reasonComment: input.reason?.comment,
    approvedBy: input.approvedBy?.fullName, approvedByEmployeeId: input.approvedBy?.employeeId,
    note: input.note,
    createdBy: input.createdBy?.displayName ?? ctx.user.displayName,
    createdByUserId: input.createdBy ? input.createdBy.userId : ctx.user.id,
    at } });
  await tx.stockLevel.update({
    where: { tenantId_productId_locationId: { tenantId, productId: input.productId, locationId: input.locationId } },
    data: { onHand: after, lastMovementAt: at } });
  return toStockMovement(row);
}
```

`postMovements`: sort a copy of the distinct `(productId, locationId)` pairs, lock them all (`SELECT … WHERE (productId, locationId) IN (…) ORDER BY "productId","locationId" FOR UPDATE`), then post each input in the caller's order (the order matters for `balanceAfter`, e.g. RETURN before WASTAGE).

### 9.4 `assertInStock` pseudo-code

```ts
async assertInStock(tx: Tx, locationId: string, lines: StockLine[]) {
  const tenantId = this.requestContext.get().tenant.id;
  const wanted = new Map<string, number>();
  for (const l of lines) wanted.set(l.productId, (wanted.get(l.productId) ?? 0) + l.quantity);
  const ids = [...wanted.keys()].sort();
  if (!ids.length) return;
  const rows = await tx.$queryRaw<{ productId: string; onHand: number }[]>`
    SELECT "productId", "onHand" FROM "StockLevel"
    WHERE "tenantId" = ${tenantId} AND "locationId" = ${locationId} AND "productId" = ANY(${ids})
    ORDER BY "productId" FOR UPDATE`;
  const onHand = new Map(rows.map(r => [r.productId, r.onHand]));
  const names = await this.productNames(tx, tenantId, ids);
  const short = ids
    .map(productId => ({ productId, quantity: wanted.get(productId)!, onHand: onHand.get(productId) ?? 0,
                         name: names.get(productId) ?? productId }))
    .filter(x => x.quantity > 0 && x.quantity > x.onHand);
  if (short.length)
    throw new ApiException('CONFLICT', 409,
      `Not enough stock: ${short.map(s => `${s.name} (${Math.max(s.onHand, 0)} left)`).join(', ')}`,
      { reason: 'OUT_OF_STOCK',
        items: short.map(({ productId, name, onHand }) => ({ productId, name, onHand: Math.max(onHand, 0) })) });
}
```

Note: pairs without a `StockLevel` row have on hand 0 and are not locked; a concurrent first movement for such a pair can only be positive (sales of a product with 0 are refused), so this is safe. If you prefer, `INSERT … ON CONFLICT DO NOTHING` the rows first and lock them too.

### 9.5 Typical caller patterns (other modules)

```ts
// 07 pay order (inside the order's $transaction):
await recipes.assertCanSell(tx, order.locationId, order.lines); // expands recipes → inventory.assertInStock
// … payment rows …
await recipes.postSaleStock(tx, order); // SALE / PRODUCTION_CONSUMPTION via inventory.postMovements

// 12 receive goods:
const number = await inventory.nextNumber(tx, tenantId, 'GRN');
for (const l of received)
  await inventory.postMovement(tx, {
    productId: l.productId,
    locationId: po.locationId,
    type: 'PURCHASE',
    quantity: l.qty,
    reference: { kind: 'GOODS_RECEIPT', id: grnId, number },
    note: `${po.number} · ${po.supplierName}`,
  });
```

### 9.6 Read queries

- INV-001 / low-stock / dashboard: build tracked pairs with one SQL (`UNION` of enabled `LocationProduct`, `StockLevel` rows) excluding products with an active recipe, join `Product` and `StockLevel`; compute status in SQL:
  ```sql
  CASE WHEN COALESCE(l."onHand",0) <= 0 THEN 'OUT'
       WHEN COALESCE(l."minStock",0) > 0 AND l."onHand" <= l."minStock" THEN 'LOW'
       ELSE 'OK' END
  ```
  Paginate in SQL; compute `summary` with a separate aggregate over the unfiltered scope.
- `GET /stock-movements`: `WHERE tenantId AND locationId IN (…) [AND productId] [AND type] [AND at >= from] ORDER BY at DESC, seq DESC LIMIT/OFFSET`, plus `COUNT(*)`.

### 9.7 Seed

Insert opening stock as `OPENING` movements (ref `{ kind: 'OPENING', id: null, number: null }` or as in `inventory-seed.ts`) **in time order**, so `balanceAfter` and `StockLevel` are consistent; then set `DocumentSequence` values (`ADJ`=2 after bakery seed, `TRF`=1, `PO`=6, `GRN`=2, …) per `19-seed-data.md`.
