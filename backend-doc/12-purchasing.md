# 12 — Purchasing: Suppliers, Purchase Orders, Goods Receipts (PUR-001…004)

> Conventions (prefix, headers, error envelope, pagination, money, IDs, transactions, audit) are in `01-architecture-and-conventions.md`, `02-auth-and-identity.md`, `03-access-control.md`, `04-audit-and-reasons.md`. Stock posting rules, `InventoryService`, numbering and the `PURCHASE` movement type are defined in **`11-inventory.md`** (canonical) and are only referenced here.
>
> **Behaviour reference (source of truth):**
>
> - `fe-reference/api-client/endpoints.ts` → `suppliers.*`, `purchaseOrders.*`, `goodsReceipts.*`
> - `fe-reference/types/purchasing.ts`
> - `fe-reference/validation/purchasing.ts`
> - `fe-reference/mocks/handlers/purchasing.ts` + `purchasing.test.ts`
> - `fe-reference/mocks/inventory.ts` (`postMovement`, `nextInventoryNumber`)
> - `fe-reference/mocks/db/purchasing-seed.ts`
> - `apps/web/src/features/purchasing/pages/purchase-order-form-page.tsx` (last-cost suggestion is computed client-side)
> - `fe-reference/ASSUMPTIONS.md` A-250, A-251, A-252, A-253, A-254, A-255, A-258, A-263

---

## 1. Purpose & scope

Supplier → Purchase order (PO) → Goods receipt (GRN) (A-250).

| Screen  | What it needs                                                                                                               |
| ------- | --------------------------------------------------------------------------------------------------------------------------- |
| PUR-001 | Supplier list with derived "open orders", "last order", "value received"; search; active filter.                            |
| PUR-002 | Supplier create/edit, activate/deactivate (never deleted).                                                                  |
| PUR-003 | Purchase orders: create as DRAFT, edit DRAFT, place (→ ORDERED), cancel with reason (before anything arrives); list/filter. |
| PUR-004 | Receive a delivery against a PO (full or partial) → GRN + `PURCHASE` stock movements; GRN list/detail.                      |

**Only receiving changes stock** (A-250). Placing or cancelling an order moves nothing.

Not in scope (A-252, A-253 — future): approval steps, tax on POs, supplier price lists, emailing POs, short-closing a partly received PO, returns to supplier, supplier invoices/payables. The supplier's invoice number is only recorded on the GRN. The "last cost paid" suggestion and the requirement-planner/production-plan "create PO" prefill (A-258, A-263) are computed client-side from existing endpoints.

---

## 2. Feature gate & permissions

Every endpoint in this document (mock `purchasingContext`):

1. `JwtAuthGuard`
2. `@RequireFeature('PURCHASING')` → `403 FEATURE_NOT_ENABLED { feature: 'PURCHASING' }`
3. `@RequirePermission('purchasing.manage')` → `403 FORBIDDEN { permission: 'purchasing.manage' }`

`X-Location-Id` is **optional** (no `@RequireLocation()`); if sent it is validated (`LOCATION_NOT_ALLOWED`) but nothing in this module depends on it. Location scoping uses the **user's allowed locations** (`myLocationIds = ctx.locations.map(l => l.id)`).

| Endpoint         | Feature      | Permission          |
| ---------------- | ------------ | ------------------- |
| all 15 endpoints | `PURCHASING` | `purchasing.manage` |

Seeded roles: Owner and Manager have `purchasing.manage`; Cashier, Waiter, Kitchen, Field Sales, Rider do not. The grocery tenant (`ten_02GROCERY`) does **not** have the `PURCHASING` feature.

### Location access check

Same as 11 §2:

```ts
if (!myLocationIds.includes(locationId))
  throw new ApiException('FORBIDDEN', 403, 'No access to that location', {
    reason: 'LOCATION_ACCESS',
    locationId,
  });
```

Suppliers are **tenant-wide** (A-251). Purchase orders and goods receipts belong to their **deliver-to location** and are visible only to users with access to it (A-250).

---

## 3. Data model (Prisma)

```prisma
enum PurchaseOrderStatus {
  DRAFT
  ORDERED
  PARTIALLY_RECEIVED
  RECEIVED
  CANCELLED
}

model Supplier {
  id               String   @id                 // sup_<ulid>
  tenantId         String
  code             String                        // SUP-001 (3-digit, see rule 3)
  name             String                        // trimmed, 2..80
  nameLower        String                        // lower(name) — case-insensitive uniqueness
  contactName      String?                       // ≤80
  phone            String?                       // ≤30; E.164 when normalisable, else as typed
  email            String?                       // valid email
  address          String?                       // ≤200
  paymentTermsDays Int                           // 0..365; 0 = cash on delivery
  note             String?                       // ≤500
  isActive         Boolean  @default(true)
  createdAt        DateTime @default(now()) @db.Timestamptz(3)
  updatedAt        DateTime @updatedAt      @db.Timestamptz(3)
  purchaseOrders   PurchaseOrder[]

  @@unique([tenantId, code])
  @@unique([tenantId, nameLower])
  @@index([tenantId, isActive, name])
}

model PurchaseOrder {
  id            String              @id          // po_<ulid>
  tenantId      String
  number        String                           // PO-000001 (per tenant)
  supplierId    String
  supplierName  String                           // snapshot at create/update
  locationId    String                           // deliver-to
  status        PurchaseOrderStatus @default(DRAFT)
  expectedDate  String?                          // 'YYYY-MM-DD' (store as @db.Date and format, or as text)
  totalMinor    BigInt                           // Σ quantity × unitCost (see rule 13 on size)
  note          String?                          // ≤200
  createdBy     String                           // user displayName snapshot
  createdByUserId String
  createdAt     DateTime            @default(now()) @db.Timestamptz(3)
  orderedAt     DateTime?           @db.Timestamptz(3)
  cancelledBy   String?
  cancelledByUserId String?
  cancelledAt   DateTime?           @db.Timestamptz(3)
  cancelReason  String?                          // 3..200
  version       Int                 @default(0)  // optimistic lock (optional; or SELECT … FOR UPDATE)
  supplier      Supplier            @relation(fields: [supplierId], references: [id])
  lines         PurchaseOrderLine[]
  receipts      GoodsReceipt[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, createdAt])
  @@index([tenantId, supplierId, status])
  @@index([tenantId, status])
}

model PurchaseOrderLine {
  id               String  @id                   // pol_<ulid>
  purchaseOrderId  String
  position         Int                            // input order
  productId        String
  productName      String                         // snapshot
  productCode      String                         // snapshot
  unit             StockUnit                      // snapshot (product.stockUnit ?? pcs)
  quantity         Int                            // 1..100000
  receivedQuantity Int     @default(0)            // 0..quantity
  unitCostMinor    Int                            // 0..100000000
  purchaseOrder    PurchaseOrder @relation(fields: [purchaseOrderId], references: [id], onDelete: Cascade)

  @@unique([purchaseOrderId, productId])
}

model GoodsReceipt {
  id                  String   @id               // grn_<ulid>
  tenantId            String
  number              String                     // GRN-000001 (per tenant)
  purchaseOrderId     String
  purchaseOrderNumber String                     // snapshot
  supplierId          String
  supplierName        String                     // snapshot (from the PO)
  locationId          String                     // = PO.locationId
  totalMinor          BigInt                     // Σ receivedQuantity × unitCost
  supplierInvoiceRef  String?                    // ≤40
  note                String?                    // ≤200
  receivedBy          String
  receivedByUserId    String
  receivedAt          DateTime @default(now()) @db.Timestamptz(3)
  purchaseOrder       PurchaseOrder @relation(fields: [purchaseOrderId], references: [id])
  lines               GoodsReceiptLine[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, receivedAt])
  @@index([tenantId, supplierId])
  @@index([tenantId, purchaseOrderId])
}

model GoodsReceiptLine {
  id               String @id                    // grl_<ulid>
  goodsReceiptId   String
  position         Int                           // PO line order
  productId        String
  productName      String
  productCode      String
  unit             StockUnit
  orderedQuantity  Int                           // PO line quantity
  receivedQuantity Int                           // > 0 (lines with 0 are not stored)
  unitCostMinor    Int
  balanceAfter     Int                           // on hand at the location right after this receipt
  stockMovementId  String @unique                // the PURCHASE movement
  goodsReceipt     GoodsReceipt @relation(fields: [goodsReceiptId], references: [id], onDelete: Cascade)
}
```

