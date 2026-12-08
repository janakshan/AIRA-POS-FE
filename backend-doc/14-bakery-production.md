# 14 — Bakery Production (BAK-001…006, FLOW-BAK-001)

> Module: `production`. Behaviour reference: `fe-reference/mocks/handlers/production.ts`, `fe-reference/mocks/production.ts`, `fe-reference/mocks/inventory.ts`, `fe-reference/mocks/db/production-seed.ts`; tests: `fe-reference/mocks/handlers/production.test.ts`.
> Contract: `fe-reference/types/production.ts`, `fe-reference/validation/production.ts`, `fe-reference/api-client/endpoints.ts` (`production.*`).
> Global conventions are defined in `01-architecture-and-conventions.md`, `02-auth-and-identity.md`, `03-access-control.md` and `04-audit-and-reasons.md`. The stock ledger (`InventoryService.postMovement`, `assertInStock`, `StockAdjustment`, `DocumentSequence`/`nextNumber`) is defined in `11-inventory.md`. Ingredients (raw materials) are defined in `13-recipes.md`.

---

## 1. Purpose & scope

The module runs in-house bakery production on the shared stock ledger. The flow (FLOW-BAK-001, A-260) is:

**Plan** (what the day needs) → **Confirm** (one batch per product) → **Start batch** (raw materials leave stock as `PRODUCTION_CONSUMPTION`) → **Record output** (everything that came out goes in as `PRODUCTION_OUTPUT`, then rejects go out as `WASTAGE`) → **finished-goods stock** at the bakery location. Finished goods reach shops through ordinary stock transfers (INV-005, A-261).

Screens and endpoints covered:

- BAK-001 dashboard: `GET /production/summary`
- BAK-002 plans: `/production/plans*`
- BAK-003 batches: `/production/batches*`
- BAK-004 finished goods: `GET /production/finished-goods`
- BAK-005 wastage: `GET|POST /production/wastage`
- BAK-006 formulas (A-309): `GET|PUT /production/formulas*`, `GET /production/materials`

Out of scope: costing (A-266), formula history, reversing a started batch (A-264), and a separate production store (A-261).

> **Prototype marker (A-260):** the source names only ProductionPlan/ProductionBatch. Every field, status, endpoint and reason below is an assumption that the prototype has fixed. Implement it exactly as specified.

---

## 2. Feature gate & permissions

| Endpoint group             | Feature             | Permission          | Notes                                                                      |
| -------------------------- | ------------------- | ------------------- | -------------------------------------------------------------------------- |
| All `/production/*`        | `BAKERY_PRODUCTION` | `production.manage` | Owner, Manager (A-260)                                                     |
| `POST /production/wastage` | same                | same                | **plus** the sensitive action `production.wastage` (employee PIN + reason) |

Guard order: feature → permission → (per endpoint) location → state checks → body validation. Exceptions are noted per endpoint.

Seed roles: Owner and Manager have `production.manage`. Cashier, Waiter and Kitchen do not (they get 403 `FORBIDDEN` with `details.permission = "production.manage"`). Tenant `ten_02GROCERY` lacks the feature (403 `FEATURE_NOT_ENABLED`).

### Location scoping

- **`targetLocation`** (summary, formulas, materials, finished-goods, single-location lists): uses `?locationId` or the current location (`X-Location-Id`).
  - Neither present → 400 `VALIDATION_FAILED` "Choose a location" (no fieldErrors).
  - Location not allowed → 403 `FORBIDDEN` `details = { reason: "LOCATION_ACCESS", locationId }`.
- **`locationsFor`** (plans list, batches list, wastage list): `?locationId=all` means every **BAKERY-type** location the user can access. Any other value goes through `targetLocation` (a single location of any type).
- **`requireProductionLocation`** (plan create/update only):
  1. Location access (403 `LOCATION_ACCESS`).
  2. Then the location's `type` must be `BAKERY`. Otherwise → **400 `VALIDATION_FAILED`** `fieldErrors: { locationId: "validation.productionLocation" }` (A-261).
- Plans and batches fetched by id: 404 if they are not in the tenant, then 403 `LOCATION_ACCESS` if their location is not allowed.
- Summary, formulas, materials and finished-goods do **not** require a BAKERY location; on other location types they simply return empty or zero figures.

---

## 3. Data model

```prisma
enum ProductionPlanStatus {
  DRAFT
  CONFIRMED
  IN_PROGRESS
  COMPLETED
  CANCELLED
}

enum ProductionBatchStatus {
  PLANNED
  IN_PROGRESS
  COMPLETED
  CANCELLED
}

/// One per bakery product (A-262). Seeded; editable via PUT (A-309). No create/delete endpoint.
model ProductionFormula {
  id            String                  @id          // ULID
  tenantId      String
  productId     String                               // finished bakery product (kind ITEM)
  /// Finished units one run makes, >= 1.
  yieldQuantity Int
  /// Last edit; null while the seeded formula is unchanged.
  updatedAt     DateTime?
  updatedById   String?
  updatedByName String?
  lines         ProductionFormulaLine[]

  @@unique([tenantId, productId])
}

model ProductionFormulaLine {
  id           String            @id                 // ULID
  tenantId     String
  formulaId    String
  ingredientId String                                // Product.kind = INGREDIENT, active (A-262)
  /// Whole units of the raw material per run, >= 1.
  quantity     Int
  position     Int                                   // request order (equality check, response order)
  formula      ProductionFormula @relation(fields: [formulaId], references: [id], onDelete: Cascade)

  @@unique([formulaId, ingredientId])
  @@index([tenantId, ingredientId])
}

/// BAK-002: one location's production for one date. Several plans per date allowed (A-263).
model ProductionPlan {
  id              String               @id           // ULID
  tenantId        String
  number          String                             // PLN-000001 (per tenant)
  locationId      String                             // BAKERY location
  planDate        String               @db.Char(10)  // YYYY-MM-DD (local plain date)
  status          ProductionPlanStatus @default(DRAFT)
  note            String?              @db.VarChar(200)
  createdById     String
  createdByName   String
  createdAt       DateTime
  confirmedByName String?
  confirmedAt     DateTime?
  cancelledByName String?
  cancelledAt     DateTime?
  cancelReason    String?              @db.VarChar(200)
  lines           ProductionPlanLine[]
  batches         ProductionBatch[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, planDate])
  @@index([tenantId, status])
}

model ProductionPlanLine {
  id               String         @id                // ULID
  tenantId         String
  planId           String
  productId        String
  productName      String                            // snapshot
  productCode      String                            // snapshot
  unit             StockUnit
  plannedQuantity  Int                               // what the day needs, >= 1
  runs             Int                               // ceil(planned / yield)
  expectedQuantity Int                               // runs * yield
  batchId          String?                           // set on confirm
  position         Int
  plan             ProductionPlan @relation(fields: [planId], references: [id], onDelete: Cascade)

  @@unique([planId, productId])
}

/// BAK-003: one production run of one product (created on plan confirm).
model ProductionBatch {
  id               String                @id         // ULID
  tenantId         String
  number           String                            // BAT-000001 (per tenant)
  planId           String
  planNumber       String                            // snapshot
  planDate         String                @db.Char(10)
  productId        String
  productName      String
  productCode      String
  unit             StockUnit
  locationId       String
  status           ProductionBatchStatus @default(PLANNED)
  runs             Int
  expectedQuantity Int
  goodQuantity     Int?                              // set on complete
  rejectedQuantity Int?                              // set on complete
  rejectReasonCode    String?
  rejectReasonLabel   String?
  rejectReasonComment String?
  startedAt        DateTime?
  startedByName    String?
  completedAt      DateTime?
  completedByName  String?
  cancelledAt      DateTime?
  cancelledByName  String?
  cancelReason     String?               @db.VarChar(200)
  note             String?               @db.VarChar(200)  // set on start
  consumption      ProductionBatchConsumption[]
  plan             ProductionPlan        @relation(fields: [planId], references: [id])

  @@unique([tenantId, number])
  @@index([tenantId, locationId, planDate])
  @@index([tenantId, planId])
  @@index([tenantId, productId, locationId, status, completedAt])
}

model ProductionBatchConsumption {
  id              String          @id                // ULID
  tenantId        String
  batchId         String
  ingredientId    String
  /// formula line quantity × runs, frozen at confirm (A-309).
  plannedQuantity Int
  /// what was actually used; null until start.
  actualQuantity  Int?
  position        Int
  batch           ProductionBatch @relation(fields: [batchId], references: [id], onDelete: Cascade)

  @@unique([batchId, ingredientId])
}
```

