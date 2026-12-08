# P1-07 — Stock Ledger, StockService & Prepared Items (INV-001…004, INV-006)

> Phase 1 subset of ../11-inventory.md (+ StockService derived from ../07-orders-and-sales.md §4.7–4.10, R-20…R-26, §9.6 and ../13-recipes.md §3.3, R-10, R-13…R-15, R-19, R-20, §9.2–9.4). Full doc wins on any contradiction until Phase 1 is frozen.

| In Phase 1                                                                                                                                                                                                             | Not in Phase 1                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET /inventory`, `GET /inventory/low-stock`, `GET /inventory/:productId`, `PATCH /inventory/:productId/levels/:locationId`, `GET /stock-movements`, `GET /stock-adjustments`, `POST /stock-adjustments` (7 endpoints) | Stock transfers (all `/stock-transfers` endpoints, `StockTransfer` / `StockTransferLine`, `TRF-` numbers) |
| Ledger engine `InventoryService` (`postMovement`, `postMovements`, `assertInStock`, reads, numbering)                                                                                                                  | Movement types `PURCHASE`, `PRODUCTION_CONSUMPTION`, `PRODUCTION_OUTPUT`, `TRANSFER_OUT`, `TRANSFER_IN`   |
| Movement types `OPENING`, `SALE`, `RETURN`, `ADJUSTMENT`, `WASTAGE`, `STAFF_MEAL`                                                                                                                                      | Recipes / ingredients / "can make" (`Recipe`, `RecipeLine`, `kind = INGREDIENT` products)                 |
| `StockService` (`assertCanSell`, `postSaleStock`, `postPreparedDisposition`, `reverseSaleStock`) used by P1-04 orders, P1-05 KOT cancel and P1-08 staff meals                                                          | Prepared-items endpoints (`GET/POST /prepared-items`, `POST /prepared-items/:id/dispose`) — see §11       |
| `PreparedItem` + `PreparedItemUse` tables and the 4-hour RESALE queue (§11)                                                                                                                                            | Purchasing (`GRN-`/`PO-`), bakery production (`PLN-`/`BAT-`), wholesale (`WIN-`/`COL-`/`WRN-`)            |

> **Phase 1:** there is **never an active recipe**. Every sellable product is stock-tracked as finished stock; every sold line posts `SALE −qty` of the product itself. Recipes plug in later behind the same `StockService` interface (§10) without changing any caller.

> **This is the canonical specification of the stock ledger.** Orders (P1-04), restaurant/KOT cancel (P1-05) and staff meals (P1-08) **must** post stock through `StockService` (§10) or the `InventoryService` defined in §9.2 and must not write `StockMovement` / `StockLevel` / `PreparedItem` rows themselves.
>
> Conventions (prefix, headers, error envelope, pagination, money, IDs, transactions, audit, sensitive actions) are in P1-01 and P1-02 and are not redefined here.
>
> **Behaviour reference (source of truth):**
>
> - `fe-reference/api-client/endpoints.ts` → `inventory.*`, `stockMovements.*`, `stockAdjustments.*`
> - `fe-reference/types/inventory.ts`, `fe-reference/types/recipes.ts` (`PreparedItem`), `fe-reference/types/sensitive-actions.ts`
> - `fe-reference/validation/inventory.ts`, `fe-reference/validation/catalog.ts` (`sensitiveActionSchema`)
> - `fe-reference/mocks/inventory.ts` (ledger helpers: `onHand`, `onHandIndex`, `statusOf`, `trackedPairs`, `levelFor`, `locationStock`, `postMovement`, `assertInStock`, `nextInventoryNumber`)
> - `fe-reference/mocks/recipes.ts` (prepared queue, `postSaleStock`, dispositions — non-recipe branches only)
> - `fe-reference/mocks/handlers/inventory.ts` + `inventory.test.ts`
> - Posting call sites: `mocks/handlers/{orders,staff}.ts`
> - Seeds: `mocks/db/inventory-seed.ts`, `staff-seed.ts`
> - `fe-reference/ASSUMPTIONS.md` A-243…A-249 (inventory), A-259 (prepared items), A-284/A-312 (staff meals), A-289 (stock report)

---

## 1. Purpose & scope

| Screen  | What it needs                                                                                                                |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| INV-001 | Stock overview per location (or "all my locations") with OK/LOW/OUT status, search, category/status filters, summary counts. |
| INV-002 | One item at every location the user can access + its 20 most recent movements.                                               |
| INV-003 | The stock ledger (movement history) with filters.                                                                            |
| INV-004 | Stock adjustments (Count / Add / Remove / Wastage / Staff meal) with employee PIN + reason (FLOW-INV-001).                   |
| INV-006 | Low/out-of-stock list across the user's locations; set minimum stock per item & location.                                    |

Plus the **ledger engine** used by every other module: posting movements, the on-hand balance, the no-negative rule, the stock check used by sales, OK/LOW/OUT status, and the per-tenant document numbering for `ADJ- SML- SFT-`.

Plus **`StockService`** (§10): the stock-at-sale functions that orders (pay, void, item/order cancel) and staff meals call, and the **prepared-items RESALE queue** (§11).

**Stock is a ledger (A-243):** on hand for (product, location) is **always** the sum of that pair's movements. There is no user-editable quantity. Every change is a `StockMovement` with a type, signed whole-unit quantity, reference, who did it, who approved it and why.

Out of scope here: POS-side "stock" on location products (`LocationStock`) is served by the catalog (P1-03) using `InventoryService.getLocationStock()`; the REP-004 stock report is in P1-09.

> **Phase 1:** INV-005 (stock transfers) is not built. Made-to-order "can make" figures do not exist (no recipes); `LocationStock` comes from inventory only.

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

Seeded roles: Owner/Manager all three; Cashier and Kitchen `inventory.view` only; Field Sales Rep `inventory.view` + `inventory.transfer` (A-270).

> **Phase 1:** `inventory.transfer` stays in the permission catalog and in seeded roles but guards nothing (no transfer endpoints). INVENTORY is ON for every Phase 1 tenant.

### Location access check ("my locations")

`myLocationIds = ctx.locations.map(l => l.id)` (the user's allowed, active locations — P1-01 §5). Where this doc says **require location access** for a body/query/path location:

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
  WASTAGE
  STAFF_MEAL
  ADJUSTMENT
}

enum StockReferenceKind {
  OPENING
  ORDER
  RETURN
  VOID
  ADJUSTMENT
  KOT_CANCEL
  STAFF_MEAL
}

enum StockAdjustmentKind {
  COUNT
  ADD
  REMOVE
  WASTAGE
  STAFF_MEAL
}
```

> **Phase 1:** the enums hold only the Phase 1 values. Later phases add `TRANSFER_OUT`, `TRANSFER_IN`, `PURCHASE`, `PRODUCTION_CONSUMPTION`, `PRODUCTION_OUTPUT` (movement types) and `TRANSFER`, `GOODS_RECEIPT`, `PRODUCTION_BATCH`, `WHOLESALE_INVOICE`, `WHOLESALE_RETURN` (reference kinds) with `ALTER TYPE … ADD VALUE`. `StockTransferStatus` is not created. The FE type `StockMovementType` still lists all 11 values; `GET /stock-movements?type=<a later-phase type>` must not fail — return an empty page (see §4.5).

`Product.stockUnit StockUnit?` (null = `pcs`) and `Product.kind` (`ITEM` | `INGREDIENT`) live on the catalog `Product` model (P1-03).

> **Phase 1:** no `kind = INGREDIENT` products are created (no recipes); every tracked product is a sold item.

> ⚠ P1-01 §10 may say "ingredients use decimal units". The mock uses **whole units everywhere** (`int` quantities, zod `.int()`). This doc uses `Int`. **Decision for backend:** keep `Int`.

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
  referenceId     String?                                    // null allowed (e.g. opening stock)
  referenceNumber String?                                    // human number (MAIN-000123, ADJ-000003, SML-…) or a label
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