`StockUnit` enum is defined in 11 §3.1.

Response types (verbatim `fe-reference/types/purchasing.ts`):

```ts
export interface Supplier {
  id: string;
  /** SUP-001 */
  code: string;
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  address?: string;
  /** Days of credit the supplier gives (0 = cash on delivery). */
  paymentTermsDays: number;
  note?: string;
  isActive: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  /** Derived: ORDERED or PARTIALLY_RECEIVED purchase orders. */
  openOrders: number;
  lastOrderAt: IsoDateTime | null;
  /** Derived: value of everything received from this supplier. */
  totalReceived: Money;
}

export type PurchaseOrderStatus =
  'DRAFT' | 'ORDERED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELLED';

export interface PurchaseOrderLine {
  productId: string;
  productName: string;
  productCode: string;
  unit: StockUnit;
  quantity: number;
  receivedQuantity: number;
  /** Agreed cost per unit (products carry no cost price). */
  unitCost: Money;
}

export interface PurchaseOrder {
  id: string;
  /** PO-000001 */
  number: string;
  supplierId: string;
  supplierName: string;
  /** Deliver to. */
  locationId: LocationId;
  status: PurchaseOrderStatus;
  /** YYYY-MM-DD */
  expectedDate?: string;
  lines: PurchaseOrderLine[];
  total: Money;
  note?: string;
  createdBy: string;
  createdAt: IsoDateTime;
  orderedAt?: IsoDateTime;
  cancelledBy?: string;
  cancelledAt?: IsoDateTime;
  cancelReason?: string;
  receiptIds: string[];
}

export interface GoodsReceiptLine {
  productId: string;
  productName: string;
  productCode: string;
  unit: StockUnit;
  orderedQuantity: number;
  receivedQuantity: number;
  unitCost: Money;
  /** On hand at the location right after this receipt. */
  balanceAfter: number;
}

/** GRN: one delivery against a purchase order. */
export interface GoodsReceipt {
  id: string;
  /** GRN-000001 */
  number: string;
  purchaseOrderId: string;
  purchaseOrderNumber: string;
  supplierId: string;
  supplierName: string;
  locationId: LocationId;
  lines: GoodsReceiptLine[];
  total: Money;
  supplierInvoiceRef?: string;
  note?: string;
  receivedBy: string;
  receivedAt: IsoDateTime;
}
```

Field notes:

- Optional keys are **omitted** when null (no `null` values). `tenantId` is **not** returned for suppliers, POs or GRNs (mock `publicOf` strips it).
- `receiptIds` = ids of the PO's GRNs in creation order (`[]` for none).
- Money fields are `{ amount, currency: tenant.currency }`. `total` (PO) = Σ `quantity × unitCost.amount`; GRN `total` = Σ `receivedQuantity × unitCost.amount`.
- `Supplier.openOrders/lastOrderAt/totalReceived` are **derived on read**, never stored (A-251) — see §4.1.

---

## 4. Endpoints

Summary (15 endpoints):

| #    | Method & path                               | Screen  |
| ---- | ------------------------------------------- | ------- |
| 4.1  | `GET /api/v1/suppliers`                     | PUR-001 |
| 4.2  | `GET /api/v1/suppliers/:id`                 | PUR-002 |
| 4.3  | `POST /api/v1/suppliers`                    | PUR-002 |
| 4.4  | `PATCH /api/v1/suppliers/:id`               | PUR-002 |
| 4.5  | `POST /api/v1/suppliers/:id/activate`       | PUR-002 |
| 4.6  | `POST /api/v1/suppliers/:id/deactivate`     | PUR-002 |
| 4.7  | `GET /api/v1/purchase-orders`               | PUR-003 |
| 4.8  | `GET /api/v1/purchase-orders/:id`           | PUR-003 |
| 4.9  | `POST /api/v1/purchase-orders`              | PUR-003 |
| 4.10 | `PUT /api/v1/purchase-orders/:id`           | PUR-003 |
| 4.11 | `POST /api/v1/purchase-orders/:id/place`    | PUR-003 |
| 4.12 | `POST /api/v1/purchase-orders/:id/cancel`   | PUR-003 |
| 4.13 | `POST /api/v1/purchase-orders/:id/receipts` | PUR-004 |
| 4.14 | `GET /api/v1/goods-receipts`                | PUR-004 |
| 4.15 | `GET /api/v1/goods-receipts/:id`            | PUR-004 |

Guards for all: §2. Not repeated per endpoint.

### Supplier derived fields (used by 4.1–4.6)