Field notes:

- `ProductionPlan.progress` is **derived**, never stored. It is computed over the plan's batches as `{ batches: count, completed: count(status=COMPLETED), produced: Σ goodQuantity ?? 0, rejected: Σ rejectedQuantity ?? 0 }`.
- `BatchConsumptionLine` (API) adds `code`, `name`, `unit` from the ingredient product, plus `onHand` = the raw ledger on hand at the batch location **now** (it can be negative).
- `rejectReason` (API) = `{ code, label, comment? }`, built from the three columns. It is omitted when null.
- Numbers: `PLN-` and `BAT-` use the tenant document sequence from `11-inventory.md`: `nextNumber(tenantId, prefix)` → `${prefix}-${String(n).padStart(6,'0')}`, one counter per (tenant, prefix). The finished-goods write-off uses the shared `ADJ-` counter (the same one as inventory adjustments).
- All `…ByName` fields are the signed-in user's display name at the time of the action. Store the user id beside it if you like; the API returns the name only.

Movements this module posts (ledger owned by `11-inventory.md`):

| Moment                      | Type                                            | Product                           | Qty                | Reference                                                      |
| --------------------------- | ----------------------------------------------- | --------------------------------- | ------------------ | -------------------------------------------------------------- |
| batch start                 | `PRODUCTION_CONSUMPTION`                        | each raw material with actual > 0 | −actual            | `{kind: PRODUCTION_BATCH, id: batch.id, number: batch.number}` |
| batch complete              | `PRODUCTION_OUTPUT`                             | finished product                  | +(good + rejected) | same                                                           |
| batch complete with rejects | `WASTAGE` (with `reason`)                       | finished product                  | −rejected          | same                                                           |
| finished-goods write-off    | `WASTAGE` (with `reason`, `approvedBy`, `note`) | finished product                  | −quantity          | `{kind: ADJUSTMENT, id: adj.id, number: ADJ-…}`                |

---

## 4. Endpoints

Common headers: `Authorization`, `X-Location-Id`, `X-Device-Id` (audit), `Accept-Language`. Responses are plain JSON arrays or objects. **None of the lists is paginated** (frontend parity).

Shared TS:

```ts
type StockUnit = 'pcs' | 'portion' | 'pack';
type StockStatus = 'OK' | 'LOW' | 'OUT';
type ProductionPlanStatus = 'DRAFT' | 'CONFIRMED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
type ProductionBatchStatus = 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
```

The common "invalid state" error is **409 `CONFLICT`**, message `"<Plan|Batch> is <STATUS>"`, `details = { reason: "INVALID_STATE", status: "<current status>" }`.

### 4.1 `GET /api/v1/production/summary` — BAK-001

- Guards: `BAKERY_PRODUCTION`, `production.manage`. Query: `locationId?` (`targetLocation`).
- Response `200`:

```ts
interface ProductionSummary {
  locationId: string;
  date: string; // today, YYYY-MM-DD local
  planned: number;
  produced: number;
  batches: Record<ProductionBatchStatus, number>;
  wastageBps: number; // last 7 days incl. today
  wastageUnits7d: number;
  producedUnits7d: number;
  lowFinishedGoods: number;
  shortages: {
    ingredientId: string;
    code: string;
    name: string;
    unit: StockUnit;
    needed: number;
    onHand: number;
  }[];
  trend: { date: string; produced: number; wasted: number }[]; // 7 entries, oldest first
}
```

Computation (A-266):

- `today` = the local date (tenant timezone; see 9.4).
- `planned` = Σ `plannedQuantity` of every line of every plan at the location with `planDate = today` and `status != CANCELLED`. **Drafts count.**
- `batches` = counts by status of batches at the location with `planDate = today`. All four keys are always present.
- `produced` = Σ `goodQuantity ?? 0` over the same today's batches.
- `shortages`:
  - `need[ingredientId]` = Σ `plannedQuantity` of consumption lines of batches at the location with `status = PLANNED` and `planDate <= today` (overdue unstarted batches count too).
  - `onHand` = `max(0, ledger onHand at location)`.
  - Keep only `needed > onHand`. Sort by `name` ascending.
- `trend` covers 7 days: `date_i = localDate(startOfDay(6 − i))` for i = 0..6.
  - Scan movements at the location with `at >= startOfDay(6)` whose product is a **bakery product** (has a formula).
  - `PRODUCTION_OUTPUT` → `produced += quantity`. `WASTAGE` → `wasted += −quantity`. The wastage covers every WASTAGE of bakery products, including write-offs and INV-004 adjustments.
- `producedUnits7d` = Σ trend.produced. `wastageUnits7d` = Σ trend.wasted.
- `wastageBps` = `producedUnits7d ? round(wastageUnits7d / producedUnits7d × 10000) : 0` (`Math.round`, half-up).
- `lowFinishedGoods` = the number of bakery products whose stock level at the location has status `LOW` or `OUT` (inventory status rule with `StockSetting.minStock`).

Example (seed, Bakery):

```json
{
  "locationId": "loc_01BAKERY",
  "date": "2026-10-15",
  "planned": 88,
  "produced": 22,
  "batches": { "PLANNED": 1, "IN_PROGRESS": 1, "COMPLETED": 1, "CANCELLED": 0 },
  "wastageBps": 316,
  "wastageUnits7d": 11,
  "producedUnits7d": 348,
  "lowFinishedGoods": 1,
  "shortages": [
    {
      "ingredientId": "ing_01FLOUR",
      "code": "M01",
      "name": "Wheat Flour",
      "unit": "pack",
      "needed": 20,
      "onHand": 18
    }
  ],
  "trend": [{ "date": "2026-10-09", "produced": 48, "wasted": 1 }, "…6 more…"]
}
```

(The `wastage*` numbers in the example are illustrative.)

Errors: 401, 403 (feature/permission/location), 400 (no location).

### 4.2 `GET /api/v1/production/formulas`

- Guards: as 4.1. Query: `locationId?` (`targetLocation`; used for `onHand`).
- Response `200`: `ProductionFormula[]`, sorted by `productCode` ascending.

