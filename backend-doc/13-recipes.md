# 13 — Recipes, Ingredients & Prepared Items (REC-001…005)

> Module: `recipes`. Behaviour reference: `fe-reference/mocks/handlers/recipes.ts`, `fe-reference/mocks/recipes.ts`, `fe-reference/mocks/inventory.ts`, `fe-reference/mocks/db/recipe-seed.ts`, tests in `fe-reference/mocks/handlers/recipes.test.ts`.
> Contract: `fe-reference/types/recipes.ts`, `fe-reference/validation/recipes.ts`, `fe-reference/api-client/endpoints.ts` (`ingredients`, `recipes`, `preparedItems`).
> Global conventions (prefix, headers, error envelope, money, IDs, guards, audit, sensitive actions) are defined in `01-architecture-and-conventions.md`, `02-auth-and-identity.md`, `03-access-control.md`, `04-audit-and-reasons.md`. The stock ledger (`InventoryService.postMovement`, `assertInStock`, `StockMovement`, `StockSetting`, document numbering) is defined in `11-inventory.md`. This document only references them.

---

## 1. Purpose & scope

This module covers:

1. **Ingredients (REC-001)**: stock-only products (`Product.kind = 'INGREDIENT'`). They use the same stock ledger as sold products, so they can be bought on purchase orders, counted and adjusted, and they raise low-stock alerts. They are never sold, and they never appear on the POS or in the catalog's sellable lists (A-255).
2. **Recipes (REC-002/003)**: at most one recipe per dish (`productId`). A recipe lists the whole units of each ingredient used in **one serving**. A dish with an **active** recipe is _made to order_ (A-256):
   - It has no finished stock of its own.
   - Its "can make" figure is what the scarcest ingredient at the location allows, **plus** prepared plates waiting to be resold.
   - Selling it uses prepared plates first (FIFO), then posts `PRODUCTION_CONSUMPTION` for each ingredient (A-257).
   - Pausing the recipe (`isActive=false`) puts the dish back on finished-stock tracking.
3. **Planning (REC-004)**: the inputs for "today's requirement". The server returns the average daily paid servings per dish over the last 30 days, the recipe lines, and the ingredient levels. The **client** does the arithmetic (A-258).
4. **Prepared items (REC-005 / SCN-004)**: cooked food waiting to be resold. Plates enter the queue in two ways: a KOT cancel with disposition `RESALE`, or "made extra". A plate expires 4 h after it was prepared by default. Expired plates cannot be sold and must be disposed of with an outcome and a reason (A-259).
5. **Stock-at-sale service (`RecipeStockService`)**: functions that the **orders** module (POS pay, void, item cancel), the **staff meals** module (HR-005) and the **catalog location-products** endpoint call. Section 9 specifies them exactly.

Out of scope: costing, grams/unit conversion (the portion definition is information only, A-258), demand forecasting, and recipe history/versioning.

> **Prototype marker**: the source says "PROTOTYPE SHAPES — ingredient-as-product, one recipe per dish and the prepared-item queue are for the demo and get finalized after client approval" (A-255). Implement them as specified here.

---

## 2. Feature gate & permissions

| Endpoint group                                   | Feature (`@RequireFeature`) | Permission (`@RequirePermission`)       | Notes                                                                                                                                                                                                                |
| ------------------------------------------------ | --------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/ingredients*`, `/recipes*`, `/recipe-planning` | `RECIPES`                   | `production.manage`                     | Owner, Manager (A-255)                                                                                                                                                                                               |
| `/prepared-items*`                               | `RECIPES`                   | `production.manage` **OR** `kot.manage` | Kitchen can run the queue (A-255). If the user has neither, the error is 403 `FORBIDDEN` with `details.permission = "kot.manage"`, because the mock checks `production.manage` first and then requires `kot.manage`. |

Guard order (mock): feature check, then permission check, then location access, then body validation, then entity lookups. Exceptions are listed per endpoint.

Seeded roles (from `fe-reference/mocks/db/seed.ts`), for tests:

| Role                                   | Has `production.manage` | Has `kot.manage`     | Result                                                      |
| -------------------------------------- | ----------------------- | -------------------- | ----------------------------------------------------------- |
| OWNER (all perms)                      | yes                     | yes                  | everything                                                  |
| MANAGER (all except `settings.manage`) | yes                     | yes                  | everything                                                  |
| CASHIER                                | no                      | no                   | 403 on all REC endpoints                                    |
| WAITER                                 | no                      | no (`kot.view` only) | 403                                                         |
| KITCHEN                                | no                      | yes                  | `/prepared-items*` only. `/recipes` returns 403 `FORBIDDEN` |

### Location scoping (shared helper `targetLocation`)

- `?locationId=<id>` (query) takes precedence. Otherwise the current location from the `X-Location-Id` header is used.
- If neither is present, the response is **400 `VALIDATION_FAILED`** with message `"Choose a location"` and no `fieldErrors`.
- The location must be one of the user's allowed locations (`tenantUser.locationIds`; an empty list means all active tenant locations). Otherwise the response is **403 `FORBIDDEN`** with `details = { reason: "LOCATION_ACCESS", locationId }`.
  - Note: the mock uses `FORBIDDEN` + `reason: LOCATION_ACCESS` for query/body location ids, and `LOCATION_NOT_ALLOWED` only for a bad `X-Location-Id` header (see `03-access-control.md`). **Decision for backend:** keep this split for frontend parity.
- `?locationId=all` is accepted **only** by `GET /ingredients`. It means every location the user can access. On any other endpoint, `all` is treated as a location id and fails with 403.

---

## 3. Data model

### 3.1 Changes to `Product` (owned by the catalog module)

An ingredient is a `Product` row. These fields are required on `Product`; the catalog doc owns the model, and they are restated here because this module depends on them:

```prisma
enum ProductKind {
  ITEM
  INGREDIENT
}

enum StockUnit {
  pcs
  portion
  pack
}

model Product {
  // ... catalog fields (id, tenantId, categoryId, code, name, nameTranslations, imageUrl,
  //     basePriceAmount, currency, taxMode, barcodes, isActive, showOnQuickPad, createdAt, updatedAt)
  kind               ProductKind @default(ITEM)
  stockUnit          StockUnit   @default(pcs)
  /// REC-004 portion definition (information only, not a unit conversion). All null = no portion.
  portionDescription String?     @db.VarChar(80)
  portionGrams       Int?
  portionPerPack     Int?

  recipe             Recipe?               @relation("RecipeDish")
  recipeLinesAsIngredient RecipeLine[]     @relation("RecipeIngredient")

  @@unique([tenantId, code])          // codes are unique across ALL products of a tenant (case-insensitive, see rule R-3)
  @@index([tenantId, kind])
}
```

Notes:

- An ingredient row is created with these values: `categoryId = <tenant's "Ingredients" category>`, `basePrice = 0` in the tenant currency, `taxMode = INCLUSIVE`, `barcodes = []`, `isActive = true`, `showOnQuickPad = false`, `nameTranslations = {}`, `imageUrl = null`.
  - The mock hard-codes `categoryId = 'cat_01INGREDIENTS'`. **Decision for backend:** auto-create one system category per tenant (e.g. code `INGREDIENTS`, hidden from POS) and use its id.