Port of `supplierOf` — computed over **all** POs/GRNs of the tenant (not limited to the user's locations):

```ts
orders = POs where tenantId AND supplierId = s.id AND status !== 'DRAFT'     // includes CANCELLED
openOrders    = orders.filter(o => o.status in ['ORDERED','PARTIALLY_RECEIVED']).length
lastOrderAt   = max(orders.map(o => o.orderedAt ?? o.createdAt)) ?? null     // ISO strings compare chronologically
totalReceived = money(Σ GRN.total where tenantId AND supplierId = s.id)
```

SQL: one grouped query per page — `LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE status IN ('ORDERED','PARTIALLY_RECEIVED')), max(coalesce("orderedAt","createdAt")) FROM "PurchaseOrder" WHERE … AND status <> 'DRAFT')` and `(SELECT coalesce(sum("totalMinor"),0) FROM "GoodsReceipt" WHERE …)`.

---

### 4.1 `GET /api/v1/suppliers` (PUR-001)

Query (`SupplierListParams`):

| Param              | Type              | Rule                                                                                                                                                       |
| ------------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search`           | string            | trim, lowercase; match if `name`, `code`, `contactName` or `phone` (lowercased) **includes** it                                                            |
| `active`           | `"true"\|"false"` | absent = all; `"true"` → `isActive = true`; `"false"` → `isActive = false` (mock compares `String(isActive) === active`; any other string matches nothing) |
| `page`, `pageSize` | int               | standard                                                                                                                                                   |

Sort: active first (`isActive DESC`), then `name` asc (locale compare).

Response `200` — `Paginated<Supplier>`:

```json
{
  "items": [
    {
      "id": "sup_01",
      "code": "SUP-001",
      "name": "Perera & Sons Bakery Supplies",
      "contactName": "Chaminda Perera",
      "phone": "+94112734561",
      "email": "orders@pererasons.lk",
      "address": "No. 45, Galle Road, Dehiwala",
      "paymentTermsDays": 14,
      "note": "Delivers before 7 am. Bread and cake slices.",
      "isActive": true,
      "createdAt": "2026-07-17T03:30:00.000Z",
      "updatedAt": "2026-07-17T03:30:00.000Z",
      "openOrders": 1,
      "lastOrderAt": "2026-10-14T05:30:00.000Z",
      "totalReceived": { "amount": 1152000, "currency": "LKR" }
    }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 5
}
```

Errors: 401; 403 `FEATURE_NOT_ENABLED`; 403 `FORBIDDEN`.

---

### 4.2 `GET /api/v1/suppliers/:id` (PUR-002)

Tenant's supplier → `200 Supplier` (with derived fields). Else `404 NOT_FOUND` "Supplier not found".

---

### 4.3 `POST /api/v1/suppliers` (PUR-002)

Body (verbatim):

```ts
export interface SupplierRequest {
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  address?: string;
  paymentTermsDays: number;
  note?: string;
}
```

Validation (`supplierSchema`):

| Field              | Rule                                                        | i18n key                                                                                                                                            |
| ------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`             | string, trim, 2..80                                         | `validation.nameMin` / `validation.nameMax`                                                                                                         |
| `contactName`      | optional, trim, ≤80                                         | `validation.invalid`                                                                                                                                |
| `phone`            | optional, trim, ≤30 (no format check)                       | `validation.invalid`                                                                                                                                |
| `email`            | optional; `''` → treated as absent; otherwise a valid email | `validation.email`                                                                                                                                  |
| `address`          | optional, trim, ≤200                                        | `validation.invalid`                                                                                                                                |
| `paymentTermsDays` | required number, integer, 0..365                            | missing/not a number → `validation.required`; non-int → `validation.wholeUnits`; <0 → `validation.quantityNotNegative`; >365 → `validation.invalid` |
| `note`             | optional, trim, ≤500                                        | `validation.invalid`                                                                                                                                |

Processing:

```ts
1. validate                                                             -> 400
2. if any tenant supplier has lower(name) === lower(input.name)         -> 400 VALIDATION_FAILED 'Supplier exists'
                                                                           { fieldErrors: { name: 'validation.supplierTaken' } }
3. code = `SUP-${String(countTenantSuppliers + 1).padStart(3, '0')}`     // see rule 3
4. phone = input.phone ? (normalizePhone(input.phone) ?? input.phone) : undefined   // normalizePhone: 10 §4
5. optional text fields (contactName, phone, email, address, note): stored only if non-empty; '' → absent
6. insert { isActive: true, createdAt = updatedAt = now }
7. audit { action: 'purchasing.supplier.create', entity: 'supplier', entityId: id,
           entityLabel: `${code} ${name}`, before: null, after: <Supplier record without derived fields> }
```

Response `201` — `Supplier` (derived fields: `openOrders 0`, `lastOrderAt null`, `totalReceived 0`).

```json
{
  "id": "sup_01JAB…",
  "code": "SUP-006",
  "name": "Kandy Spice Traders",
  "phone": "+94775551234",
  "paymentTermsDays": 7,
  "isActive": true,
  "createdAt": "2026-10-15T08:30:00.000Z",
  "updatedAt": "2026-10-15T08:30:00.000Z",
  "openOrders": 0,
  "lastOrderAt": null,
  "totalReceived": { "amount": 0, "currency": "LKR" }
}
```

Errors: §2; 400 `VALIDATION_FAILED` (`name: validation.supplierTaken` for a duplicate — **400, not 409**).

Transaction: one tx (uniqueness check, code allocation, insert, audit). Map a racing `P2002` on `(tenantId, nameLower)` to the same 400.

---

### 4.4 `PATCH /api/v1/suppliers/:id` (PUR-002)

> Although the verb is PATCH, the body is the **full** `SupplierRequest` (same `supplierSchema`; `name` and `paymentTermsDays` required).

Processing:

```ts
1. existing = tenant supplier(id)                                -> 404 'Supplier not found'
2. validate                                                       -> 400
3. another supplier (id ≠ existing.id) with lower(name) equal     -> 400 { fieldErrors: { name: 'validation.supplierTaken' } }
4. name, paymentTermsDays replaced
5. contactName, phone, email, address, note: REPLACED by the request —
   a field that is absent or '' is CLEARED (mock withText: every one of these keys is re-set from the body)
   phone normalised as in 4.3
6. updatedAt = now; code and isActive unchanged
7. audit { action: 'purchasing.supplier.update', entity: 'supplier', entityId,
           entityLabel: `${code} ${name}`, before: <old record>, after: <new record> }
```

Response `200` — `Supplier`.

Errors: §2; 404; 400.

---

### 4.5 `POST /api/v1/suppliers/:id/activate` · 4.6 `POST /api/v1/suppliers/:id/deactivate`

No body. Suppliers are **never deleted**; deactivating hides them from new orders (A-251).

```ts
1. existing = tenant supplier(id)                                -> 404
2. isActive = (verb === 'activate'); updatedAt = now              // idempotent: no state check
3. audit { action: `purchasing.supplier.${verb}`,                  // purchasing.supplier.activate | .deactivate
           entity: 'supplier', entityId, entityLabel: `${code} ${name} ${verb}d`,   // "… activated" / "… deactivated"
           before: { isActive: old }, after: { isActive: new } }
```

Response `200` — `Supplier`.

Effects of an inactive supplier: cannot be chosen on a new/edited PO or placed (409 `SUPPLIER_INACTIVE`, §4.9); POs **already placed** can still be received (A-251).

---

### 4.7 `GET /api/v1/purchase-orders` (PUR-003)

Query (`PurchaseOrderListParams`):

| Param              | Rule                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------- |
| `status`           | exact `PurchaseOrderStatus`                                                                          |
| `open`             | `"true"` → status ∈ {`ORDERED`, `PARTIALLY_RECEIVED`} (awaiting delivery); anything else = no filter |
| `supplierId`       | exact                                                                                                |
| `search`           | trim, lowercase; match `number`, `supplierName`, or any line's `productName` (lowercased includes)   |
| `page`, `pageSize` | standard (FE requests up to 100 for last-cost suggestions)                                           |

Scope: `locationId ∈ myLocationIds` (orders at locations the user can't access are hidden). Sort: `createdAt DESC`.

Response `200` — `Paginated<PurchaseOrder>`.

---

### 4.8 `GET /api/v1/purchase-orders/:id`

```ts
po = tenant PO(id)                     -> 404 NOT_FOUND 'Purchase order not found'
require location access(po.locationId) -> 403 FORBIDDEN { reason: 'LOCATION_ACCESS', locationId }
```

Response `200` — `PurchaseOrder`:

```json
{
  "id": "po_seed_4",
  "number": "PO-000004",
  "supplierId": "sup_02",
  "supplierName": "Galle Road Short Eats (Pvt) Ltd",
  "locationId": "loc_01MAIN",
  "status": "ORDERED",
  "expectedDate": "2026-10-13",
  "lines": [
    {
      "productId": "prd_01S05",
      "productName": "Egg Pastry",
      "productCode": "S05",
      "unit": "pcs",
      "quantity": 40,
      "receivedQuantity": 0,
      "unitCost": { "amount": 8000, "currency": "LKR" }
    },
    {
      "productId": "prd_01S02",
      "productName": "Vegetable Roti",
      "productCode": "S02",
      "unit": "pcs",
      "quantity": 50,
      "receivedQuantity": 0,
      "unitCost": { "amount": 5500, "currency": "LKR" }
    }
  ],
  "total": { "amount": 595000, "currency": "LKR" },
  "createdBy": "Suresh Kumar",
  "createdAt": "2026-10-12T03:30:00.000Z",
  "orderedAt": "2026-10-12T05:30:00.000Z",
  "receiptIds": []
}
```

---

### 4.9 `POST /api/v1/purchase-orders` (PUR-003)

Create as `DRAFT`, or create **and place** in one step with `place: true` (A-252).

Body (verbatim):

```ts
export interface PurchaseOrderRequest {
  supplierId: string;
  locationId: string;
  expectedDate?: string;
  note?: string;
  lines: { productId: string; quantity: number; unitCost: number }[];
  /** Create/save and place in one step. */
  place?: boolean;
}
```

`unitCost` is a plain **integer in minor units** (not a `Money` object).

Validation (`purchaseOrderSchema`):

| Field                | Rule                                                  | i18n key                                                                                                         |
| -------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `supplierId`         | string, min 1                                         | `validation.supplierRequired`                                                                                    |
| `locationId`         | string, min 1                                         | `validation.required`                                                                                            |
| `expectedDate`       | optional; `''` → absent; else `/^\d{4}-\d{2}-\d{2}$/` | `validation.invalid`                                                                                             |
| `note`               | optional, trim, ≤200                                  | `validation.invalid`                                                                                             |
| `lines`              | array, min 1                                          | `lines: validation.purchaseOrderEmpty`                                                                           |
| `lines[i].productId` | string, min 1; each product **once**                  | `validation.itemRequired`; duplicate → `lines.<i>.productId: validation.itemOnOrder`                             |
| `lines[i].quantity`  | number, int, 1..100000                                | `validation.quantityRequired` / `validation.wholeUnits` / `validation.quantityPositive`                          |
| `lines[i].unitCost`  | number, int, 0..100000000                             | missing → `validation.required`; <0 → `validation.quantityNotNegative`; non-int / too big → `validation.invalid` |
| `place`              | optional boolean                                      | `validation.invalid`                                                                                             |

Order input resolution (port of `orderInput`; shared with 4.10), in order:

```ts
1. validate body                                                         -> 400
2. supplier = tenant supplier(supplierId)
     missing  -> 400 VALIDATION_FAILED 'Unknown supplier' { fieldErrors: { supplierId: 'validation.supplierRequired' } }
     inactive -> 409 CONFLICT `${name} is inactive` { reason: 'SUPPLIER_INACTIVE' }
3. locationId must be a tenant location -> 400 { fieldErrors: { locationId: 'validation.required' } }
4. require location access(locationId)  -> 403 FORBIDDEN { reason: 'LOCATION_ACCESS', locationId }
5. each line: product must be the tenant's (any kind, incl. INGREDIENT, A-255) -> 404 NOT_FOUND 'Item not found'
     line = { productId, productName: p.name, productCode: p.code, unit: p.stockUnit ?? 'pcs',
              quantity, receivedQuantity: 0, unitCost: money(unitCost) }
6. total = money(Σ quantity × unitCost)
```

Create processing:

```ts
7. number = inventory.nextNumber(tx, tenantId, 'PO')        // PO-000007 after the seed
8. insert { status: 'DRAFT', supplierName: supplier.name, expectedDate?, note?, lines, total,
            createdBy: user.displayName, createdAt: now, receiptIds: [] }
9. audit { action: 'purchasing.order.create', entity: 'purchase-order', entityId: id,
           entityLabel: `${number} · ${supplierName} → ${locationName} · ${lines.map(l => `${l.productName} ×${l.quantity}`).join(', ')}`,
           before: null, after: <PO JSON> }
10. if (place) placeOrder(po)   // see 4.11: re-checks supplier active, status ORDERED, orderedAt, audit 'purchasing.order.place'
```

Response `201` — `PurchaseOrder` (status `DRAFT`, or `ORDERED` with `orderedAt` when `place: true`).

```json
{
  "id": "po_01JAB…",
  "number": "PO-000007",
  "supplierId": "sup_02",
  "supplierName": "Galle Road Short Eats (Pvt) Ltd",
  "locationId": "loc_01MAIN",
  "status": "DRAFT",
  "expectedDate": "2030-01-15",
  "lines": [
    {
      "productId": "prd_01S03",
      "productName": "…",
      "productCode": "S03",
      "unit": "pcs",
      "quantity": 30,
      "receivedQuantity": 0,
      "unitCost": { "amount": 9500, "currency": "LKR" }
    },
    {
      "productId": "prd_01S04",
      "productName": "…",
      "productCode": "S04",
      "unit": "pcs",
      "quantity": 20,
      "receivedQuantity": 0,
      "unitCost": { "amount": 4500, "currency": "LKR" }
    }
  ],
  "total": { "amount": 375000, "currency": "LKR" },
  "createdBy": "Suresh Kumar",
  "createdAt": "2026-10-15T08:30:00.000Z",
  "receiptIds": []
}
```

Errors:

| Code                | HTTP | details                                     | When                                                                     |
| ------------------- | ---- | ------------------------------------------- | ------------------------------------------------------------------------ |
| `VALIDATION_FAILED` | 400  | `{fieldErrors}`                             | schema; unknown supplier (`supplierId`); unknown location (`locationId`) |
| `CONFLICT`          | 409  | `{ reason: 'SUPPLIER_INACTIVE' }`           | supplier deactivated (FE shows a specific message for this reason)       |
| `FORBIDDEN`         | 403  | `{ reason: 'LOCATION_ACCESS', locationId }` | deliver-to location not accessible                                       |
| `NOT_FOUND`         | 404  | —                                           | a product isn't the tenant's                                             |

Transaction: one tx — number, PO + lines, audit(s). With `place: true` the create and place audits are both written.

---

### 4.10 `PUT /api/v1/purchase-orders/:id` (PUR-003)

Edit a **DRAFT** only ("once ordered the supplier has it"). Body = `PurchaseOrderRequest` (full replace, same validation).

```ts
1. existing = tenant PO(id) -> 404;  require location access(existing.locationId) -> 403
2. if (existing.status !== 'DRAFT') -> 409 CONFLICT `Purchase order is ${status}` { status }      // BEFORE body validation
3. order input resolution (4.9 steps 1–6)
4. replace supplierId, supplierName, locationId, lines, total; expectedDate / note set or REMOVED if absent
   number, createdBy, createdAt, receiptIds unchanged
5. audit { action: 'purchasing.order.update', entity: 'purchase-order', entityId,
           entityLabel: `${number} · ${supplierName} → ${locationName}`, before: <old PO>, after: <new PO> }
6. if (place) placeOrder(updated)
```

Response `200` — `PurchaseOrder`.

Errors: as 4.9 + `409 CONFLICT { status }` for non-draft.

---

### 4.11 `POST /api/v1/purchase-orders/:id/place` (PUR-003)

No body.

```ts
1. po = tenant PO(id) -> 404;  require location access -> 403
2. if (po.status !== 'DRAFT') -> 409 CONFLICT `Purchase order is ${status}` { status }
placeOrder(po):
3. supplier must exist and be active -> 409 CONFLICT { reason: 'SUPPLIER_INACTIVE' }  (missing → 400 supplierId as in 4.9)
4. status = 'ORDERED', orderedAt = now
5. audit { action: 'purchasing.order.place', entity: 'purchase-order', entityId,
           entityLabel: `${number} · ${supplierName} → ${locationName} placed`,
           before: { status: 'DRAFT' }, after: { status: 'ORDERED' } }
```

Response `200` — `PurchaseOrder`. No stock moves.

---

### 4.12 `POST /api/v1/purchase-orders/:id/cancel` (PUR-003)

Only **before anything has arrived** (A-252).

Body (verbatim): `export interface CancelPurchaseOrderRequest { reason: string; }`

| Field    | Rule                 | i18n key                                                                |
| -------- | -------------------- | ----------------------------------------------------------------------- |
| `reason` | string, trim, 3..200 | `<3` → `validation.cancelReasonRequired`; `>200` → `validation.invalid` |

```ts
1. po = tenant PO(id) -> 404;  require location access -> 403
2. if (!['DRAFT','ORDERED'].includes(po.status) || po.receiptIds.length > 0)
     -> 409 CONFLICT `Purchase order is ${status}` { status }                              // BEFORE body validation
3. validate body -> 400
4. status = 'CANCELLED', cancelledBy = user.displayName, cancelledAt = now, cancelReason = reason
5. audit { action: 'purchasing.order.cancel', entity: 'purchase-order', entityId,
           entityLabel: `${number} · ${supplierName} → ${locationName} cancelled · ${reason}`,
           before: { status: <old> }, after: { status: 'CANCELLED', cancelReason: reason } }
```

Response `200` — `PurchaseOrder` (with `cancelledBy`, `cancelledAt`, `cancelReason`). No stock moves. Not a PIN-protected action.

---

### 4.13 `POST /api/v1/purchase-orders/:id/receipts` (PUR-004)

Receive a delivery: creates a GRN and one **`PURCHASE`** stock movement per item received (A-250, A-253).

Body (verbatim):

```ts
export interface ReceiveGoodsRequest {
  lines: { productId: string; receivedQuantity: number }[];
  supplierInvoiceRef?: string;
  note?: string;
}
```

Validation (`receiveGoodsSchema`):

| Field                               | Rule                   | i18n key                                                                                   |
| ----------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| `lines`                             | array                  | `validation.invalid`                                                                       |
| `lines[i].productId`                | string, min 1          | `validation.invalid`                                                                       |
| `lines[i].receivedQuantity`         | number, int, 0..100000 | `validation.quantityRequired` / `validation.wholeUnits` / `validation.quantityNotNegative` |
| at least one `receivedQuantity > 0` |                        | `lines: validation.receiveNothing`                                                         |
| `supplierInvoiceRef`                | optional, trim, ≤40    | `validation.invalid`                                                                       |
| `note`                              | optional, trim, ≤200   | `validation.invalid`                                                                       |

Processing (exact order):

```ts
1. po = tenant PO(id) -> 404;  require location access(po.locationId) -> 403
   lock PO row (SELECT … FOR UPDATE)
2. if (!['ORDERED','PARTIALLY_RECEIVED'].includes(po.status)) -> 409 CONFLICT `Purchase order is ${status}` { status }
   // DRAFT ("not with the supplier yet"), RECEIVED, CANCELLED all refused
3. validate body -> 400
4. got(productId) = input.lines.find(x => x.productId === productId)?.receivedQuantity ?? 0
   // input lines for products NOT on the PO are ignored; if a productId repeats, the first wins
5. for each PO line i (PO order):
     if (got(line.productId) > line.quantity - line.receivedQuantity)
       -> 400 VALIDATION_FAILED 'More than is outstanding'
          { fieldErrors: { [`lines.${i}.receivedQuantity`]: 'validation.moreThanOutstanding' } }
     // NOTE: i is the index in the PO's lines, not in the request
6. id = newId('grn'); number = inventory.nextNumber(tx, tenantId, 'GRN')          // GRN-000003 after the seed
   reference = { kind: 'GOODS_RECEIPT', id, number }
7. grnLines = for each PO line with got > 0 (PO order):
     movement = inventory.postMovement(tx, { productId, locationId: po.locationId, type: 'PURCHASE',
                  quantity: got, reference, note: `${po.number} · ${po.supplierName}` })
     { productId, productName, productCode, unit, orderedQuantity: line.quantity,
       receivedQuantity: got, unitCost: line.unitCost, balanceAfter: movement.balanceAfter }
8. grn = { id, number, purchaseOrderId: po.id, purchaseOrderNumber: po.number, supplierId: po.supplierId,
           supplierName: po.supplierName, locationId: po.locationId, lines: grnLines,
           total: money(Σ receivedQuantity × unitCost.amount), supplierInvoiceRef?, note?,
           receivedBy: user.displayName, receivedAt: now }
9. PO lines receivedQuantity += got;
   status = every line receivedQuantity >= quantity ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
   receiptIds.push(id)
10. audit { action: 'purchasing.goods.receive', entity: 'goods-receipt', entityId: grn.id,
            entityLabel: `${number} for ${po.number} at ${locationName} · ${grnLines.map(l => `${l.productName} +${l.receivedQuantity}`).join(', ')}`,
            before: { status: <old PO status> }, after: { status: <new PO status>, receipt: <GRN JSON> } }
```

Notes:

- Receiving does **not** require the current `X-Location-Id` to be the PO's location — only access to it.
- An **inactive** supplier's already-placed PO can still be received (A-251).
- Stock arrives at the PO's deliver-to location; `PURCHASE` is a positive movement and never fails the negative-stock rule (11 §3.8.3).

Response `201` — `GoodsReceipt`:

```json
{
  "id": "grn_01JAB…",
  "number": "GRN-000003",
  "purchaseOrderId": "po_01JAB…",
  "purchaseOrderNumber": "PO-000007",
  "supplierId": "sup_02",
  "supplierName": "Galle Road Short Eats (Pvt) Ltd",
  "locationId": "loc_01MAIN",
  "lines": [
    {
      "productId": "prd_01S03",
      "productName": "…",
      "productCode": "S03",
      "unit": "pcs",
      "orderedQuantity": 30,
      "receivedQuantity": 30,
      "unitCost": { "amount": 9500, "currency": "LKR" },
      "balanceAfter": 90
    },
    {
      "productId": "prd_01S04",
      "productName": "…",
      "productCode": "S04",
      "unit": "pcs",
      "orderedQuantity": 20,
      "receivedQuantity": 5,
      "unitCost": { "amount": 4500, "currency": "LKR" },
      "balanceAfter": 65
    }
  ],
  "total": { "amount": 307500, "currency": "LKR" },
  "supplierInvoiceRef": "GRS-2001",
  "receivedBy": "Suresh Kumar",
  "receivedAt": "2026-10-15T08:45:00.000Z"
}
```

Errors:

| Code                | HTTP | details                                                      | When                                |
| ------------------- | ---- | ------------------------------------------------------------ | ----------------------------------- |
| `NOT_FOUND`         | 404  | —                                                            | PO                                  |
| `FORBIDDEN`         | 403  | `{ reason: 'LOCATION_ACCESS', locationId }`                  | PO location not accessible          |
| `CONFLICT`          | 409  | `{ status }`                                                 | PO not ORDERED / PARTIALLY_RECEIVED |
| `VALIDATION_FAILED` | 400  | `lines: validation.receiveNothing`                           | all zero                            |
| `VALIDATION_FAILED` | 400  | `lines.<i>.receivedQuantity: validation.moreThanOutstanding` | more than outstanding               |

Transaction: one tx — PO lock, GRN number, all `PURCHASE` movements (via `inventory.postMovements`, which locks the stock rows), GRN + lines, PO update, audit.

---

### 4.14 `GET /api/v1/goods-receipts` (PUR-004)

Query (`GoodsReceiptListParams`):

| Param              | Rule                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| `supplierId`       | exact                                                                                           |
| `purchaseOrderId`  | exact                                                                                           |
| `search`           | trim, lowercase; match `number`, `purchaseOrderNumber`, `supplierName`, or `supplierInvoiceRef` |
| `page`, `pageSize` | standard                                                                                        |

Scope: `locationId ∈ myLocationIds`. Sort: `receivedAt DESC`.

Response `200` — `Paginated<GoodsReceipt>`.

---

### 4.15 `GET /api/v1/goods-receipts/:id`

```ts
grn = tenant GRN(id)                    -> 404 NOT_FOUND 'Goods receipt not found'
require location access(grn.locationId) -> 403 FORBIDDEN { reason: 'LOCATION_ACCESS', locationId }
```

Response `200` — `GoodsReceipt`.

---

## 5. Business rules

1. **Supplier → PO → GRN** (A-250). Only receiving changes stock: each item received is a `PURCHASE` movement (reference `GOODS_RECEIPT` / `GRN-…`) at the PO's deliver-to location.
2. **Feature + permission**: everything needs `PURCHASING` and `purchasing.manage` (owner, manager) (A-250).
3. **Suppliers are tenant-wide, never deleted** (A-251). Names unique per tenant, case-insensitive (`validation.supplierTaken`, 400). Codes `SUP-001` upward = (number of the tenant's suppliers) + 1, 3-digit padding. Since suppliers are never deleted this equals a sequence. **Decision for backend:** allocate via `DocumentSequence(scope TENANT, key 'SUP')` seeded to the current count, formatting with `padStart(3,'0')`, to be race-safe.
4. **Derived supplier stats** (A-251): `openOrders`, `lastOrderAt`, `totalReceived` computed from POs (non-draft) and GRNs, never stored.
5. **Inactive suppliers** can't be put on a new/edited PO or placed (409 `SUPPLIER_INACTIVE`), but their placed POs can still be received.
6. **Location scoping**: POs and GRNs are listed/read only at the user's locations; the deliver-to location must be accessible when creating/editing (A-250).
7. **DRAFT is editable; ORDERED is not** (A-252). Create can place in one step (`place: true`). Placing needs an active supplier.
8. **Unit cost per line in minor units** (A-252) — products carry no cost price. No tax, no discounts, no approval step.
9. **Cancel** with a reason (3..200 chars) only from DRAFT or ORDERED **with no receipts** (A-252). After anything has arrived the PO can't be cancelled or short-closed (A-253).
10. **Partial deliveries** (A-253): what isn't received stays outstanding; status `PARTIALLY_RECEIVED` until every line is fully received (`RECEIVED`). Receiving more than outstanding is refused. Each delivery is a separate GRN; `receiptIds` lists them.
11. **Numbering** (11 §3.8.7): `PO-000001` and `GRN-000001`, per tenant, gap-free, inside the transaction.
12. **Every write is audited** (A-250): `purchasing.supplier.create|update|activate|deactivate`, `purchasing.order.create|update|place|cancel`, `purchasing.goods.receive`.
13. **Money size.** Validation allows `quantity ≤ 100 000` and `unitCost ≤ 100 000 000` minor units, so a line total can reach 10¹³ — beyond PostgreSQL `INTEGER` (2.1 × 10⁹). Store `totalMinor` as `BigInt` (serialise as a JS number; values stay below 2⁵³) — or tighten validation. **Decision for backend** (01 §10 says `Int` is enough; it is not for PO/GRN totals at the validation limits).

---

## 6. State machines

### 6.1 Purchase order

```mermaid
stateDiagram-v2
    [*] --> DRAFT: POST /purchase-orders
    [*] --> ORDERED: POST /purchase-orders { place: true }
    DRAFT --> DRAFT: PUT /:id (edit)
    DRAFT --> ORDERED: POST /:id/place (or PUT { place: true })
    DRAFT --> CANCELLED: POST /:id/cancel
    ORDERED --> CANCELLED: POST /:id/cancel (no receipts)
    ORDERED --> PARTIALLY_RECEIVED: POST /:id/receipts (some outstanding)
    ORDERED --> RECEIVED: POST /:id/receipts (all received)
    PARTIALLY_RECEIVED --> PARTIALLY_RECEIVED: POST /:id/receipts (still outstanding)
    PARTIALLY_RECEIVED --> RECEIVED: POST /:id/receipts (all received)
    RECEIVED --> [*]
    CANCELLED --> [*]
```

| Action     | Allowed from                            | Result                          | Illegal →                                                                            |
| ---------- | --------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| edit (PUT) | DRAFT                                   | DRAFT (or ORDERED with `place`) | 409 `CONFLICT { status }`                                                            |
| place      | DRAFT                                   | ORDERED (`orderedAt`)           | 409 `CONFLICT { status }`; inactive supplier → 409 `{ reason: 'SUPPLIER_INACTIVE' }` |
| cancel     | DRAFT, ORDERED (and `receiptIds` empty) | CANCELLED                       | 409 `CONFLICT { status }`                                                            |
| receive    | ORDERED, PARTIALLY_RECEIVED             | PARTIALLY_RECEIVED / RECEIVED   | 409 `CONFLICT { status }`                                                            |

> The mock's 409 details for illegal transitions are `{ status }` with no `reason`. **Decision for backend:** send `{ reason: 'INVALID_STATE', status }` (01 §7.2); keep `reason: 'SUPPLIER_INACTIVE'` exactly (the FE matches on it).

### 6.2 Supplier

```mermaid
stateDiagram-v2
    [*] --> Active: POST /suppliers
    Active --> Inactive: POST /:id/deactivate
    Inactive --> Active: POST /:id/activate
```

Both actions are idempotent (no error when already in the target state).

---

## 7. Sensitive actions used

None. Purchasing is permission-gated (`purchasing.manage`) and audited; no employee PIN or reason code is required. (PO cancellation takes a free-text `reason`, which is not a reason code.)

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/purchasing.test.ts`)

Seed (A-254, pilot tenant): suppliers `sup_01…sup_05` = `SUP-001…SUP-005` (SUP-005 inactive). POs: `PO-000001` (`po_seed_1`, Perera/SUP-001 → Central Store `loc_01STORE`, RECEIVED in full by `GRN-000001`: B01 24 × Rs 240, B02 36 × Rs 160); `PO-000002` CANCELLED; `PO-000003` PARTIALLY_RECEIVED at Main (`GRN-000002`); `PO-000004` (`po_seed_4`, SUP-002 → Main, ORDERED, overdue); `PO-000005` (SUP-001 → Bakery, ORDERED); `PO-000006` DRAFT (SUP-001 → Store). Sequences: `PO` = 6, `GRN` = 2. Users: owner (Nirmala Rajan, all locations), manager (Suresh Kumar, Main + Bakery), cashier (no `purchasing.manage`), owner@grocery.demo (tenant without `PURCHASING`). Header `X-Location-Id: loc_01MAIN` (grocery: `loc_02TOWN`), no device.

### PUR-001/002 suppliers

**T1 — derived fields.** Given owner, When `GET /suppliers`, Then `SUP-001` ⊇ `{ openOrders: 1, totalReceived: { amount: (24×240 + 36×160) × 100 } }` (= 1 152 000; PO-000005 is open, the draft PO-000006 doesn't count); `SUP-005` ⊇ `{ isActive: false }`. `GET /suppliers?active=false` → codes `['SUP-005']`.

**T2 — create, edit, deactivate, audited.** Given manager:

- `POST /suppliers { name: 'Kandy Spice Traders', phone: '077 555 1234', paymentTermsDays: 7 }` → 201 ⊇ `{ code: 'SUP-006', phone: '+94775551234', isActive: true }`.
- `POST /suppliers { name: 'kandy spice traders', paymentTermsDays: 0 }` → `400 VALIDATION_FAILED` (case-insensitive duplicate).
- `PATCH /suppliers/<id> { name: 'Kandy Spice Traders', paymentTermsDays: 14, contactName: 'Ramesh' }` → ⊇ `{ paymentTermsDays: 14, contactName: 'Ramesh' }` and **no `phone`** (omitted fields are cleared).
- `POST /suppliers/<id>/deactivate`; then `POST /purchase-orders { supplierId: <id>, locationId: 'loc_01MAIN', lines: [{ productId: 'prd_01S01', quantity: 10, unitCost: 7500 }] }` → `409 CONFLICT`.
- `GET /audit-events?entity=supplier&entityId=<id>` → actions (newest first) `['purchasing.supplier.deactivate', 'purchasing.supplier.update', 'purchasing.supplier.create']`.

### PUR-003/004 order → receive → stock

**T3 — two-part delivery posts PURCHASE each time.** Given manager, `before = onHand(prd_01S03 @ loc_01MAIN)`:

- `POST /purchase-orders { supplierId: 'sup_02', locationId: 'loc_01MAIN', expectedDate: '2030-01-15', lines: [{ prd_01S03, 30, 9500 }, { prd_01S04, 20, 4500 }] }` → ⊇ `{ number: 'PO-000007', status: 'DRAFT', total: { amount: 30×9500 + 20×4500 } }` (375 000).
- `POST /purchase-orders/<id>/receipts { lines: [{ prd_01S03, 1 }] }` → `409 CONFLICT` (draft).
- `POST /purchase-orders/<id>/place` → `status 'ORDERED'`.
- `PUT /purchase-orders/<id> { supplierId: 'sup_02', locationId: 'loc_01MAIN', lines: [{ prd_01S03, 1, 100 }], place: false }` → `409 CONFLICT`.
- Receive `{ prd_01S03: 31 }` → `400 VALIDATION_FAILED`.
- Receive `{ lines: [{ prd_01S03, 30 }, { prd_01S04, 5 }], supplierInvoiceRef: 'GRS-2001' }` → ⊇ `{ number: 'GRN-000003', supplierInvoiceRef: 'GRS-2001' }`; line S03 `balanceAfter = before + 30`; `onHand(S03 @ Main) = before + 30`; Σ of `GET /stock-movements?productId=prd_01S03&locationId=loc_01MAIN&pageSize=100` = `before + 30`; newest `GET /stock-movements?productId=prd_01S03&type=PURCHASE` ⊇ `{ quantity: 30, reference: { kind: 'GOODS_RECEIPT', id: <grn id>, number: 'GRN-000003' } }`; `GET /purchase-orders/<id>` → `status 'PARTIALLY_RECEIVED'`.
- `POST /purchase-orders/<id>/cancel { reason: 'Changed our mind' }` → `409 CONFLICT` (something has arrived).
- Receive `{ prd_01S04: 16 }` → `400 VALIDATION_FAILED` (only 15 outstanding). Receive `{ prd_01S04: 15 }` → OK; `GET /purchase-orders/<id>` → `status 'RECEIVED'`, `receiptIds.length = 2`; `GET /goods-receipts?purchaseOrderId=<id>` → `total 2`.

**T4 — cancel before delivery with a reason.** Given owner: `POST /purchase-orders/po_seed_4/cancel { reason: '' }` → `400 VALIDATION_FAILED`; `{ reason: 'Supplier closed for Poya' }` → ⊇ `{ status: 'CANCELLED', cancelledBy: 'Nirmala Rajan' }`.

**T5 — location scope, feature and permission.** Given manager: `GET /purchase-orders?pageSize=100` → no item with `locationId 'loc_01STORE'`; `GET /purchase-orders/po_seed_1` → `403 FORBIDDEN`. Given cashier: `GET /suppliers` → `403 FORBIDDEN`. Given owner@grocery.demo at `loc_02TOWN`: `GET /suppliers` → `403 FEATURE_NOT_ENABLED`.

Additional backend tests (from mock behaviour):

- Receive with all `receivedQuantity = 0` → `400 { fieldErrors: { lines: 'validation.receiveNothing' } }`.
- Over-receipt on the second PO line reports key `lines.1.receivedQuantity` even if the request lists it first.
- Create with `place: true` writes two audit events (`purchasing.order.create`, `purchasing.order.place`) and returns `ORDERED` with `orderedAt`.
- Duplicate product in `lines` → `400 { 'lines.<i>.productId': 'validation.itemOnOrder' }`.
- Two concurrent receipts that together exceed the outstanding quantity → one succeeds, the other `400 validation.moreThanOutstanding` (PO row lock).

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/purchasing/
  purchasing.module.ts             # imports InventoryModule, AuditModule, DocumentNumberModule
  suppliers.controller.ts          # 6 routes
  suppliers.service.ts             # CRUD + derived stats
  purchase-orders.controller.ts    # 7 routes
  purchase-orders.service.ts       # orderInput, create/update/place/cancel
  goods-receipts.service.ts        # receive (POST /purchase-orders/:id/receipts), list/get
  goods-receipts.controller.ts     # 2 routes
  purchasing.mapper.ts             # Prisma → Supplier / PurchaseOrder / GoodsReceipt JSON (omit nulls, Money, receiptIds)
  dto/
    supplier.dto.ts                # SupplierRequest
    supplier-list.query.dto.ts
    purchase-order.dto.ts          # PurchaseOrderRequest (+ line dto)
    purchase-order-list.query.dto.ts
    cancel-purchase-order.dto.ts
    receive-goods.dto.ts
    goods-receipt-list.query.dto.ts
  purchasing.e2e-spec.ts
```

Dependencies: `PrismaService`, `RequestContext`, `AuditService` (04), `InventoryService` (11 — `postMovements`, `nextNumber`), `normalizePhone` (shared util, 10 §4), `CatalogReadService` (products), `LocationsReadService`.

Class-level guards on all three controllers: `@RequireFeature('PURCHASING') @RequirePermission('purchasing.manage')`.

### 9.2 Order input (shared by create/update)

```ts
async resolveOrderInput(tx: Tx, ctx: RequestContext, dto: PurchaseOrderDto) {
  const supplier = await tx.supplier.findFirst({ where: { id: dto.supplierId, tenantId: ctx.tenant.id } });
  if (!supplier) throw fieldError('supplierId', 'validation.supplierRequired', 'Unknown supplier');
  if (!supplier.isActive)
    throw new ApiException('CONFLICT', 409, `${supplier.name} is inactive`, { reason: 'SUPPLIER_INACTIVE' });
  const location = await tx.location.findFirst({ where: { id: dto.locationId, tenantId: ctx.tenant.id } });
  if (!location) throw fieldError('locationId', 'validation.required', 'Unknown location');
  requireLocationAccess(ctx, dto.locationId);
  const products = await tx.product.findMany({
    where: { tenantId: ctx.tenant.id, id: { in: dto.lines.map(l => l.productId) } } });
  const lines = dto.lines.map((l, position) => {
    const p = products.find(x => x.id === l.productId);
    if (!p) throw new ApiException('NOT_FOUND', 404, 'Item not found');
    return { position, productId: p.id, productName: p.name, productCode: p.code, unit: p.stockUnit ?? 'pcs',
             quantity: l.quantity, receivedQuantity: 0, unitCostMinor: l.unitCost };
  });
  const totalMinor = lines.reduce((s, l) => s + BigInt(l.quantity) * BigInt(l.unitCostMinor), 0n);
  return { place: !!dto.place, supplier, location, lines, totalMinor,
           expectedDate: dto.expectedDate || null, note: dto.note || null };
}
```

### 9.3 Receive pseudo-code

```ts
async receive(ctx: RequestContext, poId: string, raw: unknown) {
  return this.prisma.$transaction(async (tx) => {
    const po = await this.findPoForUpdate(tx, ctx, poId);              // 404, LOCATION_ACCESS, FOR UPDATE
    if (!['ORDERED', 'PARTIALLY_RECEIVED'].includes(po.status))
      throw conflict(`Purchase order is ${po.status}`, { status: po.status });
    const dto = await validateDto(ReceiveGoodsDto, raw);                // receiveNothing etc.
    const got = (productId: string) => dto.lines.find(x => x.productId === productId)?.receivedQuantity ?? 0;
    po.lines.forEach((l, i) => {
      if (got(l.productId) > l.quantity - l.receivedQuantity)
        throw fieldError(`lines.${i}.receivedQuantity`, 'validation.moreThanOutstanding', 'More than is outstanding');
    });
    const id = newId('grn');
    const number = await this.inventory.nextNumber(tx, ctx.tenant.id, 'GRN');
    const reference = { kind: 'GOODS_RECEIPT' as const, id, number };
    const receiving = po.lines.filter(l => got(l.productId) > 0);
    const movements = await this.inventory.postMovements(tx, receiving.map(l => ({
      productId: l.productId, locationId: po.locationId, type: 'PURCHASE' as const,
      quantity: got(l.productId), reference, note: `${po.number} · ${po.supplierName}` })));
    const grnLines = receiving.map((l, i) => ({
      position: i, productId: l.productId, productName: l.productName, productCode: l.productCode, unit: l.unit,
      orderedQuantity: l.quantity, receivedQuantity: got(l.productId), unitCostMinor: l.unitCostMinor,
      balanceAfter: movements[i].balanceAfter, stockMovementId: movements[i].id }));
    const grn = await tx.goodsReceipt.create({ data: {
      id, tenantId: ctx.tenant.id, number, purchaseOrderId: po.id, purchaseOrderNumber: po.number,
      supplierId: po.supplierId, supplierName: po.supplierName, locationId: po.locationId,
      totalMinor: grnLines.reduce((s, l) => s + BigInt(l.receivedQuantity) * BigInt(l.unitCostMinor), 0n),
      supplierInvoiceRef: dto.supplierInvoiceRef || null, note: dto.note || null,
      receivedBy: ctx.user.displayName, receivedByUserId: ctx.user.id,
      lines: { create: grnLines } }, include: { lines: true } });
    for (const l of receiving)
      await tx.purchaseOrderLine.update({ where: { id: l.id },
        data: { receivedQuantity: { increment: got(l.productId) } } });
    const fresh = await this.loadPo(tx, po.id);
    const complete = fresh.lines.every(l => l.receivedQuantity >= l.quantity);
    const updated = await tx.purchaseOrder.update({ where: { id: po.id },
      data: { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED' } });
    await this.audit.record(tx, ctx, {
      action: 'purchasing.goods.receive', entity: 'goods-receipt', entityId: grn.id,
      entityLabel: `${number} for ${po.number} at ${po.locationName} · ${grnLines.map(l => `${l.productName} +${l.receivedQuantity}`).join(', ')}`,
      before: { status: po.status }, after: { status: updated.status, receipt: toGoodsReceipt(grn) } });
    return toGoodsReceipt(grn);
  });
}
```

`receiptIds` in the PO JSON = `receipts` ordered by `receivedAt ASC` (or a `String[]` column appended on receive).

### 9.4 Misc

- `expectedDate`: store as `@db.Date` and format as `YYYY-MM-DD` without timezone conversion, or as `String`. Do not shift by timezone.
- Search filters: `ILIKE '%' || $q || '%'` with `%`/`_` escaped; PO search across line names needs `EXISTS (SELECT 1 FROM "PurchaseOrderLine" …)`.
- Supplier `phone` search compares against the stored (normalised) value, as the mock does.
- Seed (19): suppliers, POs, GRNs and their `PURCHASE` movements in time order; `DocumentSequence` `PO`=6, `GRN`=2 (and `SUP`=5 if rule 3's recommendation is used).