```ts
interface ProductionFormula {
  productId: string;
  productCode: string;
  productName: string;
  unit: StockUnit;
  yieldQuantity: number;
  lines: {
    ingredientId: string;
    quantity: number;
    code: string;
    name: string;
    unit: StockUnit;
    onHand: number;
  }[];
  updatedAt?: string; // omitted while unchanged since seeding
  updatedBy?: string;
}
```

`onHand` is the raw ledger value at the location.

### 4.3 `PUT /api/v1/production/formulas/:productId` — A-309 edit

- Guards: as 4.1. Query: `locationId?` (`targetLocation`, validated **first**; used for `onHand` in the response).
- Body:

```ts
interface ProductionFormulaRequest {
  yieldQuantity: number;
  lines: { ingredientId: string; quantity: number }[];
}
```

zod (`productionFormulaSchema`):

| Field                   | Rule                                                                                                                 | Error key                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `yieldQuantity`         | number (`validation.quantityRequired`), int (`validation.wholeUnits`), ≥ 1 (`validation.quantityPositive`), ≤ 100000 |                                          |
| `lines`                 | array min 1                                                                                                          | `validation.formulaEmpty` (path `lines`) |
| `lines[i].ingredientId` | string min 1                                                                                                         | `validation.itemRequired`                |
| `lines[i].quantity`     | int ≥ 1 ≤ 100000 (same keys as yield)                                                                                |                                          |
| superRefine             | an ingredient repeated → at `lines.<i>.ingredientId` (2nd+ occurrence)                                               | `validation.materialTwice`               |

Processing order:

1. `targetLocation`.
2. Find the formula for `productId` in the tenant. Not found → **404 `NOT_FOUND`** "Production formula not found". This happens **before** body validation.
3. Validate the body → 400.
4. Each `ingredientId` must be a tenant product with `kind = INGREDIENT` **and** `isActive = true` (a "material"). The first failure → 400 `fieldErrors: { "lines.<i>.ingredientId": "validation.itemRequired" }`. A finished product (for example a cake) is rejected this way.
5. **No-change detection**: unchanged when `yieldQuantity` is equal **and** the lines have the same length with the same `(ingredientId, quantity)` at the same index (order-sensitive).
   - If unchanged: **no write, no audit**. Return the current formula.
6. Otherwise:
   - Replace the yield and lines, and set `updatedAt = now`, `updatedBy = user`.
   - Audit `production.formula.update`, entity `production-formula`, `entityId = productId`, label `"<product name>: <yield> per run · <material name> <qty>, …"`, `before = { yieldQuantity, lines: [{ingredientId, quantity}] }`, `after = {…same shape}`.

- Response `200`: `ProductionFormula` (`onHand` at the target location).
- Side effects (A-309): the change applies **only** to plans confirmed from now on.
  - Drafts are recomputed when they are confirmed.
  - Confirmed plans and their batches keep their frozen `runs`, `expectedQuantity` and consumption `plannedQuantity`.
  - Draft lines' `runs`/`expectedQuantity` stay at the values computed when the draft was saved, until it is confirmed.

Errors: 401, 403, 400 (location, schema, not a material), 404.

### 4.4 `GET /api/v1/production/materials`

- Guards: as 4.1. Query: `locationId?` (`targetLocation`).
- Response `200`: `ProductionMaterial[]` = every tenant product with `kind = INGREDIENT` and `isActive = true`, sorted by `name` ascending.

```ts
interface ProductionMaterial {
  id: string;
  code: string;
  name: string;
  unit: StockUnit;
  portionDescription?: string; // product.portion.description when set
  onHand: number; // raw ledger at the location
}
```

Example: `{ "id": "ing_01FLOUR", "code": "M01", "name": "Wheat Flour", "unit": "pack", "portionDescription": "1 kg bag", "onHand": 18 }`. Kitchen ingredients (for example `ing_01EGG`) appear too. Finished products never do.

### 4.5 `GET /api/v1/production/plans` — BAK-002 list

- Guards: as 4.1.
- Query:

| Param        | Type                   | Meaning                                                   |
| ------------ | ---------------------- | --------------------------------------------------------- |
| `locationId` | id \| `all`            | `locationsFor` (`all` = every allowed BAKERY location)    |
| `status`     | `ProductionPlanStatus` | Exact match. An unknown value is **ignored** (no filter). |
| `from`       | YYYY-MM-DD             | `planDate >= from` (string compare)                       |
| `to`         | YYYY-MM-DD             | `planDate <= to`                                          |

- Sort: `planDate` desc, then `number` desc.
- Response `200`: `ProductionPlan[]`:

```ts
interface ProductionPlanLine {
  productId: string;
  productName: string;
  productCode: string;
  unit: StockUnit;
  plannedQuantity: number;
  runs: number;
  expectedQuantity: number;
  batchId?: string; // after confirm
}
interface ProductionPlan {
  id: string;
  number: string;
  locationId: string;
  planDate: string;
  status: ProductionPlanStatus;
  lines: ProductionPlanLine[];
  note?: string;
  createdBy: string;
  createdAt: string;
  confirmedBy?: string;
  confirmedAt?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  cancelReason?: string;
  progress: { batches: number; completed: number; produced: number; rejected: number };
}
```

### 4.6 `GET /api/v1/production/plans/:id`

- Guards: as 4.1. Plan not in tenant → 404 "Production plan not found". Location not allowed → 403 `LOCATION_ACCESS`.
- Response `200`: `ProductionPlan`.

### 4.7 `POST /api/v1/production/plans` — create draft

- Guards: as 4.1.
- Body:

```ts
interface ProductionPlanRequest {
  locationId: string;
  planDate: string; // YYYY-MM-DD
  note?: string;
  lines: { productId: string; plannedQuantity: number }[];
}
```

zod (`productionPlanSchema`):

| Field                      | Rule                                                                                 | Error key                 |
| -------------------------- | ------------------------------------------------------------------------------------ | ------------------------- |
| `locationId`               | string min 1                                                                         |                           |
| `planDate`                 | regex `^\d{4}-\d{2}-\d{2}$`                                                          | `validation.dateRequired` |
| `note`                     | optional, trim, max 200                                                              |                           |
| `lines`                    | array min 1                                                                          | `validation.planEmpty`    |
| `lines[i].productId`       | string min 1                                                                         | `validation.itemRequired` |
| `lines[i].plannedQuantity` | int ≥ 1 ≤ 100000 (`validation.quantityRequired` / `wholeUnits` / `quantityPositive`) |                           |
| superRefine                | a product repeated → `lines.<i>.productId`                                           | `validation.productTwice` |

The client drops zero-quantity lines before sending.

Processing:

1. Validate the body.
2. `requireProductionLocation(locationId)` (403 / 400 `validation.productionLocation`).
3. For each line, the product must have a production formula. Otherwise → 400 `fieldErrors: { "lines.<i>.productId": "validation.itemRequired" }`. Then `runs = ceil(plannedQuantity / yield)` and `expectedQuantity = runs × yield`, and the product name, code and unit are snapshotted.
4. `number = nextNumber('PLN')`, `status = DRAFT`, `createdBy = user`, `createdAt = now`.
5. Audit `production.plan.create`, entity `production-plan`, label `"<number> · <planDate> · <location name>"`, `before = null`, `after = plan`.

- Response **201**: `ProductionPlan` (progress all zeros, no `batchId`s).
- No check that `planDate` is today or in the future. **Decision for backend:** the mock allows any date; keep it.

