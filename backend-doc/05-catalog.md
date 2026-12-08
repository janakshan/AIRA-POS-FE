# 05 — Catalog (categories, products, location products, prices, Quick Pad, kitchen stations)

> Screens: CAT-001…007 (back office) and the POS Quick Pad feed (POS-001/002).
> Behaviour reference: `fe-reference/mocks/handlers/catalog.ts` (+ `catalog.test.ts`), stock feed from `fe-reference/mocks/inventory.ts` and `fe-reference/mocks/recipes.ts`, seed in `fe-reference/mocks/db/catalog-seed.ts`.
> Types: `fe-reference/types/catalog.ts`. Validation: `fe-reference/validation/catalog.ts`.
> Conventions (prefix, headers, error envelope, pagination, money, IDs, audit, sensitive actions) are defined in `01-architecture-and-conventions.md`, `02-auth-and-identity.md`, `03-access-control.md`, `04-audit-and-reasons.md` and are **not** repeated here.

---

## 1. Purpose & scope

| Screen                    | What it does                                                                          | Endpoints                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| CAT-001 Categories (tree) | Unlimited-depth category tree with counts                                             | `GET /categories?tree=true`                                                                |
| CAT-002 Category form     | Create / edit / deactivate a category                                                 | `POST /categories`, `PATCH /categories/:id`, `GET /categories`                             |
| CAT-003 Products          | Paginated product master list                                                         | `GET /products`                                                                            |
| CAT-004 Product form      | Create / edit / deactivate a product                                                  | `GET /products/:id`, `POST /products`, `PATCH /products/:id`                               |
| CAT-005 Location products | Per location: sold here?, available now?, stock note, kitchen station, service charge | `GET /location-products?all=true`, `PUT /location-products/:productId`                     |
| CAT-006 Price matrix      | Base price + per-location override grid                                               | `GET /price-matrix`, `PUT /price-matrix`                                                   |
| CAT-007 Quick Pad layout  | Category/product button order + colours per location or device                        | `GET/PUT/DELETE /quick-pad-layout`                                                         |
| POS-001/002               | Sellable items at the current location (Quick Pad, search, scanner)                   | `GET /location-products`, `GET /quick-pad-layout`, `GET /categories?tree=true&active=true` |
| KOT routing / SET-008     | Kitchen stations a location's items print to                                          | `GET /kitchen-stations`                                                                    |

**Scope**

| Resource                                                                                                           | Scope                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Category, Product                                                                                                  | **Tenant-wide** master data (A-103).                                                                                          |
| LocationProduct (sold here / available / price override / stock note / station / service charge / quick-pad order) | **Per (tenant, location, product)** row.                                                                                      |
| QuickPadLayout                                                                                                     | **Per location** (deviceId = null) or **per device** at a location (A-105).                                                   |
| KitchenStation                                                                                                     | **Per location**. Writes are owned by the Settings module (SET-008 `/settings/stations`, A-306); this module only reads them. |

Products with `kind = 'INGREDIENT'` (REC-001 stock-only ingredients, A-255) live in the same `Product` table but are **invisible** to every endpoint in this document (they are managed by `/ingredients`, see `13-recipes` doc). Only code/barcode uniqueness checks see them.

---

## 2. Feature gate & permissions

No endpoint in this module is feature-gated: the catalog is core to every plan (the mock calls no `requireFeature`). The `stock` field of `LocationProduct` is only populated when the tenant has the `INVENTORY` feature (otherwise `null`).

"Seller-or-viewer" below means: allowed if the user holds **`catalog.view` OR `pos.sale.create`**; otherwise `403 FORBIDDEN` with `details.permission = 'pos.sale.create'` (that is the permission the mock reports).

| Endpoint                                      | Feature | Permission                                                                                              | Location                                                       |
| --------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /api/v1/categories` (list & `tree=true`) | —       | seller-or-viewer                                                                                        | not needed                                                     |
| `POST /api/v1/categories`                     | —       | `catalog.manage`                                                                                        | not needed                                                     |
| `PATCH /api/v1/categories/:id`                | —       | `catalog.manage`                                                                                        | not needed                                                     |
| `GET /api/v1/products`                        | —       | `catalog.view`                                                                                          | not needed                                                     |
| `GET /api/v1/products/:id`                    | —       | `catalog.view`                                                                                          | not needed                                                     |
| `POST /api/v1/products`                       | —       | `catalog.manage`                                                                                        | not needed                                                     |
| `PATCH /api/v1/products/:id`                  | —       | `catalog.manage`                                                                                        | not needed                                                     |
| `GET /api/v1/location-products`               | —       | seller-or-viewer; **plus** `catalog.manage` when `all=true`                                             | `?locationId=` (must be allowed) else `X-Location-Id` required |
| `PUT /api/v1/location-products/:productId`    | —       | `catalog.manage`                                                                                        | `?locationId=` (must be allowed) else `X-Location-Id` required |
| `GET /api/v1/price-matrix`                    | —       | `catalog.manage`                                                                                        | not needed (columns = all allowed locations)                   |
| `PUT /api/v1/price-matrix`                    | —       | `catalog.manage`; lowering any effective price additionally needs sensitive action `pos.price.override` | per change, must be allowed                                    |
| `GET /api/v1/quick-pad-layout`                | —       | seller-or-viewer                                                                                        | `?locationId=` else `X-Location-Id`                            |
| `PUT /api/v1/quick-pad-layout`                | —       | `catalog.manage`                                                                                        | `?locationId=` else `X-Location-Id`                            |
| `DELETE /api/v1/quick-pad-layout`             | —       | `catalog.manage`                                                                                        | `?locationId=` else `X-Location-Id`                            |
| `GET /api/v1/kitchen-stations`                | —       | `kot.view` OR seller-or-viewer                                                                          | `?locationId=` else `X-Location-Id`                            |

Seeded roles (for tests): Owner/Manager hold all of the above; Cashier and Waiter hold `catalog.view` + `pos.sale.create` (no `catalog.manage`); Kitchen holds only `kot.view`, `kot.manage`, `inventory.view` (so it is refused `GET /categories` and `GET /location-products`, but may read `GET /kitchen-stations`).

Guard notes for NestJS:

- "seller-or-viewer" needs an **any-of** permission check. If `03-access-control.md` provides `@RequireAnyPermission(...)`, use it with the reported permission set to `pos.sale.create`; otherwise do the check in the controller/service exactly as in §9.4.
- The "target location" (`?locationId=` or `X-Location-Id`) is resolved by a helper, not by `@RequireLocation()`, because the query param takes precedence (§9.4 `targetLocation`).

---

## 3. Data model (Prisma)

All tables carry `tenantId` and are scoped by the tenant Prisma extension (01 §6). IDs are ULIDs (recommended prefixes `cat_`, `prd_`, `st_`, `qpl_`).

```prisma
enum TaxMode {
  INCLUSIVE
  EXCLUSIVE
}

enum ProductKind {
  ITEM
  INGREDIENT
}

enum StockUnit {
  pcs
  portion
  pack
}

/// CAT-001/002. Tenant-wide, unlimited depth via parentId (A-101). Never deleted.
model Category {
  id               String    @id
  tenantId         String
  parentId         String?                 /// null = top level
  code             String                  /// as entered (trimmed)
  codeLower        String                  /// lower(code) — case-insensitive uniqueness (A-102)
  name             String
  nameTranslations Json      @default("{}") /// { ta?: string, si?: string } — blanks dropped
  color            String                  /// any CSS colour string
  imageUrl         String?   @db.Text      /// data:image/... or https://...
  sortOrder        Int                     /// order among siblings
  isActive         Boolean   @default(true)
  createdAt        DateTime  @default(now()) @db.Timestamptz(3)
  updatedAt        DateTime  @updatedAt      @db.Timestamptz(3)

  tenant   Tenant     @relation(fields: [tenantId], references: [id])
  parent   Category?  @relation("CategoryTree", fields: [parentId], references: [id])
  children Category[] @relation("CategoryTree")
  products Product[]

  @@unique([tenantId, codeLower])
  @@index([tenantId, parentId, sortOrder])
}

/// CAT-003/004. Tenant-wide product master. ITEMs are sold; INGREDIENTs are stock-only (REC, A-255).
model Product {
  id                String      @id
  tenantId          String
  categoryId        String
  code              String                 /// SKU / PLU
  codeLower         String                 /// unique per tenant, case-insensitive (A-102)
  name              String
  nameTranslations  Json        @default("{}")
  description       String?                /// ≤ 200 chars
  imageUrl          String?     @db.Text
  basePriceMinor    Int                    /// Money.amount (minor units); currency = tenant currency (A-108)
  currency          String                 /// 'LKR' | 'USD' | 'INR' — always the tenant currency
  taxMode           TaxMode
  isActive          Boolean     @default(true)
  showOnQuickPad    Boolean     @default(true)
  kind              ProductKind @default(ITEM)  /// response omits `kind` for ITEM (see §4 response notes)
  stockUnit         StockUnit?                   /// null => 'pcs' (INV)
  portion           Json?                        /// REC-004 { description, grams?, perPack? } (ingredients)
  createdAt         DateTime    @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime    @updatedAt      @db.Timestamptz(3)

  tenant           Tenant            @relation(fields: [tenantId], references: [id])
  category         Category          @relation(fields: [categoryId], references: [id])
  barcodes         ProductBarcode[]
  locationProducts LocationProduct[]

  @@unique([tenantId, codeLower])
  @@index([tenantId, categoryId])
  @@index([tenantId, kind, isActive])
}

/// Barcodes are unique per tenant across ALL products (ITEM and INGREDIENT) (A-102).
/// Kept ordered so the response returns them in the order they were saved.
model ProductBarcode {
  id         String  @id
  tenantId   String
  productId  String
  code       String                /// trimmed, exact match (case-sensitive)
  position   Int                   /// 0-based order in Product.barcodes

  product Product @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@unique([tenantId, code])
  @@index([productId])
}

/// CAT-005/006. One row per (location, product) once the product has ever been configured there.
/// Rows are never deleted: switching off sets enabled=false and keeps the price (A-103).
model LocationProduct {
  tenantId            String
  locationId          String
  productId           String
  enabled             Boolean  @default(false)  /// "sold here"
  isAvailable         Boolean  @default(true)   /// "available now" (86'd when false)
  priceOverrideMinor  Int?                      /// null = uses Product.basePrice
  stockNote           String?                   /// ≤ 40 chars, e.g. "3 left"; null/'' => absent
  quickPadOrder       Int                       /// POS feed order; rewritten by location layout saves
  stationId           String?                   /// KitchenStation at the SAME location; null = no KOT
  serviceCharge       Boolean  @default(false)  /// service charge applies to this item here
  createdAt           DateTime @default(now()) @db.Timestamptz(3)
  updatedAt           DateTime @updatedAt      @db.Timestamptz(3)

  product  Product         @relation(fields: [productId], references: [id])
  location Location        @relation(fields: [locationId], references: [id])
  station  KitchenStation? @relation(fields: [stationId], references: [id])

  @@id([tenantId, locationId, productId])
  @@index([tenantId, locationId, enabled, quickPadOrder])
  @@index([tenantId, productId])
  @@index([stationId])
}