> Other docs (P1-09) may call the min-stock row `StockSetting`; in Phase 1 it is `StockLevel.minStock` / `hasSetting`.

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

### 3.5 Read models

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

> **Phase 1:** `LocationStock.madeToOrder` and `limitedBy` are never set (keys omitted). `prepared` is set (key present only when > 0) to the count of usable prepared plates for the product at the location (§11.3 R-P2) — the POS tile shows it as the "1 ready" chip (`apps/web/src/features/catalog/lib/stock.ts`). `onHand` is always the finished on hand (prepared plates are already included in it, §11).

### 3.6 Document sequences

Uses the shared `DocumentSequence` table from P1-01 §11. See §5 rule 12 for the prefixes owned by this ledger.

---

### 3.7 The ledger engine (canonical rules)

#### 3.7.1 Movement types — sign, meaning and who posts each

| Type         | Sign | Meaning (FE label) | Posted by (module · trigger · reference kind)                                                                                                                                                                                                                                                                                           |
| ------------ | ---- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENING`    | +    | Opening stock      | **Seed / data migration only** (no endpoint). Ref `OPENING`. Classified as "adjusted" in REP-004 (A-289).                                                                                                                                                                                                                               |
| `SALE`       | −    | Sold               | **P1-04 Orders** · order paid (`StockService.postSaleStock`, every line, prepared units first) · `ORDER` (id = order id, number = invoice no.). **The only type allowed to take on hand below zero** (§3.7.3).                                                                                                                          |
| `RETURN`     | +    | Returned           | **P1-04** · return of a paid order · `RETURN` (id/number = the return `RTN-…`). **P1-04** · invoice void: whole sale back (`StockService.reverseSaleStock`) · `VOID` (id/number = the order). **P1-08 Staff** · staff meal void: every STAFF_MEAL movement of the meal reversed, with reason + approvedBy · `VOID` (meal id / `SML-…`). |
| `WASTAGE`    | −    | Wasted             | **P1-07** · adjustment kind `WASTAGE` · `ADJUSTMENT`. **P1-04** · return with `restock: false` (RETURN then WASTAGE) · `RETURN`. **P1-04/P1-05** · KOT cancel disposition `WASTAGE` (`StockService.postPreparedDisposition`) · `KOT_CANCEL`.                                                                                            |
| `STAFF_MEAL` | −    | Staff meal         | **P1-07** · adjustment kind `STAFF_MEAL` · `ADJUSTMENT`. **P1-04/P1-05** · KOT cancel disposition `STAFF_MEAL` · `KOT_CANCEL`. **P1-08** · staff meal recorded (`StockService.postSaleStock` typed `STAFF_MEAL`) · `STAFF_MEAL` (meal id / `SML-…`).                                                                                    |
| `ADJUSTMENT` | ±    | Adjusted           | **P1-07** · adjustment kinds `COUNT` (difference), `ADD` (+), `REMOVE` (−) · `ADJUSTMENT`.                                                                                                                                                                                                                                              |

Reference kinds (`StockReferenceKind`): `OPENING`, `ORDER`, `RETURN`, `VOID`, `ADJUSTMENT`, `KOT_CANCEL`, `STAFF_MEAL`. `reference.id` / `reference.number` may be `null` (e.g. `{ kind: 'OPENING', id: null, number: null }`).

Reversal lookups use the reference: a void finds the order's `SALE` movements with `reference.kind='ORDER' AND reference.id=orderId`; a staff-meal void finds the meal's movements with `reference.kind='STAFF_MEAL' AND reference.id=mealId` (index `[tenantId, referenceKind, referenceId]`).

> **Phase 1:** rows for `TRANSFER_OUT`, `TRANSFER_IN`, `PURCHASE`, `PRODUCTION_CONSUMPTION`, `PRODUCTION_OUTPUT` and the prepared-item dispose / "made extra" postings are removed — nothing posts them. Recipe-dish branches (ingredients posted instead of the product) are removed from every row.

#### 3.7.2 On hand

```
onHand(tenant, product, location) = Σ quantity of StockMovement where (tenant, product, location)
```

With the recommended `StockLevel` table this is `StockLevel.onHand` (0 when no row). Each movement stores `balanceAfter = onHand before + quantity` at posting time.

**Invariant (QA M14):** for every pair, walking its movements ordered by `(at, seq)`, `balanceAfter_n = balanceAfter_{n-1} + quantity_n` (starting at 0), no movement has `quantity = 0`, and the last `balanceAfter` = on hand.

> Callers that pass a back-dated `at` (seeds) must not break the invariant. **Rule:** `at` passed to `postMovement` must be ≥ the pair's `lastMovementAt`; otherwise post with `now`. (The mock seed re-computes `balanceAfter` after sorting; the backend seed must insert in time order.)

#### 3.7.3 Negative-stock rule (exact, from `postMovement`)

```ts
const before = onHand(pair);
const after = before + input.quantity;
if (after < 0 && input.type !== 'SALE') {
  throw CONFLICT 409 'Not enough stock' { reason: 'INSUFFICIENT_STOCK', productId, onHand: before };
}
```

- **Only `SALE` may take on hand below zero.** Every other type (including `STAFF_MEAL`, `WASTAGE`, `ADJUSTMENT`) is refused with `INSUFFICIENT_STOCK` if it would make on hand negative.
- Why SALE is exempt: sales are already guarded by `assertInStock` (§3.7.4) at save and again at payment ("Nothing can take stock below zero except sales already paid for"). With the row locks in §3.3, `assertInStock` + `postMovement` in the same transaction make a negative sale impossible in practice; the exemption only avoids failing a payment that already passed its check.
- Positive movements never fail.
- Endpoints in this module pre-check and return friendlier errors (`VALIDATION_FAILED validation.belowZero` for adjustments) before `postMovement` would throw.

#### 3.7.4 Stock check for selling / consuming (`assertInStock`)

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

> ⚠ P1-01 §7.2 may document `items: [{productId, name, requested, available}]`. The mock and the FE tests use **`{ productId, name, onHand }`**. **Decision for backend:** send `{ productId, name, onHand }` (you may additionally include `requested`).

Callers: orders (save/update/pay via `StockService.assertCanSell`, §10) and staff meals (P1-08, also via `StockService.assertCanSell`).

> **Phase 1:** wholesale invoices, bakery batch start and prepared "made extra" callers are removed; `assertCanSell` passes the summed lines straight to `assertInStock` (no recipe expansion).

> **Decision for backend (ambiguity):** the mock calls the sales stock check even if a tenant does not have the `INVENTORY` feature (both seeded tenants have it). A tenant without `INVENTORY` would have on hand 0 for everything and could sell nothing. Recommended: orders skip `assertInStock` and `postMovement` when the tenant lacks `INVENTORY` (catalog already returns `stock: null` then).
>
> **Phase 1:** every Phase 1 tenant has `INVENTORY`, so every sold product needs stock: **on hand 0 → can't sell**. The seed (P1-12) must post `OPENING` stock for every sellable product at every location that sells it.

#### 3.7.5 Status (OK / LOW / OUT) and minimum stock

```ts
export const statusOf = (onHand: number, minStock: number): StockStatus =>
  onHand <= 0 ? 'OUT' : minStock > 0 && onHand <= minStock ? 'LOW' : 'OK';