### 4.8 `PUT /api/v1/production/plans/:id` — edit draft

- Guards: as 4.1.
- Processing:
  1. Find the plan → 404 / 403.
  2. `status != DRAFT` → **409 `INVALID_STATE`**. This happens before body validation.
  3. Validate the body (same schema as 4.7).
  4. `requireProductionLocation(body.locationId)`. Moving the plan to another bakery is allowed.
  5. Recompute the lines (as 4.7 step 3), replacing them.
  6. Set `locationId`, `planDate`. `note` = body note, or **removed** if absent or empty. The number is kept.
  7. Audit `production.plan.update`, label `"<number> · <planDate>"`, `before`/`after` = plan.
- Response `200`: `ProductionPlan`.

### 4.9 `POST /api/v1/production/plans/:id/confirm` — DRAFT → CONFIRMED

- Guards: as 4.1. No body.
- Processing:
  1. Find → 404 / 403.
  2. `status != DRAFT` → 409 `INVALID_STATE` (confirming twice → 409).
  3. Recompute every line with the **current** formula (A-309): `runs`, `expectedQuantity`. A product whose formula has disappeared → 400 (as 4.7 step 3).
  4. For each line (in order), create a batch:
     - `id`, `number = nextNumber('BAT')` (sequential in line order)
     - `planId`, `planNumber`, `planDate`, the product snapshot, `locationId = plan.locationId`
     - `status = PLANNED`, `runs`, `expectedQuantity`
     - `consumption` = the formula lines in order, each `{ingredientId, plannedQuantity: line.quantity × runs, actualQuantity: null}`
     - `goodQuantity = rejectedQuantity = null`
  5. Plan: `status = CONFIRMED`, `confirmedBy = user`, `confirmedAt = now`, `lines` = the recomputed lines with `batchId` set.
  6. Audit `production.plan.confirm`, label `"<number> · <BAT-n> <product> ×<expected>, …"`, before/after = plan.
- Response `200`: `ProductionPlan`.
- Transaction: the batch inserts, the plan update, the number allocation and the audit happen atomically.

### 4.10 `POST /api/v1/production/plans/:id/cancel`

- Guards: as 4.1.
- Body: `{ reason: string }`. zod `cancelProductionSchema`: trim, min 3 (`validation.productionCancelReasonRequired`), max 200.
- Processing:
  1. Find → 404 / 403.
  2. Status must be `DRAFT` or `CONFIRMED`; otherwise → 409 `INVALID_STATE` (`IN_PROGRESS`, `COMPLETED` or `CANCELLED`). This happens before body validation.
  3. Validate the body.
  4. Every batch of the plan in status `PLANNED` → `CANCELLED` with `cancelledBy`, `cancelledAt = now`, `cancelReason = reason`.
  5. Plan → `CANCELLED`, `cancelledBy`, `cancelledAt`, `cancelReason`.
  6. Audit `production.plan.cancel`, label `"<number> · <reason>"`.
- Response `200`: `ProductionPlan`.
- No stock moves, because nothing has started.

### 4.11 `GET /api/v1/production/batches` — BAK-003 list

- Guards: as 4.1.
- Query:

| Param        | Type                    | Meaning                             |
| ------------ | ----------------------- | ----------------------------------- |
| `locationId` | id \| `all`             | `locationsFor`                      |
| `status`     | `ProductionBatchStatus` | Exact match; unknown values ignored |
| `planId`     | string                  | Exact match                         |
| `date`       | YYYY-MM-DD              | `planDate = date`                   |

- Sort: `planDate` desc, then `number` **asc**.
- Response `200`: `ProductionBatch[]`:

```ts
interface BatchConsumptionLine {
  ingredientId: string;
  code: string;
  name: string;
  unit: StockUnit;
  plannedQuantity: number;
  actualQuantity: number | null;
  onHand: number;
}
interface ProductionBatch {
  id: string;
  number: string;
  planId: string;
  planNumber: string;
  planDate: string;
  productId: string;
  productName: string;
  productCode: string;
  unit: StockUnit;
  locationId: string;
  status: ProductionBatchStatus;
  runs: number;
  expectedQuantity: number;
  consumption: BatchConsumptionLine[];
  goodQuantity: number | null;
  rejectedQuantity: number | null;
  rejectReason?: { code: string; label: string; comment?: string };
  startedAt?: string;
  startedBy?: string;
  completedAt?: string;
  completedBy?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  cancelReason?: string;
  note?: string;
}
```

### 4.12 `GET /api/v1/production/batches/:id`

- Guards: as 4.1. 404 "Batch not found" / 403 `LOCATION_ACCESS`.
- Response `200`: `ProductionBatchDetail = ProductionBatch & { movements: StockMovement[] }`. `movements` holds every ledger movement with reference `{kind: PRODUCTION_BATCH, id: batch.id}`, in ledger insertion order (see the `StockMovement` shape in `11-inventory.md`).

### 4.13 `POST /api/v1/production/batches/:id/start` — PLANNED → IN_PROGRESS

- Guards: as 4.1.
- Body (all optional; `{}` is valid):

```ts
interface StartBatchRequest {
  /** Actual raw materials used; omitted lines use the formula (plannedQuantity). */
  consumption?: { ingredientId: string; quantity: number }[];
  note?: string;
}
```

zod (`startBatchSchema`): `consumption[i].ingredientId` string min 1; `quantity` int **≥ 0** (`validation.quantityNotNegative`) ≤ 100000; `note` trim max 200.

Processing:

1. Find → 404 / 403.
2. `status != PLANNED` → 409 `INVALID_STATE` (e.g. starting a COMPLETED batch → `details.status = "COMPLETED"`). This happens before body validation.
3. Validate the body.
4. Every `consumption[].ingredientId` must be in the batch's consumption lines. Otherwise → **400 `VALIDATION_FAILED`** message "Not in this formula", `details = { ingredientId }`.
   - Note: no `fieldErrors`. **Decision for backend:** add `fieldErrors: { "consumption.<i>.ingredientId": "validation.itemRequired" }` while keeping `details.ingredientId`.
   - When an id is repeated, the **last** value wins.
5. `actualQuantity = provided ?? plannedQuantity` for each line.
6. `assertInStock(batch.locationId, lines.map(c => ({productId: c.ingredientId, quantity: c.actualQuantity})))`. Any shortage → **409 `CONFLICT`** `details = { reason: "OUT_OF_STOCK", items: [{productId, name, onHand: max(onHand,0)}] }`. There is no override and nothing moves (A-264).
7. For each line with `actualQuantity > 0`, post `PRODUCTION_CONSUMPTION` of `−actualQuantity`, reference `{PRODUCTION_BATCH, batch.id, batch.number}`, note `"<productName> ×<runs> run"` (plus `"s"` when runs ≠ 1).
8. Batch → `IN_PROGRESS`, the consumption lines get their actuals, `startedAt = now`, `startedBy = user`, and `note` is set if given.
9. **Sync the plan status** (rule P-6).
10. Audit `production.batch.start`, entity `production-batch`, label `"<number> · <product> ×<expected>"`, plus the suffix `" · used differs from formula"` if any actual ≠ planned. before/after = batch.

- Response `200`: `ProductionBatchDetail`.
- Transaction: steps 6–10 atomic, with row locks on the batch and the ingredient ledger keys.

### 4.14 `POST /api/v1/production/batches/:id/complete` — IN_PROGRESS → COMPLETED