/// CAT-007. deviceId null = the location layout; otherwise that device's own layout (A-105).
model QuickPadLayout {
  id             String   @id
  tenantId       String
  locationId     String
  deviceId       String?                 /// Device at this location
  categoryOrder  Json                    /// string[] category ids
  categoryColors Json                    /// Record<categoryId, cssColour>
  productOrder   Json                    /// Record<categoryId, productId[]>
  updatedAt      DateTime @db.Timestamptz(3)

  /// Postgres treats NULLs as distinct in unique indexes: add a partial unique index in a
  /// migration: CREATE UNIQUE INDEX ON "QuickPadLayout"("tenantId","locationId") WHERE "deviceId" IS NULL;
  @@unique([tenantId, locationId, deviceId])
}

/// Read here; written by Settings (SET-008, A-306). Defined once — if the settings doc also
/// declares it, keep a single model.
model KitchenStation {
  id          String   @id
  tenantId    String
  locationId  String
  code        String              /// unique at the location
  name        String
  printerName String              /// simulated printer (A-306)
  createdAt   DateTime @default(now()) @db.Timestamptz(3)

  @@unique([tenantId, locationId, code])
  @@index([tenantId, locationId, createdAt])
}
```

Field notes:

- **Money**: `basePriceMinor` / `priceOverrideMinor` are integer minor units. Map to `Money = { amount, currency: tenant.currency }` in every response. Requests carrying another currency are rejected for prices in `PUT /price-matrix` (see §4.11). (Decision for backend: the mock does not check the currency on `POST/PATCH /products`; enforce `basePrice.currency === tenant.currency` with `fieldErrors['basePrice.currency'] = 'validation.priceRequired'` to stay consistent with A-108.)
- **Soft deactivate vs delete**: there is **no DELETE** for categories, products or location products. Categories/products use `isActive`; location rows use `enabled`. Quick Pad device layouts are the only thing deleted (`DELETE /quick-pad-layout`).
- `nameTranslations` is stored with blanks removed (`cleanTranslations`, §9.1).
- `imageUrl`: the prototype sends a data URL (≤ 200 000 chars). Decision for backend: you may store the upload in object storage and return an https URL; the contract (`string | null`) stays the same (A-110).
- `stationId` FK: deleting a station that rows still reference is refused by Settings (`STATION_IN_USE`, A-306).

---

## 4. Endpoints

Shared response types (verbatim from `fe-reference/types/catalog.ts` / `common.ts`):

```ts
export type NameTranslations = Partial<Record<'ta' | 'si', string>>;
export type ImageUrl = string;