```

- `minStock` per (product, location), default 0 = no LOW alert (A-249). At or below the minimum → LOW; at 0 (or negative) → OUT.

> **Phase 1:** there are no made-to-order dishes; every product's POS stock is its finished stock.

#### 3.7.6 Tracked pairs (which rows INV-001 lists)

Port of `trackedPairs(tenantId, locationIds)` — the union of:

1. every **enabled** `LocationProduct` row of the tenant at one of `locationIds` (everything sold is tracked, A-244);
2. every min-stock setting (`StockLevel.hasSetting`) for a tenant product at one of `locationIds`;
3. every pair with at least one movement at one of `locationIds` (e.g. Central Store holding stock it doesn't sell).

Products not belonging to the tenant are dropped.

> **Phase 1:** the full doc also excludes products with an active recipe (made to order, A-256). There are none, so nothing is excluded. When Recipes arrives, the exclusion comes back through `StockService` (§10).

Each pair becomes a `StockLevel` via `levelFor` (product fields + onHand + minStock + status + lastMovementAt = max `at` of the pair's movements, or null).

#### 3.7.7 Document numbering (per tenant)

Port of `nextInventoryNumber(ctx, prefix)`:

```ts
key = `${prefix}:${tenantId}`;
next = (seq[key] ?? 0) + 1;
seq[key] = next;
return `${prefix}-${String(next).padStart(6, '0')}`; // ADJ-000001
```

| Prefix | Document                                                          | Module | Seeded last value (pilot tenant) → next       |
| ------ | ----------------------------------------------------------------- | ------ | --------------------------------------------- |
| `ADJ`  | Stock adjustment                                                  | P1-07  | per P1-12 (full doc: 2 → `ADJ-000003`, A-267) |
| `SML`  | Staff meal                                                        | P1-08  | seed count                                    |
| `SFT`  | Cash shift                                                        | P1-08  | seed count                                    |
| `PAY`  | Customer payment (P1-06; separate code path, same format & scope) | P1-06  | 0 → `PAY-000001`                              |

- **Scope: per tenant** (not per location). **Format:** `<PREFIX>-` + at least 6 digits, zero-padded (`padStart(6,'0')`, so 1,000,000 becomes `PRE-1000000`).
- Gap-free, allocated inside the caller's transaction (P1-01 §11: `DocumentSequence(tenantId, scope='TENANT', key=prefix)` + `UPDATE … RETURNING`).
- Not covered here: invoice / return / KOT numbers are **per location** (P1-04/P1-05).

> **Phase 1:** prefixes `TRF`, `PO`, `GRN`, `PLN`, `BAT`, `WIN`, `COL`, `WRN` are not allocated. The full-doc seed value `ADJ`=2 came from the bakery write-off seed; the Phase 1 seed (P1-12) decides the starting value — the acceptance tests below assume `ADJ` last = 2.

---

## 4. Endpoints

Summary (7 endpoints):

| #   | Method & path                                           | Screen                 |
| --- | ------------------------------------------------------- | ---------------------- |
| 4.1 | `GET /api/v1/inventory`                                 | INV-001                |
| 4.2 | `GET /api/v1/inventory/low-stock`                       | INV-006                |
| 4.3 | `GET /api/v1/inventory/:productId`                      | INV-002                |
| 4.4 | `PATCH /api/v1/inventory/:productId/levels/:locationId` | INV-006 min stock      |
| 4.5 | `GET /api/v1/stock-movements`                           | INV-003                |
| 4.6 | `GET /api/v1/stock-adjustments`                         | INV-004                |
| 4.7 | `POST /api/v1/stock-adjustments`                        | INV-004 / FLOW-INV-001 |

**Route order:** declare `GET /inventory/low-stock` before `GET /inventory/:productId`.

"Newest first" in this module = `ORDER BY at DESC, seq DESC` (the mock reverses posting order then stable-sorts by time, so movements at the same instant show the later-posted first).

> **Phase 1:** full-doc §4.8–4.12 (`/stock-transfers*`) are not built → `404`.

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

(Ties keep the name/location order of §4.1.) The dashboard's `lowStockItems` (DASH-001) is the count of non-OK tracked pairs at the **current** location — same computation (see P1-09).

Errors: as 4.1 (no param errors).

---

### 4.3 `GET /api/v1/inventory/:productId` (INV-002)

Guards: §2 + `inventory.view`.

- Product must belong to the tenant → else `404 NOT_FOUND` "Item not found". (Any kind.)
- `levels` = §3.7.6 tracked pairs over `myLocationIds`, filtered to this product, sorted by `locationId`'s name-order as in 4.1 (same product → effectively by `locationId` asc).
- `recent` = the product's movements at `myLocationIds`, newest first, **max 20**.

> **Phase 1:** the full-doc rule "a made-to-order dish returns `levels: []`" never applies (no recipes).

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

> **Phase 1:** accept every value of the FE's `StockMovementType` (`OPENING, SALE, RETURN, TRANSFER_OUT, TRANSFER_IN, WASTAGE, STAFF_MEAL, ADJUSTMENT, PURCHASE, PRODUCTION_CONSUMPTION, PRODUCTION_OUTPUT`); a later-phase type simply matches no rows (empty page, not 400). The INV-003 type filter dropdown lists all of them.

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

## 5. Business rules

1. **Ledger only** (A-243): stock changes only through movements; on hand = Σ movements per (product, location). No endpoint sets a quantity directly (a count posts the difference).
2. **Whole units** (A-244): quantities are integers; unit per product: `portion` (dishes), `pcs` (short eats, bakery, drinks — default), `pack` (grocery).
3. **Every sold product is tracked** (A-244). > **Phase 1:** no exception — dishes are never made to order (no recipes); a dish sells from its finished stock like any other product.
4. **Stock leaves at payment** (A-245): saving/sending an unpaid order holds no stock. At 0 an item cannot be sold, no override. Server re-checks at save and at payment (`409 OUT_OF_STOCK`).
5. **No negative stock** except `SALE` (§3.7.3).
6. **Tracked pairs** (§3.7.6): enabled location products ∪ min-stock settings ∪ anything that ever moved.
7. **Status**: OUT at ≤ 0; LOW at ≤ min (min > 0); else OK (A-249).
8. **Minimum stock** per item & location, `inventory.adjust`, no PIN, audited (A-249).
9. **Adjustments** (A-247): PIN (`inventory.adjust`) + inventory reason; a count records the difference; zero change refused (`validation.noStockChange`); below zero refused (`validation.belowZero`); numbered `ADJ-` per tenant; audited with employee and reason.
10. **Returns/voids** (A-246): returns restock by default (`RETURN`); `restock:false` posts `RETURN` then `WASTAGE`; a void posts `RETURN` for the whole sale (ref `VOID`). > **Phase 1:** the recipe-ingredient part of this rule (ingredients back on void, not on return) does not apply.
11. **Prepared plates** (A-259): a KOT cancel with disposition `RESALE` queues the plate for 4 h; the next sale/staff meal of that product uses queued plates first (§11). The plate never left finished stock, so the sale still posts `SALE −full quantity`.
12. **Numbering** (§3.7.7): `PREFIX-000001`, per tenant, gap-free, inside the transaction.
13. **Lists newest first**; ties by later posting first.
14. **Audit**: every write above is audited (`inventory.min-stock`, `inventory.adjust`). Movements posted by other modules are audited by **those** modules' actions.

> **Phase 1:** full-doc rule 11 (transfers) is removed.

---

## 6. State machines

### 6.1 Stock status (derived, per pair)

```mermaid
stateDiagram-v2
    OK --> LOW: onHand ≤ minStock (minStock > 0)
    LOW --> OUT: onHand ≤ 0
    OK --> OUT: onHand ≤ 0
    OUT --> LOW: onHand > 0 and ≤ minStock
    OUT --> OK: onHand > minStock or minStock = 0
    LOW --> OK: onHand > minStock or minStock set to 0
```

The prepared-item state machine is in §11.4.

> **Phase 1:** the full-doc stock-transfer state machine (§6.1 there) is removed.

---

## 7. Sensitive actions used

| Action code        | Permission the approving employee needs | Used by                   | Reasons (seed, `appliesTo` contains `inventory.adjust`)                                                                  |
| ------------------ | --------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `inventory.adjust` | `inventory.adjust`                      | `POST /stock-adjustments` | `DAMAGED`, `STOCK_COUNT`, `EXPIRED`, `SPOILED`, `FOUND`, `STAFF_MEAL`, `MANAGER_INSTRUCTION`, `OTHER` (comment ≥3 chars) |

Consumed via `SensitiveActionService.consume(tx, ctx, verification, 'inventory.adjust')` (P1-02, access control); the returned `{ employee, reason }` populates `approvedBy` / `reason` on the movement and adjustment and `verified` on the audit event.

`StockService` methods (§10) never consume a verification themselves — their callers (P1-04 item cancel / cancel / void, P1-08 staff meal) carry their own sensitive actions.

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/inventory.test.ts`)