- Ingredients are never returned by POS location-product lists and are never sellable. Catalog and orders must reject `kind = INGREDIENT` (the catalog/orders doc enforces this).
- `PortionDefinition` (API) maps to `{ description: portionDescription, grams?: portionGrams, perPack?: portionPerPack }`. It is omitted when `portionDescription` is null.

### 3.2 Recipe

```prisma
model Recipe {
  id            String       @id               // ULID
  tenantId      String
  /// The dish (Product.kind = ITEM). One recipe per dish.
  productId     String
  isActive      Boolean                         // false = "paused": dish returns to finished-stock tracking
  note          String?      @db.VarChar(200)
  updatedAt     DateTime
  updatedById   String                          // TenantUser / User id
  updatedByName String                          // display name snapshot (API field `updatedBy`)
  lines         RecipeLine[]

  product       Product      @relation("RecipeDish", fields: [productId], references: [id])

  @@unique([tenantId, productId])
  @@index([tenantId, isActive])
}

model RecipeLine {
  id           String  @id                      // ULID
  tenantId     String
  recipeId     String
  ingredientId String                           // Product.kind = INGREDIENT
  /// Whole units of the ingredient per ONE serving, 1..100000.
  quantity     Int
  /// Preserves request order (it decides the tie-break for `limitedBy`, rule R-9).
  position     Int

  recipe       Recipe  @relation(fields: [recipeId], references: [id], onDelete: Cascade)
  ingredient   Product @relation("RecipeIngredient", fields: [ingredientId], references: [id])

  @@unique([recipeId, ingredientId])
  @@index([tenantId, ingredientId])
}
```

`PUT /recipes/:productId` **replaces** all lines: delete the existing lines and insert the new ones in request order, in one transaction.

### 3.3 Prepared items