- Guards: as 4.1.
- Body:

```ts
interface CompleteBatchRequest {
  goodQuantity: number;
  rejectedQuantity: number;
  /** Required when anything was rejected (a production.wastage reason). */
  rejectReasonCode?: string;
  rejectComment?: string;
}
```

zod (`completeBatchSchema`):

| Field              | Rule                                                          | Error key                                             |
| ------------------ | ------------------------------------------------------------- | ----------------------------------------------------- |
| `goodQuantity`     | int ≥ 0 ≤ 100000                                              | `quantityRequired`/`wholeUnits`/`quantityNotNegative` |
| `rejectedQuantity` | int ≥ 0 ≤ 100000                                              | same                                                  |
| `rejectReasonCode` | optional string min 1                                         |                                                       |
| `rejectComment`    | optional, trim, max 200                                       |                                                       |
| superRefine        | `good + rejected < 1` → path `goodQuantity`                   | `validation.outputRequired`                           |
| superRefine        | `rejected > 0 && !rejectReasonCode` → path `rejectReasonCode` | `validation.reasonRequired`                           |

Processing:

1. Find → 404 / 403.
2. `status != IN_PROGRESS` → 409 `INVALID_STATE`.
3. Validate the body.
4. If `rejectedQuantity > 0`:
   - Look up the tenant reason with `code = rejectReasonCode` whose `appliesTo` is empty **or** includes `production.wastage` (see `04-audit-and-reasons.md`). Not found → 400 `fieldErrors: { rejectReasonCode: "validation.reasonRequired" }` (for example `LOYAL_CUSTOMER`).
   - If `reason.requiresComment` and the trimmed `rejectComment` is shorter than 3 characters → 400 `fieldErrors: { rejectComment: "validation.commentRequired" }`.
   - `rejectReason = { code, label, comment? }`.
   - **No PIN** is needed for rejects (A-264).
   - If `rejectedQuantity = 0`, any `rejectReasonCode` is ignored.
5. Post `PRODUCTION_OUTPUT` of `+(good + rejected)` on the batch's product at its location, with reference `PRODUCTION_BATCH`.
6. If `rejected > 0`, post `WASTAGE` of `−rejected` with `reason = rejectReason`, same reference. Net on hand = +good.
7. Batch → `COMPLETED`, `goodQuantity`, `rejectedQuantity`, `rejectReason?`, `completedAt = now`, `completedBy = user`.
8. Sync the plan status (P-6).
9. Audit `production.batch.complete`, label `"<number> · <product> · <good> good"`, plus `", <rejected> <reason label lower-cased>"` when rejected.

- There is no upper bound relative to `expectedQuantity`; output can exceed it.
- Response `200`: `ProductionBatchDetail`.

### 4.15 `POST /api/v1/production/batches/:id/cancel`

- Guards: as 4.1. Body `{ reason }` (`cancelProductionSchema`, as 4.10).
- Processing:
  1. Find → 404 / 403.
  2. `status != PLANNED` → 409 `INVALID_STATE` (a started batch cannot be cancelled or reversed, A-264). This happens before the body check.
  3. Validate the body.
  4. Batch → `CANCELLED`, `cancelledAt`, `cancelledBy`, `cancelReason`.
  5. Sync the plan status (P-6). If every batch is now cancelled, the plan becomes `CANCELLED`.
  6. Audit `production.batch.cancel`, label `"<number> · <product> · <reason>"`.
- Response `200`: `ProductionBatchDetail`. No stock moves.

### 4.16 `GET /api/v1/production/finished-goods` — BAK-004

- Guards: as 4.1. Query: `locationId?` (`targetLocation`).
- Response `200`: `FinishedGoodsItem[]`, one per **bakery product (each product with a formula)**, sorted by `code`.

```ts
interface FinishedGoodsItem {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  locationId: string;
  onHand: number;
  minStock: number;
  status: StockStatus; // inventory level at the location
  producedToday: number; // Σ goodQuantity of COMPLETED batches here with completedAt >= start of today
  wastedToday: number; // Σ −quantity of ALL WASTAGE movements of the product here with at >= start of today
  lastBatch: { id: string; number: string; completedAt: string; goodQuantity: number } | null; // latest completedAt
}
```

### 4.17 `GET /api/v1/production/wastage` — BAK-005

- Guards: as 4.1.
- Query:

| Param        | Type                      | Default | Meaning                                                                                                           |
| ------------ | ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `locationId` | id \| `all`               | current | `locationsFor`                                                                                                    |
| `source`     | `BATCH \| FINISHED_GOODS` | —       | filters `items`, **and** `byReason`                                                                               |
| `reasonCode` | string                    | —       | filters `items` and `total` **only**, not `byReason`                                                              |
| `days`       | int                       | 30      | days back from today: `since = startOfDay(days)` (local). Clamped to `[0, 365]`; a non-numeric value → 0 (today). |

- Data: every `WASTAGE` movement of **bakery products** (with a formula) at the locations with `at >= since`, newest first, mapped to:

```ts
interface WastageEntry {
  id: string; // movement id
  number: string; // reference.number (BAT-… or ADJ-…), "—" if null
  source: 'BATCH' | 'FINISHED_GOODS'; // BATCH iff reference.kind == PRODUCTION_BATCH
  productId: string;
  productName: string;
  productCode: string;
  unit: StockUnit;
  locationId: string;
  quantity: number; // positive (= −movement.quantity)
  reason: { code: string; label: string; comment?: string }; // movement.reason ?? { code: 'OTHER', label: 'Other' }
  batchId?: string; // reference.id for BATCH
  approvedBy?: string; // movement.approvedBy
  recordedBy: string; // movement.createdBy
  at: string;
}
interface WastageListResponse {
  items: WastageEntry[];
  byReason: { code: string; label: string; quantity: number }[]; // sorted by quantity desc
  total: number; // Σ items.quantity
}
```

INV-004 wastage adjustments of bakery products appear as `FINISHED_GOODS` (A-265).

### 4.18 `POST /api/v1/production/wastage` — write off finished goods

- Guards: as 4.1, plus the sensitive action `production.wastage`.
- Body:

```ts
interface CreateWastageRequest {
  locationId: string;
  productId: string;
  quantity: number;
  note?: string;
  verification: { verificationId: string; reasonCode: string; reasonComment?: string };
}
```

zod (`productionWastageSchema`):

| Field                         | Rule                    | Error key                                          |
| ----------------------------- | ----------------------- | -------------------------------------------------- |
| `locationId`                  | string min 1            |                                                    |
| `productId`                   | string min 1            | `validation.itemRequired`                          |
| `quantity`                    | int ≥ 1 ≤ 100000        | `quantityRequired`/`wholeUnits`/`quantityPositive` |
| `note`                        | optional, trim, max 200 |                                                    |
| `verification.verificationId` | string min 1            |                                                    |
| `verification.reasonCode`     | string min 1            | `validation.reasonRequired`                        |
| `verification.reasonComment`  | optional, trim, max 500 | `validation.commentMax`                            |

Processing order:

1. Validate the body.
2. Location access for `body.locationId` (403 `LOCATION_ACCESS`). A BAKERY type is **not** required.
3. The product must have a production formula. Otherwise → 400 `fieldErrors: { productId: "validation.itemRequired" }`.
4. `before = onHand(product, location)`. If `quantity > before` → **400 `VALIDATION_FAILED`** `fieldErrors: { quantity: "validation.belowZero" }`, `details.onHand = before`.
5. `SensitiveActionService.consume(ctx, body.verification, 'production.wastage')`, which returns `{ employee, reason, permission }`. Possible errors (see `04-audit-and-reasons.md`):
   - 428 `VERIFICATION_REQUIRED` (missing, expired, used, or for another action)
   - 403 `EMPLOYEE_NOT_AUTHORIZED` (the employee lacks `production.manage`)
   - 400 `fieldErrors.reasonCode = validation.reasonRequired` (the reason does not apply to `production.wastage`)
   - 400 `fieldErrors.reasonComment = validation.commentRequired` (OTHER without a comment)
6. `adjId = ulid()`, `number = nextNumber('ADJ')`.
7. Post `WASTAGE` of `−quantity`, reference `{kind: ADJUSTMENT, id: adjId, number}`, `reason = verified.reason`, `approvedBy = employee.fullName`, `note?`.
8. Insert a `StockAdjustment` (inventory model): `{id: adjId, number, productId, productName, unit, locationId, kind: 'WASTAGE', quantity, before, after: movement.balanceAfter, movementId, reason, approvedBy, createdBy: user, at: movement.at}`.
9. Audit `production.wastage.create`, entity `product`, `entityId = productId`, label `"<ADJ-…> · <product> @ <location name> · <qty> written off (<reason label>)"`, `before = {onHand: before}`, `after = {onHand: after}`, with `verified` (the employee, permission and reason are stored on the audit event).

- Response **201**: `WastageEntry` for the new movement (`source = "FINISHED_GOODS"`, `approvedBy = employee.fullName`).

```json
{
  "id": "stm_01J…",
  "number": "ADJ-000003",
  "source": "FINISHED_GOODS",
  "productId": "prd_01B01",
  "productName": "Chocolate Cake (slice)",
  "productCode": "B01",
  "unit": "pcs",
  "locationId": "loc_01BAKERY",
  "quantity": 2,
  "reason": { "code": "DAMAGED", "label": "Damaged item" },
  "approvedBy": "Suresh Kumar",
  "recordedBy": "Suresh Kumar",
  "at": "2026-10-15T09:12:00.000Z"
}
```

- Transaction: steps 5–9 atomic (the verification is consumed only if everything commits).

Errors: 401, 403 (feature/permission/location/`EMPLOYEE_NOT_AUTHORIZED`), 400, 428, 423 `EMPLOYEE_LOCKED` / 422 `INVALID_PIN` (these come from the earlier PIN verify call, not this endpoint).

---

## 5. Business rules

- **P-1 (A-260)** Production uses the shared ledger: raw materials go out as `PRODUCTION_CONSUMPTION`, finished goods come in as `PRODUCTION_OUTPUT`, and rejects and write-offs go out as `WASTAGE`. Every batch movement references the batch (`PRODUCTION_BATCH`).
- **P-2 (A-261)** Plans can only be created or moved at `BAKERY`-type locations. Finished goods stay in that location's stock and move on through INV-005 transfers.
- **P-3 (A-262)** One formula per bakery product: a yield (whole finished units per run) and whole units of each raw material per run. Raw materials are **active** stock-only ingredients. A "bakery product" is any product with a formula.
- **P-4 (A-263)** `runs = ceil(plannedQuantity / yieldQuantity)`; `expectedQuantity = runs × yieldQuantity`. Example: 30 slices with yield 24 → 2 runs → 48 expected.
- **P-5 (A-263)**
  - Only DRAFT plans can be edited or confirmed.
  - DRAFT and CONFIRMED plans can be cancelled, with a reason of at least 3 characters.
  - Confirming creates one PLANNED batch per line.
  - Several plans per date and location are allowed.
- **P-6 Plan status derived from batches** (`syncPlanStatus`). This runs after every batch save (start, complete, cancel):
  ```
  if plan.status in (DRAFT, CANCELLED): leave unchanged
  open = statuses of the plan's batches excluding CANCELLED
  if open is empty                  -> CANCELLED
  elif all open == COMPLETED        -> COMPLETED
  elif any open != PLANNED          -> IN_PROGRESS
  else                              -> CONFIRMED
  ```
  When the plan becomes `CANCELLED` this way (every batch cancelled individually), `cancelledBy`, `cancelledAt` and `cancelReason` are **not** set in the mock. **Decision for backend:** copy them from the last cancelled batch.
- **P-7 (A-264)** The batch path is PLANNED → IN_PROGRESS → COMPLETED, or PLANNED → CANCELLED. Any other transition → 409 `INVALID_STATE`. A started batch cannot be cancelled or reversed.
- **P-8 (A-264)**
  - Raw materials leave stock when the batch **starts**. Actual usage defaults to the formula × runs and can be changed per material (0 allowed).
  - The start cannot exceed on hand (409 `OUT_OF_STOCK` naming the material), with no override.
- **P-9 (A-264)** On completion, output = good + rejected goes in, then rejected goes out as `WASTAGE` with a reason from the `production.wastage` reason group. Rejects need **no PIN**.
- **P-10 (A-265)** Writing off finished goods needs an employee PIN (`production.wastage` → the `production.manage` holder) and a reason. It creates an `ADJ-` stock adjustment and is audited. It cannot take stock below zero (400 `validation.belowZero`).
- **P-11 (A-265)** Wastage reasons for `production.wastage` in the default reason list: `DAMAGED`, `EXPIRED`, `SPOILED`, `BURNT`, `UNDERBAKED`, `MISSHAPEN`, plus the reasons that apply to every action (`MANAGER_INSTRUCTION`, `OTHER`, where `OTHER` requires a comment).
- **P-12 (A-265)** BAK-005 reads WASTAGE movements of bakery products straight from the ledger, so INV-004 write-offs appear there too and the totals always reconcile with stock.
- **P-13 (A-266)**
  - "Produced" = good units from today's batches.
  - "Planned" = the sum of today's non-cancelled plans.
  - Wastage % = units wasted (rejects + write-offs) ÷ units produced (`PRODUCTION_OUTPUT`) over the last 7 days, in bps.
  - Shortages = unstarted batches up to today against raw materials on hand.
- **P-14 (A-309)**
  - A formula edit applies to plans confirmed afterwards. Confirmed plans and batches keep their frozen runs and material quantities.
  - Saving without a change records nothing.
  - Formulas cannot be created or deleted through the API (seed only).
  - **Decision for backend:** provide a seed/admin path to create formulas for new bakery products. The mock has none.
- **P-15 (A-267)** Numbering: `PLN-NNNNNN`, `BAT-NNNNNN` and `ADJ-NNNNNN` (6 digits, zero-padded, one counter per tenant per prefix). The seed holds PLN-000001…000007, so the next plan in a fresh seed is `PLN-000008`.

---

## 6. State machines

### 6.1 Plan

```mermaid
stateDiagram-v2
    [*] --> DRAFT: POST /plans
    DRAFT --> DRAFT: PUT /plans/:id
    DRAFT --> CONFIRMED: POST /confirm (creates PLANNED batches)
    DRAFT --> CANCELLED: POST /cancel
    CONFIRMED --> CANCELLED: POST /cancel (PLANNED batches cancelled)
    CONFIRMED --> IN_PROGRESS: a batch starts (derived)
    CONFIRMED --> CANCELLED: all batches cancelled (derived)
    CONFIRMED --> COMPLETED: remaining batches cancelled / completed (derived)
    IN_PROGRESS --> COMPLETED: all non-cancelled batches COMPLETED (derived)
    IN_PROGRESS --> IN_PROGRESS: batch events
```