> **Phase 1:** the expected figures below come from the full-doc seed. Where the Phase 1 seed differs (no Van location, no transfers, no ingredients), **P1-12 §12 is authoritative**.

Seed (pilot tenant `ten_01PILOT`, A-249/A-267/A-277): Main has Fish Rice & Curry `prd_01R03` = 3 (min 5, LOW, unit portion), Egg Pastry `prd_01S05` = 2 (min 10, LOW, pcs), Vegetable Roti `prd_01S02` = 0 (min 20, OUT); Sandwich Bread `prd_01B03`: Bakery 24 (min 30, LOW), Main 60, Central Store 60, Van 1 40. Users: owner (all locations), manager (Main + Bakery; PIN 2222, `inventory.adjust`), cashier (Main; PIN 3333; `inventory.view` only). `ADJ` last = 2. Default header `X-Location-Id: loc_01MAIN`, `X-Device-Id: dev_01` unless stated.

> **Phase 1:** the full-doc seed reaches some of these balances through transfers and bakery production; the Phase 1 seed (P1-12) must reach the **same final balances** with `OPENING` (and `WASTAGE` adjustment) movements only, so these tests stay valid.

### INV-001/002/003 — stock from the ledger

**T1 — list per location with status and summary.** Given manager at Main, When `GET /inventory?pageSize=100`, Then every item has `locationId 'loc_01MAIN'`; code `R03` = `{onHand 3, minStock 5, status LOW, unit portion}`; `S05` = `{onHand 2, status LOW, unit pcs}`; `S02` = `{onHand 0, status OUT}`; `summary` ⊇ `{low: 2, out: 1}`.

- `GET /inventory?status=LOW` → codes (sorted) `['R03', 'S05']`.
- `GET /inventory?locationId=all&search=bread` → `locationId`s `['loc_01BAKERY', 'loc_01MAIN']` (manager sees Main + Bakery).
- `GET /inventory?locationId=loc_01STORE` → `403 FORBIDDEN`.

**T2 — on hand equals Σ movements; history.** Given owner, `GET /inventory/prd_01B03` → `levels` `[locationId, onHand, status]` = `[['loc_01BAKERY',24,'LOW'], ['loc_01MAIN',60,'OK'], ['loc_01STORE',60,'OK'], ['loc_01VAN1',40,'OK']]`; Σ of all pages of `GET /stock-movements?productId=prd_01B03&locationId=loc_01BAKERY&pageSize=100` quantities = 24; `recent` types include `WASTAGE`, `OPENING`. `GET /stock-movements?type=SALE&productId=prd_01K01` → non-empty, first `reference.number` matches `/^(OLD|HX)-/`.

> **Phase 1:** the full-doc T2 also expects `TRANSFER_IN` / `TRANSFER_OUT` in `recent`; dropped (no transfers). `GET /stock-movements?type=TRANSFER_IN` → `200` with `total: 0`.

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

### Sales on the ledger (P1-04 + this engine)

**T6 — deduct at payment, refuse overselling, restock returns and voids.** Given cashier at Main:

- `POST /orders { lines: [{ productId: 'prd_01R03', quantity: 4 }], status: 'OPEN' }` → `409 CONFLICT`, `details = { reason: 'OUT_OF_STOCK', items: [{ productId: 'prd_01R03', onHand: 3 }] }` (subset match).
- `POST /orders { lines: [{ prd_01S02 × 1 }] }` → `details.reason 'OUT_OF_STOCK'`.
- Save `{ prd_01R03 × 2 }` → on hand still 3. Pay `{ method: 'CARD' }` → on hand 1; newest movement for R03 = `{ type: 'SALE', quantity: -2, reference: { number: <invoice no.> } }`.
- Return 1 (restock default) → on hand 2. Return 1 with `restock: false` → on hand still 2; newest two movements `[['WASTAGE', -1], ['RETURN', 1]]`.
- Pay `{ prd_01S01 × 5 }` → on hand `bunsBefore − 5`; void it (PIN 2222 `pos.invoice.void`, `WRONG_ITEM_SOLD`) → on hand back to `bunsBefore`; ledger Σ = `bunsBefore`.

**T7 — cancelled prepared food (SCN-004).** Waiter saves DINE_IN on `tbl_T5` with `{ prd_01K01 × 3 }`, sends to kitchen; manager reads Chicken Kottu on hand = `before`; waiter cancels 1 with `disposition: 'STAFF_MEAL'` (PIN 2222, `pos.item.quantity.decrease`, `CUSTOMER_CHANGED`); manager reads on hand = `before − 1`; newest K01 movement = `{ type: 'STAFF_MEAL', quantity: -1, reference: { kind: 'KOT_CANCEL' } }`.

**T8 — live stock on POS location products.** Given cashier: `GET /location-products` → `S02.stock ⊇ { onHand: 0, status: 'OUT' }`; `R03.stock ⊇ { onHand: 3, status: 'LOW' }`.

The prepared-queue tests are in §11.5.

Additional backend tests (engine):

- `postMovement` with a non-SALE type taking stock below 0 → `409 { reason: 'INSUFFICIENT_STOCK', productId, onHand }`; with `SALE` → succeeds with negative `balanceAfter`.
- Two concurrent payments for the last unit → exactly one succeeds, the other `409 OUT_OF_STOCK`.
- `StockLevel.onHand` equals the ledger sum for every pair after a randomized sequence of operations.
- Missing `X-Location-Id` on any inventory endpoint → `400 VALIDATION_FAILED`; tenant without INVENTORY → `403 FEATURE_NOT_ENABLED { feature: 'INVENTORY' }`.
- > **Phase 1:** `GET /stock-transfers` → `404`.

> **Phase 1:** full-doc T9/T10 (transfers) are removed.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/inventory/
  inventory.module.ts                 # exports InventoryService, StockService
  inventory.service.ts                # THE ledger engine (public API below)
  stock.service.ts                    # StockService (§10): assertCanSell, postSaleStock, postPreparedDisposition, reverseSaleStock
  prepared-items.repository.ts        # PreparedItem / PreparedItemUse access (§11), used only by StockService + getLocationStock
  stock-levels.service.ts             # list/detail/low-stock/min-stock reads & writes (INV-001/002/006)
  stock-movements.controller.ts       # GET /stock-movements
  inventory.controller.ts             # /inventory routes (low-stock BEFORE :productId)
  stock-adjustments.controller.ts
  stock-adjustments.service.ts
  location-access.ts                  # requireLocationAccess(ctx, id) → FORBIDDEN LOCATION_ACCESS
  stock.mapper.ts                     # Prisma → StockMovement / StockLevel JSON
  dto/
    inventory-list.query.dto.ts
    stock-movement-list.query.dto.ts
    stock-adjustment-list.query.dto.ts
    create-stock-adjustment.dto.ts
    set-min-stock.dto.ts
  inventory.e2e-spec.ts
  inventory.service.spec.ts           # engine unit tests (negative rule, locking, invariant)
  stock.service.spec.ts               # StockService unit tests (§10, §11.5)
```

Dependencies: `PrismaService`, `RequestContext` (ALS), `AuditService`, `SensitiveActionService`, `DocumentNumberService`, `CatalogReadService` (products, location products).

> **Phase 1:** no transfer files; no `RecipesReadService` dependency (no recipes, so no `forwardRef` cycle). `StockService` lives in the inventory module (not a recipes module).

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
  /** Append one movement. Locks the StockLevel row, applies the negative-stock rule (§3.7.3),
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

  /** §3.7.6 */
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

  /** Compact stock for POS location products (P1-03). */
  getLocationStock(
    db: Tx | PrismaService,
    tenantId: string,
    productId: string,
    locationId: string,
  ): Promise<LocationStock>;

  /** Movements of one reference (for reversals): e.g. ('ORDER', orderId, 'SALE'). */
  findByReference(
    tx: Tx,
    tenantId: string,
    kind: StockReferenceKind,
    id: string,
    type?: StockMovementType,
  ): Promise<StockMovement[]>;

  /** Next per-tenant number: ADJ | SML | SFT → `${prefix}-000001`. */
  nextNumber(tx: Tx, tenantId: string, prefix: 'ADJ' | 'SML' | 'SFT'): Promise<string>;
}
```