```prisma
enum PreparedStoredStatus {      // stored; EXPIRED is DERIVED (rule R-14)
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

API mapping (`PreparedItem`):

- `source` = `{ kind: sourceKind, orderId?: sourceOrderId, orderNumber?: sourceOrderNumber }`. Optional keys are omitted when null.
- `status` = the derived status (rule R-14).
- `uses` = an array ordered by `at` ascending.
- `disposal` = `{ outcome, reason, quantity, by: disposedByName, at: disposedAt }`, present only when `status === 'DISPOSED'`.

### 3.4 Stock (owned by inventory, `11-inventory.md`)

- On hand = the sum of `StockMovement.quantity` for `(tenantId, productId, locationId)`.
- The minimum stock lives in `StockSetting (tenantId, productId, locationId, minStock)`.
- Status rule: `onHand <= 0 → OUT`; `minStock > 0 && onHand <= minStock → LOW`; otherwise `OK`.
- Movement types used by this module: `PRODUCTION_CONSUMPTION`, `WASTAGE`, `STAFF_MEAL`, `RETURN`, `SALE`.
- Reference kinds used: `ORDER`, `STAFF_MEAL`, `VOID`, `KOT_CANCEL`, `ADJUSTMENT`.

---

## 4. Endpoints

Every endpoint needs `Authorization: Bearer`. It also reads `X-Location-Id` (current location), `X-Device-Id` (for audit) and `Accept-Language`. None of the list endpoints in this module is paginated: they return plain arrays/objects, and the frontend depends on that.

Common TS shared by the endpoints:

```ts
type StockUnit = 'pcs' | 'portion' | 'pack';
type StockStatus = 'OK' | 'LOW' | 'OUT';
interface PortionDefinition {
  description: string;
  grams?: number;
  perPack?: number;
}
```

### 4.1 `GET /api/v1/ingredients` — REC-001 list

- Guards: `@RequireFeature('RECIPES')`, `@RequirePermission('production.manage')`.
- Query:

| Param        | Type              | Default          | Meaning                                                                                                                                             |
| ------------ | ----------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `locationId` | string \| `'all'` | current location | `all` = every location the user can access (in the order of the user's location list). Otherwise a single location (validated by `targetLocation`). |
| `search`     | string            | —                | Trimmed and lower-cased. Matches if `name` OR `code` contains it (case-insensitive substring).                                                      |

- Filter: products with `tenantId = ctx.tenantId AND kind = 'INGREDIENT'`. **Inactive ingredients are included.**
- Sort: `name` ascending (locale compare).
- Response `200`: `Ingredient[]`

```ts
interface IngredientLevel {
  locationId: string;
  onHand: number;
  minStock: number;
  status: StockStatus;
}
interface Ingredient {
  id: string;
  code: string;
  name: string;
  unit: StockUnit;
  portion?: PortionDefinition; // omitted when none
  isActive: boolean;
  /** Dishes with an ACTIVE recipe using it + bakery products whose production formula uses it (any formula). */
  usedIn: { productId: string; name: string }[];
  /** One entry per requested location. */
  levels: IngredientLevel[];
}
```

`usedIn` = the set union of the `productId`s of (a) active recipes (`isActive = true`) with a line for this ingredient, and (b) **all** production formulas (`14-bakery-production.md`) with a line for it. Each entry is `{productId, name: product.name}`. Order: recipes first, then formulas, de-duplicated.

`levels[i].minStock` = `StockSetting.minStock` or `0`. `status` follows the inventory rule.

Example (`?locationId=loc_01MAIN`, owner, seed):

```json
[
  {
    "id": "ing_01CHICKEN",
    "code": "I01",
    "name": "Chicken",
    "unit": "portion",
    "portion": { "description": "150 g boneless, curry cut", "grams": 150, "perPack": 6 },
    "isActive": true,
    "usedIn": [{ "productId": "prd_01R01", "name": "Chicken Rice & Curry" }],
    "levels": [{ "locationId": "loc_01MAIN", "onHand": 35, "minStock": 20, "status": "OK" }]
  },
  { "id": "ing_01EGG", "code": "I04", "name": "Egg", "unit": "pcs", "...": "..." }
]
```

Errors:

| Status | code                | When                                                                                                             |
| ------ | ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 401    | UNAUTHENTICATED     | no/invalid token                                                                                                 |
| 403    | FEATURE_NOT_ENABLED | tenant lacks `RECIPES` (`details.feature`)                                                                       |
| 403    | FORBIDDEN           | missing `production.manage` (`details.permission`), or location not allowed (`details.reason = LOCATION_ACCESS`) |
| 400    | VALIDATION_FAILED   | no `locationId` and no `X-Location-Id`                                                                           |

Side effects: none.

### 4.2 `GET /api/v1/ingredients/:id`

- Guards: as 4.1.
- Query: `locationId?` (single location only; `all` is not supported → 403).
- Lookup: a tenant product with `kind = INGREDIENT`. Otherwise **404 `NOT_FOUND`** ("Ingredient not found").
- Response `200`: an `Ingredient` with `levels` for exactly the target location.
- Errors: as 4.1 + 404.

### 4.3 `POST /api/v1/ingredients` — create

- Guards: as 4.1.
- Body (`IngredientRequest`):

```ts
interface IngredientRequest {
  code: string;
  name: string;
  unit: StockUnit;
  portion?: PortionDefinition | null;
  /** Low-stock minimum at `locationId` (default: current location). */
  minStock?: number;
  locationId?: string;
}
```

zod (`ingredientSchema`). The messages are i18n keys:

| Field        | Rule                                                                                                                              | Error key                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `code`       | string, trim, min 1, max 20, **transformed to UPPERCASE**                                                                         | `validation.required` (min)                |
| `name`       | string, trim, min 2, max 60                                                                                                       | `validation.nameMin`, `validation.nameMax` |
| `unit`       | enum `pcs \| portion \| pack`                                                                                                     | zod default                                |
| `portion`    | `null \| undefined \| { description: trim min1 max80 (validation.required); grams?: int 1..100000; perPack?: int 1..10000 }`      |                                            |
| `minStock`   | optional; number (`validation.quantityRequired`), int (`validation.wholeUnits`), ≥ 0 (`validation.quantityNotNegative`), ≤ 100000 |                                            |
| `locationId` | optional string min 1                                                                                                             |                                            |

Processing order:

1. Validate the body. Failure → 400 `VALIDATION_FAILED` with `details.fieldErrors` (`{ "<dot.path>": "<i18nKey>" }`).
2. `locationId = body.locationId ?? currentLocation ?? firstAllowedLocation`. Then check location access (403 `FORBIDDEN` `LOCATION_ACCESS`).
3. **Code uniqueness** across **all products of the tenant** (any kind), case-insensitive. Clash → **400 `VALIDATION_FAILED`** `fieldErrors: { code: "validation.codeTaken" }`.
4. **Name uniqueness among ingredients**: `trim().toLowerCase()` equality against the tenant's other ingredients. Clash → **400 `VALIDATION_FAILED`** `fieldErrors: { name: "validation.ingredientTaken" }` (QA REC-001).
5. Insert the `Product` (section 3.1 defaults, `kind = INGREDIENT`, `stockUnit = unit`, portion fields).
6. **Always** upsert `StockSetting(productId, locationId).minStock = body.minStock ?? 0`, so the ingredient is tracked at that location before any movement.
7. Audit (see below).

- Response **201**: an `Ingredient` with `levels` for `locationId` only, `usedIn: []`.

```json
{
  "id": "ing_01J…",
  "code": "I05",
  "name": "Coconut milk",
  "unit": "portion",
  "portion": { "description": "100 ml", "perPack": 4 },
  "isActive": true,
  "usedIn": [],
  "levels": [{ "locationId": "loc_01MAIN", "onHand": 0, "minStock": 5, "status": "OUT" }]
}
```

- Audit: `action = "recipes.ingredient.create"`, `entity = "ingredient"`, `entityId = product.id`, `entityLabel = "<CODE> <name>"`, `before = null`, `after = <product row>`.
- Transaction: steps 5–7 in one transaction.

Errors: 401/403 as 4.1; 400 `VALIDATION_FAILED` (schema, `codeTaken`, `ingredientTaken`).

### 4.4 `PATCH /api/v1/ingredients/:id` — update

- Guards: as 4.1.
- Body: the **same full `IngredientRequest` schema** as create. `code`, `name` and `unit` are required even though the method is PATCH.
- Processing:
  1. Look up the ingredient → 404 `NOT_FOUND`.
  2. Validate the body → 400.
  3. Resolve `locationId` as in create, then check access.
  4. Code unique across the tenant's other products (case-insensitive) → 400 `{ code: "validation.codeTaken" }`.
  5. Name unique among the other ingredients (trim, case-insensitive) → 400 `{ name: "validation.ingredientTaken" }`.
  6. Update `code`, `name`, `stockUnit`, `updatedAt`. Portion: an object **replaces** it, `null` **clears** it, an omitted (`undefined`) value **keeps** it.
  7. Only if `minStock !== undefined`: upsert `StockSetting(id, locationId).minStock`.
  8. Audit: `recipes.ingredient.update`, entity `ingredient`, label `"<CODE> <name>"`, `before = old row`, `after = new row`.
- `isActive` **cannot** be changed through this endpoint (it is not in the schema). **Decision for backend:** ingredients are deactivated via the catalog product endpoints (if at all). The mock offers no way to deactivate them.
- Response `200`: an `Ingredient` with `levels` for `locationId`.

### 4.5 `GET /api/v1/recipes` — REC-002 list

- Guards: `RECIPES` + `production.manage`.
- Query: `locationId?` (single; `targetLocation`).
- Response `200`:

```ts
interface RecipeLineDetail {
  ingredientId: string;
  quantity: number;
  code: string;
  name: string;
  unit: StockUnit;
  /** Raw ledger on hand at the location (may be negative). */
  onHand: number;
}
interface RecipeAvailability {
  locationId: string;
  canMake: number; // fromIngredients + prepared
  fromIngredients: number; // rule R-9
  prepared: number; // rule R-10
  limitedBy: { ingredientId: string; name: string } | null;
}
interface Recipe {
  productId: string;
  productCode: string;
  productName: string;
  isActive: boolean;
  note?: string;
  lines: RecipeLineDetail[]; // in stored order (position)
  availability: RecipeAvailability;
  updatedAt: string;
  updatedBy: string;
}
interface RecipeListResponse {
  recipes: Recipe[];
  /** Sellable items with no recipe (tracked as finished stock). */
  withoutRecipe: { productId: string; code: string; name: string }[];
}
```

- `recipes`: all tenant recipes, active and paused. Sort: active first, then `productName` ascending.
- `withoutRecipe`: tenant products where `kind != INGREDIENT`, `isActive = true`, the product is **enabled at the target location** (location-product row `enabled = true`), and **no recipe row exists** (paused recipes count as "has a recipe"). Sort: `code` ascending.
- Availability is computed at the target location (rules R-9, R-10) even for paused recipes.

Example (seed, Main):

```json
{
  "recipes": [
    {
      "productId": "prd_01R01",
      "productCode": "R01",
      "productName": "Chicken Rice & Curry",
      "isActive": true,
      "note": "One chicken portion per plate.",
      "lines": [
        {
          "ingredientId": "ing_01RICE",
          "quantity": 1,
          "code": "I02",
          "name": "Rice",
          "unit": "portion",
          "onHand": 60
        },
        {
          "ingredientId": "ing_01CHICKEN",
          "quantity": 1,
          "code": "I01",
          "name": "Chicken",
          "unit": "portion",
          "onHand": 35
        },
        {
          "ingredientId": "ing_01VEG",
          "quantity": 1,
          "code": "I03",
          "name": "Vegetables",
          "unit": "portion",
          "onHand": 40
        }
      ],
      "availability": {
        "locationId": "loc_01MAIN",
        "canMake": 36,
        "fromIngredients": 35,
        "prepared": 1,
        "limitedBy": { "ingredientId": "ing_01CHICKEN", "name": "Chicken" }
      },
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "updatedBy": "Nirmala Rajan"
    }
  ],
  "withoutRecipe": [{ "productId": "prd_01…", "code": "B01", "name": "Chocolate Cake (slice)" }]
}
```

Errors: 401, 403 (feature/permission/location), 400 (no location).

### 4.6 `GET /api/v1/recipes/:productId`

- Guards: as 4.5. Query: `locationId?`.
- `requireDish(productId)`: the tenant product must exist and `kind != INGREDIENT`. Otherwise **404 `NOT_FOUND`** "Menu item not found".
- No recipe row → **404 `NOT_FOUND`** "No recipe yet".
- Response `200`: `Recipe` (as 4.5).

### 4.7 `PUT /api/v1/recipes/:productId` — REC-003 create or replace

- Guards: as 4.5. Query: `locationId?`. It is used **only** to compute `availability` in the response, but it is still validated by `targetLocation` (so a location is required: query or header).
- Body:

```ts
interface SaveRecipeRequest {
  lines: { ingredientId: string; quantity: number }[];
  isActive: boolean;
  note?: string;
}
```

zod (`recipeSchema`):

| Field                   | Rule                                                                                                                 | Error key                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `lines`                 | array, **min 1**                                                                                                     | `validation.recipeEmpty` (path `lines`) |
| `lines[i].ingredientId` | string min 1                                                                                                         | `validation.itemRequired`               |
| `lines[i].quantity`     | number (`validation.quantityRequired`), int (`validation.wholeUnits`), ≥ 1 (`validation.quantityPositive`), ≤ 100000 |                                         |
| (superRefine)           | an ingredient appears more than once → issue at `lines.<i>.ingredientId` for the 2nd+ occurrence                     | `validation.ingredientTwice`            |
| `isActive`              | boolean                                                                                                              |                                         |
| `note`                  | optional, trim, max 200                                                                                              |                                         |

Processing order:

1. `targetLocation` (400/403).
2. `requireDish(productId)` → 404 "Menu item not found".
3. Validate the body → 400.
4. Every `ingredientId` must be a tenant product with `kind = INGREDIENT`. The first unknown one → 400 `fieldErrors: { "lines.<i>.ingredientId": "validation.itemRequired" }`. (The mock does **not** check the ingredient's `isActive`. **Decision for backend:** also reject inactive ingredients with the same error.)
5. Upsert the recipe: `isActive`, `note` (an omitted or empty note clears it), `updatedAt = now`, `updatedById/Name = current user`. Replace the lines in request order.
6. Audit: `action = existed ? "recipes.recipe.update" : "recipes.recipe.create"`, `entity = "recipe"`, `entityId = productId`, `entityLabel = "<dish name>: <ingName> <qty>, <ingName> <qty>…"` with the suffix `" (paused)"` when `isActive = false`, `before = old recipe or null`, `after = new recipe`.

- Response: **201** when created, **200** when replaced, body `Recipe`.
- Side effects:
  - Activating a recipe makes the dish made-to-order at once. Its finished-stock movements stay in the ledger but are hidden from inventory lists (A-256; inventory excludes made-to-order dishes from tracked pairs, see `11-inventory.md`).
  - Pausing returns the dish to finished-stock tracking.
- Transaction: step 5 and the audit in one transaction.

Errors: 401, 403, 400 (location, schema, unknown ingredient), 404.

### 4.8 `GET /api/v1/recipe-planning` — REC-004

- Guards: as 4.5. Query: `locationId?`.
- Response `200`:

```ts
interface RecipePlanning {
  locationId: string;
  dishes: {
    productId: string;
    code: string;
    name: string;
    /** Paid servings per day over the last 30 days (rounded up). */
    averageDaily: number;
    lines: { ingredientId: string; quantity: number }[];
  }[];
  ingredients: {
    id: string;
    code: string;
    name: string;
    unit: StockUnit;
    onHand: number;
    minStock: number;
    portion?: PortionDefinition;
  }[];
}
```

Algorithm:

- `since = now − 30 × 24 h` (a rolling instant, not a calendar boundary).
- `sold[productId]` = Σ `line.quantity` over orders with `tenantId`, `locationId = target`, `status = 'PAID'`, and `(paidAt ?? createdAt) >= since`. Voided, cancelled and open orders are excluded because their status is not `PAID`.
- `dishes` = every **active** recipe of the tenant (not filtered by location), with `averageDaily = ceil(sold[productId] / 30)`.
- `ingredients` = tenant ingredients used by at least one **active** recipe, with `onHand` (raw) and `minStock` at the target location, and `portion` when set. Ingredients keep the tenant's product order. **Decision for backend:** sort by `name`.
- The client computes need = averageDaily × qty, compares it with on hand, and suggests a purchase quantity (A-258). The server does no arithmetic beyond this.

### 4.9 `GET /api/v1/prepared-items` — REC-005 queue

- Guards: `RECIPES` + (`production.manage` OR `kot.manage`).
- Query:

| Param        | Type                                       | Meaning                                                             |
| ------------ | ------------------------------------------ | ------------------------------------------------------------------- |
| `locationId` | string                                     | Default: current location (`targetLocation`).                       |
| `status`     | `AVAILABLE \| EXPIRED \| USED \| DISPOSED` | Filter on the **derived** status. An unknown value matches nothing. |

- Response `200`: `PreparedItem[]`, sorted by `preparedAt` **descending** (newest first).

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

Example:

```json
[
  {
    "id": "prep_seed_1",
    "productId": "prd_01R01",
    "productName": "Chicken Rice & Curry",
    "locationId": "loc_01MAIN",
    "quantity": 1,
    "remaining": 1,
    "source": { "kind": "KOT_CANCEL", "orderNumber": "Table T4" },
    "note": "Guest left before it was served",
    "status": "AVAILABLE",
    "preparedAt": "2026-10-15T07:00:00.000Z",
    "preparedBy": "Suresh Kumar",
    "expiresAt": "2026-10-15T11:00:00.000Z",
    "uses": []
  }
]
```

### 4.10 `POST /api/v1/prepared-items` — "made extra"

- Guards: as 4.9.
- Query: `locationId?`. The client never sends it, so the current location is used.
- Body:

```ts
interface CreatePreparedItemRequest {
  productId: string;
  quantity: number;
  /** Hours until it must be sold (default 4). */
  shelfLifeHours?: number;
  note?: string;
}
```

zod (`preparedItemSchema`):

| Field            | Rule                                                                                                                  | Error key                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `productId`      | string min 1                                                                                                          | `validation.itemRequired` |
| `quantity`       | number (`validation.quantityRequired`), int (`validation.wholeUnits`), ≥ 1 (`validation.quantityPositive`), **≤ 100** |                           |
| `shelfLifeHours` | optional int 1..48                                                                                                    |                           |
| `note`           | optional, trim, max 120                                                                                               |                           |

Processing order:

1. `targetLocation`.
2. Validate the body.
3. `requireDish(productId)` → 404 "Menu item not found".
4. If the dish has an **active** recipe:
   a. `assertInStock(location, lines.map(l => ({ productId: l.ingredientId, quantity: l.quantity × body.quantity })))`. Shortage → **409 `CONFLICT`** `details = { reason: "OUT_OF_STOCK", items: [{ productId, name, onHand: max(onHand,0) }] }`.
   b. For each recipe line, post a `PRODUCTION_CONSUMPTION` movement of `−(l.quantity × body.quantity)` with reference `{ kind: "ADJUSTMENT", id: null, number: "Prepared queue" }` and note `"<dish name> ×<qty> made extra"`.
5. If there is no active recipe, **no stock moves**: the finished plate is still in finished stock until it is sold or disposed of.
6. Create the `PreparedItem`: `quantity = remaining = body.quantity`, `source.kind = MANUAL`, `status = AVAILABLE`, `preparedAt = now`, `expiresAt = now + (shelfLifeHours ?? 4) h`, `preparedBy = current user display name`, `productName` = snapshot.
7. Audit: `recipes.prepared.create`, entity `prepared-item`, `entityId = item.id`, label `"<dish> ×<qty> ready at <location name>"`, `before = null`, `after = PreparedItem view`.

- Response **201**: `PreparedItem`.
- Transaction: steps 4–7 atomic.

Errors: 401, 403, 400 (location/schema), 404, 409 `OUT_OF_STOCK`.

### 4.11 `POST /api/v1/prepared-items/:id/dispose`

- Guards: as 4.9.
- Body:

```ts
interface DisposePreparedItemRequest {
  outcome: 'WASTAGE' | 'STAFF_MEAL' | 'DISPOSED' | 'OTHER';
  reason: string;
}
```

zod (`disposePreparedSchema`): `outcome` enum; `reason` trim, min 3 (`validation.disposeReasonRequired`), max 200.

Processing order (the state check comes **before** body validation):

1. Look up a tenant item → 404 "Prepared item not found". Then check access to `item.locationId` → 403 `FORBIDDEN` `LOCATION_ACCESS`.
2. If the **stored** status is not `AVAILABLE`, or `remaining <= 0` → **409 `CONFLICT`**, message `"Prepared item is <STATUS>"`, `details = { status: <stored status> }`.
   - Note: the details carry no `reason` key. **Decision for backend:** add `reason: "INVALID_STATE"` alongside `status`.
   - Expired items have stored status `AVAILABLE`, so they **can** be disposed. Non-expired `AVAILABLE` items can be disposed too.
3. Validate the body → 400.
4. If the dish **has no active recipe**: post one movement for the plate, `type = outcome === 'STAFF_MEAL' ? 'STAFF_MEAL' : 'WASTAGE'`, `quantity = −remaining`, reference `{ kind: "ADJUSTMENT", id: item.id, number: "Prepared queue" }`, note `"Prepared item <outcome lower-cased, first '_' → ' '>: <reason>"` (e.g. `"Prepared item staff meal: End of lunch"`). This is a non-SALE movement, so if it would take on hand below 0 the ledger throws **409 `CONFLICT`** `reason: "INSUFFICIENT_STOCK"` (see `11-inventory.md`).
   - If the dish **has** an active recipe, **no stock moves**: the ingredients were used when it was cooked (A-259).
5. Update: `status = DISPOSED`, `disposal = { outcome, reason, quantity: <remaining before>, by: user display name, at: now }`, `remaining = 0`.
6. Audit: `recipes.prepared.dispose`, entity `prepared-item`, label `"<productName> ×<remaining> · <OUTCOME> · <reason>"`, `before = view before`, `after = view after`.

- Response `200`: `PreparedItem` (`status: "DISPOSED"`).
- No PIN is required (A-259 says "with a reason (audited)").

Errors: 401, 403, 404, 409 (state / insufficient stock), 400.

---

## 5. Business rules

- **R-1 (A-255)** Ingredients are `Product` rows with `kind = INGREDIENT` on the same ledger. They are received on POs, adjusted and counted in inventory, and alerted when low. They are never sold and never shown on the POS or catalog sell lists.
- **R-2** Ingredient **name** is unique per tenant among ingredients (trim + case-insensitive), on create and on edit (QA REC-001). Error: `fieldErrors.name = validation.ingredientTaken`.
- **R-3** Ingredient **code** is upper-cased on input and unique per tenant across all products (case-insensitive). Error: `fieldErrors.code = validation.codeTaken`.
- **R-4** Creating an ingredient always writes a `StockSetting` at the target location (minStock default 0), so it is "tracked" there before it ever moves (`11-inventory.md` tracked-pairs rule).
- **R-5 (A-255)** One recipe per dish. A recipe line is whole units per **one serving**. Each ingredient appears at most once, and there is at least one line.
- **R-6 (A-256)** A dish with an **active** recipe is made to order: it has no finished stock, and inventory lists hide it (its earlier finished movements stay in the ledger). A **paused** recipe puts the dish back on finished-stock tracking.
- **R-7 (A-256)** The POS shows and blocks a made-to-order dish by its "can make" figure. At 0 it cannot be sold, and there is no override.
- **R-8 (A-256)** Sale checks **sum ingredient needs across all lines and all dishes** of the order, so dishes sharing an ingredient cannot oversell it. Error 409 `OUT_OF_STOCK` names the **ingredient**.
- **R-9 Servings from ingredients** (`fromIngredients`, `limitedBy`), per location:
  ```
  fromIngredients = +∞; limitedBy = null
  for line in recipe.lines (stored order):
      have = max(0, onHand(line.ingredientId, location))
      servings = floor(have / line.quantity)
      if servings < fromIngredients:          // strict: on a tie the EARLIER line wins
          fromIngredients = servings
          limitedBy = { ingredientId, name }
  if fromIngredients == +∞: fromIngredients = 0   // no lines
  ```
- **R-10 Prepared units counted** = Σ `remaining` of prepared items with the same tenant, product and location, stored `status = AVAILABLE`, `remaining > 0`, and **not expired** (`expiresAt > now`).
- **R-11** `canMake = fromIngredients + prepared`.
- **R-12 (A-257)** Ingredients leave stock **at payment**, not when the order is saved. The movement is `PRODUCTION_CONSUMPTION` per ingredient, referencing the order (`{kind: ORDER, id, number}`), with note `"<dish name> ×<servings cooked>"`.
- **R-13 (A-259)** A sale (or staff meal) of any product uses the location's usable prepared plates for that product **first, oldest `preparedAt` first (FIFO)**, and records the use on each plate (`uses[]`). When `remaining` reaches 0, the plate's stored status becomes `USED`.
- **R-14 (A-259)** **Derived status**: `EXPIRED` if the stored status is `AVAILABLE` and `expiresAt <= now`; otherwise the stored status. EXPIRED is never stored. Expired plates cannot be sold (R-10 excludes them) but can be disposed of.
- **R-15 (A-259)** Default shelf life is **4 hours** (`DEFAULT_SHELF_LIFE_HOURS = 4`). "Made extra" can set 1–48 h. KOT-cancel resale plates always get 4 h.
- **R-16 (A-259)** Disposal outcomes: `WASTAGE | STAFF_MEAL | DISPOSED | OTHER`, with a reason of at least 3 characters, audited.
  - Recipe dish: **no stock movement**, because the ingredients were already used.
  - Non-recipe item: `STAFF_MEAL` posts a `STAFF_MEAL` movement; every other outcome posts `WASTAGE`, for `−remaining`.
- **R-17 (A-257)** **Void** of a paid order: every `PRODUCTION_CONSUMPTION` movement that referenced the order comes back as `RETURN`, grouped per (ingredient, location), with reference `{kind: VOID, id: orderId, number: orderNumber}` and note `"Invoice voided — ingredients back"`. Prepared plates used by the order are **not** re-queued. Non-recipe lines are returned by the orders module (`RETURN`, ref VOID).
- **R-18 (A-257)** A **refund/return** does **not** return ingredients (cooked food never goes back into ingredients).
- **R-19 (A-246, A-259) KOT cancel after cooking (SCN-004)**, per disposition:
  - `NOT_PREPARED`: nothing moves.
  - `WASTAGE` / `STAFF_MEAL`:
    - Recipe dish: ingredients × qty are posted under that movement type, with reference `{kind: KOT_CANCEL, id: orderId, number: orderNumber}` and note `"<name> ×<qty> cancelled after cooking"`.
    - Other item: the product itself is posted under that type, `−qty`, note `"Cancelled after sending to the kitchen"`.
  - `RESALE`:
    - Recipe dish: ingredients are consumed (`PRODUCTION_CONSUMPTION`, ref KOT_CANCEL, note `"<name> ×<qty> cooked, kept for resale"`), then a prepared item is created.
    - Other item: no movement; a prepared item is created (it stays in finished stock until sold).
    - In both cases the prepared item has `source = {KOT_CANCEL, orderId, orderNumber}` and a 4 h shelf life.
- **R-20 (A-257, A-284)** Staff meals use the same path as a sale (prepared plates first, then ingredients), but post `STAFF_MEAL` instead of `PRODUCTION_CONSUMPTION`/`SALE`, with reference `{kind: STAFF_MEAL, id: mealId, number: SML-…}`.
- **R-21 (A-258)** The portion definition is information only. There are no unit conversions.
- **R-22** Planning's `averageDaily` = `ceil(Σ paid servings in the last 30 days at the location / 30)`.
- **R-23** The audit actor is the signed-in user. None of the REC writes need a PIN.

---

## 6. State machines

### 6.1 Prepared item

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE: create (made extra / KOT cancel RESALE)
    AVAILABLE --> USED: sale / staff meal takes the last unit
    AVAILABLE --> EXPIRED: now >= expiresAt (derived, not stored)
    AVAILABLE --> DISPOSED: dispose
    EXPIRED --> DISPOSED: dispose
    USED --> [*]
    DISPOSED --> [*]
```