| From                                      | Event                       | To            | Allowed? / Error    |
| ----------------------------------------- | --------------------------- | ------------- | ------------------- |
| DRAFT                                     | PUT                         | DRAFT         | yes                 |
| CONFIRMED/IN_PROGRESS/COMPLETED/CANCELLED | PUT                         | —             | 409 `INVALID_STATE` |
| DRAFT                                     | confirm                     | CONFIRMED     | yes                 |
| non-DRAFT                                 | confirm                     | —             | 409 `INVALID_STATE` |
| DRAFT, CONFIRMED                          | cancel                      | CANCELLED     | yes                 |
| IN_PROGRESS, COMPLETED, CANCELLED         | cancel                      | —             | 409 `INVALID_STATE` |
| CONFIRMED/IN_PROGRESS                     | batch start/complete/cancel | derived (P-6) | automatic           |

### 6.2 Batch

```mermaid
stateDiagram-v2
    [*] --> PLANNED: plan confirm
    PLANNED --> IN_PROGRESS: start (PRODUCTION_CONSUMPTION)
    PLANNED --> CANCELLED: cancel (batch or plan)
    IN_PROGRESS --> COMPLETED: complete (PRODUCTION_OUTPUT, WASTAGE rejects)
```

| From        | Event    | To          | Stock                     | Error otherwise     |
| ----------- | -------- | ----------- | ------------------------- | ------------------- |
| PLANNED     | start    | IN_PROGRESS | −actual for each material | 409 `INVALID_STATE` |
| IN_PROGRESS | complete | COMPLETED   | +(good+rej), −rej         | 409 `INVALID_STATE` |
| PLANNED     | cancel   | CANCELLED   | none                      | 409 `INVALID_STATE` |

---

## 7. Sensitive actions used

| Action code          | Permission of the approving employee | PIN | Reason                            | Used by                    |
| -------------------- | ------------------------------------ | --- | --------------------------------- | -------------------------- |
| `production.wastage` | `production.manage`                  | yes | yes (reason group BAKE + general) | `POST /production/wastage` |

Batch rejects use the `production.wastage` **reason list** without a PIN (P-9). Call `SensitiveActionService.consume(ctx, verification, 'production.wastage')` (`04-audit-and-reasons.md`). The audit event stores `employee`, `permission = production.manage` and `reason`.

---

## 8. Acceptance tests

Seed: Bakery `loc_01BAKERY` (type BAKERY). Raw materials: Flour M01 = 18, Sugar M02 = 12, Butter M03 = 14, Yeast M04 = 10, Cocoa M05 = 4, Egg = 36.

Formulas:

- Bread B03 = 20/run: flour 10, sugar 1, butter 2, yeast 4
- Butter cake B02 = 24/run: flour 2, sugar 3, butter 4, egg 12
- Choc cake B01 = 24/run: as butter cake plus cocoa 1

Today's plan PLN-000007 has: butter cake COMPLETED (22 good, 2 burnt); choc cake IN_PROGRESS; bread PLANNED (2 runs = 40, needs 20 flour). Bread is at 24/30 (LOW). Manager = Suresh (PIN 2222). Bakery cashier Priya (PIN 6666) has no login.

**AT-BAK-01 dashboard**

- Given the manager at the Bakery,
- When `GET /production/summary?locationId=loc_01BAKERY`,
- Then `date = today`, `batches ⊇ {PLANNED:1, IN_PROGRESS:1, COMPLETED:1}`, `planned = 88`, `produced = 22`, `shortages = [{ingredientId: flour, needed: 20, onHand: 18}]`, `wastageUnits7d > 0`, `trend.length = 7`, `lowFinishedGoods = 1`.
- And bread on hand = 24.

**AT-BAK-02 full flow reconciles the ledger**

- Given the manager,
- When `POST /production/plans {locationId: BAKERY, planDate: today, lines: [{productId: CHOC, plannedQuantity: 30}]}`,
- Then 201 `{status: DRAFT, number: "PLN-000008"}` with `lines[0] = {runs: 2, expectedQuantity: 48}`.
- When confirm → `status = CONFIRMED`. The batch from `lines[0].batchId` = `{status: PLANNED, runs: 2, expectedQuantity: 48}`, with flour `plannedQuantity = 4`.
- When start with `consumption: [{flour, 5}]` → `status = IN_PROGRESS`, flour on hand −5, cocoa −2, and the plan status = `IN_PROGRESS`.
- When complete `{good: 45, rejected: 3, rejectReasonCode: BURNT}` → `COMPLETED`, and the movements contain `[PRODUCTION_CONSUMPTION flour −5]`, `[PRODUCTION_OUTPUT CHOC +48]` and `[WASTAGE CHOC −3]`.
- And CHOC on hand = old + 45 = the sum over its ledger, and the plan status = `COMPLETED`.
- And finished goods for CHOC = `{onHand: old+45, lastBatch: {number, goodQuantity: 45}}`.
- And `GET /production/wastage?locationId=BAKERY&days=0` → `items[0] = {source: BATCH, number: batch number, quantity: 3, reason.code: BURNT}`.
- When `POST /production/wastage {locationId: BAKERY, productId: CHOC, quantity: 2, verification: PIN 2222 + DAMAGED}`,
- Then 201 `{source: FINISHED_GOODS, quantity: 2, approvedBy: "Suresh Kumar", reason.code: DAMAGED}` and CHOC on hand = old + 43.
- And the audit for the batch id lists, newest first, `[production.batch.complete, production.batch.start]`.

**AT-BAK-03 seeded bread batch: shortage then make-do**

- Given the owner,
- When the first PLANNED batch at the Bakery (bread) is started with no body,
- Then 409 `{reason: OUT_OF_STOCK, items: [{productId: flour}]}` and flour stays 18.
- When it is started with `consumption: [{flour, 18}]` and completed with `{good: 38, rejected: 0}`,
- Then finished goods for bread = `{onHand: 62, status: OK, producedToday: 38}`.

**AT-BAK-04 invalid transitions and bad input**

- Given the manager, with today's butter-cake batch (COMPLETED) and choc batch (IN_PROGRESS):
- Start butter → 409 `{reason: INVALID_STATE, status: COMPLETED}`.
- Cancel choc → 409.
- Complete choc `{good: 20, rejected: 4}` (no reason) → 400.
- Complete choc `{0, 0}` → 400.
- Complete choc `{20, 4, LOYAL_CUSTOMER}` → 400.
- Today's plan (`GET /plans?locationId=BAKERY&from=today`, first item) has status `IN_PROGRESS`; cancelling it → 409.
- A new draft (bread 10) is confirmed. Confirming again → 409. Cancelling it with "Order fell through" → `CANCELLED`, and its batch (`GET /batches?planId=…`) → `CANCELLED`.
- Creating a plan at `loc_01MAIN` → 400 `VALIDATION_FAILED`.

**AT-BAK-05 PIN for write-off**

- Given the manager,
- When the PIN verify for `production.wastage` uses Priya's PIN 6666,
- Then 403 `EMPLOYEE_NOT_AUTHORIZED`.
- When `POST /production/wastage` has `verification.verificationId = "nope"`,
- Then 428 `VERIFICATION_REQUIRED`.