> **Phase 1:** `getLocationStock` returns `{ onHand, minStock, unit, status }` from the ledger plus `prepared` (only when > 0) = `preparedCount(productId, locationId)` (§11.3 R-P2). This is the non-recipe branch of the full doc's `RecipeStockService.stockForSale` (`{ ...finished, ...(prepared ? { prepared } : {}) }`). `nextNumber` drops `TRF | PO | GRN | PLN | BAT | WIN | COL | WRN`.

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
// P1-04 pay order (inside the order's $transaction):
await stock.assertCanSell(tx, ctx, order.locationId, order.lines); // 409 OUT_OF_STOCK
// … payment rows …
await stock.postSaleStock(tx, ctx, order); // prepared plates first, then SALE −qty per line

// P1-08 record staff meal:
await stock.assertCanSell(tx, ctx, locationId, lines);
await stock.postSaleStock(
  tx,
  ctx,
  { id: meal.id, number, locationId, lines },
  { type: 'STAFF_MEAL', kind: 'STAFF_MEAL' },
);
```

### 9.6 Read queries

- INV-001 / low-stock / dashboard: build tracked pairs with one SQL (`UNION` of enabled `LocationProduct`, `StockLevel` rows), join `Product` and `StockLevel`; compute status in SQL:
  ```sql
  CASE WHEN COALESCE(l."onHand",0) <= 0 THEN 'OUT'
       WHEN COALESCE(l."minStock",0) > 0 AND l."onHand" <= l."minStock" THEN 'LOW'
       ELSE 'OK' END
  ```
  Paginate in SQL; compute `summary` with a separate aggregate over the unfiltered scope.
- `GET /stock-movements`: `WHERE tenantId AND locationId IN (…) [AND productId] [AND type] [AND at >= from] ORDER BY at DESC, seq DESC LIMIT/OFFSET`, plus `COUNT(*)`.

> **Phase 1:** no "excluding products with an active recipe" clause.

### 9.7 Seed

Insert opening stock as `OPENING` movements (ref `{ kind: 'OPENING', id: null, number: null }` or as in `inventory-seed.ts`) **in time order**, so `balanceAfter` and `StockLevel` are consistent; then set `DocumentSequence` values per P1-12.

> **Phase 1:** every sellable product (every enabled `LocationProduct`) must get an `OPENING` movement at its location, otherwise it shows OUT and cannot be sold. No prepared items need to be seeded.

---

## 10. StockService (orders & staff meals)

> **Phase 1:** new section. It replaces the full doc's `RecipesService` / `RecipeStockService` (../13-recipes.md §9.3) as the single stock-at-sale entry point. P1-04 code that the full doc wrote as `this.recipes.assertCanSell(…)`, `this.recipes.postSaleStock(…)`, `postPreparedDisposition(…)` and `reverseRecipeConsumption(…)` calls `StockService.assertCanSell`, `postSaleStock`, `postPreparedDisposition` and `reverseSaleStock` instead. There is **never an active recipe** in Phase 1, so every recipe branch is removed. When Recipes ships, `StockService` gains the recipe branches internally (expand dishes into ingredients, post `PRODUCTION_CONSUMPTION`, reverse it on void) with **no signature change** for callers.

### 10.1 Public API

```ts
export interface SaleLine {
  productId: string;
  name: string;
  quantity: number;
}
export interface StockDoc {
  id: string;
  number: string;
  locationId: string;
  lines: SaleLine[];
}
export type PreparedDisposition = 'NOT_PREPARED' | 'RESALE' | 'WASTAGE' | 'STAFF_MEAL';

@Injectable()
export class StockService {
  constructor(
    private inventory: InventoryService,
    private prepared: PreparedItemsRepository,
  ) {}

  /** R-20. Order create, order update/sync, pay, staff meal. 409 OUT_OF_STOCK. */
  assertCanSell(
    tx: Tx,
    ctx: Ctx,
    locationId: string,
    lines: { productId: string; quantity: number; name?: string }[],
  ): Promise<void>;

  /** R-21. At payment (orders) or when a staff meal is recorded (staff). */
  postSaleStock(
    tx: Tx,
    ctx: Ctx,
    doc: StockDoc,
    as?: { type: 'SALE' | 'STAFF_MEAL'; kind: 'ORDER' | 'STAFF_MEAL' },
  ): Promise<void>;

  /** R-23 / SCN-004. Units cancelled after being sent to the kitchen. Returns the PreparedItem for RESALE, else null. */
  postPreparedDisposition(
    tx: Tx,
    ctx: Ctx,
    order: { id: string; number: string; locationId: string },
    line: { productId: string; name: string },
    quantity: number,
    disposition: PreparedDisposition,
  ): Promise<PreparedItem | null>;

  /** R-25. Invoice void: every SALE movement the order posted comes back as RETURN. */
  reverseSaleStock(tx: Tx, ctx: Ctx, order: { id: string; number: string }): Promise<void>;
}
```

All four run **inside the caller's transaction** (`tx`) and post only through `InventoryService.postMovement(s)`.

### 10.2 `assertCanSell` (P1-04 R-20, A-245)

Called on order create, order update/sync and payment (P1-04 §4.3, §4.4, §4.6), and on staff-meal create (P1-08 §4.16 step 5).

```ts
async assertCanSell(tx, ctx, locationId, lines) {
  // Phase 1: no recipes — every product needs finished stock for its FULL quantity.
  // Prepared plates are NOT subtracted: a resold plate never left finished stock (§11), so it is already in onHand.
  await this.inventory.assertInStock(tx, locationId, lines);   // sums per product; locks pairs; 409 OUT_OF_STOCK
}
```

- Quantities are summed per product across lines; lines with `quantity ≤ 0` never fail.
- Shortfall → `409 CONFLICT {reason:'OUT_OF_STOCK', items:[{productId, name, onHand (≥0)}]}` (§3.7.4).
- Every sold product is stock-tracked (A-244): a product with no stock movements has on-hand 0 and cannot be sold.

> **Phase 1:** the full doc turns recipe dishes into ingredient needs (`toMake = max(0, qty − usable prepared units)` × recipe line qty) — removed. Because there is no recipe, prepared plates do not reduce the requirement (matches the mock's non-recipe branch, which pushes the full quantity).

### 10.3 `postSaleStock` (P1-04 R-21, P1-08 §4.16 step 8, A-245, A-259)

Default `as = { type: 'SALE', kind: 'ORDER' }` (P1-04 pay). Staff meals pass `{ type: 'STAFF_MEAL', kind: 'STAFF_MEAL' }`.

For each line with `quantity > 0`, in line order:

1. take up to `quantity` units from the **prepared queue** (`takePrepared`, §11.3 R-P3): AVAILABLE, remaining > 0, not expired, same product + location, oldest `preparedAt` first; record the use `{orderId: doc.id, orderNumber: doc.number, quantity, at}` on each prepared item (`PreparedItemUse`); status USED when remaining hits 0;
2. post `as.type` (`SALE` or `STAFF_MEAL`) **`−quantity`** (the **full** quantity — a resold plate stayed in finished stock) for the product, reference `{kind: as.kind, id: doc.id, number: doc.number}`, note `"<n> from the prepared queue"` when `n > 0` units came from the queue (no note otherwise).

```ts
async postSaleStock(tx, ctx, doc, as = { type: 'SALE', kind: 'ORDER' }) {
  const reference = { kind: as.kind, id: doc.id, number: doc.number };
  for (const l of doc.lines.filter((x) => x.quantity > 0)) {
    const fromPrepared = await this.prepared.take(tx, ctx, l.productId, doc.locationId, l.quantity, doc); // FIFO, not expired
    await this.inventory.postMovement(tx, {
      productId: l.productId, locationId: doc.locationId, type: as.type, quantity: -l.quantity, reference,
      ...(fromPrepared ? { note: `${fromPrepared} from the prepared queue` } : {}),
    });
  }
}
```

- `SALE` movements may take on-hand below zero (they were already checked by `assertCanSell` in the same transaction; another terminal may race); `STAFF_MEAL` is refused below zero (`409 INSUFFICIENT_STOCK`, §3.7.3) — staff meals were checked by `assertCanSell` first, so this only fires on a race.
- One movement per line (two lines of the same product → two movements), as in the mock.

> **Phase 1:** the full doc's recipe branch (post `PRODUCTION_CONSUMPTION` per ingredient for `quantity − fromPrepared` servings, or `STAFF_MEAL` per ingredient for staff meals) is removed.

### 10.4 `postPreparedDisposition` (P1-04 R-23, A-230, A-246, A-259, SCN-004)

Called by P1-04 item cancel (§4.7 step 10) and order cancel (§4.8 step 7) for the `n` units cancelled **after** being sent to the kitchen (only routed items). The KOT `CANCEL` ticket carries the disposition per item (P1-05).

| Disposition              | Stock effect                                                                                                                                                                 | Prepared queue                                                                                                                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NOT_PREPARED`           | none                                                                                                                                                                         | none                                                                                                                                                                                                                      |
| `WASTAGE` / `STAFF_MEAL` | post `WASTAGE` / `STAFF_MEAL` **`−n`** for the product, reference `{kind:'KOT_CANCEL', id: order.id, number: order.number}`, note `"Cancelled after sending to the kitchen"` | none                                                                                                                                                                                                                      |
| `RESALE`                 | **none** (the plate stays in finished stock until sold or disposed)                                                                                                          | create a `PreparedItem` (§11.3 R-P1): `{productId, locationId, quantity: n, remaining: n, source:{kind:'KOT_CANCEL', orderId, orderNumber}, status:'AVAILABLE', preparedAt: now, preparedBy: user, expiresAt: now + 4 h}` |