| From (derived)      | Event                                | To                                | Stock effect                                                     |
| ------------------- | ------------------------------------ | --------------------------------- | ---------------------------------------------------------------- |
| —                   | `POST /prepared-items` (recipe dish) | AVAILABLE                         | ingredients `PRODUCTION_CONSUMPTION`                             |
| —                   | `POST /prepared-items` (non-recipe)  | AVAILABLE                         | none                                                             |
| —                   | KOT cancel `RESALE`                  | AVAILABLE                         | recipe: ingredients `PRODUCTION_CONSUMPTION`; other: none        |
| AVAILABLE           | sale/staff meal takes units (FIFO)   | AVAILABLE (remaining > 0) or USED | handled by the sale (rule R-13)                                  |
| AVAILABLE / EXPIRED | dispose                              | DISPOSED                          | recipe: none; other: `WASTAGE` or `STAFF_MEAL` −remaining        |
| USED / DISPOSED     | dispose                              | —                                 | **409 CONFLICT** `details.status`                                |
| EXPIRED             | sale                                 | —                                 | not usable; the sale falls through to ingredients/finished stock |

### 6.2 Recipe

`isActive` true (made to order) ⇄ false (paused, finished-stock tracking). Every `PUT` sets the flag. There is no delete endpoint.

---