export interface Category {
  id: CategoryId;
  tenantId: TenantId;
  /** null = top level. */
  parentId: CategoryId | null;
  code: string;
  name: string;
  nameTranslations: NameTranslations;
  /** Any CSS colour; drives Quick Pad tile accents. */
  color: string;
  imageUrl: ImageUrl | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface CategoryTreeNode extends Category {
  depth: number;
  /** Ancestor names from the root, excluding this category. */
  path: string[];
  childCount: number;
  /** Products directly in this category (not descendants). */
  productCount: number;
}

export type TaxMode = 'INCLUSIVE' | 'EXCLUSIVE';
export type ProductKind = 'ITEM' | 'INGREDIENT';
export interface PortionDefinition {
  description: string;
  grams?: number;
  perPack?: number;
}

export interface Product {
  id: ProductId;
  tenantId: TenantId;
  categoryId: CategoryId;
  /** SKU / PLU, unique per tenant. */
  code: string;
  name: string;
  nameTranslations: NameTranslations;
  description?: string;
  imageUrl: ImageUrl | null;
  basePrice: Money;
  taxMode: TaxMode;
  barcodes: string[];
  isActive: boolean;
  showOnQuickPad: boolean;
  /** How stock is counted (INV-*); pcs when unset. */
  stockUnit?: StockUnit;
  /** REC-001: kitchen ingredients are stock-only products, never sold on the POS. Unset = ITEM. */
  kind?: ProductKind;
  /** REC-004: what one portion of an ingredient is. */
  portion?: PortionDefinition;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface Money {
  amount: number;
  currency: 'LKR' | 'USD' | 'INR';
}
export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
```

Serialisation rules for `Product`: omit `description` when null/absent; omit `stockUnit` when null; omit `kind` when `ITEM` (the mock never sets it for ITEMs; the FE treats absent as ITEM); omit `portion` when null.

Query-param parsing common to all endpoints here (port of mock helpers):

- Booleans (`active`, `tree`, `all`): only the exact strings `"true"`/`"false"` are recognised; anything else = parameter absent (no 400).
- `page`/`pageSize`: see 01 §9 (invalid/≤0 → default, pageSize clamped to 100, page beyond the end → `items: []`).
- `search`: trimmed, lower-cased, **substring** match (case-insensitive) on the listed fields. Empty/blank = no filter.

---

### 4.1 `GET /api/v1/categories`

Two modes selected by `tree`.

**Guards**: JWT; seller-or-viewer (`catalog.view` OR `pos.sale.create`). No location needed.
**Headers used**: `Authorization` (`X-Location-Id` validated if sent, not used).

**Query params**

| Name       | Type              | Required | Default      | Behaviour                                                                                                                                                                                   |
| ---------- | ----------------- | -------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tree`     | `"true"\|"false"` | no       | false        | `true` → returns `CategoryTreeNode[]` (not paginated); `page`, `pageSize`, `search`, `parentId` are ignored.                                                                                |
| `active`   | `"true"\|"false"` | no       | —            | **List mode**: filters `isActive === active`. **Tree mode**: only `true` has an effect — hides every inactive category **and its whole subtree**; `false` or absent returns all categories. |
| `parentId` | string            | no       | —            | List mode only. `'root'` → top-level (`parentId IS NULL`); an id → direct children of that category. Unknown id → empty list.                                                               |
| `search`   | string            | no       | —            | List mode only. Substring match on `name`, `code`.                                                                                                                                          |
| `page`     | int               | no       | 1            | List mode only.                                                                                                                                                                             |
| `pageSize` | int               | no       | 25 (max 100) | List mode only.                                                                                                                                                                             |

**Sort**: `sortOrder` ascending, then `name` (locale compare) ascending. In tree mode the same sort is applied among siblings, depth-first.

**Response 200 (list mode)**: `Paginated<Category>`

```json
{
  "items": [
    {
      "id": "cat_01RICE",
      "tenantId": "ten_01PILOT",
      "parentId": null,
      "code": "RICE",
      "name": "Rice & Curry",
      "nameTranslations": { "ta": "சோறும் கறியும்", "si": "බත් සහ කරි" },
      "color": "oklch(0.7 0.15 60)",
      "imageUrl": null,
      "sortOrder": 1,
      "isActive": true,
      "createdAt": "2026-09-01T00:00:00.000Z",
      "updatedAt": "2026-09-01T00:00:00.000Z"
    }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 10
}
```

**Response 200 (tree mode)**: `CategoryTreeNode[]`

```json
[
  {
    "id": "cat_01RICE",
    "parentId": null,
    "code": "RICE",
    "name": "Rice & Curry",
    "...": "...",
    "depth": 0,
    "path": [],
    "childCount": 2,
    "productCount": 7
  },
  {
    "id": "cat_01FRIED",
    "parentId": "cat_01RICE",
    "code": "FRIED",
    "name": "Fried Rice",
    "...": "...",
    "depth": 1,
    "path": ["Rice & Curry"],
    "childCount": 0,
    "productCount": 5
  }
]
```

Tree semantics (port of `buildTree`, §9.2):

- `depth` 0 = root. `path` = names of ancestors from the root (excluding self).
- `childCount` = number of **direct children within the returned set**.
- `productCount` = number of products (kind ≠ INGREDIENT, **active and inactive**) whose `categoryId` is this category (not descendants).
- A category whose parent is not in the returned set is placed at the root (cannot happen with `active=true` because whole subtrees are hidden, but keep the rule).

**Errors**

| Code                   | HTTP | Details                             | When                                         |
| ---------------------- | ---- | ----------------------------------- | -------------------------------------------- |
| `UNAUTHENTICATED`      | 401  | —                                   | No/invalid token                             |
| `LOCATION_NOT_ALLOWED` | 403  | `{ locationId }`                    | `X-Location-Id` sent but not allowed         |
| `FORBIDDEN`            | 403  | `{ permission: 'pos.sale.create' }` | Neither `catalog.view` nor `pos.sale.create` |

**Side effects**: none. **Transaction**: read-only.

---

### 4.2 `POST /api/v1/categories`

**Guards**: JWT; `@RequirePermission('catalog.manage')`.

**Request body** (`CreateCategoryRequest`):

```ts
export interface CreateCategoryRequest {
  code: string;
  name: string;
  nameTranslations?: NameTranslations;
  color: string;
  imageUrl?: ImageUrl | null;
  parentId?: string | null;
  sortOrder?: number;
}
```

**Validation** (`categoryInputSchema`):

| Field              | Rule                                                                                        | i18n key on failure                                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`             | string, trimmed, 1–20 chars, regex `^[A-Za-z0-9_-]+$`                                       | `validation.codeRequired` (empty), `validation.codeMax` (>20), `validation.codeFormat` (regex). Missing/not a string → zod default message (Decision for backend: use `validation.codeRequired`). |
| `name`             | string, trimmed, 2–80 chars                                                                 | `validation.nameMin`, `validation.nameMax` (missing → use `validation.nameMin`)                                                                                                                   |
| `nameTranslations` | optional object `{ ta?: string ≤80 trimmed, si?: string ≤80 trimmed }`; other keys stripped | `validation.nameMax` at `nameTranslations.ta` / `.si`                                                                                                                                             |
| `color`            | string, trimmed, min 1                                                                      | `validation.colorRequired`                                                                                                                                                                        |
| `imageUrl`         | optional; `null` or string ≤ 200 000 chars matching `^(data:image\/(png                     | jpeg                                                                                                                                                                                              | webp);base64, | https:\/\/)` | `validation.imageTooLarge`, `validation.imageFormat` |
| `parentId`         | optional; `null` or non-empty string                                                        | `validation.invalid` (zod default in mock)                                                                                                                                                        |
| `sortOrder`        | optional int ≥ 0                                                                            | `validation.invalid` (zod default in mock)                                                                                                                                                        |

Then, in this order:

1. **Code unique** (case-insensitive, among all of the tenant's categories, active or not) → else `409 CONFLICT`, `details: { field: 'code', fieldErrors: { code: 'validation.codeTaken' } }`, message `Code <code> is already in use`.
2. **Parent exists** (when `parentId` non-null): must be a category of this tenant (active or inactive) → else `400 VALIDATION_FAILED`, `fieldErrors: { parentId: 'validation.categoryRequired' }`, message `Unknown category`.

**Creation rules**

- `id` new ULID; `tenantId` from context; `parentId = input.parentId ?? null`.
- `nameTranslations = cleanTranslations(input.nameTranslations)` (drops blank values).
- `imageUrl = input.imageUrl ?? null`.
- `sortOrder = input.sortOrder ?? (number of existing siblings with the same parentId, any status) + 1`.
- `isActive = true`; `createdAt = updatedAt = now`.

**Response 201**: `Category`

```json
{
  "id": "cat_01J9Z6Q8V0K4Y3E2B7N5R1T6WX",
  "tenantId": "ten_01PILOT",
  "parentId": "cat_01SHORT",
  "code": "SEASONAL",
  "name": "Seasonal",
  "nameTranslations": {},
  "color": "red",
  "imageUrl": null,
  "sortOrder": 1,
  "isActive": true,
  "createdAt": "2026-10-15T09:12:00.000Z",
  "updatedAt": "2026-10-15T09:12:00.000Z"
}
```

**Errors**

| Code                | HTTP | Details                                                            | When                                                                         |
| ------------------- | ---- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `UNAUTHENTICATED`   | 401  | —                                                                  |                                                                              |
| `FORBIDDEN`         | 403  | `{ permission: 'catalog.manage' }`                                 |                                                                              |
| `VALIDATION_FAILED` | 400  | `{ fieldErrors }`                                                  | Schema failure; unknown `parentId` (`parentId: validation.categoryRequired`) |
| `CONFLICT`          | 409  | `{ field: 'code', fieldErrors: { code: 'validation.codeTaken' } }` | Duplicate code (case-insensitive)                                            |

**Side effects**: audit `catalog.category.create`, entity `category`, entityId = new id, entityLabel = name, `before: null`, `after: <Category>`.
**Transaction**: insert + audit in one transaction. Use the `@@unique([tenantId, codeLower])` constraint as the final guard (map Prisma `P2002` → the same 409).

---

### 4.3 `PATCH /api/v1/categories/:id`

**Guards**: JWT; `catalog.manage`.

**Request body** (`UpdateCategoryRequest`):

```ts
export type UpdateCategoryRequest = Partial<CreateCategoryRequest> & { isActive?: boolean };
```

Validation: every field of §4.2 optional (same rules/keys), plus `isActive?: boolean`.

**Order of checks**

1. Load category by id within tenant → else `404 NOT_FOUND` (`Category not found`). (This happens **before** body validation.)
2. Validate body.
3. If `code` present (truthy): unique among the tenant's **other** categories (case-insensitive) → `409` as in §4.2.
4. If `parentId` is a non-empty string:
   - must exist in tenant → `400`, `fieldErrors: { parentId: 'validation.categoryRequired' }`;
   - must not be the category itself or any of its descendants → `400`, `fieldErrors: { parentId: 'validation.categoryCycle' }`, message `Category cannot be its own ancestor`.
   - `parentId: null` explicitly moves the category to the top level (no checks).
5. If `isActive === false` and the category is currently active: count **active direct children** and **active products (kind ≠ INGREDIENT) directly in it**; if either > 0 → `409 CONFLICT`, message `Move or deactivate its subcategories and products first`, `details: { children: <n>, products: <n> }`. (Decision for backend: also add `reason: 'CATEGORY_IN_USE'` to details and to 01 §7.2; the FE reads `children`/`products` and shows the message — the mock sends no `reason`.)

**Update rules**

- Shallow merge: `{ ...existing, ...input }`; `nameTranslations`, if present, is cleaned and **replaces** the whole object (no per-language merge).
- `parentId` = `input.parentId` if the key is present (including `null`), else unchanged.
- `sortOrder` is **not** recomputed when the parent changes (only set if sent).
- Re-activating (`isActive: true`) has no checks (even if the parent is inactive).
- `updatedAt = now`.

**Response 200**: updated `Category`.

**Errors**

| Code                | HTTP | Details                                                         | When                                                                                  |
| ------------------- | ---- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `NOT_FOUND`         | 404  | —                                                               | Unknown id or another tenant's category                                               |
| `FORBIDDEN`         | 403  | `{ permission: 'catalog.manage' }`                              |                                                                                       |
| `VALIDATION_FAILED` | 400  | `{ fieldErrors }`                                               | Schema; `parentId: validation.categoryRequired`; `parentId: validation.categoryCycle` |
| `CONFLICT`          | 409  | `{ field:'code', fieldErrors:{ code:'validation.codeTaken' } }` | Duplicate code                                                                        |
| `CONFLICT`          | 409  | `{ children, products }`                                        | Deactivating a non-empty category                                                     |

**Side effects**: audit `catalog.category.update`, entity `category`, entityId, entityLabel = updated name, `before: <old Category>`, `after: <new Category>`. Audited even if nothing changed (mock behaviour).
**Transaction**: one transaction (lock the row; the cycle check must read the tree inside the transaction).

---

### 4.4 `GET /api/v1/products`

**Guards**: JWT; `catalog.view` (cashier/waiter have it; seller-only users without it get 403).

**Query params** (`ProductListParams`)

| Name               | Type              | Required | Default          | Behaviour                                                                                                         |
| ------------------ | ----------------- | -------- | ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `categoryId`       | string            | no       | —                | Matches the category **and all its descendants** (any status). Unknown id → matches only that literal id → empty. |
| `active`           | `"true"\|"false"` | no       | —                | Filter on `isActive`.                                                                                             |
| `search`           | string            | no       | —                | Substring (case-insensitive) on `name`, `code`, and each barcode.                                                 |
| `page`, `pageSize` | int               | no       | 1 / 25 (max 100) |                                                                                                                   |

Excludes `kind = INGREDIENT`. **Sort**: `code` ascending (locale compare — `B01 < B02 < … < D01`).

**Response 200**: `Paginated<Product>`

```json
{
  "items": [
    {
      "id": "prd_01B06",
      "tenantId": "ten_01PILOT",
      "categoryId": "cat_01BAKERY",
      "code": "B06",
      "name": "Chocolate Eclair",
      "nameTranslations": {},
      "imageUrl": null,
      "basePrice": { "amount": 18000, "currency": "LKR" },
      "taxMode": "INCLUSIVE",
      "barcodes": [],
      "isActive": true,
      "showOnQuickPad": true,
      "createdAt": "2026-09-01T00:00:00.000Z",
      "updatedAt": "2026-09-01T00:00:00.000Z"
    }
  ],
  "page": 2,
  "pageSize": 5,
  "total": 82
}
```

**Errors**: `401`; `403 FORBIDDEN { permission: 'catalog.view' }`; `403 LOCATION_NOT_ALLOWED` for a bad header.
**Side effects**: none.

---

### 4.5 `GET /api/v1/products/:id`

**Guards**: JWT; `catalog.view`.
**Response 200**: `Product`. Ingredients and other tenants' products → `404 NOT_FOUND` (`Product not found`) — indistinguishable from missing.

---

### 4.6 `POST /api/v1/products`

**Guards**: JWT; `catalog.manage`.

**Request body**:

```ts
export interface CreateProductRequest {
  categoryId: string;
  code: string;
  name: string;
  nameTranslations?: NameTranslations;
  description?: string;
  imageUrl?: ImageUrl | null;
  basePrice: Money;
  taxMode: TaxMode;
  barcodes?: string[];
  showOnQuickPad?: boolean;
}
```

**Validation** (`productInputSchema`):

| Field                | Rule                                                                            | i18n key                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `categoryId`         | string min 1                                                                    | `validation.categoryRequired`                                                                                                                           |
| `code`               | as category code (trim, 1–20, `^[A-Za-z0-9_-]+$`)                               | `validation.codeRequired` / `codeMax` / `codeFormat`                                                                                                    |
| `name`               | trim, 2–80                                                                      | `validation.nameMin` / `validation.nameMax`                                                                                                             |
| `nameTranslations`   | `{ ta?, si? }` each trim ≤ 80                                                   | `validation.nameMax`                                                                                                                                    |
| `description`        | optional string ≤ 200 (not trimmed)                                             | `validation.descriptionMax`                                                                                                                             |
| `imageUrl`           | as category                                                                     | `validation.imageTooLarge` / `validation.imageFormat`                                                                                                   |
| `basePrice.amount`   | number, **integer**, **> 0**                                                    | missing/not number → `validation.priceRequired`; non-integer → `validation.priceMinorUnits`; ≤ 0 → `validation.pricePositive` (path `basePrice.amount`) |
| `basePrice.currency` | `'LKR' \| 'USD' \| 'INR'`                                                       | zod default (Decision: `validation.invalid`)                                                                                                            |
| `taxMode`            | `'INCLUSIVE' \| 'EXCLUSIVE'`                                                    | zod default (Decision: `validation.invalid`)                                                                                                            |
| `barcodes`           | optional array of trimmed non-empty strings; **no duplicates within the array** | `validation.barcodeDuplicate` (path `barcodes`)                                                                                                         |
| `showOnQuickPad`     | optional boolean                                                                |                                                                                                                                                         |

Unknown keys (e.g. `kind`, `stockUnit`) are stripped.

Then, in order:

1. `categoryId` must be a category of this tenant (any status) → else `400`, `fieldErrors: { categoryId: 'validation.categoryRequired' }`, message `Unknown category`.
2. `code` unique (case-insensitive) across **all** tenant products including ingredients → else `409 CONFLICT { field: 'code', fieldErrors: { code: 'validation.codeTaken' } }`.
3. Each barcode must not belong to any other tenant product (any kind) → else `400 VALIDATION_FAILED`, `fieldErrors: { barcodes: 'validation.barcodeTaken' }`, message `Barcode <code> is already used by <ownerCode> <ownerName>`.

**Creation**: `isActive = true`, `showOnQuickPad = input.showOnQuickPad ?? true`, `barcodes = input.barcodes ?? []`, `imageUrl ?? null`, cleaned translations, `description` only if non-empty, `kind` = ITEM. **No LocationProduct rows are created** — a new product is sold nowhere until switched on in CAT-005.

**Response 201**: `Product`

```json
{
  "id": "prd_01J9Z7A1C3X8M2P4Q6R8S0T2UV",
  "tenantId": "ten_01PILOT",
  "categoryId": "cat_01SHORT",
  "code": "S99",
  "name": "Egg Roll",
  "nameTranslations": { "ta": "முட்டை ரோல்" },
  "imageUrl": "data:image/png;base64,iVBORw0KGgo=",
  "basePrice": { "amount": 16000, "currency": "LKR" },
  "taxMode": "INCLUSIVE",
  "barcodes": [],
  "isActive": true,
  "showOnQuickPad": true,
  "createdAt": "2026-10-15T09:20:00.000Z",
  "updatedAt": "2026-10-15T09:20:00.000Z"
}
```

**Errors**

| Code                | HTTP | Details                                                         | When                                                                                                                   |
| ------------------- | ---- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `FORBIDDEN`         | 403  | `{ permission: 'catalog.manage' }`                              |                                                                                                                        |
| `VALIDATION_FAILED` | 400  | `{ fieldErrors }`                                               | schema; `categoryId: validation.categoryRequired`; `barcodes: validation.barcodeTaken` / `validation.barcodeDuplicate` |
| `CONFLICT`          | 409  | `{ field:'code', fieldErrors:{ code:'validation.codeTaken' } }` | duplicate code                                                                                                         |

**Side effects**: audit `catalog.product.create`, entity `product`, entityLabel = name, `before: null`, `after: <Product>`.
**Transaction**: product + barcodes + audit. Unique constraints are the final guard (`P2002` on barcode → the 400 barcode error; on code → the 409).

---

### 4.7 `PATCH /api/v1/products/:id`

**Guards**: JWT; `catalog.manage`.

**Body**: `UpdateProductRequest = Partial<CreateProductRequest> & { isActive?: boolean }` — all fields optional, same rules.

**Order of checks**: load product (tenant, kind ≠ INGREDIENT) → `404` · validate body · `categoryId` (if truthy) exists → `400 categoryId` · `code` (if truthy) unique excluding self → `409` · `barcodes` (if present) not owned by **another** product → `400 barcodes: validation.barcodeTaken` (re-saving its own barcodes is fine).

**Update**: shallow merge; `nameTranslations` cleaned and replaced; `barcodes` replaced wholesale; `basePrice` may be changed here **without** the price-lowering PIN rule (mock behaviour — see Decision in §5 rule 9); `isActive` toggles freely (no checks; deactivating removes it from POS feeds immediately). `updatedAt = now`.

**Response 200**: updated `Product`.

**Errors**: as §4.6 plus `404 NOT_FOUND`.
**Side effects**: audit `catalog.product.update`, entity `product`, `before`/`after` full products.
**Transaction**: single.

---

### 4.8 `GET /api/v1/location-products`

POS Quick Pad / search / scanner feed (default) and CAT-005 back-office grid (`all=true`).

**Guards**: JWT; seller-or-viewer; if `all=true` additionally `catalog.manage` (checked **after** the location is resolved).
**Headers**: `X-Location-Id` (used when `locationId` is not given), `Authorization`.

**Query params** (`LocationProductListParams`)

| Name         | Type              | Required | Default         | Behaviour                                                                                                                                                                                                                      |
| ------------ | ----------------- | -------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `locationId` | string            | no       | `X-Location-Id` | Back office: any **allowed** location → else `403 LOCATION_NOT_ALLOWED { locationId }`. If absent and no `X-Location-Id` → `400 VALIDATION_FAILED`, message `Select a location first`, `details: { header: 'X-Location-Id' }`. |
| `all`        | `"true"\|"false"` | no       | false           | `true` = include active products that are **not** sold at this location (`enabled: false`). Requires `catalog.manage`.                                                                                                         |

**Selection**

- Products of the tenant, `kind ≠ INGREDIENT`, `isActive = true` (inactive products never appear, even with `all`).
- Default: only those with a LocationProduct row at the location where `enabled = true`.
- `all=true`: every active product; those without a row get defaults (below).
- `isAvailable = false` and `showOnQuickPad = false` items **are included** (the POS flags/hides them client-side).

**Sort**: `all=true` → `code` asc. Default → `quickPadOrder` asc (Decision for backend: tie-break by `code` asc; the mock relies on insertion order).

**Mapping** (port of `toLocationProduct`):

| Field                                                                                            | Value                                                                 |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `productId`, `categoryId`, `code`, `name`, `nameTranslations`, `imageUrl`, `barcodes`, `taxMode` | from Product                                                          |
| `locationId`                                                                                     | target location                                                       |
| `price`                                                                                          | `row.priceOverride ?? product.basePrice`                              |
| `priceOverride`                                                                                  | `row.priceOverride ?? null`                                           |
| `isAvailable`                                                                                    | `row.isAvailable ?? true`                                             |
| `stockNote`                                                                                      | present only if row has a non-empty note                              |
| `quickPadOrder`                                                                                  | `row.quickPadOrder ?? 9007199254740991` (Number.MAX_SAFE_INTEGER)     |
| `showOnQuickPad`                                                                                 | `product.showOnQuickPad`                                              |
| `enabled`                                                                                        | `row.enabled ?? false`                                                |
| `stationId`                                                                                      | `row.stationId ?? null`                                               |
| `serviceCharge`                                                                                  | `row.serviceCharge ?? false`                                          |
| `stock`                                                                                          | tenant has `INVENTORY` → `stockForSale(...)` (§9.6); otherwise `null` |

**Response type**:

```ts
export interface LocationProduct {
  productId: ProductId;
  locationId: LocationId;
  categoryId: CategoryId;
  code: string;
  name: string;
  nameTranslations: NameTranslations;
  imageUrl: ImageUrl | null;
  /** For scanner / code entry at the POS (POS-002). */
  barcodes: string[];
  taxMode: TaxMode;
  price: Money;
  priceOverride: Money | null;
  isAvailable: boolean;
  /** e.g. "3 left". */
  stockNote?: string;
  quickPadOrder: number;
  /** false = still sold (search / scan) but gets no Quick Pad button. */
  showOnQuickPad?: boolean;
  /** Sold at this location. Only `false` in the back-office view (`all=true`). */
  enabled: boolean;
  /** Where the KOT prints / kitchen display routes this item (REQ-354…361). null = no KOT. */
  stationId: string | null;
  /** Service charge applies to this item at this location (REQ-463…483). */
  serviceCharge: boolean;
  /** Live stock here (INV-*); null when not tracked. At 0 it can't be sold. */
  stock?: LocationStock | null;
}

/** fe-reference/types/inventory.ts */
export type StockUnit = 'pcs' | 'portion' | 'pack';
export type StockStatus = 'OK' | 'LOW' | 'OUT';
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

**Response 200**: `LocationProduct[]` (plain array, not paginated)

```json
[
  {
    "productId": "prd_01D03",
    "locationId": "loc_01MAIN",
    "categoryId": "cat_01COLD",
    "code": "D03",
    "name": "Iced Coffee",
    "nameTranslations": {},
    "imageUrl": null,
    "barcodes": [],
    "taxMode": "INCLUSIVE",
    "price": { "amount": 40000, "currency": "LKR" },
    "priceOverride": { "amount": 40000, "currency": "LKR" },
    "isAvailable": true,
    "quickPadOrder": 23,
    "showOnQuickPad": true,
    "enabled": true,
    "stationId": "st_01BAR",
    "serviceCharge": true,
    "stock": { "onHand": 12, "minStock": 0, "unit": "pcs", "status": "OK" }
  },
  {
    "productId": "prd_01R01",
    "locationId": "loc_01MAIN",
    "categoryId": "cat_01RICE",
    "code": "R01",
    "name": "Chicken Rice & Curry",
    "nameTranslations": {},
    "imageUrl": null,
    "barcodes": [],
    "taxMode": "INCLUSIVE",
    "price": { "amount": 80000, "currency": "LKR" },
    "priceOverride": null,
    "isAvailable": true,
    "quickPadOrder": 1,
    "showOnQuickPad": true,
    "enabled": true,
    "stationId": "st_01KITCHEN",
    "serviceCharge": true,
    "stock": {
      "onHand": 6,
      "minStock": 0,
      "unit": "portion",
      "status": "OK",
      "madeToOrder": true,
      "prepared": 1,
      "limitedBy": "Chicken"
    }
  }
]
```

**Errors**

| Code                   | HTTP | Details                             | When                                         |
| ---------------------- | ---- | ----------------------------------- | -------------------------------------------- |
| `FORBIDDEN`            | 403  | `{ permission: 'pos.sale.create' }` | Neither `catalog.view` nor `pos.sale.create` |
| `LOCATION_NOT_ALLOWED` | 403  | `{ locationId }`                    | `?locationId=` or header not allowed         |
| `VALIDATION_FAILED`    | 400  | `{ header: 'X-Location-Id' }`       | No `locationId` and no header                |
| `FORBIDDEN`            | 403  | `{ permission: 'catalog.manage' }`  | `all=true` without `catalog.manage`          |

**Side effects**: none. **Performance**: compute on-hand for all products of the tenant in one aggregate query (the mock's `onHandIndex`), not per product.

---

### 4.9 `PUT /api/v1/location-products/:productId?locationId=…`

CAT-005 upsert. Switching on creates the row; switching off never deletes (A-103).

**Guards**: JWT; `catalog.manage`.
**Query**: `locationId` (FE always sends it) — same resolution/errors as §4.8.

**Body**:

```ts
export interface UpdateLocationProductRequest {
  enabled?: boolean;
  isAvailable?: boolean;
  stockNote?: string | null;
  stationId?: string | null;
  serviceCharge?: boolean;
}
```

**Validation** (`locationProductUpdateSchema`):

| Field                                     | Rule                                    | i18n key                  |
| ----------------------------------------- | --------------------------------------- | ------------------------- |
| `enabled`, `isAvailable`, `serviceCharge` | optional boolean                        |                           |
| `stockNote`                               | optional; `null` or string trimmed ≤ 40 | `validation.stockNoteMax` |
| `stationId`                               | optional; `null` or non-empty string    |                           |

**Order of checks**: permission → target location (§4.8) → product exists (tenant, kind ≠ INGREDIENT; inactive allowed) → `404 NOT_FOUND` → body → if `stationId` is a string: station must belong to the tenant **and the same location** → else `400`, `fieldErrors: { stationId: 'validation.stationRequired' }`, message `Unknown station`.

**Upsert** (port of `upsertRow`, §9.5):

- No row yet → create with defaults `enabled=false, isAvailable=true, priceOverride=null, quickPadOrder = (count of rows at this location) + 1, stationId=null, serviceCharge=false`.
- Apply only the keys present in the body. `stockNote: null` or `''` (after trim) clears the note.
- An empty body `{}` still creates the row (if missing) and is audited.

**Response 200**: the resulting `LocationProduct` (mapping of §4.8, stock included).

```json
{
  "productId": "prd_01K01",
  "locationId": "loc_01BAKERY",
  "categoryId": "cat_01KOTTU",
  "code": "K01",
  "name": "Chicken Kottu",
  "nameTranslations": { "ta": "கோழி கொத்து", "si": "චිකන් කොත්තු" },
  "imageUrl": null,
  "barcodes": [],
  "taxMode": "INCLUSIVE",
  "price": { "amount": 90000, "currency": "LKR" },
  "priceOverride": null,
  "isAvailable": true,
  "quickPadOrder": 21,
  "showOnQuickPad": true,
  "enabled": true,
  "stationId": null,
  "serviceCharge": false,
  "stock": { "onHand": 0, "minStock": 0, "unit": "pcs", "status": "OUT" }
}
```

**Errors**: `403 FORBIDDEN { permission:'catalog.manage' }`; `403 LOCATION_NOT_ALLOWED`; `400` header missing; `404 NOT_FOUND`; `400 VALIDATION_FAILED` (`stockNote: validation.stockNoteMax`, `stationId: validation.stationRequired`).

**Side effects**: audit `catalog.location-product.update`, entity `location-product`, entityId `"<locationId>:<productId>"`, entityLabel `"<product.name> @ <location.name>"`, `before`: previous row (or `null` if created), `after`: new row (raw row fields: `locationId, productId, enabled, isAvailable, priceOverride, stockNote?, quickPadOrder, stationId, serviceCharge`). The audit's own `locationId`/`deviceId` are the request context (header), not the target location (mock behaviour of `recordAudit`).
**Transaction**: upsert + audit.

---

### 4.10 `GET /api/v1/price-matrix`

CAT-006 grid: base price + one override column per allowed location.

**Guards**: JWT; `catalog.manage`. Location header not used.

**Query** (`PriceMatrixParams`)

| Name               | Type   | Required | Default          | Behaviour                             |
| ------------------ | ------ | -------- | ---------------- | ------------------------------------- |
| `search`           | string | no       | —                | Substring on `name`, `code`, barcodes |
| `categoryId`       | string | no       | —                | Category + descendants                |
| `page`, `pageSize` | int    | no       | 1 / 25 (max 100) |                                       |

Rows: **active** products, kind ≠ INGREDIENT, sorted by `code` asc. Columns (`locations`): every location in `ctx.locations` (allowed **and active**, in the same order the identity module returns them — Decision for backend: order by `code` asc; the test sorts before comparing).

**Response type**:

```ts
export interface PriceMatrixRow {
  productId: ProductId;
  code: string;
  name: string;
  categoryId: CategoryId;
  basePrice: Money;
  prices: Record<string, Money | null>; // per location id; null = uses base price
  enabled: Record<string, boolean>; // per location id; no row => false
}
export interface PriceMatrix extends Paginated<PriceMatrixRow> {
  locations: { id: LocationId; code: string; name: string }[];
}
```

**Response 200**:

```json
{
  "items": [
    {
      "productId": "prd_01D01",
      "code": "D01",
      "name": "Plain Tea",
      "categoryId": "cat_01HOT",
      "basePrice": { "amount": 8000, "currency": "LKR" },
      "prices": { "loc_01MAIN": null, "loc_01BAKERY": { "amount": 7000, "currency": "LKR" } },
      "enabled": { "loc_01MAIN": true, "loc_01BAKERY": true }
    }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 6,
  "locations": [
    { "id": "loc_01BAKERY", "code": "BAK", "name": "Bakery Outlet" },
    { "id": "loc_01MAIN", "code": "MAIN", "name": "Main Restaurant" }
  ]
}
```

**Errors**: `401`, `403 FORBIDDEN { permission:'catalog.manage' }`. **Side effects**: none.

---

### 4.11 `PUT /api/v1/price-matrix`

Bulk price change (base and/or location overrides). All-or-nothing.

**Guards**: JWT; `catalog.manage`; conditional sensitive action `pos.price.override`.

**Body**:

```ts
export interface PriceChange {
  productId: string;
  /** null = the tenant-wide base price. */
  locationId: string | null;
  /** null clears a location override (not allowed for the base price). */
  price: Money | null;
}
export interface UpdatePricesRequest {
  changes: PriceChange[];
  /** Required when any change lowers an effective selling price (pos.price.override, REQ-224). */
  verification?: SensitiveActionContext; // { verificationId, reasonCode, reasonComment? }
}
```

**Validation** (`updatePricesSchema`):

| Field                   | Rule                                                                                                   | i18n key                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `changes`               | array, 1–500 items                                                                                     | zod default (Decision: `validation.invalid`)                                                                         |
| `changes[i].productId`  | string min 1                                                                                           |                                                                                                                      |
| `changes[i].locationId` | `null` or string min 1                                                                                 |                                                                                                                      |
| `changes[i].price`      | `null` or Money (amount int > 0, currency enum)                                                        | `validation.priceRequired` / `validation.priceMinorUnits` / `validation.pricePositive` at `changes.<i>.price.amount` |
| cross-field             | `locationId === null && price === null`                                                                | `validation.priceRequired` at `changes.<i>.price`                                                                    |
| `verification`          | optional `{ verificationId: string min1, reasonCode: string min1, reasonComment?: string trim ≤ 500 }` | `validation.reasonRequired` (reasonCode), `validation.commentMax`                                                    |

**Algorithm** (port, §9.7) — resolve **every** change first; nothing is written if any fails:

1. For each change `i` (in order):
   - product must exist (tenant, kind ≠ INGREDIENT; inactive allowed) → `404 NOT_FOUND` `Product not found`;
   - if `price` non-null and `price.currency !== tenant.currency` → `400`, `fieldErrors: { 'changes.<i>.price': 'validation.priceRequired' }`, message `Wrong currency`;
   - base change (`locationId === null`): `before = product.basePrice`, `after = price`, `lowers = after.amount < before.amount`;
   - location change: location must be in `ctx.locations` → `403 LOCATION_NOT_ALLOWED { locationId }`; `before = row?.priceOverride ?? null`; `effectiveBefore = before ?? product.basePrice`; `effectiveAfter = price ?? product.basePrice`; `lowers = effectiveAfter.amount < effectiveBefore.amount`. (Clearing an override that was **above** base counts as lowering.)
2. If any change `lowers` → `SensitiveActionService.consume(tx, ctx, body.verification, 'pos.price.override')` (missing → `428 VERIFICATION_REQUIRED { action:'pos.price.override', permission:'pos.price.override' }`; used/expired → 428; wrong action → 428 `reason:'ACTION_MISMATCH'`; employee lacks permission → `403 EMPLOYEE_NOT_AUTHORIZED`; reason not applicable → `400 fieldErrors.reasonCode = validation.reasonRequired`; comment required → `400 fieldErrors.reasonComment = validation.commentRequired`). If nothing lowers, a supplied `verification` is ignored and **not** consumed.
3. Apply in order: base → `product.basePrice = after`, `updatedAt = now`; location → upsert the LocationProduct row (§9.5 defaults; a product not sold there gets a row with `enabled=false`) with `priceOverride = after` (`null` clears).
4. Audit **one event per change**: action `catalog.price.change`, entity `product`, entityId = productId, entityLabel = `"<product.name> · <location.name>"` or `"<product.name> · Base price"`, `before` = Money|null (old base or old override), `after` = Money|null, and `verified` (employee + reason) attached to **every** event of the request when a verification was consumed.

Changes are resolved against the state **before** the request; duplicates (same product+location twice) are applied in order, last wins. (Decision for backend: reject duplicates with `400 fieldErrors['changes.<i>'] = 'validation.invalid'` if preferred — mock accepts them.)

**Response 200**: `UpdatePricesResponse`

```ts
export interface UpdatePricesResponse {
  updated: number;
} // = changes.length (no-ops counted)
```

```json
{ "updated": 2 }
```

**Errors**

| Code                      | HTTP | Details                            | When                                                     |
| ------------------------- | ---- | ---------------------------------- | -------------------------------------------------------- |
| `FORBIDDEN`               | 403  | `{ permission: 'catalog.manage' }` |                                                          |
| `VALIDATION_FAILED`       | 400  | `{ fieldErrors }`                  | schema; wrong currency; reason invalid / comment missing |
| `NOT_FOUND`               | 404  | —                                  | unknown product                                          |
| `LOCATION_NOT_ALLOWED`    | 403  | `{ locationId }`                   | change targets a location not allowed                    |
| `VERIFICATION_REQUIRED`   | 428  | `{ action, permission, reason? }`  | lowering without valid verification                      |
| `EMPLOYEE_NOT_AUTHORIZED` | 403  | `{ permission, employee }`         | verifying employee lost `pos.price.override`             |

**Transaction**: resolve + consume verification + all writes + all audits in **one** transaction.

---

### 4.12 `GET /api/v1/quick-pad-layout?locationId=&deviceId=`

Resolved layout Device → Location → default (A-105), merged with the live catalog.

**Guards**: JWT; seller-or-viewer.

**Query**

| Name         | Type   | Required | Default         | Behaviour                                                                                                                                                                                                               |
| ------------ | ------ | -------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `locationId` | string | no       | `X-Location-Id` | as §4.8                                                                                                                                                                                                                 |
| `deviceId`   | string | no       | —               | Must be a device of this tenant **at that location** (active or not) → else `404 NOT_FOUND` `Device not found at this location`. When set, the device's own layout is used if saved, else the location's, else default. |

**Response type**:

```ts
export interface QuickPadLayout {
  locationId: LocationId;
  /** Set when this layout (or the request) is for one device. */
  deviceId: string | null;
  /** Where the returned order came from. */
  source: 'device' | 'location' | 'default';
  /** Every category id in display order; siblings are ordered by their position here. */
  categoryOrder: string[];
  /** Per-location button colour overrides. */
  categoryColors: Record<string, string>;
  /** Product id button order per category id. */
  productOrder: Record<string, string[]>;
  updatedAt: IsoDateTime | null;
}
```

Resolution algorithm: §9.8 (`layoutFor`). Key facts:

- `deviceId` in the response = requested device (or null), even when `source` is `location`/`default`.
- `categoryOrder` = saved order filtered to **live** categories, then any live category missing from it appended in default (tree, depth-first) order. Live categories = active categories (an active child of an inactive parent is treated as a root here — mock behaviour of `buildTree` on the active subset).
- `productOrder[catId]` only for categories that have ≥ 1 live product; live product = LocationProduct `enabled` at the location, product active, `showOnQuickPad !== false`, product's `categoryId` = catId; default order = `quickPadOrder` asc. Saved order filtered to live ids, then missing ones appended.
- `categoryColors` = saved colours filtered to live categories.
- `updatedAt` = saved layout's `updatedAt` or `null` (default).

**Response 200**:

```json
{
  "locationId": "loc_01MAIN",
  "deviceId": "dev_02",
  "source": "location",
  "categoryOrder": [
    "cat_01SHORT",
    "cat_01RICE",
    "cat_01FRIED",
    "cat_01BIRIYANI",
    "cat_01KOTTU",
    "cat_01BAKERY",
    "cat_01DRINKS",
    "cat_01HOT",
    "cat_01COLD",
    "cat_01HOPPERS",
    "cat_01NOODLES",
    "cat_01SOUPS",
    "cat_01DEVILLED",
    "cat_01DESSERTS"
  ],
  "categoryColors": { "cat_01SHORT": "#ff8800" },
  "productOrder": {
    "cat_01SHORT": ["prd_01S05", "prd_01S01", "prd_01S02", "prd_01S03", "prd_01S04"],
    "cat_01HOT": ["prd_01D01", "prd_01D02"]
  },
  "updatedAt": "2026-10-15T10:01:00.000Z"
}
```

**Errors**: `403 FORBIDDEN { permission:'pos.sale.create' }`; `403 LOCATION_NOT_ALLOWED`; `400` location missing; `404 NOT_FOUND` (device).

---

### 4.13 `PUT /api/v1/quick-pad-layout?locationId=&deviceId=`

**Guards**: JWT; `catalog.manage`.
**Query**: as §4.12 (`deviceId` absent = save the **location** layout).

**Body**:

```ts
export type UpdateQuickPadLayoutRequest = Pick<
  QuickPadLayout,
  'categoryOrder' | 'categoryColors' | 'productOrder'
>;
```

**Validation** (`quickPadLayoutSchema`): `categoryOrder: string[]` (each min 1), `categoryColors: Record<string, string min 1>`, `productOrder: Record<string, string[] (each min 1)>`. Extra keys (e.g. a full `QuickPadLayout` sent back) are stripped.

**Reference check**: every id in `categoryOrder`, every key of `productOrder` must be a tenant category (**any status**); every id in `productOrder` values must be a tenant product (kind ≠ INGREDIENT, any status) → else `400 VALIDATION_FAILED`, message `Layout references unknown items`, **no fieldErrors** (Decision for backend: add `details.fieldErrors._ = 'validation.invalid'`; FE shows a generic error). Keys of `categoryColors` are not checked (filtered on read).

**Write**:

1. `before = layoutFor(location, deviceId)`.
2. Replace (delete + insert, or upsert) the saved layout for `(tenant, location, deviceId)` with the body as sent and `updatedAt = now`.
3. **Location layout only** (`deviceId` null): for each `productOrder[cat]` list, set `quickPadOrder = index + 1` on the LocationProduct row of each listed product at this location (rows that don't exist are skipped; products not listed keep their old value). This makes the POS feed (`GET /location-products`) follow the saved order within each category. Device layouts never touch `quickPadOrder`.
4. `after = layoutFor(location, deviceId)`.

**Response 200**: `after` (resolved, merged with live catalog; `source` = `device` or `location`).

**Errors**: `403 FORBIDDEN { permission:'catalog.manage' }`; `403 LOCATION_NOT_ALLOWED`; `400` location missing; `404` device; `400 VALIDATION_FAILED` schema / unknown items.

**Side effects**: audit `catalog.quick-pad.update`, entity `quick-pad-layout`, entityId = `deviceId ?? locationId`, entityLabel = `location.name` or `"<location.name> · <device.name>"` (device id if no name), `before`/`after` = resolved layouts.
**Transaction**: single (layout + quickPadOrder updates + audit).

---

### 4.14 `DELETE /api/v1/quick-pad-layout?locationId=&deviceId=`

Drop a device's own layout so it follows the location layout again ("Use location layout").

**Guards**: JWT; `catalog.manage`.
**Query**: `deviceId` **required** → if absent `400 VALIDATION_FAILED`, message `Only device layouts can be reset` (no details). Location/device resolution as §4.12.

**Behaviour**: `before = layoutFor(...)`; delete the saved device layout if any (idempotent — succeeds and audits even if none existed); `after = layoutFor(...)` (`source` becomes `location` or `default`).

**Response 200** (not 204): `QuickPadLayout` (`after`).

**Side effects**: audit `catalog.quick-pad.reset-device`, entity `quick-pad-layout`, entityId = deviceId, entityLabel `"<location.name> · <device.name>"`, before/after.
**Transaction**: single.

---

### 4.15 `GET /api/v1/kitchen-stations?locationId=`

**Guards**: JWT; allowed if user has `kot.view`; otherwise seller-or-viewer (`403 FORBIDDEN { permission:'pos.sale.create' }`).
**Query**: `locationId` (FE always sends) else `X-Location-Id` — resolution/errors as §4.8.

**Response type**:

```ts
export interface KitchenStation {
  id: string;
  locationId: LocationId;
  code: string;
  name: string;
  /** Simulated printer name (hardware is simulated in the prototype, INS-421…434). */
  printerName: string;
}
```

Order: **creation order** (`createdAt` asc) — the seed test expects `['KIT', 'BAR']`, not alphabetical. `tenantId` is not returned.

**Response 200**:

```json
[
  {
    "id": "st_01KITCHEN",
    "locationId": "loc_01MAIN",
    "code": "KIT",
    "name": "Main Kitchen",
    "printerName": "Kitchen Printer 1"
  },
  {
    "id": "st_01BAR",
    "locationId": "loc_01MAIN",
    "code": "BAR",
    "name": "Beverage Bar",
    "printerName": "Bar Printer"
  }
]
```

**Side effects**: none.

---

## 5. Business rules

1. **Tenant isolation**: every lookup is by `tenantId` from the JWT; another tenant's category/product/location/device is `404` (products, categories, devices) or `403 LOCATION_NOT_ALLOWED` (locations).
2. **Category tree** has unlimited depth via `parentId`; a category cannot be moved under itself or a descendant (`validation.categoryCycle`) (A-101).
3. **Deactivating a category** is blocked (409, `{children, products}`) while it has active direct subcategories or active direct products. Nothing is ever deleted (A-101).
4. **Codes** (category, product) are unique per tenant, case-insensitive; different tenants may reuse codes (A-102). Product codes are also checked against ingredients.
5. **Barcodes** are unique per tenant across all products (items and ingredients), exact match; a product cannot list the same barcode twice (A-102).
6. **Products are tenant-wide**; each location has its own row for sold-here (`enabled`), available-now, stock note, price override, kitchen station, service-charge flag and Quick Pad order. Switching off keeps the row and price (A-103, A-111).
7. **A new product is sold nowhere** until enabled per location (CAT-005). A new location likewise has no products (see settings doc).
8. **Effective price** = location override, else base price; prices are in the tenant currency only (A-104, A-108).
9. **Lowering an effective selling price** on CAT-006 (base or location; including clearing an override above base) is a price override: `pos.price.override` + employee PIN + reason; raising needs only `catalog.manage` (A-104). Decision for backend: the mock lets `PATCH /products/:id` change `basePrice` (also downwards) with only `catalog.manage` and no PIN — the FE product form does send `basePrice`. Recommended: keep the mock behaviour for compatibility, or apply the same lowering rule there (it would return 428 and the FE would need a PIN dialog on CAT-004 — coordinate with FE first).
10. **Every catalog write is audited** with before/after; only PIN-protected writes carry employee and reason (A-004).
11. **Quick Pad layouts** resolve Device → Location → default and are always merged with the live catalog: new items appended, removed items dropped (A-105). Saving a location layout rewrites `quickPadOrder` so the POS feed follows it.
12. **POS feed** shows only active, enabled products; unavailable items are still returned (flagged by the POS, A-204); `showOnQuickPad=false` items are returned for search/scan but get no button.
13. **Stock in the feed**: with `INVENTORY`, every sold product carries `stock` (A-244). Recipe dishes report "can make" (A-256). At 0 the POS blocks selling (A-245) — enforcement at sale time is in the orders doc.
14. **Kitchen station** must belong to the same location as the row (A-111, A-306).
15. **Translations**: optional `ta`/`si`; blanks dropped; English `name` is the fallback (A-107).
16. **Images**: optional data URL (png/jpeg/webp) or https URL, ≤ 200 000 chars (A-110).
17. **POS mixed levels**: when drilling into a category the POS shows its own products next to its subcategories — purely client-side; the API just provides `parentId` and `categoryId` (A-106).

---

## 6. State machines

No formal state machine. Flags:

- `Category.isActive` / `Product.isActive`: `true ⇄ false` (category deactivation guarded by rule 3).
- `LocationProduct.enabled`: absent → (PUT) row created → `true ⇄ false`; never deleted.

---

## 7. Sensitive actions used

| Action code          | Permission           | Endpoint            | When                                         |
| -------------------- | -------------------- | ------------------- | -------------------------------------------- |
| `pos.price.override` | `pos.price.override` | `PUT /price-matrix` | Any change lowers an effective selling price |

Reasons applicable to `pos.price.override` in the seed: `PRICE_CORRECTION`, `MANAGER_INSTRUCTION`, `OTHER` (comment ≥ 3 chars required) — see 04.

---

## 8. Acceptance tests

Seed reference: tenant `ten_01PILOT` (owner `owner@pilot.demo` all locations; manager `manager@pilot.demo` MAIN+BAKERY; cashier `cashier@pilot.demo` MAIN; kitchen `kitchen@pilot.demo` MAIN), tenant `ten_02GROCERY` (`owner@grocery.demo`). Employee PINs: `2222` Suresh Kumar (manager, has `pos.price.override`), `3333` Fathima Rizvi (cashier, lacks it). 82 sellable pilot products (D04 inactive). Devices at MAIN: `dev_01`, `dev_02`, `dev_03`; `dev_04` at BAKERY.

1. **Tenant-scoped category list** — Given owner@pilot, When `GET /categories?parentId=root`, Then codes are `RICE, KOTTU, SHORT, BAKERY, DRINKS, HOPPERS, NOODLES, SOUPS, DEVILLED, DESSERTS` (sortOrder). Given owner@grocery, Then `DAIRY, DRY`.
2. **Pagination & clamping** — Given owner@pilot, When `GET /products?page=2&pageSize=5`, Then `{page:2,pageSize:5,total:82}`, 5 items, first code `B06`. When `pageSize=1000`, Then `pageSize = 100`. When `page=99`, Then `items = []`.
3. **Product filters** — `search=kottu` → codes `K01…K09`; `search=4790001000123` → `[B03]` (barcode); `categoryId=cat_01DRINKS&active=true` → `D01,D02,D03,D05…D14` (descendants included, D04 excluded); `active=false` → `[D04]`.
4. **Cross-tenant product is NOT_FOUND** — Given owner@grocery, When `GET /products/prd_01R01` Then `404 NOT_FOUND`; When `PATCH /products/prd_01R01 {name:'Hacked'}` Then `404 NOT_FOUND`.
5. **Permissions** — Given cashier, When `POST /products` Then `403 FORBIDDEN details.permission='catalog.manage'`. Given kitchen, When `GET /categories` Then `403 FORBIDDEN`.
6. **Body validation** — Given owner, When `POST /products` with `name:'x'`, `basePrice.amount:12.5`, Then `400 VALIDATION_FAILED` with `fieldErrors.name='validation.nameMin'` and `fieldErrors['basePrice.amount']='validation.priceMinorUnits'`. When `categoryId:'cat_02DAIRY'` (other tenant) Then `fieldErrors = { categoryId: 'validation.categoryRequired' }` exactly.
7. **Duplicate codes** — Given owner@pilot, When creating product code `r01` (R01 exists) Then `409 CONFLICT`; creating category `KOTTU` Then `409 CONFLICT`. Given owner@grocery, When creating category `KOTTU` Then 201 with `tenantId='ten_02GROCERY'`.
8. **Barcode uniqueness** — Given owner@pilot, When creating with `barcodes:['4790001000123']` (B03's) Then `400 fieldErrors.barcodes='validation.barcodeTaken'`; with `['111','111']` Then `fieldErrors.barcodes='validation.barcodeDuplicate'`. Create with `['222']` OK; When `PATCH` it with `['222','4790001000123']` Then `barcodeTaken`. When `PATCH` B03 with its own barcodes Then 200 `barcodes:['4790001000123']`.
9. **Create & update product** — Given manager, When `POST /products` (S99 Egg Roll Rs 160) Then 201 `{code:'S99', isActive:true, barcodes:[]}` and `GET /products/:id` equals it. When `PATCH {basePrice:{17500 LKR}, isActive:false}` Then `basePrice.amount=17500, isActive=false, code='S99'`.
10. **Location required** — Given owner with no `X-Location-Id`, When `GET /location-products` Then `400 VALIDATION_FAILED`.
11. **POS feed** — Given cashier at MAIN, When `GET /location-products`, Then 81 items; D04 absent; D03 `price.amount=40000, priceOverride.amount=40000`; R06 `isAvailable=false`; R03 `stockNote='3 left'`; `quickPadOrder` is non-decreasing.
12. **Per-location feed** — Given manager at BAKERY, Then the set of `categoryId` is `{cat_01BAKERY, cat_01HOT, cat_01COLD, cat_01SHORT}` and D01 `price.amount=7000`.
13. **Deactivation reflected** — Given owner at MAIN, When `PATCH /products/prd_01S01 {isActive:false}` Then the feed has no S01.
14. **Feed denied** — Given kitchen at MAIN, When `GET /location-products` Then `403 FORBIDDEN`.
15. **Category tree** — Given owner, When `GET /categories?tree=true`, Then depth-first codes `RICE, -FRIED, -BIRIYANI, KOTTU, SHORT, BAKERY, DRINKS, -HOT, -COLD, HOPPERS, NOODLES, SOUPS, DEVILLED, DESSERTS`; FRIED `{path:['Rice & Curry'], productCount:5, childCount:0}`; RICE `{productCount:7, childCount:2}`.
16. **Descendant filter** — When `GET /products?categoryId=cat_01RICE` Then `total=16`.
17. **Cycle** — When `PATCH /categories/cat_01RICE {parentId:'cat_01FRIED'}` Then `400` with `fieldErrors = { parentId: 'validation.categoryCycle' }`.
18. **Deactivation guard** — When `PATCH /categories/cat_01RICE {isActive:false}` Then `409 CONFLICT details {children:2, products:7}`. Given a new empty category SEASONAL under SHORT, When deactivated Then `isActive=false`, and `GET /categories?tree=true&active=true` does not contain it.
19. **Category audit** — When `PATCH /categories/cat_01KOTTU {name:'Kottu Roti'}` Then the newest audit event for `entity=category, entityId=cat_01KOTTU` is `{action:'catalog.category.update', userName:'Nirmala Rajan', before.name:'Kottu', after.name:'Kottu Roti'}`.
20. **Switch on/off (CAT-005)** — Given manager at BAKERY, `GET /location-products?all=true` shows K01 `enabled:false`. When `PUT /location-products/prd_01K01?locationId=loc_01BAKERY {enabled:true}` Then the default feed contains K01. When D01 is set `{enabled:false}` Then the feed lacks D01; When set `{enabled:true}` again Then response `price.amount=7000` (override survived).
21. **Back office other location** — Given manager at MAIN, When `GET /location-products?locationId=loc_01BAKERY&all=true` Then every item has `locationId='loc_01BAKERY'`. Given cashier at MAIN, When `?locationId=loc_01BAKERY` Then `403 LOCATION_NOT_ALLOWED`; When `?all=true` Then `403 FORBIDDEN`.
22. **Price grid** — Given manager at MAIN, When `GET /price-matrix?categoryId=cat_01HOT`, Then `locations` codes (sorted) `['BAK','MAIN']` and D01 row `{basePrice.amount:8000, prices:{loc_01MAIN:null, loc_01BAKERY:{amount:7000}}, enabled:{loc_01MAIN:true, loc_01BAKERY:true}}`.
23. **Price increases need no PIN** — When `PUT /price-matrix` with K01 base → 95000 and K01 @BAKERY → 99000, Then `{updated:2}`, K01 `basePrice.amount=95000`, audit `catalog.price.change` labels newest-first `['Chicken Kottu · Bakery Outlet','Chicken Kottu · Base price']`, `employee=null`.
24. **Price lowering needs PIN** — When R01 @MAIN → 70000 without verification Then `428 VERIFICATION_REQUIRED`. PIN `3333` for `pos.price.override` is refused at verify time (`EMPLOYEE_NOT_AUTHORIZED`, `details.employee='Fathima Rizvi'`). With PIN `2222` + `{reasonCode:'OTHER', reasonComment:'Lunch promotion'}` Then success and newest audit `{employee.fullName:'Suresh Kumar', reason:{code:'OTHER',label:'Other',comment:'Lunch promotion'}, before:null, after.amount:70000}`. Re-using the same verification for R01 @MAIN → 65000 Then `428 VERIFICATION_REQUIRED`.
25. **"Other" needs a comment** — With a fresh `2222` verification and `{reasonCode:'OTHER'}` (no comment) lowering R01 base to 100, Then `400` with `fieldErrors = { reasonComment: 'validation.commentRequired' }`.
26. **Default layout & save** — Given owner at MAIN, `GET /quick-pad-layout?locationId=loc_01MAIN` Then `updatedAt=null`, first categories `[cat_01RICE, cat_01FRIED, cat_01BIRIYANI]`, `productOrder.cat_01SHORT` starts `[S01..S05]`. When `PUT` with SHORT first, colour `{cat_01SHORT:'#ff8800'}`, `productOrder.cat_01SHORT=['prd_01S05','prd_01S01']`, Then `updatedAt` set, `categoryOrder[0]='cat_01SHORT'`, `productOrder.cat_01SHORT` starts `[S05,S01,S02,S03,S04]` (missing appended). And the feed's SHORT items start `S05,S01,S02,S03,S04`.
27. **Layout permissions** — Given cashier at MAIN, `GET` succeeds; `PUT` the same layout Then `403 FORBIDDEN`.
28. **Translations & images** — Given owner, When creating with `nameTranslations:{ta:'முட்டை ரோல்', si:'  '}` and a PNG data URL, Then `nameTranslations` equals `{ta:'முட்டை ரோல்'}` and `imageUrl` starts with `data:image/png`. When `PATCH {imageUrl:'javascript:alert(1)'}` Then `fieldErrors = { imageUrl: 'validation.imageFormat' }`. After enabling at MAIN, the feed item carries the same translations and image.
29. **Stations** — Given manager at MAIN, `GET /kitchen-stations?locationId=loc_01MAIN` → codes `['KIT','BAR']`, second `{name:'Beverage Bar', printerName:'Bar Printer'}`. Feed: D01 `{stationId:'st_01BAR', serviceCharge:true}`, S01 `stationId=null`. When `PUT` S01 `{stationId:'st_01KITCHEN', serviceCharge:false}` Then echoed. When `stationId:'st_01BAKCOUNTER'` (Bakery's) Then `fieldErrors = { stationId: 'validation.stationRequired' }`.
30. **Device → location → default** — Given owner at MAIN: `GET ?deviceId=dev_02` → `{deviceId:'dev_02', source:'default'}`. After saving a location layout with SHORT first → `source:'location'`. When `PUT ?deviceId=dev_02` with DRINKS first → `{source:'device', deviceId:'dev_02'}`, `categoryOrder[0]='cat_01DRINKS'`; `GET ?deviceId=dev_01` still starts with `cat_01SHORT`. When `DELETE ?deviceId=dev_02` → `source:'location'`, first `cat_01SHORT`. When `GET ?locationId=loc_01MAIN&deviceId=dev_04` (Bakery device) → `404 NOT_FOUND`.

Additional tests recommended (behaviour derived from the mock, not in the test file): `DELETE /quick-pad-layout` without `deviceId` → 400; `PUT /quick-pad-layout` with an unknown product id → 400; `GET /kitchen-stations` as kitchen role → 200.

---

## 9. Implementation notes for Claude Code

**Files** (module `src/modules/catalog/`):

| File                                                               | Content                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog.module.ts`                                                | imports `PrismaModule`, `AuditModule`, `AccessModule` (SensitiveActionService), `InventoryModule` (on-hand aggregation), `RecipesModule` (can-make) — or a read-only `StockReadService` to avoid cycles                                                                             |
| `categories.controller.ts` / `categories.service.ts`               | §4.1–4.3                                                                                                                                                                                                                                                                            |
| `products.controller.ts` / `products.service.ts`                   | §4.4–4.7                                                                                                                                                                                                                                                                            |
| `location-products.controller.ts` / `location-products.service.ts` | §4.8–4.9, `toLocationProduct`, `upsertRow`                                                                                                                                                                                                                                          |
| `price-matrix.controller.ts` / `price-matrix.service.ts`           | §4.10–4.11                                                                                                                                                                                                                                                                          |
| `quick-pad.controller.ts` / `quick-pad.service.ts`                 | §4.12–4.14, `layoutFor`                                                                                                                                                                                                                                                             |
| `kitchen-stations.controller.ts`                                   | §4.15 (read only)                                                                                                                                                                                                                                                                   |
| `catalog-tree.util.ts`                                             | `buildTree`, `subtreeIds`, `bySortOrder`                                                                                                                                                                                                                                            |
| `target-location.util.ts`                                          | `targetLocation`, `targetDevice`, `requireCatalogReadOrSell`                                                                                                                                                                                                                        |
| `dto/*.dto.ts`                                                     | `CreateCategoryDto`, `UpdateCategoryDto`, `CategoryListQueryDto`, `CreateProductDto`, `UpdateProductDto`, `ProductListQueryDto`, `LocationProductListQueryDto`, `UpdateLocationProductDto`, `PriceMatrixQueryDto`, `UpdatePricesDto`, `QuickPadQueryDto`, `UpdateQuickPadLayoutDto` |
| `catalog.mapper.ts`                                                | Prisma rows → `Category`, `Product`, `LocationProduct`, `Money`                                                                                                                                                                                                                     |

Other modules depend on this one: Orders (live location price, `enabled`/`isAvailable` check, `serviceCharge`, `stationId`, `taxMode`), POS adjustments (`PRICE` previous value), Restaurant/KOT (station routing), Settings (stations, new-location defaults), Reports.

### 9.1 Helpers

```ts
const matches = (search: string | undefined, ...fields: string[]) => {
  const q = search?.trim().toLowerCase();
  return !q || fields.some((f) => f.toLowerCase().includes(q));
};

/** Drop blank translations so the English name is used instead. */
const cleanTranslations = (t?: NameTranslations): NameTranslations =>
  Object.fromEntries(Object.entries(t ?? {}).filter(([, v]) => v?.trim())) as NameTranslations;

const bySortOrder = (a: Category, b: Category) =>
  a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
```

For SQL search use `ILIKE '%' || q || '%'` on name/code and `EXISTS (SELECT 1 FROM "ProductBarcode" b WHERE b."productId" = p.id AND b.code ILIKE ...)`.

### 9.2 Category tree (port of `buildTree`)

```ts
function buildTree(categories: Category[], products: { categoryId: string }[]): CategoryTreeNode[] {
  const ids = new Set(categories.map((c) => c.id));
  const children = new Map<string | null, Category[]>();
  for (const c of categories) {
    const key = c.parentId && ids.has(c.parentId) ? c.parentId : null; // orphan → root
    children.set(key, [...(children.get(key) ?? []), c]);
  }
  const out: CategoryTreeNode[] = [];
  const walk = (parentId: string | null, depth: number, path: string[]) => {
    for (const c of (children.get(parentId) ?? []).sort(bySortOrder)) {
      out.push({
        ...c,
        depth,
        path,
        childCount: children.get(c.id)?.length ?? 0,
        productCount: products.filter((p) => p.categoryId === c.id).length, // all non-ingredient products
      });
      walk(c.id, depth + 1, [...path, c.name]);
    }
  };
  walk(null, 0, []);
  return out;
}

/** The category and every descendant id. */
function subtreeIds(categories: Category[], rootId: string): Set<string> {
  const ids = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of categories) {
      if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) {
        ids.add(c.id);
        grew = true;
      }
    }
  }
  return ids;
}

// GET /categories?tree=true
const all = await categoriesOfTenant();
if (active === true) {
  const hidden = new Set(all.filter((c) => !c.isActive).flatMap((c) => [...subtreeIds(all, c.id)]));
  return buildTree(
    all.filter((c) => !hidden.has(c.id)),
    productsOfTenant /* kind != INGREDIENT */,
  );
}
return buildTree(all, productsOfTenant);
```

Category counts per tenant are small (tens–hundreds): load all categories in one query and compute in memory. `subtreeIds` may alternatively be a recursive CTE.

### 9.3 Uniqueness

```ts
// code: compare lower-case among the tenant's rows except self
if (
  await prisma.product.findFirst({
    where: { tenantId, codeLower: code.toLowerCase(), NOT: { id: exceptId } },
  })
)
  throw new ApiException('CONFLICT', 409, `Code ${code} is already in use`, {
    field: 'code',
    fieldErrors: { code: 'validation.codeTaken' },
  });

// barcodes: any product (any kind) except self
for (const code of barcodes) {
  const owner = await prisma.productBarcode.findFirst({
    where: { tenantId, code, NOT: { productId: exceptId } },
    include: { product: true },
  });
  if (owner)
    throw new ApiException(
      'VALIDATION_FAILED',
      400,
      `Barcode ${code} is already used by ${owner.product.code} ${owner.product.name}`,
      { fieldErrors: { barcodes: 'validation.barcodeTaken' } },
    );
}
```

### 9.4 Target location / device / read access

```ts
function requireCatalogReadOrSell(ctx: RequestContext) {
  if (!ctx.permissions.has('catalog.view') && !ctx.permissions.has('pos.sale.create'))
    throw new ApiException('FORBIDDEN', 403, 'Missing permission pos.sale.create', {
      permission: 'pos.sale.create',
    });
}

/** `?locationId=` (back office, must be allowed) or the X-Location-Id location. */
function targetLocation(ctx: RequestContext, locationId?: string): Location {
  if (locationId) {
    const l = ctx.locations.find((x) => x.id === locationId);
    if (!l)
      throw new ApiException('LOCATION_NOT_ALLOWED', 403, 'Location not allowed', { locationId });
    return l;
  }
  if (!ctx.currentLocation)
    throw new ApiException('VALIDATION_FAILED', 400, 'Select a location first', {
      header: 'X-Location-Id',
    });
  return ctx.currentLocation;
}

/** `?deviceId=` must be one of the tenant's devices at that location (active or not). */
async function targetDevice(
  ctx: RequestContext,
  location: Location,
  deviceId?: string,
): Promise<Device | null> {
  if (!deviceId) return null;
  const d = await prisma.device.findFirst({
    where: { id: deviceId, tenantId: ctx.tenant.id, locationId: location.id },
  });
  if (!d) throw new ApiException('NOT_FOUND', 404, 'Device not found at this location');
  return d;
}
```

### 9.5 Location row upsert (port of `upsertRow`)

```ts
async function upsertRow(
  tx,
  ctx,
  locationId: string,
  productId: string,
  patch: Partial<LocationProductRow>,
) {
  let row = await tx.locationProduct.findUnique({
    where: { tenantId_locationId_productId: { tenantId: ctx.tenant.id, locationId, productId } },
  });
  if (!row) {
    const count = await tx.locationProduct.count({
      where: { tenantId: ctx.tenant.id, locationId },
    });
    row = await tx.locationProduct.create({
      data: {
        tenantId: ctx.tenant.id,
        locationId,
        productId,
        enabled: false,
        isAvailable: true,
        priceOverrideMinor: null,
        quickPadOrder: count + 1,
        stationId: null,
        serviceCharge: false,
      },
    });
  }
  const data = { ...patch };
  if ('stockNote' in data && (data.stockNote === null || data.stockNote === ''))
    data.stockNote = null;
  return tx.locationProduct.update({ where: {/* pk */}, data });
}
```

### 9.6 Stock for the POS feed (port of `stockForSale` + `locationStock`)

Depends on the inventory ledger (`11-inventory.md`: on hand = Σ movement quantities per product+location; `minStock` per product+location, default 0) and recipes (`13-recipes`: active recipe lines, prepared items).

```ts
const statusOf = (onHand: number, minStock: number): StockStatus =>
  onHand <= 0 ? 'OUT' : minStock > 0 && onHand <= minStock ? 'LOW' : 'OK';

function stockForSale(
  product,
  locationId,
  onHandIndex /* Map<productId:locationId, qty> */,
): LocationStock {
  const recipe = activeRecipe(product.id); // REC: made to order
  const prepared = preparedCount(product.id, locationId); // AVAILABLE, remaining > 0, expiresAt > now; Σ remaining
  if (!recipe) {
    const qty = onHandIndex.get(`${product.id}:${locationId}`) ?? 0;
    const minStock = minStockOf(product.id, locationId); // default 0
    return {
      onHand: qty,
      minStock,
      unit: product.stockUnit ?? 'pcs',
      status: statusOf(qty, minStock),
      ...(prepared ? { prepared } : {}),
    };
  }
  // can make = scarcest ingredient + prepared
  let fromIngredients = Infinity;
  let limitedBy: string | undefined;
  for (const l of recipe.lines) {
    const have = Math.max(0, onHandIndex.get(`${l.ingredientId}:${locationId}`) ?? 0);
    const servings = Math.floor(have / l.quantity);
    if (servings < fromIngredients) {
      fromIngredients = servings;
      limitedBy = ingredientName(l.ingredientId);
    }
  }
  if (!Number.isFinite(fromIngredients)) fromIngredients = 0;
  const canMake = fromIngredients + prepared;
  return {
    onHand: canMake,
    minStock: 0,
    unit: 'portion',
    status: canMake <= 0 ? 'OUT' : 'OK',
    madeToOrder: true,
    ...(prepared ? { prepared } : {}),
    ...(limitedBy ? { limitedBy } : {}),
  };
}
// stock = tenant.features.has('INVENTORY') ? stockForSale(...) : null
```

Note the recipe branch is used whenever an **active recipe** exists, regardless of the `RECIPES` feature flag (mock behaviour). Build `onHandIndex` once per request with `SELECT "productId","locationId",SUM(quantity) FROM "StockMovement" WHERE "tenantId"=$1 GROUP BY 1,2` (or the balance table defined in 11).

### 9.7 Price matrix update (port)

```ts
async updatePrices(ctx, input: UpdatePricesDto) {
  return prisma.$transaction(async (tx) => {
    const currency = ctx.tenant.currency;
    const resolved = [];
    for (const [i, change] of input.changes.entries()) {
      const product = await findProduct(tx, ctx, change.productId);             // 404
      if (change.price && change.price.currency !== currency)
        throw fieldError(`changes.${i}.price`, 'validation.priceRequired', 'Wrong currency');
      if (change.locationId === null) {
        const before = product.basePrice, after = change.price!;
        resolved.push({ product, location: null, before, after, lowers: after.amount < before.amount });
        continue;
      }
      const location = ctx.locations.find((l) => l.id === change.locationId);
      if (!location) throw new ApiException('LOCATION_NOT_ALLOWED', 403, 'Location not allowed', { locationId: change.locationId });
      const before = (await rowFor(tx, ctx, location.id, product.id))?.priceOverride ?? null;
      const effBefore = before ?? product.basePrice;
      const effAfter = change.price ?? product.basePrice;
      resolved.push({ product, location, before, after: change.price, lowers: effAfter.amount < effBefore.amount });
    }
    const verified = resolved.some((r) => r.lowers)
      ? await sensitive.consume(tx, ctx, input.verification, 'pos.price.override')
      : undefined;
    for (const r of resolved) {
      if (r.location === null) await tx.product.update({ where: { id: r.product.id }, data: { basePriceMinor: r.after.amount } });
      else await upsertRow(tx, ctx, r.location.id, r.product.id, { priceOverrideMinor: r.after?.amount ?? null });
      await audit.record(tx, ctx, {
        action: 'catalog.price.change', entity: 'product', entityId: r.product.id,
        entityLabel: `${r.product.name} · ${r.location?.name ?? 'Base price'}`,
        before: r.before, after: r.after, ...(verified ? { verified } : {}),
      });
    }
    return { updated: resolved.length };
  });
}
```

### 9.8 Quick Pad resolution (port of `layoutFor`)

```ts
async function layoutFor(
  ctx,
  location: Location,
  deviceId: string | null,
): Promise<QuickPadLayout> {
  // live categories: ACTIVE categories in tree order (buildTree on the active subset —
  // an active child of an inactive parent becomes a root here)
  const categories = buildTree(
    (await categoriesOfTenant()).filter((c) => c.isActive),
    [],
  ).map((c) => c.id);
  const products = new Map((await sellableProductsOfTenant()).map((p) => [p.id, p])); // kind != INGREDIENT
  const rows = (await locationRows(location.id))
    .filter(
      (r) =>
        r.enabled &&
        products.get(r.productId)?.isActive &&
        products.get(r.productId)?.showOnQuickPad !== false,
    )
    .sort((a, b) => a.quickPadOrder - b.quickPadOrder);

  const deviceLayout = deviceId ? await saved(location.id, deviceId) : undefined;
  const savedLayout = deviceLayout ?? (await saved(location.id, null));
  const source = deviceLayout ? 'device' : savedLayout ? 'location' : 'default';

  const mergeOrder = (savedOrder: string[] | undefined, live: string[]) => {
    const liveSet = new Set(live);
    const kept = (savedOrder ?? []).filter((id) => liveSet.has(id));
    const keptSet = new Set(kept);
    return [...kept, ...live.filter((id) => !keptSet.has(id))];
  };

  const productOrder: Record<string, string[]> = {};
  for (const categoryId of categories) {
    const live = rows
      .filter((r) => products.get(r.productId)?.categoryId === categoryId)
      .map((r) => r.productId);
    if (live.length)
      productOrder[categoryId] = mergeOrder(savedLayout?.productOrder[categoryId], live);
  }
  return {
    locationId: location.id,
    deviceId,
    source,
    categoryOrder: mergeOrder(savedLayout?.categoryOrder, categories),
    categoryColors: Object.fromEntries(
      Object.entries(savedLayout?.categoryColors ?? {}).filter(([id]) => categories.includes(id)),
    ),
    productOrder,
    updatedAt: savedLayout?.updatedAt ?? null,
  };
}
```

`PUT` location layout — renumber the POS feed:

```ts
if (!deviceId) {
  for (const ids of Object.values(input.productOrder)) {
    for (const [index, productId] of ids.entries()) {
      await tx.locationProduct.updateMany({
        where: { tenantId, locationId: location.id, productId },
        data: { quickPadOrder: index + 1 },
      });
    }
  }
}
```

### 9.9 DTO notes

- Use `class-validator` with `message` = the i18n keys above; nested `MoneyDto` with `@IsInt({message:'validation.priceMinorUnits'})`, `@IsPositive({message:'validation.pricePositive'})`, `@IsNumber({}, {message:'validation.priceRequired'})`.
- Image regex: `/^(data:image\/(png|jpeg|webp);base64,|https:\/\/)/`, `@MaxLength(200000, {message:'validation.imageTooLarge'})`.
- Code regex: `/^[A-Za-z0-9_-]+$/` after trim; `@MaxLength(20, {message:'validation.codeMax'})`.
- Barcode duplicates: custom `@ArrayUnique({message:'validation.barcodeDuplicate'})` after trimming each value.
- PriceChange cross-field rule (`locationId === null && price === null` → `changes.<i>.price: validation.priceRequired`) in a custom validator.
- Flatten errors to dotted paths (`basePrice.amount`, `changes.0.price`) per 01 §7.3.

### 9.10 Decisions for backend (summary)

1. `GET /location-products` tie-break on equal `quickPadOrder` → by `code`.
2. Currency check on product create/update (mock: none).
3. Category deactivation 409: add `details.reason = 'CATEGORY_IN_USE'` (mock: none).
4. `PATCH /products` lowering `basePrice` without PIN (mock allows) — keep or align with rule 9.
5. Duplicate entries in `PUT /price-matrix.changes` (mock: applied in order).
6. Unknown-items error on `PUT /quick-pad-layout` has no `fieldErrors` (mock) — optionally add `_: validation.invalid`.
7. Zod-default messages (missing/invalid type, enum) have no i18n key → use `validation.invalid` (01 §7.3).
8. `price-matrix.locations` order → by location `code`.
9. Images may be stored in object storage, returning an https URL.