```ts
async postPreparedDisposition(tx, ctx, order, line, quantity, disposition) {
  if (quantity <= 0 || disposition === 'NOT_PREPARED') return null;
  const reference = { kind: 'KOT_CANCEL', id: order.id, number: order.number } as const;
  if (disposition === 'WASTAGE' || disposition === 'STAFF_MEAL') {
    await this.inventory.postMovement(tx, { productId: line.productId, locationId: order.locationId,
      type: disposition, quantity: -quantity, reference, note: 'Cancelled after sending to the kitchen' });
    return null;
  }
  // RESALE
  return this.prepared.create(tx, ctx, { productId: line.productId, productName: line.name,
    locationId: order.locationId, quantity,
    source: { kind: 'KOT_CANCEL', orderId: order.id, orderNumber: order.number } }); // shelf life 4 h
}
```

- `WASTAGE` / `STAFF_MEAL` are non-SALE movements: if they would take on hand below 0 the ledger throws `409 CONFLICT {reason:'INSUFFICIENT_STOCK', productId, onHand}` (P1-04 §4.7 / §4.8 error tables).
- No PIN here — the caller has already consumed `pos.item.remove` / `pos.item.quantity.decrease` / `pos.order.cancel`.

> **Phase 1:** the full doc's recipe branches (ingredients posted as `WASTAGE`/`STAFF_MEAL` with note `"<name> ×<n> cancelled after cooking"`, or as `PRODUCTION_CONSUMPTION` with note `"<name> ×<n> cooked, kept for resale"` before queueing) are removed.

### 10.5 `reverseSaleStock` (P1-04 R-25, §4.9 step 10, A-246)

Called by the invoice void (P1-04 §4.9) after the refunds, in the same transaction.

```ts
async reverseSaleStock(tx, ctx, order) {
  const sales = await this.inventory.findByReference(tx, ctx.tenantId, 'ORDER', order.id, 'SALE'); // posting order
  await this.inventory.postMovements(tx, sales
    .filter((m) => m.quantity < 0)
    .map((m) => ({ productId: m.productId, locationId: m.locationId, type: 'RETURN', quantity: -m.quantity,
                   reference: { kind: 'VOID', id: order.id, number: order.number }, note: 'Invoice voided' })));
}
```

- One `RETURN +qty` per `SALE` movement the order posted (= per paid line), reference `{kind:'VOID', id, number}`, note `"Invoice voided"`. The ledger nets to zero for the order.
- This implements the full doc's **Decision for backend** for §4.9: reverse from the movements actually posted by the sale (`reference.kind='ORDER'`), not from the current recipe state. In Phase 1 it is identical to "post `RETURN +line.quantity` per line with quantity > 0".
- Prepared-queue units consumed by the sale are **not** re-queued (their `PreparedItemUse` rows stay; the plate stays USED).
- `RETURN` is positive and never fails.

> **Phase 1:** the full doc's `reverseRecipeConsumption` (sum the order's `PRODUCTION_CONSUMPTION` movements per (ingredient, location), post `RETURN` with note `"Invoice voided — ingredients back"`) has nothing to reverse and is folded into `reverseSaleStock`. When Recipes ships, `reverseSaleStock` also reverses the order's `PRODUCTION_CONSUMPTION` movements.

### 10.6 What `StockService` does not cover