## 7. Sensitive actions used

None. All REC writes are audited but require no employee PIN. (Callers in other modules, such as a POS item cancel with disposition, carry their own sensitive actions.)

---

## 8. Acceptance tests

Seed context: tenant `ten_01PILOT` has the `RECIPES` feature. Main (`loc_01MAIN`) holds ingredients Chicken I01 = 35 (min 20), Rice I02 = 60 (30), Vegetables I03 = 40 (15), Egg I04 = 30 (12). Recipes:

- R01 Chicken Rice & Curry = rice 1, chicken 1, veg 1
- R04 Egg Fried Rice = rice 1, egg 2, veg 1
- R02 Vegetable Rice & Curry = rice 1, veg 2

Prepared plates: `prep_seed_1` (R01 ×1, available, expires in 3 h), `prep_seed_2` (R04 ×1, expired 2 h ago), `prep_seed_3` (R01, DISPOSED). Tenant `ten_02GROCERY` lacks `RECIPES`.

**AT-REC-01 "can make" from the scarcest ingredient plus prepared plates**

- Given the owner at Main,
- When `GET /ingredients?locationId=loc_01MAIN` is filtered to codes starting with `I`,
- Then the result is, in order, `[I01 35 OK, I04 30 OK, I02 60 OK, I03 40 OK]` (sorted by name: Chicken, Egg, Rice, Vegetables), and Chicken `usedIn` = `["Chicken Rice & Curry"]`.
- And `GET /ingredients?locationId=loc_01BAKERY` → flour (`M01`) `usedIn` contains "Sandwich Bread (450g)" (production formulas count).
- And R01 availability = `{canMake: 36, fromIngredients: 35, prepared: 1, limitedBy.name: "Chicken"}`.
- And R04 availability = `{canMake: 15, prepared: 0, limitedBy.name: "Egg"}` (its prepared plate is expired).
- And the POS location product R01 has `stock = {onHand: 36, madeToOrder: true, prepared: 1}`.
- And the inventory list does not contain R01 but does contain I01.
- And the POS location products never contain I01.