**AT-BAK-06 gating**

- The grocery owner → `GET /production/summary` 403 `FEATURE_NOT_ENABLED`.
- The kitchen user → `GET /production/batches` 403 `FORBIDDEN`.
- A cashier → `GET /production/finished-goods` 403 `FORBIDDEN`.

**AT-BAK-07 materials and formula validation (A-309)**

- Given the manager,
- `GET /production/materials?locationId=BAKERY` contains flour, cocoa and `ing_01EGG`; flour = `{code: M01, onHand: 18}`; bread is not in the list.
- `PUT /production/formulas/<bread>?locationId=BAKERY`:
  - `yield 0` → 400 `fieldErrors.yieldQuantity = validation.quantityPositive`
  - `yield 2.5` → `validation.wholeUnits`
  - `lines []` → `fieldErrors.lines = validation.formulaEmpty`
  - a line with qty 0 → `fieldErrors["lines.0.quantity"] = validation.quantityPositive`
  - flour twice → `fieldErrors["lines.1.ingredientId"] = validation.materialTwice`
  - CHOC (a finished product) as a line → `fieldErrors["lines.1.ingredientId"] = validation.itemRequired`
- `PUT /production/formulas/prd_nope` with a valid body → 404.
- After all of the above, the audit for entity `production-formula` is empty.

**AT-BAK-08 formula change applies only to later confirmations**

- Given the manager,
- A plan for bread 30 is confirmed **before** the edit (runs 2, expected 40). A second plan for bread 30 is left as a draft (runs 2, expected 40).
- When `PUT` bread `{yield: 30, lines: [flour 12, yeast 3]}`,
- Then the response is `{yieldQuantity: 30, updatedBy: <name>, lines: [flour 12 "Wheat Flour", yeast 3]}`, and `GET /formulas` shows bread yield 30.
- And the audit event `production.formula.update` has `before.yieldQuantity = 20` (its lines include sugar 1) and `after = {30, [flour 12, yeast 3]}`.
- And the early plan line still has `{runs: 2, expected: 40}`, and its batch consumption still holds flour 20, sugar 2, yeast 8.
- When the draft is confirmed → its line is `{runs: 1, expected: 30}`, and its batch consumption = `[[flour, 12], [yeast, 3]]`.

**AT-BAK-09 formula gating**

- The grocery owner → `PUT /formulas` 403 `FEATURE_NOT_ENABLED`.
- A cashier → `PUT /formulas` 403 `FORBIDDEN`, and `GET /materials` 403 `FORBIDDEN`.

Additional tests the backend must add:

- **AT-BAK-10** Start with `consumption` naming an ingredient that is not in the batch → 400 `details.ingredientId`.
- **AT-BAK-11** Write-off of more than on hand → 400 `fieldErrors.quantity = validation.belowZero` and `details.onHand`.
- **AT-BAK-12** Cancel the only PLANNED batch of a CONFIRMED plan whose other batch is COMPLETED → the plan becomes `COMPLETED`.
- **AT-BAK-13** `?locationId=all` on plans, batches and wastage includes only BAKERY-type locations.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/production/
  production.module.ts
  production-summary.controller.ts     // GET /production/summary
  production-formulas.controller.ts    // GET /production/formulas, PUT /production/formulas/:productId, GET /production/materials
  production-plans.controller.ts       // /production/plans*
  production-batches.controller.ts     // /production/batches*
  production-stock.controller.ts       // GET /production/finished-goods, GET|POST /production/wastage
  services/formulas.service.ts
  services/plans.service.ts
  services/batches.service.ts
  services/summary.service.ts
  services/wastage.service.ts
  services/plan-status.ts              // syncPlanStatus (pure)
  dto/*.ts                             // zod schemas ported verbatim from fe-reference/validation/production.ts
  mappers/*.ts
```

Dependencies:

- `PrismaService`
- `InventoryService` (`postMovement(tx,…)`, `assertInStock(tx,…)`, `onHand`, `levelFor`, `nextNumber(tx, tenantId, prefix)`, `createAdjustment`)
- `SensitiveActionService`
- `AuditService`
- `ReasonService` (`findApplicable(tenantId, code, action)`)
- `LocationAccessService`

Export `ProductionFormulaRepository` (read) for `13-recipes.md` (`usedIn`) and for the reports and inventory modules (they need the set of bakery products).

### 9.2 Algorithms

```ts
export const runsFor = (planned: number, yieldQuantity: number) =>
  Math.ceil(planned / yieldQuantity);

export function planLines(
  formulas: Map<string, { yieldQuantity: number }>,
  products: Map<string, Product>,
  lines: { productId: string; plannedQuantity: number }[],
) {
  return lines.map((l, i) => {
    const f = formulas.get(l.productId);
    if (!f)
      throw validation(
        { [`lines.${i}.productId`]: 'validation.itemRequired' },
        'No production formula for that item',
      );
    const p = products.get(l.productId)!;
    const runs = runsFor(l.plannedQuantity, f.yieldQuantity);
    return {
      productId: p.id,
      productName: p.name,
      productCode: p.code,
      unit: p.stockUnit,
      plannedQuantity: l.plannedQuantity,
      runs,
      expectedQuantity: runs * f.yieldQuantity,
    };
  });
}

export function derivePlanStatus(current: PlanStatus, batchStatuses: BatchStatus[]): PlanStatus {
  if (current === 'DRAFT' || current === 'CANCELLED') return current;
  const open = batchStatuses.filter((s) => s !== 'CANCELLED');
  if (!open.length) return 'CANCELLED';
  if (open.every((s) => s === 'COMPLETED')) return 'COMPLETED';
  if (open.some((s) => s !== 'PLANNED')) return 'IN_PROGRESS';
  return 'CONFIRMED';
}

export const formulaUnchanged = (before: Formula, input: FormulaInput) =>
  input.yieldQuantity === before.yieldQuantity &&
  input.lines.length === before.lines.length &&
  input.lines.every(
    (l, i) =>
      l.ingredientId === before.lines[i]?.ingredientId && l.quantity === before.lines[i]?.quantity,
  );

export const wastageBps = (wasted: number, produced: number) =>
  produced ? Math.round((wasted / produced) * 10_000) : 0;
```

### 9.3 Transactions & locking

- Confirm: allocate the BAT numbers inside the transaction (the sequence row is locked `FOR UPDATE`).
- Start, complete and cancel: `SELECT … FOR UPDATE` on the batch row, then re-check its status inside the transaction, so a double click cannot consume twice. `assertInStock` and the movement inserts run in the same transaction.
- Plan status sync runs in the same transaction as the batch update.

### 9.4 Dates

- `planDate` and the `date` filters are plain local dates (`YYYY-MM-DD`).
- "today", `startOfDay(n)` and `localDate(ts)` must use the **tenant timezone** (`Tenant.timezone`, e.g. `Asia/Colombo`). The mock uses the browser's local timezone. **Decision for backend:** use the tenant timezone everywhere in this module.

### 9.5 Decisions for backend (summary)

1. Plan `cancelled*` fields when the plan is auto-cancelled through batch cancels: copy them from the last batch.
2. Add `fieldErrors` to the start "Not in this formula" error.
3. Provide a way to create formulas for new products (the mock has seed only).
4. Use the tenant timezone for local dates.
5. Allow past plan dates? (The mock allows any date.)