- **Returns** (P1-04 §4.10 step 14): the orders module posts `RETURN +quantity` (reference `{kind:'RETURN', id: ret.id, number: ret.number}`, note `"Returned from <order number>"`) and, when `restock === false`, `WASTAGE −quantity` (note `"Returned, not resellable"`) directly with `InventoryService.postMovements` (RETURN before WASTAGE). In Phase 1 every product goes back (the full doc's "recipe dishes: no movement" never applies).
- **Staff-meal void** (P1-08 §4.17 step 7): the staff module reverses the meal's `STAFF_MEAL` movements via `InventoryService.findByReference('STAFF_MEAL', meal.id, 'STAFF_MEAL')` + `postMovement(RETURN)`.

### 10.7 Concurrency

- Payment, order create/update and staff-meal create must run `assertCanSell` and `postSaleStock` inside the **same** transaction. `assertInStock` locks the `StockLevel` rows; `takePrepared` locks the prepared rows (`SELECT … FOR UPDATE`) so two tills cannot both take the last plate.
- Lock order: `StockLevel` rows (sorted by productId) first, then `PreparedItem` rows (sorted by `preparedAt`, `id`).

---

## 11. Prepared items (RESALE queue)

> **Phase 1:** new section, taken from ../13-recipes.md (§1 item 4, §3.3, R-10, R-13…R-15, R-19, §6.1, §9.2). Only the queue is shipped: `PreparedItem` + `PreparedItemUse` tables, creation by a KOT-cancel `RESALE` disposition, consumption by sales and staff meals. No `Recipe` / `RecipeLine`, no ingredients, no "made extra", no disposal.

### 11.1 Purpose

Prepared items are cooked food waiting to be resold (REC-005 / SCN-004). In Phase 1 plates enter the queue in **one** way: a KOT cancel with disposition `RESALE` (P1-04 item cancel / order cancel). A plate expires 4 h after it was prepared. Expired plates cannot be sold.

Because there are no recipes, a queued plate is **still counted in finished stock** (no movement was posted when it was cancelled). Selling it posts the normal `SALE −qty`; the queue only records which plate was resold (`PreparedItemUse`) and drives the POS tile's "ready" badge (`LocationStock.prepared`).

### 11.2 Data model

```prisma
enum PreparedStoredStatus {      // stored; EXPIRED is DERIVED (rule R-P4)
  AVAILABLE
  USED
  DISPOSED
}

enum PreparedSourceKind {
  KOT_CANCEL
  MANUAL
}

enum PreparedOutcome {
  WASTAGE
  STAFF_MEAL
  DISPOSED
  OTHER
}

model PreparedItem {
  id                String               @id        // ULID
  tenantId          String
  locationId        String
  productId         String                         // the dish (kind ITEM)
  productName       String                         // snapshot at creation
  quantity          Int                            // units prepared (1..100)
  remaining         Int                            // units still sellable (0..quantity)
  sourceKind        PreparedSourceKind
  sourceOrderId     String?                        // KOT_CANCEL only
  sourceOrderNumber String?                        // KOT_CANCEL only (order number, or a free label such as "Table T4" in seeds)
  note              String?              @db.VarChar(120)
  status            PreparedStoredStatus @default(AVAILABLE)
  preparedAt        DateTime
  preparedById      String
  preparedByName    String                         // API `preparedBy`
  expiresAt         DateTime                       // preparedAt + shelfLifeHours
  // disposal (set once, when status becomes DISPOSED)
  disposalOutcome   PreparedOutcome?
  disposalReason    String?              @db.VarChar(200)
  disposalQuantity  Int?                           // = remaining at the time of disposal
  disposedByName    String?
  disposedAt        DateTime?

  uses              PreparedItemUse[]

  @@index([tenantId, locationId, productId, status, preparedAt])
  @@index([tenantId, locationId, preparedAt])
}

model PreparedItemUse {
  id             String       @id                 // ULID
  tenantId       String
  preparedItemId String
  /// The POS order id, or the staff meal id when used by a staff meal (HR-005).
  orderId        String
  /// Order number (e.g. INV-MAIN-000123) or staff meal number (SML-000001).
  orderNumber    String
  quantity       Int
  at             DateTime

  preparedItem   PreparedItem @relation(fields: [preparedItemId], references: [id], onDelete: Cascade)

  @@index([tenantId, preparedItemId])
}
```

> **Phase 1:** `sourceKind = MANUAL` ("made extra"), `status = DISPOSED` and the `disposal*` columns are never written (no `POST /prepared-items` or dispose endpoint). Keep them in the schema so the later Recipes phase needs no migration. Phase 1 plates are always `sourceKind = KOT_CANCEL`, `note = null`.

API mapping (`PreparedItem`, `fe-reference/types/recipes.ts` — for when the queue endpoints ship; Phase 1 exposes it only through `postPreparedDisposition`'s return value):

- `source` = `{ kind: sourceKind, orderId?: sourceOrderId, orderNumber?: sourceOrderNumber }`. Optional keys are omitted when null.
- `status` = the derived status (rule R-P4).
- `uses` = an array ordered by `at` ascending.
- `disposal` = `{ outcome, reason, quantity, by: disposedByName, at: disposedAt }`, present only when `status === 'DISPOSED'`.

```ts
type PreparedItemStatus = 'AVAILABLE' | 'EXPIRED' | 'USED' | 'DISPOSED';
type PreparedOutcome = 'WASTAGE' | 'STAFF_MEAL' | 'DISPOSED' | 'OTHER';
interface PreparedItem {
  id: string;
  productId: string;
  productName: string;
  locationId: string;
  quantity: number;
  remaining: number;
  source: { kind: 'KOT_CANCEL' | 'MANUAL'; orderId?: string; orderNumber?: string };
  note?: string;
  status: PreparedItemStatus;
  preparedAt: string;
  preparedBy: string;
  expiresAt: string;
  uses: { orderId: string; orderNumber: string; quantity: number; at: string }[];
  disposal?: { outcome: PreparedOutcome; reason: string; quantity: number; by: string; at: string };
}
```

### 11.3 Rules

- **R-P1 Create (A-246, A-259, 13 R-19).** A KOT cancel with disposition `RESALE` of `n` sent units creates one `PreparedItem`: `quantity = remaining = n`, `sourceKind = KOT_CANCEL`, `sourceOrderId = order.id`, `sourceOrderNumber = order.number`, `status = AVAILABLE`, `preparedAt = now`, `preparedById/preparedByName` = signed-in user, `expiresAt = now + 4 h`, `productName` = snapshot. **No stock movement** (Phase 1: the product itself stays in finished stock). Created inside the cancel's transaction.
- **R-P2 Usable prepared units (13 R-10).** Σ `remaining` of prepared items with the same tenant, product and location, stored `status = AVAILABLE`, `remaining > 0`, and **not expired** (`expiresAt > now`). This is `LocationStock.prepared` on POS tiles (§3.5).
- **R-P3 Consume first, FIFO (A-259, 13 R-13, R-20).** A sale (`postSaleStock` at payment) or staff meal (`postSaleStock` typed `STAFF_MEAL`) of any product uses the location's usable prepared plates for that product **first, oldest `preparedAt` first (FIFO)**, and records the use on each plate (`PreparedItemUse { orderId, orderNumber, quantity, at }` — for a staff meal `orderId` / `orderNumber` = meal id / `SML-…`). When `remaining` reaches 0, the plate's stored status becomes `USED`. The ledger movement is unchanged (`SALE` / `STAFF_MEAL −full quantity`, note `"<n> from the prepared queue"`), see §10.3.
- **R-P4 Derived status (A-259, 13 R-14).** `EXPIRED` if the stored status is `AVAILABLE` and `expiresAt <= now`; otherwise the stored status. EXPIRED is never stored. Expired plates cannot be sold (R-P2 excludes them).
- **R-P5 Shelf life (A-259, 13 R-15).** Default shelf life is **4 hours** (`DEFAULT_SHELF_LIFE_HOURS = 4`). KOT-cancel resale plates always get 4 h.
- **R-P6 Not re-queued.** Voiding a paid order (P1-04 §4.9) or a staff meal (P1-08 §4.17) does **not** put used plates back in the queue.
- **R-P7 Stock check.** Prepared plates do not change `assertCanSell` in Phase 1 (§10.2): the plate is already part of on hand.
- **R-P8 Time.** `expiresAt` comparisons use server UTC `now()`.

```ts
export const DEFAULT_SHELF_LIFE_HOURS = 4;

export const isExpired = (p: { expiresAt: Date }, now = new Date()) => p.expiresAt <= now;

export const preparedStatus = (
  p: { status: 'AVAILABLE' | 'USED' | 'DISPOSED'; expiresAt: Date },
  now = new Date(),
) => (p.status === 'AVAILABLE' && isExpired(p, now) ? 'EXPIRED' : p.status);

/** Usable prepared plates, oldest first (FIFO). Lock rows FOR UPDATE inside sale transactions. */
async function usablePrepared(
  tx: Tx,
  tenantId: string,
  productId: string,
  locationId: string,
  now = new Date(),
) {
  return tx.preparedItem.findMany({
    where: {
      tenantId,
      productId,
      locationId,
      status: 'AVAILABLE',
      remaining: { gt: 0 },
      expiresAt: { gt: now },
    },
    orderBy: { preparedAt: 'asc' },
  });
}

async function preparedCount(tx: Tx, tenantId: string, productId: string, locationId: string) {
  const rows = await usablePrepared(tx, tenantId, productId, locationId);
  return rows.reduce((s, p) => s + p.remaining, 0);
}

/** PreparedItemsRepository.take — used by StockService.postSaleStock. Returns units taken from the queue. */
async function takePrepared(
  tx,
  ctx,
  productId,
  locationId,
  quantity,
  doc: { id: string; number: string },
) {
  let left = quantity;
  const at = new Date();
  for (const p of await usablePrepared(tx, ctx.tenantId, productId, locationId, at)) {
    // SELECT … FOR UPDATE
    if (left <= 0) break;
    const take = Math.min(left, p.remaining);
    left -= take;
    const remaining = p.remaining - take;
    await tx.preparedItem.update({
      where: { id: p.id },
      data: { remaining, ...(remaining <= 0 ? { status: 'USED' } : {}) },
    });
    await tx.preparedItemUse.create({
      data: {
        id: ulid(),
        tenantId: ctx.tenantId,
        preparedItemId: p.id,
        orderId: doc.id,
        orderNumber: doc.number,
        quantity: take,
        at,
      },
    });
  }
  return quantity - left;
}
```

(Prisma `findMany` cannot add `FOR UPDATE`; use `$queryRaw` `SELECT … ORDER BY "preparedAt", id FOR UPDATE` for `usablePrepared` inside sale transactions.)

### 11.4 State machine (Phase 1)

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE: KOT cancel RESALE
    AVAILABLE --> USED: sale / staff meal takes the last unit
    AVAILABLE --> EXPIRED: now >= expiresAt (derived, not stored)
    USED --> [*]
```

| From (derived) | Event                              | To                                | Stock effect                                        |
| -------------- | ---------------------------------- | --------------------------------- | --------------------------------------------------- |
| —              | KOT cancel `RESALE`                | AVAILABLE                         | none (Phase 1)                                      |
| AVAILABLE      | sale/staff meal takes units (FIFO) | AVAILABLE (remaining > 0) or USED | handled by the sale (`SALE`/`STAFF_MEAL −full qty`) |
| EXPIRED        | sale                               | —                                 | not usable; the sale takes finished stock only      |

> **Phase 1:** the `made extra` → AVAILABLE and AVAILABLE/EXPIRED → DISPOSED transitions are not reachable (no endpoints). Expired plates simply stay stored as `AVAILABLE` with `expiresAt` in the past; they are excluded from R-P2 and harmless. Because the plate was never removed from finished stock, an expired, unsold plate needs no stock correction beyond what a normal count/wastage adjustment (§4.7) would do.

### 11.5 Endpoints called by Phase 1 screens

**None.** The prepared-items endpoints (`GET /api/v1/prepared-items` — REC-005 queue, which the FE polls every **60 s** via `refetchInterval: 60_000` in `features/recipes/api/queries.ts` "to keep the countdowns honest"; `POST /api/v1/prepared-items` — made extra; `POST /api/v1/prepared-items/:id/dispose`) are only called by the REC-005 Prepared queue page (`/production/prepared`), whose nav item is gated by feature `RECIPES` (`navigation/nav-config.ts`). RECIPES is OFF in Phase 1, so the page is hidden and the endpoints are **not built** (`404`). The full spec is ../13-recipes.md §4.9–4.11 (guards: `RECIPES` + `production.manage` OR `kot.manage`).

The only Phase 1 FE surface of the queue is the POS tile chip "N ready" from `LocationStock.prepared` (`GET /location-products`, P1-03), refreshed with the location products.

### 11.6 Acceptance tests (Phase 1, derived from ../13-recipes.md AT-REC-03/05 with recipe branches removed)

Seed: no prepared items. Main has Chicken Kottu `prd_01K01` routed to the Kitchen (KOT on), on hand `before`.

**AT-PREP-01 RESALE queues the plate without moving stock.** Given a waiter with a DINE_IN order K01 ×1 on table `tbl_T6`, sent to the kitchen. When the waiter cancels the line qty 1 with disposition `RESALE` (PIN 2222, `pos.item.remove`, `CUSTOMER_CANCELLED`), Then K01 on hand = `before` (no movement); one `PreparedItem` exists `{productId:'prd_01K01', locationId:'loc_01MAIN', quantity:1, remaining:1, sourceKind:'KOT_CANCEL', sourceOrderNumber:<order number>, status:'AVAILABLE', expiresAt: preparedAt + 4 h}`; the KOT `CANCEL` ticket carries `disposition: 'RESALE'`; `GET /location-products` → K01 `stock.prepared = 1`, `stock.onHand = before`.

**AT-PREP-02 The next sale uses the plate first, ledger unchanged.** When the cashier creates and pays an order for K01 ×2, Then K01 on hand = `before − 2`; the newest K01 movement = `{type:'SALE', quantity:-2, reference:{kind:'ORDER', number:<paid number>}, note:'1 from the prepared queue'}`; the plate = `{status:'USED', remaining:0}` with one `PreparedItemUse {orderNumber:<paid number>, quantity:1}`; K01 `stock.prepared` is absent.

**AT-PREP-03 Void does not re-queue.** When the cashier voids that order (PIN 2222, `pos.invoice.void`, `DUPLICATE_SALE`), Then K01 on hand = `before` (one `RETURN +2`, reference `{kind:'VOID'}`, note `"Invoice voided"`); the plate stays `USED`; `stock.prepared` absent.

**AT-PREP-04 Expired plates are skipped.** Given an AVAILABLE plate for K01 with `expiresAt` in the past, When K01 ×1 is paid, Then no `PreparedItemUse` is created, the plate keeps `remaining: 1`, the SALE has no note, and `stock.prepared` is absent before and after.

**AT-PREP-05 Staff meal uses the queue.** Given an AVAILABLE plate for K01, When a staff meal with K01 ×1 is recorded (P1-08 §4.16), Then the plate is `USED` with a use `{orderId: meal.id, orderNumber: meal.number}`, and the newest K01 movement = `{type:'STAFF_MEAL', quantity:-1, reference:{kind:'STAFF_MEAL'}, note:'1 from the prepared queue'}`. Voiding the meal posts `RETURN +1` and does not re-queue the plate.

**AT-PREP-06 WASTAGE / STAFF_MEAL / NOT_PREPARED.** Cancelling 1 sent K01 with `WASTAGE` → `{type:'WASTAGE', quantity:-1, reference:{kind:'KOT_CANCEL'}, note:'Cancelled after sending to the kitchen'}`, no plate; `NOT_PREPARED` → no movement, no plate; `WASTAGE` when K01 on hand is 0 → `409 {reason:'INSUFFICIENT_STOCK'}`.

**AT-PREP-07 Endpoints absent.** `GET /prepared-items` → `404`.

---

## Not in Phase 1

- Stock transfers — `GET /stock-transfers`, `GET /stock-transfers/:id`, `POST /stock-transfers`, `POST /stock-transfers/:id/receive`, `POST /stock-transfers/:id/cancel` (INV-005), `StockTransfer` / `StockTransferLine`, `TRANSFER_OUT` / `TRANSFER_IN`, `TRF-` numbers.
- Purchasing (`PURCHASE`, `GOODS_RECEIPT`, `PO-`/`GRN-`) — ../12-purchasing.md.
- Recipes & ingredients (`PRODUCTION_CONSUMPTION`, "can make", `madeToOrder`, `limitedBy`, ingredient products) — ../13-recipes.md (except the RESALE queue in §11).
- Prepared-items endpoints (`GET/POST /prepared-items`, `POST /prepared-items/:id/dispose`), "made extra", disposal — ../13-recipes.md §4.9–4.11.
- Bakery production (`PRODUCTION_OUTPUT`, `PRODUCTION_BATCH`, bakery write-offs, `PLN-`/`BAT-`) — ../14-bakery-production.md.
- Wholesale / field sales (`WHOLESALE_INVOICE`, `WHOLESALE_RETURN`, `WIN-`/`COL-`/`WRN-`) — ../15-wholesale.md.

## Open questions

1. **INV-005 nav item is visible.** The Transfers nav item (`/inventory/transfers`) is gated by `INVENTORY` + `inventory.transfer` (`navigation/nav-config.ts`), not by a separate feature. With INVENTORY on, owners/managers (and Field Sales Reps) will see the screen and get `404` from `/stock-transfers`. Options: hide it in the FE for Phase 1, strip `inventory.transfer` from seeded roles, or build transfers.
2. **No way to clear expired RESALE plates.** Without the REC-005 page, expired plates stay stored `AVAILABLE` forever (harmless for selling and stock, since R-P2 excludes them and they never left finished stock). Confirm that is acceptable, or ship `GET /prepared-items` + dispose with a non-RECIPES gate (e.g. `KOT`) and show the page.
3. **Enum values.** This file trims `StockMovementType` / `StockReferenceKind` to the Phase 1 values (later phases add values by migration). If P1-11 prefers to declare the full enums now to avoid later migrations, that is compatible — Phase 1 code still posts only the six types.