**AT-REC-02 create/edit ingredient with portion and minimum**

- Given the manager,
- When `POST /ingredients {code:"i05", name:"Coconut milk", unit:"portion", portion:{description:"100 ml", perPack:4}, minStock:5, locationId:"loc_01MAIN"}`,
- Then 201 `{code:"I05", levels:[{onHand:0, minStock:5, status:"OUT"}]}`.
- When `POST` with code `I05` again → 400 `VALIDATION_FAILED`.
- When `PATCH /ingredients/:id` with portion description `"120 ml"` → `portion.description = "120 ml"`.
- When `POST {code:"I09", name:" chicken "}` → 400 `fieldErrors.name = "validation.ingredientTaken"`.
- When `PATCH` the new ingredient with `name:"CHICKEN"` → 400 `fieldErrors.name = "validation.ingredientTaken"`.

**AT-REC-03 prepared plate first, then ingredients; a void puts them back**

- Given a cashier,
- When the cashier creates and pays an order for R01 ×2 (cash),
- Then (as the owner) Chicken/Rice/Veg on hand = 34/59/39, and the cashier gets 403 on `GET /ingredients`.
- And the newest Chicken `PRODUCTION_CONSUMPTION` movement = `{quantity:-1, reference:{kind:"ORDER", number:<order number>}}`.
- And there is no `SALE` movement for `prd_01R01` with that order number.
- And `prep_seed_1` = `{status:"USED", remaining:0, uses:[{orderNumber:<n>, quantity:1}]}`.
- When the cashier voids the order with PIN 2222 (`pos.invoice.void`, `DUPLICATE_SALE`),
- Then Chicken/Rice/Veg = 35/60/40 (the cooked plate's ingredients come back; the prepared plate is not re-queued).

**AT-REC-04 shared ingredients summed; can't make → blocked; pause; duplicate line**

- Given a cashier,
- When the cashier creates an order with R01 ×25 + R02 ×9,
- Then 409 `CONFLICT` `{reason:"OUT_OF_STOCK", items:[{name:"Vegetables", onHand:40}]}` ((25−1 prepared) + 9×2 = 42 > 40).
- When the owner saves R01 = rice 1 + chicken 100 (active),
- Then the R01 tile stock = `{onHand:1, prepared:1}`.
- When the cashier sells R01 ×1,
- Then the tile = `{onHand:0, status:"OUT"}`, and a new order for R01 ×1 → 409 `CONFLICT` with `items[0].name = "Chicken"`.
- When the owner saves R01 `{lines:[rice 1], isActive:false}`,
- Then the tile's `stock.madeToOrder` is undefined.
- When the owner saves R01 = rice 1, chicken 1, veg 1 (active),
- Then `canMake = 35`.
- When a recipe has RICE twice → 400 `VALIDATION_FAILED`.

**AT-REC-05 Resell queues the cooked plate; the next order uses it without cooking**

- Given a waiter with a DINE_IN order R01 ×1 on table `tbl_T6`, sent to the kitchen,
- When the waiter cancels the line qty 1 with disposition `RESALE` (PIN 2222, `pos.item.remove`, `CUSTOMER_CANCELLED`),
- Then the kitchen user (`GET /prepared-items?locationId=loc_01MAIN&status=AVAILABLE`) sees an item `{productName:"Chicken Rice & Curry", remaining:1, source:{kind:"KOT_CANCEL", orderNumber:<order number>}}`.
- And the kitchen user gets 403 `FORBIDDEN` on `GET /recipes`.
- When the cashier then pays an order for R01 ×2,
- Then Chicken on hand is unchanged (both plates came from the queue: the seed plate first, then the new one), and the new plate = `{status:"USED", uses:[{orderNumber:<paid number>}]}`.

**AT-REC-06 dispose expired plate**

- Given the kitchen user,
- When `GET /prepared-items?status=EXPIRED`,
- Then the first item = `{id:"prep_seed_2", productName:"Egg Fried Rice"}`.
- When dispose `{outcome:"WASTAGE", reason:""}` → 400 `VALIDATION_FAILED`.
- When dispose `{outcome:"WASTAGE", reason:"Past its time"}` → 200 `{status:"DISPOSED", remaining:0, disposal:{outcome:"WASTAGE", quantity:1, by:"Arun Selvam"}}`.
- When disposed again → 409 `CONFLICT`.
- And the owner's audit list for entity `prepared-item`, entityId `prep_seed_2` → newest action `recipes.prepared.dispose`.

**AT-REC-07 made extra uses ingredients**

- Given the owner,
- When `POST /prepared-items {productId:"prd_01R04", quantity:2}`,
- Then 201 `{status:"AVAILABLE", remaining:2, source:{kind:"MANUAL"}}`, Egg on hand drops by 4, and the R04 tile has `stock.prepared = 2`.

**AT-REC-08 gating**

- A cashier gets 403 `FORBIDDEN` on `GET /recipes` and on `GET /prepared-items`.
- The grocery owner (`loc_02TOWN`) gets 403 `FEATURE_NOT_ENABLED` on `GET /ingredients`.

Additional tests the backend must add (derived from the handlers):

- **AT-REC-09** `GET /recipes/:id` for an ingredient id → 404. For a dish with no recipe → 404 "No recipe yet".
- **AT-REC-10** `PUT /recipes/:id` returns 201 the first time and 200 after that. The audit actions are `recipes.recipe.create`, then `recipes.recipe.update`.
- **AT-REC-11** `PUT /recipes/:id` with an unknown ingredient → 400 `fieldErrors["lines.0.ingredientId"] = "validation.itemRequired"`.
- **AT-REC-12** `POST /prepared-items` for a recipe dish without enough ingredients → 409 `OUT_OF_STOCK` and nothing created.
- **AT-REC-13** Disposing a **non-recipe** plate with `STAFF_MEAL` posts a `STAFF_MEAL` movement of `−remaining`. With `OTHER`, it posts `WASTAGE`.
- **AT-REC-14** `GET /recipe-planning`: `averageDaily = ceil(paidServings30d / 30)`. Only active recipes are listed, and only ingredients they use.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/recipes/
  recipes.module.ts
  ingredients.controller.ts        // /ingredients
  recipes.controller.ts            // /recipes, /recipe-planning
  prepared-items.controller.ts     // /prepared-items
  ingredients.service.ts
  recipes.service.ts
  prepared-items.service.ts
  recipe-stock.service.ts          // exported: used by orders, staff-meals, catalog
  dto/ingredient.dto.ts            // zod schemas ported verbatim from fe-reference/validation/recipes.ts
  dto/recipe.dto.ts
  dto/prepared-item.dto.ts
  mappers/recipe.mapper.ts         // Recipe/Ingredient/PreparedItem view builders
```

Dependencies:

- `PrismaService`
- `InventoryService` (`postMovement`, `assertInStock`, `onHandIndex`/`onHandMany`, `minStockOf`, `statusOf`), from `11-inventory.md`
- `AuditService`
- `LocationAccessService` (`targetLocation`, `requireLocationAccess`), from `03-access-control.md`
- `ProductionFormulaRepository` (read-only, for `usedIn`), from `14-bakery-production.md`

`RecipeStockService` is exported for the `orders`, `staff` and `catalog` modules.

Use one shared `PrismaClient` transaction (`tx`) per request for every write. `InventoryService.postMovement(tx, …)` must compute `balanceAfter` inside the same tx and lock per (product, location) as `11-inventory.md` describes.

### 9.2 Ported algorithms (TypeScript)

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

/** R-9..R-11 */
function availabilityOf(
  recipe: { productId: string; lines: { ingredientId: string; quantity: number; name: string }[] },
  onHand: (ingredientId: string) => number,
  prepared: number,
  locationId: string,
) {
  let fromIngredients = Number.POSITIVE_INFINITY;
  let limitedBy: { ingredientId: string; name: string } | null = null;
  for (const l of recipe.lines) {
    // stored order (position asc)
    const have = Math.max(0, onHand(l.ingredientId));
    const servings = Math.floor(have / l.quantity);
    if (servings < fromIngredients) {
      fromIngredients = servings;
      limitedBy = { ingredientId: l.ingredientId, name: l.name };
    }
  }
  if (!Number.isFinite(fromIngredients)) fromIngredients = 0;
  return { locationId, canMake: fromIngredients + prepared, fromIngredients, prepared, limitedBy };
}
```

### 9.3 `RecipeStockService` public API (called by other modules)

```ts
interface SaleLine {
  productId: string;
  name: string;
  quantity: number;
}

class RecipeStockService {
  /**
   * POS tile stock (catalog location-products). Active recipe → "can make"; otherwise finished stock
   * plus prepared units (badge).
   */
  async stockForSale(
    tx,
    tenantId,
    productId,
    locationId,
    finished: LocationStock,
  ): Promise<LocationStock> {
    const recipe = await this.activeRecipe(tx, tenantId, productId);
    const prepared = await preparedCount(tx, tenantId, productId, locationId);
    if (!recipe) return { ...finished, ...(prepared ? { prepared } : {}) };
    const a = availabilityOf(recipe, (id) => onHandAt(id), prepared, locationId);
    return {
      onHand: a.canMake,
      minStock: 0,
      unit: 'portion',
      status: a.canMake <= 0 ? 'OUT' : 'OK',
      madeToOrder: true,
      ...(a.prepared ? { prepared: a.prepared } : {}),
      ...(a.limitedBy ? { limitedBy: a.limitedBy.name } : {}),
    };
  }

  /**
   * Replaces assertInStock for sales (order create, order update, pay, staff meal).
   * Sum quantities per product; recipe dishes become ingredient needs AFTER prepared units.
   */
  async assertCanSell(tx, tenantId, locationId, lines: { productId: string; quantity: number }[]) {
    const wanted = new Map<string, number>();
    for (const l of lines) wanted.set(l.productId, (wanted.get(l.productId) ?? 0) + l.quantity);
    const plain: { productId: string; quantity: number }[] = [];
    for (const [productId, quantity] of wanted) {
      const recipe = await this.activeRecipe(tx, tenantId, productId);
      if (!recipe) {
        plain.push({ productId, quantity });
        continue;
      }
      const toMake = Math.max(
        0,
        quantity - (await preparedCount(tx, tenantId, productId, locationId)),
      );
      if (toMake > 0)
        for (const r of recipe.lines)
          plain.push({ productId: r.ingredientId, quantity: toMake * r.quantity });
    }
    await this.inventory.assertInStock(tx, tenantId, locationId, plain); // sums per product; 409 OUT_OF_STOCK
  }

  /**
   * At payment (orders) or staff meal (staff). For each line with quantity > 0:
   *  1) take prepared plates FIFO (record PreparedItemUse; remaining 0 → USED)
   *  2) recipe dish: consume ingredients for (quantity − fromPrepared) servings
   *     type = staff meal ? STAFF_MEAL : PRODUCTION_CONSUMPTION, note "<name> ×<n>"
   *     non-recipe: post -quantity as SALE (or STAFF_MEAL), note "<k> from the prepared queue" if k>0
   */
  async postSaleStock(
    tx,
    ctx,
    doc: { id: string; number: string; locationId: string; lines: SaleLine[] },
    as: { type: 'SALE' | 'STAFF_MEAL'; kind: 'ORDER' | 'STAFF_MEAL' } = {
      type: 'SALE',
      kind: 'ORDER',
    },
  ) {
    const reference = { kind: as.kind, id: doc.id, number: doc.number };
    for (const l of doc.lines.filter((x) => x.quantity > 0)) {
      const recipe = await this.activeRecipe(tx, ctx.tenantId, l.productId);
      const fromPrepared = await this.takePrepared(
        tx,
        ctx,
        l.productId,
        doc.locationId,
        l.quantity,
        doc,
      );
      if (recipe) {
        await this.consumeIngredients(tx, ctx, recipe, l.quantity - fromPrepared, doc.locationId, {
          type: as.type === 'STAFF_MEAL' ? 'STAFF_MEAL' : 'PRODUCTION_CONSUMPTION',
          reference,
          note: `${l.name} ×${l.quantity - fromPrepared}`,
        });
      } else {
        await this.inventory.postMovement(tx, ctx, {
          productId: l.productId,
          locationId: doc.locationId,
          type: as.type,
          quantity: -l.quantity,
          reference,
          ...(fromPrepared ? { note: `${fromPrepared} from the prepared queue` } : {}),
        });
      }
    }
  }

  private async takePrepared(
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

  /** servings <= 0 → no-op. One movement per recipe line: −line.quantity × servings. */
  async consumeIngredients(
    tx,
    ctx,
    recipe,
    servings: number,
    locationId: string,
    input: {
      type: 'PRODUCTION_CONSUMPTION' | 'WASTAGE' | 'STAFF_MEAL';
      reference: StockRef;
      note: string;
    },
  ) {
    if (servings <= 0) return;
    for (const l of recipe.lines) {
      await this.inventory.postMovement(tx, ctx, {
        productId: l.ingredientId,
        locationId,
        type: input.type,
        quantity: -l.quantity * servings,
        reference: input.reference,
        note: input.note,
      });
    }
  }

  /** Order void (R-17): ingredients back as RETURN, grouped per (ingredient, location). */
  async reverseRecipeConsumption(tx, ctx, order: { id: string; number: string }) {
    const rows = await tx.stockMovement.groupBy({
      by: ['productId', 'locationId'],
      where: {
        tenantId: ctx.tenantId,
        type: 'PRODUCTION_CONSUMPTION',
        referenceKind: 'ORDER',
        referenceId: order.id,
      },
      _sum: { quantity: true },
    });
    for (const r of rows) {
      const qty = -(r._sum.quantity ?? 0);
      if (qty > 0)
        await this.inventory.postMovement(tx, ctx, {
          productId: r.productId,
          locationId: r.locationId,
          type: 'RETURN',
          quantity: qty,
          reference: { kind: 'VOID', id: order.id, number: order.number },
          note: 'Invoice voided — ingredients back',
        });
    }
  }

  /** SCN-004 (R-19). Returns the created PreparedItem for RESALE, else null. */
  async postPreparedDisposition(
    tx,
    ctx,
    order: { id: string; number: string; locationId: string },
    line: { productId: string; name: string },
    quantity: number,
    disposition: 'NOT_PREPARED' | 'RESALE' | 'WASTAGE' | 'STAFF_MEAL',
  ) {
    if (quantity <= 0 || disposition === 'NOT_PREPARED') return null;
    const recipe = await this.activeRecipe(tx, ctx.tenantId, line.productId);
    const reference = { kind: 'KOT_CANCEL', id: order.id, number: order.number } as const;
    if (disposition === 'WASTAGE' || disposition === 'STAFF_MEAL') {
      if (recipe)
        await this.consumeIngredients(tx, ctx, recipe, quantity, order.locationId, {
          type: disposition,
          reference,
          note: `${line.name} ×${quantity} cancelled after cooking`,
        });
      else
        await this.inventory.postMovement(tx, ctx, {
          productId: line.productId,
          locationId: order.locationId,
          type: disposition,
          quantity: -quantity,
          reference,
          note: 'Cancelled after sending to the kitchen',
        });
      return null;
    }
    if (recipe)
      await this.consumeIngredients(tx, ctx, recipe, quantity, order.locationId, {
        type: 'PRODUCTION_CONSUMPTION',
        reference,
        note: `${line.name} ×${quantity} cooked, kept for resale`,
      });
    return this.createPrepared(tx, ctx, {
      productId: line.productId,
      locationId: order.locationId,
      quantity,
      source: { kind: 'KOT_CANCEL', orderId: order.id, orderNumber: order.number },
    }); // 4 h
  }
}
```

### 9.4 Concurrency

- Payment, order create/update and "made extra" must run `assertCanSell` and `postSaleStock` inside the **same** transaction. Take row locks (or advisory locks keyed by `tenantId:productId:locationId`) on each ingredient and the prepared rows, so two tills cannot oversell the last chicken.
- Disposing a plate must lock the `PreparedItem` row (`SELECT … FOR UPDATE`) before the state check, so a concurrent sale cannot take a unit being disposed.

### 9.5 Time

- `expiresAt` comparisons use server UTC `now()`.
- The 30-day planning window is a rolling 30×24 h instant.

### 9.6 Decisions for backend (summary)

1. The ingredient category id: create a hidden per-tenant "Ingredients" category (the mock hard-codes `cat_01INGREDIENTS`).
2. Allow deactivating ingredients? There is no endpoint in the mock.
3. Reject inactive ingredients on recipe save (the mock accepts them).
4. Add `reason: "INVALID_STATE"` to the dispose 409 details.
5. Sort planning ingredients by name.
6. Keep `FORBIDDEN` + `LOCATION_ACCESS` for query/body location ids.
