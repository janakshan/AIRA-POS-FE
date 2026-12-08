# P1-04 — Orders & Sales (POS-008 … POS-012, SAL-001)

> Phase 1 subset of ../07-orders-and-sales.md. Full doc wins on any contradiction until Phase 1 is frozen.

**In / Out for Phase 1**

| In                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Out                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All 13 endpoints of this doc (list, get, create, sync lines, resume, pay, item cancel, cancel, void, returns, sale receipt, return receipt, print). Order lifecycle, `computeTotals` + `refundFor` verbatim ports with worked examples, all four payment methods, held sales, kitchen dispositions (`NOT_PREPARED`, `RESALE`, `WASTAGE`, `STAFF_MEAL`) incl. the 4-hour `PreparedItem` resale queue, shared tables (R-04, §9.4), receipts & printing, acceptance tests. | Recipe ingredient consumption (`PRODUCTION_CONSUMPTION` at sale, disposition and void; the "recipe dish" branches of R-20/R-21/R-23/R-25/R-26) — there are no `Recipe` / `RecipeLine` tables in Phase 1. Wholesale credit limits. Split payment (future in the full doc too). |

> **Phase 1:** every stock effect of this module goes through `StockService` (inventory module, contract in **P1-07**), whose orders-facing interface is summarised in §9.2a. There is **never an active recipe**: every sold line posts `SALE −quantity` of the product itself; voids reverse the posted SALE movements as `RETURN`; returns restock the product; `WASTAGE` / `STAFF_MEAL` dispositions post the product; `RESALE` creates a `PreparedItem` that the next sale uses first. Recipes will plug in later behind the same `StockService` interface without changing this module.

> Behaviour reference: `fe-reference/mocks/handlers/orders.ts` (+ `orders.test.ts`), `fe-reference/mocks/recipes.ts` (prepared queue + stock-at-sale helpers; only the no-recipe branches apply in Phase 1), `fe-reference/mocks/inventory.ts`, `fe-reference/mocks/payments.ts`, `fe-reference/utils/pos-totals.ts`, `fe-reference/utils/money.ts`, `fe-reference/types/order.ts`, `fe-reference/validation/order.ts`.
> Global conventions (prefix, headers, error envelope, pagination, money, IDs, guards, audit, sensitive actions) are defined in **P1-01** (`01-foundation.md`) and **P1-02** (`02-identity-access-audit.md`) and are not redefined here. Stock ledger (`InventoryService.postMovement`, `assertInStock`), the `StockService` used by orders and the `PreparedItem` resale queue are defined in **P1-07** (`07-stock-ledger.md`). Restaurant endpoints that also act on orders (`send-kitchen`, `bill`, `release`, table transfer, KOT creation) and delivery endpoints are in **P1-05** (`05-restaurant-kot-delivery.md`).

---

## 1. Purpose & scope

A **sale** lives as a local draft on the POS device (A-201) until the cashier presses **Hold** or **Pay**. At that moment the draft becomes a server-side **Order** (A-220). From then on every change is made on the server:

- the server re-prices lines from the **live location price** (never trusts client prices),
- attaches previously-approved **sale adjustments** (discounts / charges / price changes, created via `POST /pos/adjustments` — owned by the POS-adjustments module) — each adjustment can belong to **one** order only,
- computes totals with the **shared `computeTotals`** algorithm (ported verbatim in §5.1),
- numbers the order per location (`MAIN-000001`),
- takes **one** payment (CASH / CARD / BANK_TRANSFER / CREDIT; split payment is future — A-221),
- moves stock at payment (`SALE` movements of the sold products — A-245; prepared plates waiting in the resale queue are used first — A-259),
- supports held sales and resuming on one terminal at a time (POS-010, A-223),
- supports PIN-approved item cancellation with kitchen dispositions (A-230), order cancel (unpaid), invoice void (paid, same day), and returns with pro-rata refunds (POS-011/012, A-224/A-225),
- builds the **receipt view-model** and tracks ORIGINAL vs REPRINT copies (POS-009, A-222).

Nothing is ever deleted: cancellations, voids and returns are recorded, approved and audited.

**In scope (13 endpoints):**

| #   | Method | Path                                           |
| --- | ------ | ---------------------------------------------- |
| 1   | GET    | `/api/v1/orders`                               |
| 2   | GET    | `/api/v1/orders/:id`                           |
| 3   | POST   | `/api/v1/orders`                               |
| 4   | PUT    | `/api/v1/orders/:id/lines`                     |
| 5   | POST   | `/api/v1/orders/:id/resume`                    |
| 6   | POST   | `/api/v1/orders/:id/payments`                  |
| 7   | POST   | `/api/v1/orders/:id/items/:lineId/cancel`      |
| 8   | POST   | `/api/v1/orders/:id/cancel`                    |
| 9   | POST   | `/api/v1/orders/:id/void`                      |
| 10  | POST   | `/api/v1/orders/:id/returns`                   |
| 11  | GET    | `/api/v1/orders/:id/receipt`                   |
| 12  | GET    | `/api/v1/orders/:id/returns/:returnId/receipt` |
| 13  | POST   | `/api/v1/orders/:id/receipt/print`             |

**Out of scope here:** `GET /customers/:id/orders` (customer module, P1-06), `POST /pos/adjustments*` (POS adjustments module, P1-03), reports that read orders (reports module, P1-09), cash-drawer shifts that read payments (staff module, P1-08). Their dependencies on the Order tables are listed in §9.

---

## 2. Feature gate & permissions

### 2.1 The "seller" guard

Every endpoint in this document uses the same access rule, called **`requireSeller`** in the mock:

```ts
// mock: if (!ctx.permissions.has('catalog.view')) requirePermission(ctx, 'pos.sale.create');
```

i.e. the caller passes if they hold **`catalog.view` OR `pos.sale.create`**. On failure: `403 FORBIDDEN`, `details: { permission: 'pos.sale.create' }`.

> **Decision for backend:** `catalog.view` alone granting order access is a prototype shortcut (the kitchen role has neither permission; cashiers and waiters have both). Implement as `@RequireAnyPermission('pos.sale.create', 'catalog.view')` to match the mock, or tighten to `pos.sale.create` only — the FE is unaffected either way because every seeded selling role has `pos.sale.create`.

All endpoints also require a location: `@RequireLocation()` (missing `X-Location-Id` → `400 VALIDATION_FAILED`; a location the user can't access → `403 LOCATION_NOT_ALLOWED` — see P1-01/P1-02).

There is **no** module-level feature gate on `/orders` (the mock does not check `POS_RETAIL`). Order **types** are gated individually (§5 rule R-03).

### 2.2 Endpoint table

| Endpoint                                    | Feature                                                                                              | Permission (user) | Sensitive action (employee PIN)                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------ |
| `GET /orders`                               | —                                                                                                    | seller            | —                                                                                                |
| `GET /orders/:id`                           | —                                                                                                    | seller            | —                                                                                                |
| `POST /orders`                              | `POS_RESTAURANT` if `type ≠ RETAIL`; + `TABLE_MANAGEMENT` for `DINE_IN`; + `DELIVERY` for `DELIVERY` | seller            | —                                                                                                |
| `PUT /orders/:id/lines`                     | —                                                                                                    | seller            | — (reductions refused with 428)                                                                  |
| `POST /orders/:id/resume`                   | —                                                                                                    | seller            | —                                                                                                |
| `POST /orders/:id/payments`                 | `KOT` only influences auto-send (not a gate)                                                         | seller            | —                                                                                                |
| `POST /orders/:id/items/:lineId/cancel`     | —                                                                                                    | seller            | `pos.item.quantity.decrease` or `pos.item.remove` (both → employee permission `pos.item.cancel`) |
| `POST /orders/:id/cancel`                   | —                                                                                                    | seller            | `pos.order.cancel` (→ `pos.order.void`)                                                          |
| `POST /orders/:id/void`                     | —                                                                                                    | seller            | `pos.invoice.void` (→ `pos.order.void`)                                                          |
| `POST /orders/:id/returns`                  | —                                                                                                    | seller            | `pos.return` (→ `pos.refund`)                                                                    |
| `GET /orders/:id/receipt`                   | —                                                                                                    | seller            | —                                                                                                |
| `GET /orders/:id/returns/:returnId/receipt` | —                                                                                                    | seller            | —                                                                                                |
| `POST /orders/:id/receipt/print`            | —                                                                                                    | seller            | —                                                                                                |

Location scoping: every `:id` lookup is `WHERE tenantId = ctx.tenantId AND locationId = ctx.locationId AND id = :id`. An order at another location is **404**, not 403.

---

## 3. Data model (Prisma)

All tables carry `tenantId` (from the JWT, never from the request). IDs are ULIDs (string). Money columns are `Int` minor units; the currency is the tenant currency (A-108) and is stored once per order as `currency`.

### 3.1 Enums

```prisma
enum OrderType {
  RETAIL
  DINE_IN
  TAKEAWAY
  DELIVERY
}

enum OrderStatus {
  OPEN       // saved, being worked on (or about to be paid) on one terminal
  HELD       // parked; no terminal has it open
  PAID
  CANCELLED  // unpaid order cancelled (PIN)
  VOIDED     // paid invoice voided same day (PIN)
}

enum PaymentMethod {
  CASH
  CARD
  BANK_TRANSFER
  CREDIT
}

enum PaymentKind {
  SALE
  REFUND
}

enum PaymentStatus {
  CAPTURED
  REFUNDED   // a SALE payment that a void reversed
}

enum TaxMode {        // shared with catalog (defined in P1-03)
  INCLUSIVE
  EXCLUSIVE
}

enum PreparedDisposition {  // shared with P1-05 (KOT items) and P1-07 (PreparedItem source)
  NOT_PREPARED
  RESALE
  WASTAGE
  STAFF_MEAL
}
```

### 3.2 `Order`

```prisma
model Order {
  id                 String       @id                 // ULID ("ord_…" in the mock)
  tenantId           String
  locationId         String
  number             String                           // "MAIN-000001" (see R-05)
  type               OrderType    @default(RETAIL)    // fixed once saved (A-226)
  status             OrderStatus

  // Dine-in table (REST-001). Name snapshot is what the API returns as table.name.
  tableId            String?
  tableName          String?

  // Device that created the order (X-Device-Id at creation; null if none/unknown).
  deviceId           String?
  // Device that currently has it open (resumed). null = nobody (HELD, released, PAID…).
  openedByDeviceId   String?

  // Customer snapshot at attach time (A-210). customerId FK, name/phone copied.
  customerId         String?
  customerName       String?
  customerPhone      String?                          // the customer's primary phone, E.164

  holdLabel          String?      @db.VarChar(40)
  heldAt             DateTime?
  paidAt             DateTime?
  billPrintedAt      DateTime?                        // REST-007; cleared automatically when total changes (R-40)

  // Number of ORIGINAL/REPRINT prints (A-222). Internal, never returned.
  receiptPrints      Int          @default(0)

  currency           String       @db.Char(3)
  // Server-computed totals snapshot (exact `OrderTotals` JSON shape, §4 response type).
  totals             Json
  // Denormalised for queries/reports.
  totalAmount        Int

  // Cancel (unpaid) / void (paid) approval — OrderApproval.
  cancellationAt               DateTime?
  cancellationReasonCode       String?
  cancellationReasonLabel      String?
  cancellationReasonComment    String?
  cancellationApprovedById     String?   // Employee id
  cancellationApprovedByName   String?

  createdByUserId    String
  createdByName      String                           // user display name at the time (API: createdBy)
  createdAt          DateTime     @default(now())
  updatedAt          DateTime     @updatedAt
  version            Int          @default(0)         // optimistic lock (see §9.4)

  lines        OrderLine[]
  payments     Payment[]
  returns      OrderReturn[]
  adjustments  SaleAdjustment[]                       // POS-adjustments module table, FK orderId
  delivery     OrderDelivery?                         // defined in P1-05
  kots         Kot[]                                  // defined in P1-05

  @@unique([tenantId, locationId, number])
  @@index([tenantId, locationId, createdAt(sort: Desc)])
  @@index([tenantId, locationId, status])
  @@index([tenantId, locationId, type])
  @@index([tenantId, customerId])
  @@index([tenantId, tableId, status])                 // "is this table busy?"
}
```

Field notes:

- `number` — unique per location; returns and KOTs use the same per-location sequence table with different prefixes (§3.7).
- `tableId` / `tableName` — API shape is `table: { id, name } | null`. `tableName` is updated on transfer (P1-05).
- `delivery` — API shape is `delivery: OrderDelivery | null` (P1-05).
- `customer` — API shape is `{ id, name, phone } | null` built from the three snapshot columns.
- `cancellation` — API shape `OrderApproval { reason: {code,label,comment?}, approvedBy: {id, fullName}, at }`, built from the `cancellation*` columns; omitted (undefined) when null.
- `totals` — the full `OrderTotals` object returned by `computeTotals` (§5.1), stored as JSON so receipts and reports read exactly what the customer was charged.

### 3.3 `OrderLine`

```prisma
model OrderLine {
  id                 String   @id                  // ULID ("oln_…")
  tenantId           String
  orderId            String
  sortOrder          Int                           // insertion order; API returns lines in this order
  productId          String
  code               String                        // product code snapshot
  name               String                        // product name snapshot (English)
  nameTranslations   Json     @default("{}")       // { ta?: string, si?: string } snapshot
  quantity           Int                           // currently on the order (after cancellations), >= 0
  cancelledQuantity  Int      @default(0)          // cancelled with PIN; never deleted
  returnedQuantity   Int      @default(0)          // returned after payment (POS-011)
  sentQuantity       Int      @default(0)          // already sent to the kitchen (P1-05)
  note               String?  @db.VarChar(120)     // kitchen instruction (A-235)
  unitPriceAmount    Int                           // location price at the time the line was added
  taxMode            TaxMode
  serviceCharge      Boolean                       // location product "service charge applies" flag at the time

  order Order @relation(fields: [orderId], references: [id])

  @@index([tenantId, orderId])
  @@index([tenantId, productId])
}
```

API shape (`OrderLine`): `{ id, productId, code, name, nameTranslations, quantity, cancelledQuantity, returnedQuantity, sentQuantity, note?, unitPrice: Money, taxMode, serviceCharge }`. `note` is omitted when null.

> A line whose `quantity` reached 0 (fully cancelled) **stays** on the order and in the response (with `cancelledQuantity > 0`). It is excluded from totals, receipts and stock (filters `quantity > 0`).

### 3.4 `Payment`

```prisma
model Payment {
  id                 String        @id            // ULID ("pay_…")
  tenantId           String
  orderId            String
  locationId         String                        // internal (cash shifts / reports)
  deviceId           String?                       // internal: device that took the money (see §9.5)
  method             PaymentMethod
  kind               PaymentKind
  status             PaymentStatus @default(CAPTURED)
  amount             Int
  tenderedAmount     Int?                          // CASH SALE only
  changeAmount       Int?                          // CASH SALE only
  reference          String?       @db.VarChar(40) // CARD auth code / BANK_TRANSFER reference
  returnId           String?                       // REFUND created by a return
  createdByUserId    String
  createdByName      String                        // API: createdBy
  createdAt          DateTime      @default(now())

  order Order @relation(fields: [orderId], references: [id])

  @@index([tenantId, orderId])
  @@index([tenantId, locationId, createdAt])
  @@index([tenantId, deviceId, method, createdAt])
}
```

API shape (`Payment`): `{ id, method, amount, tendered?, change?, reference?, status, kind, createdAt, createdBy }`. Payments are returned in `createdAt` order (oldest first).

### 3.5 `OrderReturn` + `OrderReturnLine`

```prisma
model OrderReturn {
  id                       String        @id       // ULID ("rtn_…")
  tenantId                 String
  orderId                  String
  locationId               String
  number                   String                   // "RTN-MAIN-000001"
  amount                   Int                      // refund total (minor units)
  refundMethod             PaymentMethod            // resolved method (CASH or the original sale method)
  restock                  Boolean       @default(true)   // internal: false => RETURN + WASTAGE movements
  approvalReasonCode       String
  approvalReasonLabel      String
  approvalReasonComment    String?
  approvedByEmployeeId     String
  approvedByName           String
  approvedAt               DateTime
  createdByUserId          String
  createdByName            String
  createdAt                DateTime      @default(now())

  order Order @relation(fields: [orderId], references: [id])
  lines OrderReturnLine[]

  @@unique([tenantId, locationId, number])
  @@index([tenantId, orderId])
}

model OrderReturnLine {
  id         String @id
  tenantId   String
  returnId   String
  lineId     String       // OrderLine.id
  productId  String
  name       String
  quantity   Int
  amount     Int          // refund share for these units (net + service share + tax share)

  return OrderReturn @relation(fields: [returnId], references: [id])

  @@index([tenantId, returnId])
}
```

API shape (`OrderReturn`): `{ id, number, lines: [{ lineId, productId, name, quantity, amount: Money }], amount: Money, refundMethod, approval: OrderApproval, createdAt, createdBy }`.

### 3.6 `SaleAdjustment` (owned by the POS-adjustments module)

This module only **reads** and **links** adjustments. The adjustment table must have:

```prisma
model SaleAdjustment {
  // … fields of SaleAdjustment (kind, scope, productId, mode, value, promotionCode, chargeCode,
  //   label, previousValue, status ACTIVE|VOIDED, reason*, approvedBy*, createdBy, createdAt,
  //   locationId, deviceId) — see P1-03
  tenantId  String
  orderId   String?      // set when attached to an order; one order only
  order     Order?  @relation(fields: [orderId], references: [id])
  @@index([tenantId, orderId, status])
}
```

`Order.adjustments` in the API = the adjustments with `orderId = order.id AND status = 'ACTIVE'`, ordered by `createdAt` ascending (the order matters for `computeTotals`, see §5.1). Response shape is `SaleAdjustment` (without `tenantId`/`orderId`).

### 3.7 `DocumentSequence` (per-location numbering)

```prisma
model DocumentSequence {
  tenantId    String
  locationId  String
  prefix      String    // "" (invoices), "RTN-" (returns), "KOT-" (kitchen tickets, P1-05)
  lastValue   Int       @default(0)

  @@id([locationId, prefix])
  @@index([tenantId])
}
```

Number = `${prefix}${location.code}-${String(n).padStart(6, '0')}`, e.g. `MAIN-000001`, `RTN-MAIN-000001`, `KOT-MAIN-000001` (A-220, A-228). Allocation happens inside the business transaction (`INSERT … ON CONFLICT (locationId,prefix) DO UPDATE SET lastValue = lastValue + 1 RETURNING lastValue`) so a rolled-back write does not leave a gap.

> **Decision for backend:** P1-07 may define a tenant-scoped sequence table for ADJ numbers (`${prefix}:${tenantId}` keys in the mock). Both can share one table with a nullable `locationId`; the format above must be preserved for orders/returns/KOTs.

> **Phase 1:** the full doc also lists TRF/PO/GRN numbers here; stock transfers and purchasing are not in Phase 1, so only ADJ (stock adjustments) uses the tenant-scoped sequence.

### 3.8 Customer columns touched (customer module, P1-06)

- `Customer.outstanding` (Int minor units) — increased by credit sales, decreased by credit returns/voids, **floored at 0** (`Math.max(0, outstanding + delta)`).
- `Customer.lastOrderAt` — set to `now` on a credit sale balance increase, and set to `paidAt` on every paid sale with a customer.
- `Customer.deliveryAddress` — set from a new delivery order's address (R-12).

---

## 4. Endpoints

Common to every endpoint below:

- **Guards:** `JwtAuthGuard`, `@RequireLocation()`, seller guard (§2.1), plus whatever is listed.
- **Headers:** `Authorization: Bearer <jwt>` (required), `X-Location-Id` (required), `X-Device-Id` (optional; resolved only if the device is active, belongs to the tenant **and** to the current location — otherwise treated as `null`, never an error), `Accept-Language` (messages only).
- **Error envelope / codes:** as in P1-01. Every endpoint can additionally return `401 UNAUTHENTICATED`, `400 VALIDATION_FAILED` (missing location header), `403 LOCATION_NOT_ALLOWED`, `403 FORBIDDEN {permission:'pos.sale.create'}` — not repeated in each table.
- **Validation messages:** `details.fieldErrors` keys are the dotted zod path (`lines.0.quantity`, `_` for the root); values are the i18n keys shown below. Where the zod schema has **no** custom message (e.g. `productId` min 1, `quantity` int/min/max, enum mismatches), the mock returns zod's default English text. **Decision for backend:** return the generic key `validation.invalid` for those.
- **Response:** the raw resource (`Order`, `Receipt`, …) — no envelope.

### 4.0 Shared response type: `Order`

```ts
interface Money {
  amount: number;
  currency: 'LKR' | 'USD' | 'INR';
}

interface OrderTotals {
  subtotal: Money;
  lineDiscounts: Money;
  billDiscounts: { id: string; label: string; amount: Money }[];
  discountTotal: Money;
  serviceCharge: Money;
  serviceChargeBps: number;
  serviceOverridden: boolean;
  charges: { id: string; code: string; label: string; amount: Money }[];
  tax: Money;
  total: Money;
  itemCount: number;
  lines: {
    productId: string | undefined;
    unitPrice: Money;
    gross: Money;
    discount: Money;
    net: Money;
  }[];
}

type OrderStatus = 'OPEN' | 'HELD' | 'PAID' | 'CANCELLED' | 'VOIDED';
type OrderType = 'RETAIL' | 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
type DeliveryStatus =
  'NEW' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
type PaymentMethod = 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT';

interface OrderDelivery {
  // see P1-05
  address: string;
  phone: string;
  instructions?: string;
  status: DeliveryStatus;
  riderId?: string;
  riderName?: string;
  assignedAt?: string;
  history?: { status: DeliveryStatus; at: string; by: string }[];
}

interface OrderLine {
  id: string;
  productId: string;
  code: string;
  name: string;
  nameTranslations: { ta?: string; si?: string };
  quantity: number;
  cancelledQuantity: number;
  returnedQuantity: number;
  sentQuantity: number;
  note?: string;
  unitPrice: Money;
  taxMode: 'INCLUSIVE' | 'EXCLUSIVE';
  serviceCharge: boolean;
}

interface Payment {
  id: string;
  method: PaymentMethod;
  amount: Money;
  tendered?: Money;
  change?: Money;
  reference?: string;
  status: 'CAPTURED' | 'REFUNDED';
  kind: 'SALE' | 'REFUND';
  createdAt: string;
  createdBy: string;
}

interface OrderApproval {
  reason: { code: string; label: string; comment?: string };
  approvedBy: { id: string; fullName: string };
  at: string;
}

interface OrderReturn {
  id: string;
  number: string;
  lines: { lineId: string; productId: string; name: string; quantity: number; amount: Money }[];
  amount: Money;
  refundMethod: PaymentMethod;
  approval: OrderApproval;
  createdAt: string;
  createdBy: string;
}

interface SaleAdjustment {
  // owned by POS-adjustments module
  id: string;
  kind: 'DISCOUNT' | 'CHARGE' | 'PRICE';
  scope: 'ORDER' | 'LINE';
  productId?: string;
  mode: 'PERCENT' | 'FIXED';
  value: number;
  promotionCode?: string;
  chargeCode?: 'SERVICE' | 'DELIVERY' | 'PACKAGING' | 'OTHER';
  label: string;
  previousValue?: number;
  status: 'ACTIVE' | 'VOIDED';
  reason: { code: string; label: string; comment?: string } | null;
  approvedBy: { id: string; fullName: string } | null;
  createdBy: string;
  createdAt: string;
  locationId: string;
  deviceId: string | null;
}

interface Order {
  id: string;
  number: string;
  type: OrderType;
  status: OrderStatus;
  table: { id: string; name: string } | null;
  delivery: OrderDelivery | null;
  billPrintedAt?: string;
  locationId: string;
  deviceId: string | null;
  openedByDeviceId: string | null;
  customer: { id: string; name: string; phone: string | null } | null;
  lines: OrderLine[];
  adjustments: SaleAdjustment[];
  totals: OrderTotals;
  payments: Payment[];
  returns: OrderReturn[];
  holdLabel?: string;
  createdBy: string;
  createdAt: string;
  heldAt?: string;
  paidAt?: string;
  cancellation?: OrderApproval;
}
```

Optional fields (`billPrintedAt`, `holdLabel`, `heldAt`, `paidAt`, `cancellation`, `note`, `tendered`, `change`, `reference`) are **omitted** when null (not sent as `null`). `table`, `delivery`, `customer`, `deviceId`, `openedByDeviceId` are always present (may be `null`).

Example (`PAID` cash sale, Main Restaurant, 10 % service, no tax because items are VAT-inclusive):

```json
{
  "id": "01JB2Q8K6N4T0V7M3X9C5R1A2B",
  "number": "MAIN-000001",
  "type": "RETAIL",
  "status": "PAID",
  "table": null,
  "delivery": null,
  "locationId": "loc_01MAIN",
  "deviceId": "dev_01",
  "openedByDeviceId": null,
  "customer": null,
  "lines": [
    {
      "id": "01JB2Q8K6P0000000000000001",
      "productId": "prd_01K01",
      "code": "K01",
      "name": "Chicken Kottu",
      "nameTranslations": { "ta": "கோழி கொத்து", "si": "චිකන් කොත්තු" },
      "quantity": 2,
      "cancelledQuantity": 0,
      "returnedQuantity": 0,
      "sentQuantity": 0,
      "unitPrice": { "amount": 90000, "currency": "LKR" },
      "taxMode": "INCLUSIVE",
      "serviceCharge": true
    },
    {
      "id": "01JB2Q8K6P0000000000000002",
      "productId": "prd_01S01",
      "code": "S01",
      "name": "Fish Bun",
      "nameTranslations": {},
      "quantity": 3,
      "cancelledQuantity": 0,
      "returnedQuantity": 0,
      "sentQuantity": 0,
      "unitPrice": { "amount": 12000, "currency": "LKR" },
      "taxMode": "INCLUSIVE",
      "serviceCharge": true
    }
  ],
  "adjustments": [],
  "totals": {
    "subtotal": { "amount": 216000, "currency": "LKR" },
    "lineDiscounts": { "amount": 0, "currency": "LKR" },
    "billDiscounts": [],
    "discountTotal": { "amount": 0, "currency": "LKR" },
    "serviceCharge": { "amount": 21600, "currency": "LKR" },
    "serviceChargeBps": 1000,
    "serviceOverridden": false,
    "charges": [],
    "tax": { "amount": 0, "currency": "LKR" },
    "total": { "amount": 237600, "currency": "LKR" },
    "itemCount": 5,
    "lines": [
      {
        "productId": "prd_01K01",
        "unitPrice": { "amount": 90000, "currency": "LKR" },
        "gross": { "amount": 180000, "currency": "LKR" },
        "discount": { "amount": 0, "currency": "LKR" },
        "net": { "amount": 180000, "currency": "LKR" }
      },
      {
        "productId": "prd_01S01",
        "unitPrice": { "amount": 12000, "currency": "LKR" },
        "gross": { "amount": 36000, "currency": "LKR" },
        "discount": { "amount": 0, "currency": "LKR" },
        "net": { "amount": 36000, "currency": "LKR" }
      }
    ]
  },
  "payments": [
    {
      "id": "01JB2Q9A0000000000000000PA",
      "method": "CASH",
      "amount": { "amount": 237600, "currency": "LKR" },
      "tendered": { "amount": 300000, "currency": "LKR" },
      "change": { "amount": 62400, "currency": "LKR" },
      "status": "CAPTURED",
      "kind": "SALE",
      "createdAt": "2026-10-15T08:31:02.114Z",
      "createdBy": "Fathima Rizvi"
    }
  ],
  "returns": [],
  "createdBy": "Fathima Rizvi",
  "createdAt": "2026-10-15T08:30:41.552Z",
  "paidAt": "2026-10-15T08:31:02.114Z"
}
```

---

### 4.1 `GET /api/v1/orders`

SAL-001 / POS-010 list of saved orders at the **current** location (A-291, A-292).

**Guards:** seller.

**Query params**

| Param            | Type             | Default | Rule                                                                                                                                                                                                                                           |
| ---------------- | ---------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`         | `OrderStatus`    | —       | exact match                                                                                                                                                                                                                                    |
| `search`         | string           | —       | trimmed, case-insensitive. Matches if **any** of: order `number` contains it; customer name contains it; the query's digits (non-digits stripped) are ≥ 3 long and the customer's phone contains those digits; any return `number` contains it |
| `from`           | ISO datetime     | —       | `createdAt >= from`                                                                                                                                                                                                                            |
| `to`             | ISO datetime     | —       | `createdAt <= to` (inclusive)                                                                                                                                                                                                                  |
| `type`           | `OrderType`      | —       | exact match                                                                                                                                                                                                                                    |
| `paymentMethod`  | `PaymentMethod`  | —       | order has at least one payment with `kind = 'SALE'` and this method                                                                                                                                                                            |
| `deliveryStatus` | `DeliveryStatus` | —       | declared in `OrderListParams`; **the mock ignores it**. **Decision for backend:** implement as `delivery.status = :deliveryStatus` (harmless, the FE does not send it today)                                                                   |
| `page`           | int ≥ 1          | 1       | non-numeric / < 1 → default                                                                                                                                                                                                                    |
| `pageSize`       | int ≥ 1          | 25      | capped at 100                                                                                                                                                                                                                                  |

Sort: `createdAt DESC`.

> Note: the phone match compares against the stored E.164 number (`+94771234567`). A query `0771234567` has digits `0771234567`, which is **not** a substring of `+94771234567` in the mock. **Decision for backend:** normalise the query with the same phone normaliser as the customer module (A-208) before matching.

**Response `200`:** `Paginated<Order>`

```json
{
  "items": [
    { "id": "…", "number": "MAIN-000002", "status": "HELD", "holdLabel": "Table 4", "…": "…" }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 1
}
```

**Errors:** only the common ones. Invalid enum values: **Decision for backend:** `400 VALIDATION_FAILED` with `fieldErrors.{param}: 'validation.invalid'` (the mock simply matches nothing).

**Side effects:** none. **Transaction:** read-only.

---

### 4.2 `GET /api/v1/orders/:id`

**Guards:** seller. **Response `200`:** `Order` (example in §4.0).

| Code      | HTTP | details | When                                                            |
| --------- | ---- | ------- | --------------------------------------------------------------- |
| NOT_FOUND | 404  | —       | no order with this id in the tenant **at the current location** |

Side effects: none.

---

### 4.3 `POST /api/v1/orders`

Save a draft as an order: `OPEN` (about to pay, send to kitchen, print bill) or `HELD` (POS-010).

**Guards:** seller; feature checks depend on `type` (R-03).

**Request body**

```ts
interface CreateOrderRequest {
  type?: 'RETAIL' | 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY'; // default RETAIL
  tableId?: string | null; // DINE_IN only
  delivery?: { address: string; phone: string; instructions?: string } | null; // DELIVERY only
  lines: { productId: string; quantity: number; note?: string }[];
  customerId?: string | null;
  adjustmentIds: string[];
  status: 'OPEN' | 'HELD';
  holdLabel?: string;
}
```

Validation (zod `createOrderSchema`):

| Field                   | Rule                                               | i18n key                           |
| ----------------------- | -------------------------------------------------- | ---------------------------------- |
| `type`                  | enum, optional                                     | default zod msg                    |
| `tableId`               | string min 1, nullable, optional                   | —                                  |
| `delivery.address`      | trim, min 5, max 200                               | `validation.addressRequired` (min) |
| `delivery.phone`        | trim, min 9, max 20                                | `validation.phoneInvalid` (min)    |
| `delivery.instructions` | trim, max 200, optional                            | —                                  |
| `lines`                 | array, **min 1**                                   | `validation.required`              |
| `lines[].productId`     | string min 1                                       | —                                  |
| `lines[].quantity`      | int, 1…999                                         | —                                  |
| `lines[].note`          | trim, max 120, optional                            | `validation.noteMax`               |
| `customerId`            | string min 1, nullable, optional                   | —                                  |
| `adjustmentIds`         | array of string min 1 (**required**, may be empty) | —                                  |
| `status`                | `'OPEN' \| 'HELD'`                                 | —                                  |
| `holdLabel`             | trim, max 40, optional                             | `validation.nameMax`               |

**Processing order (the mock's exact order — tests depend on which error wins):**

1. Parse body → `400` on schema failure.
2. Allocate the order id.
3. **Resolve type** (R-03):
   - `type = input.type ?? 'RETAIL'`.
   - `type ≠ RETAIL` → require feature `POS_RESTAURANT`.
   - `DINE_IN` → require feature `TABLE_MANAGEMENT`; `tableId` missing → `400 {fieldErrors:{tableId:'validation.tableRequired'}}`; table not found in tenant **at this location** → same 400; table has an `OPEN` or `HELD` order **and** `tenant.sharedTables` is off → `409 CONFLICT {tableId, reason:'TABLE_OCCUPIED'}` (with shared tables any table at the location is accepted). Result: `table = {id, name}`, `delivery = null`.
   - `DELIVERY` → require feature `DELIVERY`; `delivery` missing/null → `400 {fieldErrors:{delivery:'validation.addressRequired'}}`. Result: `delivery = { address, phone, instructions? (omitted if empty), status:'NEW', history:[{status:'NEW', at: now, by: user.displayName}] }`, `table = null`.
   - `RETAIL` / `TAKEAWAY` → `table = null`, `delivery = null`. (`tableId`/`delivery` sent with these types are ignored.)
4. **Resolve lines** (R-06): for each input line build an `OrderLine` with live price; collect unsellable product ids; if any → `409 CONFLICT {productIds:[…], reason:'UNSELLABLE'}`.
5. **Stock check** `StockService.assertCanSell(location, lines)` (R-20, §9.2a) → `409 CONFLICT {reason:'OUT_OF_STOCK', items:[{productId,name,onHand}]}`.
6. **Customer** (if `customerId`): must exist in tenant → else `400 {fieldErrors:{customerId:'validation.required'}}`. Snapshot `{id, name, phone: primary phone ?? null}`.
7. **Attach adjustments** (R-08) → `409 CONFLICT {adjustmentId, reason:'ADJUSTMENT'}`.
8. Allocate `number` from sequence prefix `""`.
9. Build order: `status = input.status`; `deviceId = ctx.deviceId ?? null`; `openedByDeviceId = HELD ? null : (ctx.deviceId ?? null)`; if HELD: `heldAt = now`, `holdLabel` (if given); `createdBy = user.displayName`; `createdAt = now`; `payments = []`; `returns = []`; `totals = computeTotals(…)` (R-09).
10. Persist.
11. If `delivery && customer` and `customer.deliveryAddress ≠ delivery.address` → set `customer.deliveryAddress = delivery.address`, `customer.updatedAt = now` (A-236). (Not audited in the mock.)
12. If HELD → audit `pos.order.hold`.

**Response `201`:** `Order`.

**Errors**

| Code                | HTTP | details                                                    | When                                                                               |
| ------------------- | ---- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| VALIDATION_FAILED   | 400  | `fieldErrors` per table above                              | body invalid                                                                       |
| FEATURE_NOT_ENABLED | 403  | `{feature:'POS_RESTAURANT'}`                               | type ≠ RETAIL without the feature                                                  |
| FEATURE_NOT_ENABLED | 403  | `{feature:'TABLE_MANAGEMENT'}`                             | DINE_IN without the feature                                                        |
| FEATURE_NOT_ENABLED | 403  | `{feature:'DELIVERY'}`                                     | DELIVERY without the feature                                                       |
| VALIDATION_FAILED   | 400  | `{fieldErrors:{tableId:'validation.tableRequired'}}`       | DINE_IN without tableId, or unknown table                                          |
| CONFLICT            | 409  | `{tableId, reason:'TABLE_OCCUPIED'}`                       | the table already has an OPEN/HELD order and tables are not shared                 |
| VALIDATION_FAILED   | 400  | `{fieldErrors:{delivery:'validation.addressRequired'}}`    | DELIVERY without `delivery`                                                        |
| CONFLICT            | 409  | `{productIds:string[], reason:'UNSELLABLE'}`               | product unknown/inactive, not enabled here, or not available now                   |
| CONFLICT            | 409  | `{reason:'OUT_OF_STOCK', items:[{productId,name,onHand}]}` | not enough stock of a product (P1-07)                                              |
| VALIDATION_FAILED   | 400  | `{fieldErrors:{customerId:'validation.required'}}`         | unknown customer                                                                   |
| CONFLICT            | 409  | `{adjustmentId, reason:'ADJUSTMENT'}`                      | adjustment unknown, not ACTIVE, from another location, or already on another order |

**Side effects**

- `SaleAdjustment.orderId = order.id` for each id in `adjustmentIds`.
- `DocumentSequence(location, "")` incremented.
- Customer `deliveryAddress` possibly updated (step 11).
- **No stock movement** (stock leaves at payment — A-245).
- Audit (HELD only):
  - `action: 'pos.order.hold'`, `entity: 'order'`, `entityId: order.id`,
  - `entityLabel: "<number> held[ · <holdLabel>] · <formatted total>"` e.g. `"MAIN-000003 held · Table 4 · LKR 2,376.00"`,
  - `before: null`, `after: { status:'HELD', total: Money, items: itemCount }`.
- No audit for `OPEN` creation.

**Transaction:** steps 3–12 in one DB transaction (table busy check must lock: `SELECT … FROM "Order" WHERE tenantId=? AND tableId=? AND status IN ('OPEN','HELD') FOR UPDATE` on the `RestaurantTable` row when tables are not shared — see §9.4).

---

### 4.4 `PUT /api/v1/orders/:id/lines`

Sync a resumed (`OPEN`) order back to the server: before Pay, before sending to the kitchen, on "Hold again", on "Leave table". **Additions are free; any reduction must already have been cancelled through `POST …/items/:lineId/cancel`** (A-223).

**Guards:** seller.

**Request body**

```ts
interface UpdateOrderLinesRequest {
  type?: OrderType; // accepted by the schema, IGNORED (type is fixed — A-226)
  tableId?: string | null; // accepted, IGNORED (table moves only by transfer)
  delivery?: { address: string; phone: string; instructions?: string } | null;
  lines: { productId: string; quantity: number; note?: string }[]; // may be empty
  customerId?: string | null; // undefined = keep, null = detach, id = attach
  adjustmentIds: string[];
  status?: 'OPEN' | 'HELD';
  holdLabel?: string;
}
```

Validation = `updateOrderLinesSchema`: same field rules as create, except `lines` has **no** min length and `status` is optional.

**Processing order**

1. Load order (404). If `status ≠ 'OPEN'` → `409 CONFLICT {status}` (a HELD order must be resumed first).
2. Parse body → 400.
3. `wanted = Map(productId → quantity)`, `notes = Map(productId → note)` from input (later duplicates of the same productId overwrite earlier ones).
4. **Reduction check:** for every existing line with `quantity > 0`: if `(wanted.get(productId) ?? 0) < line.quantity` → `428 VERIFICATION_REQUIRED {productId, reason:'QUANTITY_REDUCED', action:'pos.item.quantity.decrease'}`. (A product missing from the input counts as 0 → refused.)
5. New products (productId not on any existing line, including fully-cancelled lines) → resolve with live price (same as create step 4, `409 UNSELLABLE`).
6. Lines = existing lines with `quantity = wanted.get(productId) ?? line.quantity` and `note` replaced **only when** the input line carries a note (`note !== undefined`), followed by the new lines.
7. `StockService.assertCanSell(order.locationId, lines)` → `409 OUT_OF_STOCK`.
8. Attach `adjustmentIds` (R-08) → `409 ADJUSTMENT`. The resulting `adjustments` = **all** ACTIVE adjustments with `orderId = order.id` (ones attached earlier stay attached even if not listed — removal is done through the adjustment void endpoint).
9. Customer: `undefined` → keep; otherwise resolve as in create (400 on unknown; `null` → `customer = null`).
10. Delivery: if the order **has** a delivery and input `delivery` is given → merge `{…order.delivery, …input.delivery}` (address/phone/instructions; status/rider/history kept). Ignored otherwise.
11. Recompute `totals` (R-09).
12. If `status === 'HELD'`: `status = HELD`, `heldAt = now`, `openedByDeviceId = null`, `holdLabel` = input value if given (else previous label kept). Otherwise the order stays `OPEN` and `openedByDeviceId` is unchanged.
13. Persist (applies the stale-bill rule R-40). Audit if HELD.

Notes (mock behaviour, keep):

- An **existing** line keeps its original `unitPrice`, `taxMode` and `serviceCharge` even when its quantity increases; only **new** lines get today's live price.
- A fully cancelled line (quantity 0) that is sent again in `lines` is **re-activated** with the new quantity (keeps its old price, `cancelledQuantity` unchanged).
- Lines with quantity 0 that are absent from the input stay at 0.
- A note can be changed but not cleared (sending no note keeps the old note). **Decision for backend:** keep; FE never clears notes.

**Response `200`:** `Order`.

**Errors**

| Code                  | HTTP | details                                                                       | When                                                                   |
| --------------------- | ---- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| NOT_FOUND             | 404  | —                                                                             | order not at this location                                             |
| CONFLICT              | 409  | `{status}`                                                                    | order not `OPEN`                                                       |
| VALIDATION_FAILED     | 400  | fieldErrors                                                                   | body invalid; unknown `customerId` (`customerId: validation.required`) |
| VERIFICATION_REQUIRED | 428  | `{productId, reason:'QUANTITY_REDUCED', action:'pos.item.quantity.decrease'}` | a saved quantity went down / a line disappeared                        |
| CONFLICT              | 409  | `{productIds, reason:'UNSELLABLE'}`                                           | a new product can't be sold here now                                   |
| CONFLICT              | 409  | `{reason:'OUT_OF_STOCK', items}`                                              | not enough stock for the whole order                                   |
| CONFLICT              | 409  | `{adjustmentId, reason:'ADJUSTMENT'}`                                         | adjustment invalid / on another order                                  |

**Side effects**

- New `OrderLine` rows; updated quantities/notes.
- `SaleAdjustment.orderId` set for listed ids.
- If HELD: audit `pos.order.hold` — `entityLabel: "<number> held again · <formatted total>"`, `before: { total: <old total Money> }`, `after: { status:'HELD', total: <new total Money> }`.
- Otherwise no audit.
- No stock movement.

**Transaction:** one transaction, order row locked `FOR UPDATE` (or optimistic `version`).

---

### 4.5 `POST /api/v1/orders/:id/resume`

POS-010: open a held sale on **this** terminal (also used to re-open an `OPEN` order this terminal — or nobody — has open, e.g. tapping an occupied table — A-233).

**Guards:** seller. **Body:** none.

**Processing**

1. Load order (404).
2. `device = ctx.deviceId ?? null`.
3. If `status === 'OPEN'` **and** `openedByDeviceId` is set **and** `openedByDeviceId ≠ device` → `409 CONFLICT {openedByDeviceId}` ("Open on another terminal").
4. If `status` is not `HELD` or `OPEN` → `409 CONFLICT {status}` ("Only held sales can be resumed").
5. `status = 'OPEN'`, `openedByDeviceId = device`. (`heldAt`, `holdLabel` are kept.)
6. Audit `pos.order.resume`: `entityLabel: "<number> resumed"`, `before: {status: <old>}`, `after: {status:'OPEN'}`.

**Response `200`:** `Order`.

| Code      | HTTP | details              | When                      |
| --------- | ---- | -------------------- | ------------------------- |
| NOT_FOUND | 404  | —                    |                           |
| CONFLICT  | 409  | `{openedByDeviceId}` | OPEN on another device    |
| CONFLICT  | 409  | `{status}`           | PAID / CANCELLED / VOIDED |

Note: a request **without** a device header resumes with `openedByDeviceId = null`, which leaves the order claimable by any terminal. **Decision for backend:** keep (back-office users have no device).

**Transaction:** single update with row lock / version check (two terminals racing must not both win).

---

### 4.6 `POST /api/v1/orders/:id/payments`

POS-008: take payment for an open order (single method). Also invoked internally by `POST /orders/:id/delivery-status` (P1-05) when a rider collects at the door — implement as `OrdersService.payOrder(ctx, order, input)`.

**Guards:** seller.

**Request body**

```ts
interface PayOrderRequest {
  method: 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT';
  tendered?: Money; // CASH: cash handed over
  reference?: string; // BANK_TRANSFER reference (ignored for other methods)
}
```

Validation (`payOrderSchema`): `method` enum; `tendered` = `moneySchema` (`amount` int **> 0** — keys `validation.priceRequired` / `validation.priceMinorUnits` / `validation.pricePositive`; `currency` enum); `reference` trim, max 40.

**Processing (`payOrder`)**

1. Load order (404). If `status ≠ 'OPEN'` → `409 CONFLICT {status}` (checked **before** body parsing; a HELD order must be resumed first).
2. Parse body → 400.
3. Re-check `status === 'OPEN'` (inside the service; same 409).
4. **Authoritative stock check** `StockService.assertCanSell(order.locationId, order.lines)` → `409 OUT_OF_STOCK` (A-245).
5. `total = order.totals.total` (the stored totals).
6. Method enabled for the tenant (SET-006, A-305; CASH always on) else `400 {fieldErrors:{method:'validation.methodOff'}}`.
7. Per method:
   - **CASH:** `tendered` missing or `tendered.amount < total.amount` → `400 {fieldErrors:{tendered:'validation.tenderedShort'}}`. Payment gets `tendered`, `change = tendered.amount − total.amount`.
   - **CARD:** the mock simulates a terminal approval: `reference = "AUTH-" + 6 random digits (100000–999999)`. **Decision for backend:** integrate the card terminal / gateway; until then keep the simulated `AUTH-######` code. Any client `reference` is ignored for CARD.
   - **BANK_TRANSFER:** `reference` required (after trim) else `400 {fieldErrors:{reference:'validation.referenceRequired'}}`; stored on the payment.
   - **CREDIT:** order must have a customer else `400 {fieldErrors:{method:'validation.creditNeedsCustomer'}}`. `customer.outstanding += total.amount`; `customer.lastOrderAt = now`. **No credit-limit check** for POS customers (A-241).

   > **Phase 1:** the full doc explains that credit limits exist only for wholesale shops; wholesale is not in Phase 1, so no credit limit exists anywhere.

8. **Auto-send to kitchen** (A-234): if `type ∈ {TAKEAWAY, DELIVERY}` **and** the tenant has feature `KOT` **and** some line has `quantity > sentQuantity` → create `SEND` KOTs for each such line's `quantity − sentQuantity` (P1-05 `KotService.createKots`), set every line's `sentQuantity = quantity`, and move the delivery status forward to `PREPARING` (forward only; `by = user.displayName`; no-op if already at/after PREPARING). DINE_IN and RETAIL are never auto-sent.
9. `status = 'PAID'`, `paidAt = now`, `openedByDeviceId = null`, append `Payment {method, amount: total, kind:'SALE', status:'CAPTURED', createdAt: now, createdBy: user.displayName, …extra}`.
10. Persist.
11. **Stock** `StockService.postSaleStock(order)` (R-21, §9.2a).
12. If the order has a customer: `customer.lastOrderAt = paidAt`.
13. Audit `pos.order.pay`: `entityLabel: "<number> · <METHOD with '_'→' '> · <formatted total>"` e.g. `"MAIN-000001 · CASH · LKR 2,376.00"`; `before: {status:'OPEN'}`; `after: {status:'PAID', method, total: Money}`.

Notes:

- The total is **not** recomputed at payment; it is the stored totals from the last create/sync. (FE always syncs with `PUT /lines` immediately before paying.) **Decision for backend:** recompute and compare before paying; if an attached adjustment was voided since the last sync, recompute totals first (see R-10).
- A zero-total order can only be paid by non-cash methods (tendered must be > 0) — no special handling.
- `tendered.currency` is not compared with the order currency in the mock. **Decision for backend:** reject a mismatch with `400 {fieldErrors:{'tendered.currency':'validation.invalid'}}`.
- A paid DINE_IN order frees its table automatically (table state is derived — P1-05).

**Response `200`:** `Order` (status `PAID`).

**Errors**

| Code              | HTTP | details                                                    | When                                           |
| ----------------- | ---- | ---------------------------------------------------------- | ---------------------------------------------- |
| NOT_FOUND         | 404  | —                                                          |                                                |
| CONFLICT          | 409  | `{status}`                                                 | not OPEN (HELD, PAID…) — includes paying twice |
| VALIDATION_FAILED | 400  | fieldErrors                                                | body invalid                                   |
| CONFLICT          | 409  | `{reason:'OUT_OF_STOCK', items}`                           | stock ran out since the order was saved        |
| VALIDATION_FAILED | 400  | `{fieldErrors:{method:'validation.methodOff'}}`            | method turned off for the business             |
| VALIDATION_FAILED | 400  | `{fieldErrors:{tendered:'validation.tenderedShort'}}`      | CASH with no / too little tendered             |
| VALIDATION_FAILED | 400  | `{fieldErrors:{reference:'validation.referenceRequired'}}` | BANK_TRANSFER without reference                |
| VALIDATION_FAILED | 400  | `{fieldErrors:{method:'validation.creditNeedsCustomer'}}`  | CREDIT without a customer                      |

**Side effects:** payment row; customer balance (CREDIT) and `lastOrderAt`; KOTs (+ `DocumentSequence(location,'KOT-')`) and delivery history for takeaway/delivery; `SALE` stock movements (R-21); prepared-queue consumption (`PreparedItem.remaining`, `PreparedItemUse` rows — P1-07); audit `pos.order.pay`.

**Transaction:** steps 3–13 in **one** transaction (payment, stock, customer balance and KOTs succeed or fail together). Lock the order row. Card-terminal calls (future) must happen before the DB transaction commits with a compensating void on failure.

---

### 4.7 `POST /api/v1/orders/:id/items/:lineId/cancel`

Take units off a **saved** line (REQ-217…232): PIN + reason, audited, never deleted. Used for both "reduce quantity" and "remove item".

**Guards:** seller + sensitive action (see below).

**Request body**

```ts
interface CancelItemRequest {
  quantity: number; // how many units to take off
  verification: { verificationId: string; reasonCode: string; reasonComment?: string };
  disposition?: 'NOT_PREPARED' | 'RESALE' | 'WASTAGE' | 'STAFF_MEAL'; // required if sent units are cancelled
}
```

Validation (`cancelItemSchema`): `quantity` int ≥ 1; `verification` = `sensitiveActionSchema` (`verificationId` min 1; `reasonCode` min 1 → `validation.reasonRequired`; `reasonComment` trim max 500 → `validation.commentMax`); `disposition` enum optional.

**Processing (exact order)**

1. Load order (404). `status ∉ {OPEN, HELD}` → `409 CONFLICT {status}`.
2. Parse body → 400.
3. Find line by `lineId` on this order → else `404 NOT_FOUND` ("Line not found").
4. `quantity > line.quantity` → `400 {fieldErrors:{quantity:'validation.required'}}` ("More than on the order"). **Decision for backend:** the key is odd but the FE only shows the generic message; keep `validation.required` or introduce `validation.quantityTooHigh` (FE falls back to the error message).
5. `removing = (quantity === line.quantity)`; `action = removing ? 'pos.item.remove' : 'pos.item.quantity.decrease'`.
6. **Kitchen units:** `unsent = line.quantity − line.sentQuantity`; `sentCancelled = routed(productId) ? max(0, quantity − unsent) : 0` — unsent units are cancelled first (A-230). `routed` = the location product has a kitchen `stationId` (P1-05).
7. `sentCancelled > 0 && !disposition` → `400 {fieldErrors:{disposition:'validation.dispositionRequired'}}`. _(Checked before the verification so the PIN is not consumed.)_
8. `SensitiveActionService.consume(ctx, verification, action)` → `428 VERIFICATION_REQUIRED` (missing/expired/used, or `details.reason:'ACTION_MISMATCH'` when the PIN was verified for the other action — e.g. removing a whole line with a `pos.item.quantity.decrease` verification), `403 EMPLOYEE_NOT_AUTHORIZED`, `400` reason invalid / comment required (see P1-02).
9. Update the line: `quantity −= n`, `cancelledQuantity += n`, `sentQuantity −= sentCancelled`.
10. If `sentCancelled > 0`: create a `CANCEL` KOT with `{line, quantity: sentCancelled, disposition}` (P1-05) and post the disposition stock effect `StockService.postPreparedDisposition(order, line, sentCancelled, disposition)` (R-23, §9.2a).
11. If `removing`: every attached adjustment with `scope = 'LINE'` and `productId = line.productId` is voided (status `VOIDED`) with one audit each: `action:'pos.adjustment.void'`, `entity:'sale-adjustment'`, `entityId: adj.id`, `entityLabel: "Removed <label> · item removed · <order number>"`, `before: adj`, `after: {…adj, status:'VOIDED'}`. They are removed from `order.adjustments`.
12. Recompute totals (R-09). Persist (stale-bill rule R-40 applies).
13. Audit `action` (`pos.item.quantity.decrease` | `pos.item.remove`): `entity:'order'`, `entityLabel: "<number> · <line name> <old qty> → <new qty>"` (e.g. `"MAIN-000004 · Chicken Kottu 2 → 1"`), `before: {item: name, quantity: old, total: oldTotal}`, `after: {item: name, quantity: new, total: newTotal}`, `verified: <consumed verification>`.

Notes:

- A `disposition` sent when `sentCancelled = 0` is ignored (no KOT, no stock).
- For a **non-routed** line (no kitchen station) `sentQuantity` is not reduced, so after cancelling a sent non-routed line `sentQuantity` can exceed `quantity` (e.g. Fish Bun qty 3 sent 3, cancel 1 → qty 2, sent 3). **Decision for backend:** clamp `sentQuantity = min(sentQuantity, quantity)` for non-routed lines; it does not change any behaviour because unsent counts only use routed lines (P1-05) and `quantity > sentQuantity` checks.
- A held order can have items cancelled without resuming it.

**Response `200`:** `Order`.

**Errors**

| Code                    | HTTP | details                                                                                                   | When                                                                                                 |
| ----------------------- | ---- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| NOT_FOUND               | 404  | —                                                                                                         | order / line not found                                                                               |
| CONFLICT                | 409  | `{status}`                                                                                                | order not OPEN/HELD                                                                                  |
| VALIDATION_FAILED       | 400  | fieldErrors                                                                                               | body invalid                                                                                         |
| VALIDATION_FAILED       | 400  | `{fieldErrors:{quantity:'validation.required'}}`                                                          | more than on the line                                                                                |
| VALIDATION_FAILED       | 400  | `{fieldErrors:{disposition:'validation.dispositionRequired'}}`                                            | sent units cancelled without disposition                                                             |
| VERIFICATION_REQUIRED   | 428  | `{action, permission}` (+ `reason:'ACTION_MISMATCH'`)                                                     | verification missing/expired/used/for another action                                                 |
| EMPLOYEE_NOT_AUTHORIZED | 403  | `{permission:'pos.item.cancel', employee}`                                                                | approver lost the permission                                                                         |
| VALIDATION_FAILED       | 400  | `{fieldErrors:{reasonCode:'validation.reasonRequired'}}` / `{reasonComment:'validation.commentRequired'}` | reason not offered for this action / comment missing                                                 |
| CONFLICT                | 409  | `{reason:'INSUFFICIENT_STOCK', productId, onHand}`                                                        | disposition WASTAGE/STAFF_MEAL would take a non-SALE movement of the product below zero (P1-07 rule) |

**Transaction:** one transaction for verification consumption, line update, KOT, stock movements, prepared-queue entry, adjustment voids and audits.

---

### 4.8 `POST /api/v1/orders/:id/cancel`

POS-012: cancel an **unpaid** (OPEN/HELD) order (A-225, A-230).

**Guards:** seller + sensitive action `pos.order.cancel`.

**Request body**

```ts
interface CancelOrderRequest {
  verification: { verificationId: string; reasonCode: string; reasonComment?: string };
  disposition?: 'NOT_PREPARED' | 'RESALE' | 'WASTAGE' | 'STAFF_MEAL';
}
```

Validation: `cancelOrderSchema` = `{ verification: sensitiveActionSchema, disposition?: enum }`.

**Processing**

1. Load order (404). `status ∉ {OPEN, HELD}` → `409 CONFLICT {status}` ("Only unpaid orders can be cancelled").
2. Parse body → 400.
3. `sent` = lines with `sentQuantity > 0` **and** routed (kitchen station) → items `{line, quantity: line.sentQuantity}`.
4. `sent.length > 0 && !disposition` → `400 {fieldErrors:{disposition:'validation.dispositionRequired'}}`. One disposition applies to everything sent (A-230).
5. Consume verification for `pos.order.cancel` (428 / 403 / 400 as in 4.7).
6. Void every attached adjustment (one `pos.adjustment.void` audit each, label `"Removed <label> · order cancelled · <number>"`).
7. If `sent.length && disposition`: create `CANCEL` KOTs (one per station) for all sent items with that disposition; post the disposition stock effect for each item with `StockService.postPreparedDisposition(order, line, line.sentQuantity, disposition)` (R-23, §9.2a).
8. Delivery: if the order has a delivery → status `CANCELLED` **forced** (even backwards), history entry `{status:'CANCELLED', at: now, by: user.displayName}`.
9. `status = 'CANCELLED'`, `openedByDeviceId = null`, `adjustments = []`, `cancellation = { reason, approvedBy: {id, fullName}, at: now }`. Totals are **kept** as they were.
10. Audit `pos.order.cancel`: `entityLabel: "<number> cancelled · <formatted total>"`, `before: {status, total}`, `after: {status:'CANCELLED', disposition?}` (`disposition` only when there were sent items), `verified`.

> A-246 says "Cancelling a whole order doesn't ask for a disposition yet" — that line is **superseded** by A-230/A-293 and by the mock + tests, which do require it.

**Response `200`:** `Order` (status `CANCELLED`, `adjustments: []`, `cancellation` set).

**Errors**

| Code                    | HTTP | details                                                             | When                             |
| ----------------------- | ---- | ------------------------------------------------------------------- | -------------------------------- |
| NOT_FOUND               | 404  | —                                                                   |                                  |
| CONFLICT                | 409  | `{status}`                                                          | PAID / CANCELLED / VOIDED        |
| VALIDATION_FAILED       | 400  | fieldErrors                                                         | body invalid                     |
| VALIDATION_FAILED       | 400  | `{fieldErrors:{disposition:'validation.dispositionRequired'}}`      | kitchen has food, no disposition |
| VERIFICATION_REQUIRED   | 428  | `{action:'pos.order.cancel', permission:'pos.order.void', reason?}` |                                  |
| EMPLOYEE_NOT_AUTHORIZED | 403  | `{permission:'pos.order.void', employee}`                           |                                  |
| CONFLICT                | 409  | `{reason:'INSUFFICIENT_STOCK', …}`                                  | disposition movement below zero  |

**Side effects:** adjustments voided; CANCEL KOTs; stock per disposition; prepared queue (RESALE); delivery cancelled; table freed (derived); audit. No payment/refund (nothing was paid).

**Transaction:** one transaction.

---

### 4.9 `POST /api/v1/orders/:id/void`

POS-012: void a **paid** invoice from **today** with no returns; refunds every payment (A-225).

**Guards:** seller + sensitive action `pos.invoice.void`.

**Request body:** `{ verification: SensitiveActionContext }` (`orderApprovalSchema`).

**Processing (state checks happen before body parsing)**

1. Load order (404).
2. `status ≠ 'PAID'` → `409 CONFLICT {status}`.
3. `returns.length > 0` → `409 CONFLICT {reason:'HAS_RETURNS'}` ("Invoice has returns — use a return instead").
4. `paidAt` missing or not the **same local day** as now → `409 CONFLICT {reason:'NOT_TODAY'}`. The mock compares `new Date(paidAt).toDateString()` with today in the **browser's** time zone. **Decision for backend:** compare calendar dates in the tenant's time zone (SET-001 time zone, A-303).
5. Parse body → 400.
6. Consume verification `pos.invoice.void` (428/403/400).
7. For each payment with `kind = 'SALE'` and `status = 'CAPTURED'`: if `method = 'CREDIT'` and the order has a customer → `customer.outstanding −= amount` (floored at 0); create a `REFUND` payment with the same method and amount (`status:'CAPTURED'`, `createdBy: user.displayName`).
8. Every `SALE` payment → `status = 'REFUNDED'`. Payments list = old payments (updated) followed by the new refunds.
9. `status = 'VOIDED'`, `cancellation = approval`.
10. **Stock** (A-246) — `StockService.reverseSaleStock(order)` (§9.2a):
    - sum the `SALE` movements with `reference.kind = 'ORDER'` and `reference.id = order.id` per (product, location); for each sum `s < 0` post `RETURN +(−s)`, reference `{kind:'VOID', id: order.id, number: order.number}`, note `"Invoice voided"`.
    - Prepared-queue units consumed by the sale are **not** re-queued.

    > **Phase 1:** the full doc reverses recipe ingredient consumption (`PRODUCTION_CONSUMPTION` → `RETURN`, note `"Invoice voided — ingredients back"`) and posts `RETURN +line.quantity` for lines whose product has no active recipe at void time. Phase 1 has no recipes, so the sale only ever posted `SALE` movements (R-21) and the void reverses exactly those posted movements — this is the full doc's own "Decision for backend" (reverse by posted movements). When Recipes ship, `reverseSaleStock` also reverses the order's `PRODUCTION_CONSUMPTION` movements; this module does not change.

11. Audit `pos.invoice.void`: `entityLabel: "<number> voided · <formatted total> refunded"`, `before: {status:'PAID', total}`, `after: {status:'VOIDED'}`, `verified`.

Notes:

- The RETURN quantity equals the posted SALE quantity, i.e. `line.quantity` at payment (it ignores how many units came from the prepared queue). The SALE posting also used the full quantity (R-21), so the ledger nets to zero.
- A void is only allowed when the order has no returns, and items cannot be cancelled after payment, so the posted SALE quantity always equals the current `line.quantity`; reversing by posted movements and reversing by `line.quantity` give the same result.
- KOTs and delivery status are not touched by a void.

**Response `200`:** `Order` (status `VOIDED`).

**Errors**

| Code                    | HTTP | details                                                             | When                   |
| ----------------------- | ---- | ------------------------------------------------------------------- | ---------------------- |
| NOT_FOUND               | 404  | —                                                                   |                        |
| CONFLICT                | 409  | `{status}`                                                          | not PAID               |
| CONFLICT                | 409  | `{reason:'HAS_RETURNS'}`                                            | already has a return   |
| CONFLICT                | 409  | `{reason:'NOT_TODAY'}`                                              | paid on an earlier day |
| VALIDATION_FAILED       | 400  | fieldErrors                                                         | body invalid           |
| VERIFICATION_REQUIRED   | 428  | `{action:'pos.invoice.void', permission:'pos.order.void', reason?}` |                        |
| EMPLOYEE_NOT_AUTHORIZED | 403  | `{permission:'pos.order.void', employee}`                           | e.g. cashier PIN       |

**Transaction:** one transaction (refund payments, balance, stock, audit).

---

### 4.10 `POST /api/v1/orders/:id/returns`

POS-011: return items from a paid order and refund them (A-224, A-246).

**Guards:** seller + sensitive action `pos.return`.

**Request body**

```ts
interface CreateReturnRequest {
  lines: { lineId: string; quantity: number }[];
  refundMethod: 'CASH' | 'ORIGINAL'; // ORIGINAL = back the way it was paid (credit → reduces balance)
  restock?: boolean; // default true; false = RETURN then WASTAGE
  verification: SensitiveActionContext;
}
```

Validation (`createReturnSchema`): `lines` min 1 (`validation.required`), each `lineId` min 1, `quantity` int ≥ 1; `refundMethod` enum; `restock` boolean optional; `verification` as usual.

**Processing**

1. Load order (404). `status ≠ 'PAID'` → `409 CONFLICT {status}`.
2. `days = posSettings(order.locationId).returnWindowDays` (default 30). If `paidAt` and `now − paidAt > days × 86 400 000 ms` → `409 CONFLICT {reason:'WINDOW', days}`.
3. Parse body → 400.
4. For each input line: line not on the order → `404 NOT_FOUND` ("Line not found"); `quantity > line.quantity − line.returnedQuantity` → `400 {fieldErrors:{lines:'validation.returnTooMany'}, lineId}` (note: `lineId` is a sibling of `fieldErrors` inside `details`).
5. Consume verification `pos.return`.
6. New lines: `returnedQuantity += quantity` for each returned line.
7. `fullyReturned = every line has returnedQuantity >= quantity` (fully-cancelled lines with quantity 0 count as returned).
8. `{perLine, total} = refundFor(order, returning)` (§5.2).
9. `alreadyRefunded = Σ previous returns' amount`. `amount = fullyReturned ? order.totals.total.amount − alreadyRefunded : total` — the last return settles everything left, including delivery/packaging/other charges and rounding (A-224).
10. Method: `refundMethod === 'CASH' ? 'CASH' : (first SALE payment's method ?? 'CASH')`. If the resolved method is `CREDIT` and the order has a customer → `customer.outstanding −= amount` (floored at 0).
11. Allocate `number` from sequence prefix `"RTN-"`. Build `OrderReturn` with `lines[i].amount = perLine[i]`, `amount`, `refundMethod` (resolved), `approval`, `createdAt`, `createdBy`.
12. Append a `REFUND` payment (method = resolved, amount = return amount, `status:'CAPTURED'`).
13. Order `status` stays `PAID` (even when everything is returned).
14. **Stock**, for each returned line (`InventoryService.postMovement`, P1-07):
    - `RETURN +quantity` of the product, reference `{kind:'RETURN', id: ret.id, number: ret.number}`, note `"Returned from <order number>"`;
    - if `restock === false` → also `WASTAGE −quantity`, same reference, note `"Returned, not resellable"`.

    > **Phase 1:** the full doc skips lines whose product has an active recipe (cooked food never goes back into ingredients — A-257). No product has a recipe in Phase 1, so **every** returned line restocks its product. When Recipes ship, recipe dishes post nothing here.

15. Audits (both with the same `verified`):
    - `pos.return`: `entityLabel: "<RTN number> for <order number> · <name> ×<qty>, …"`, `before: null`, `after: {return: <RTN number>, items: ["<name> ×<qty>", …]}`.
    - `pos.refund`: `entityLabel: "<RTN number> · <METHOD '_'→' '> · <formatted amount>"`, `before: null`, `after: {amount: Money, method}`.

Notes:

- The return window is not checked when `paidAt` is missing (cannot happen for PAID orders).
- On the settling return the `lines[].amount` values are the computed shares and may not add up to `amount` (the difference is the charges + rounding). Keep as is.
- Duplicate `lineId`s in one request are checked individually against the _original_ remaining quantity. **Decision for backend:** reject duplicates with `400 {fieldErrors:{lines:'validation.invalid'}}` or merge them before checking.
- `refundMethod: 'ORIGINAL'` for a payment method that is now turned off still refunds that way (A-305).

**Response `201`:** `Order` (with the new return in `returns` and the refund in `payments`).

**Errors**

| Code                    | HTTP | details                                                    | When                       |
| ----------------------- | ---- | ---------------------------------------------------------- | -------------------------- |
| NOT_FOUND               | 404  | —                                                          | order / line not found     |
| CONFLICT                | 409  | `{status}`                                                 | not PAID                   |
| CONFLICT                | 409  | `{reason:'WINDOW', days}`                                  | outside `returnWindowDays` |
| VALIDATION_FAILED       | 400  | fieldErrors                                                | body invalid               |
| VALIDATION_FAILED       | 400  | `{fieldErrors:{lines:'validation.returnTooMany'}, lineId}` | more than still returnable |
| VERIFICATION_REQUIRED   | 428  | `{action:'pos.return', permission:'pos.refund', reason?}`  |                            |
| EMPLOYEE_NOT_AUTHORIZED | 403  | `{permission:'pos.refund', employee}`                      | e.g. cashier PIN           |

**Transaction:** one transaction.

---

### 4.11 `GET /api/v1/orders/:id/receipt`

POS-009: the sale receipt view model — everything the printer or preview needs, already resolved. For an OPEN/HELD order this is the pro-forma **BILL** (REST-007).

**Guards:** seller. **Response `200`:** `Receipt`.

```ts
interface Receipt {
  copy: 'ORIGINAL' | 'REPRINT' | 'BILL';
  orderType: OrderType;
  table: string | null;
  kind: 'SALE' | 'RETURN';
  business: { name: string; logoText: string; phone?: string; taxRegNo?: string };
  location: { name: string; address: string };
  number: string;
  originalNumber?: string; // RETURN only
  at: string;
  cashier: string;
  device: string | null;
  customer: { name: string; phone: string | null } | null;
  lines: { name: string; quantity: number; unitPrice: Money; total: Money; note?: string }[];
  rows: {
    label: string;
    amount: Money;
    kind: 'default' | 'discount' | 'charge';
    code?: 'SUBTOTAL' | 'ITEM_DISCOUNTS' | 'SERVICE' | 'TAX';
    rateBps?: number;
  }[];
  total: Money;
  payments: {
    label: string;
    amount: Money;
    reference?: string;
    method?: PaymentMethod;
    tendered?: boolean;
    refund?: boolean;
  }[];
  change?: Money;
  status: OrderStatus;
  footer: string;
}
```

**Build rules (sale receipt)** — see `buildReceipt` in §9.6:

- `copy`: `BILL` if status OPEN/HELD; else `REPRINT` if `receiptPrints > 0`; else `ORIGINAL`. (CANCELLED/VOIDED orders also get ORIGINAL/REPRINT; `status` tells the client.)
- `orderType` = order type; `table` = table name or null.
- `business`: tenant `name`, `logoText` (tenant branding, `''` if none), `phone` and `taxRegNo` only when set (A-303).
- `location`: current location `name`, `address`.
- `number` = order number; `at` = `paidAt ?? createdAt`; `cashier` = `order.createdBy`; `device` = name of `order.deviceId` device or null; `customer` = `{name, phone}` or null; `status`; `footer` = posSettings `receiptFooter` (default `"Thank you!"`).
- `lines`: order lines with `quantity > 0`, in order. For each, `computed` = the `totals.lines` entry with the same `productId`: `unitPrice = computed.unitPrice` (after any POS price change), `total = computed.gross` (before discounts), `note = "Price changed from <formatMoney(line.unitPrice)>"` **only** when the computed unit price differs from the catalog price on the line (the kitchen note is **not** printed on the receipt).
- `rows`, in this order:
  1. `{label:'Subtotal', amount: subtotal, kind:'default', code:'SUBTOTAL'}` (always)
  2. `{label:'Item discounts', amount: lineDiscounts, kind:'discount', code:'ITEM_DISCOUNTS'}` if `lineDiscounts > 0`
  3. one `{label: d.label, amount: d.amount, kind:'discount'}` per bill discount
  4. `{label:'Service charge (<bps/100>%)', amount: serviceCharge, kind:'charge', code:'SERVICE', rateBps: serviceChargeBps}` if `serviceCharge > 0`
  5. one `{label: c.label, amount: c.amount, kind:'charge'}` per other charge
  6. `{label: posSettings.taxLabel (default 'Tax'), amount: tax, kind:'charge', code:'TAX', rateBps: posSettings.taxRateBps}` if `tax > 0`
- `total` = `totals.total`.
- `payments`: SALE payments only: `label = 'Cash tendered'` when CASH with tendered, else method label (`Cash`, `Card`, `Bank transfer`, `Credit sale`); `amount = tendered ?? amount`; `method`; `tendered: true` for CASH with tendered; `reference` if set.
- `change` = the first payment's `change` that is set (omitted otherwise).

Example (ORIGINAL cash sale from the test fixture):

```json
{
  "copy": "ORIGINAL",
  "orderType": "RETAIL",
  "table": null,
  "kind": "SALE",
  "business": {
    "name": "Pilot Foods & Bakery",
    "logoText": "PF",
    "phone": "+94112345678",
    "taxRegNo": "VAT-114455667"
  },
  "location": { "name": "Main Restaurant", "address": "45 Galle Road, Colombo 03" },
  "number": "MAIN-000001",
  "at": "2026-10-15T08:31:02.114Z",
  "cashier": "Fathima Rizvi",
  "device": "Counter POS 1",
  "customer": null,
  "lines": [
    {
      "name": "Chicken Kottu",
      "quantity": 2,
      "unitPrice": { "amount": 90000, "currency": "LKR" },
      "total": { "amount": 180000, "currency": "LKR" }
    },
    {
      "name": "Fish Bun",
      "quantity": 3,
      "unitPrice": { "amount": 12000, "currency": "LKR" },
      "total": { "amount": 36000, "currency": "LKR" }
    }
  ],
  "rows": [
    {
      "label": "Subtotal",
      "amount": { "amount": 216000, "currency": "LKR" },
      "kind": "default",
      "code": "SUBTOTAL"
    },
    {
      "label": "Service charge (10%)",
      "amount": { "amount": 21600, "currency": "LKR" },
      "kind": "charge",
      "code": "SERVICE",
      "rateBps": 1000
    }
  ],
  "total": { "amount": 237600, "currency": "LKR" },
  "payments": [
    {
      "label": "Cash tendered",
      "amount": { "amount": 300000, "currency": "LKR" },
      "method": "CASH",
      "tendered": true
    }
  ],
  "change": { "amount": 62400, "currency": "LKR" },
  "status": "PAID",
  "footer": "Thank you! Come again."
}
```

(`business.phone`, `taxRegNo`, `logoText` and the address values above are illustrative.)

**Errors:** `404 NOT_FOUND` order. **Side effects:** none (reading a receipt is not a print). **Transaction:** read-only.

---

### 4.12 `GET /api/v1/orders/:id/returns/:returnId/receipt`

Return receipt for one `OrderReturn`.

**Guards:** seller. **Response `200`:** `Receipt` with:

- the common fields as in 4.11 (`copy` uses the **order's** `receiptPrints` — the counter is shared, see 4.13), `orderType`, `table`, `business`, `location`, `cashier` (= order.createdBy), `device`, `customer`, `status` (order status), `footer`;
- `kind: 'RETURN'`, `number` = return number, `originalNumber` = order number, `at` = return `createdAt`;
- `lines` = return lines: `{name, quantity, unitPrice: round(amount / quantity), total: amount}`;
- `rows: []`; `total` = return `amount`;
- `payments: [{ label: "Refund · <method label>", amount: return amount, method: refundMethod, refund: true }]`;
- no `change`.

```json
{
  "copy": "ORIGINAL",
  "orderType": "RETAIL",
  "table": null,
  "kind": "RETURN",
  "business": { "name": "Pilot Foods & Bakery", "logoText": "PF" },
  "location": { "name": "Main Restaurant", "address": "45 Galle Road, Colombo 03" },
  "number": "RTN-MAIN-000001",
  "originalNumber": "MAIN-000001",
  "at": "2026-10-15T09:02:11.000Z",
  "cashier": "Fathima Rizvi",
  "device": "Counter POS 1",
  "customer": null,
  "lines": [
    {
      "name": "Chicken Kottu",
      "quantity": 1,
      "unitPrice": { "amount": 99000, "currency": "LKR" },
      "total": { "amount": 99000, "currency": "LKR" }
    }
  ],
  "rows": [],
  "total": { "amount": 99000, "currency": "LKR" },
  "payments": [
    {
      "label": "Refund · Cash",
      "amount": { "amount": 99000, "currency": "LKR" },
      "method": "CASH",
      "refund": true
    }
  ],
  "status": "PAID",
  "footer": "Thank you! Come again."
}
```

| Code      | HTTP | When                                                                                 |
| --------- | ---- | ------------------------------------------------------------------------------------ |
| NOT_FOUND | 404  | order not found ("Order not found") or return not on this order ("Return not found") |

---

### 4.13 `POST /api/v1/orders/:id/receipt/print`

Send the receipt to the location's (simulated) receipt printer (INS-421, A-222, SET-008). Reprints are audited separately.

**Guards:** seller.

**Request body** (optional; an empty or invalid body is treated as `{}`):

```ts
{ returnId?: string }   // print a return receipt; only changes the audit label
```

**Processing**

1. Load order (404).
2. `printer = posSettings(order.locationId).receiptPrinter` (default `"Receipt Printer"`).
3. If `status ∈ {OPEN, HELD}` → return `{printer, copy:'BILL'}`; **no** counter change, **no** audit (the bill print is audited by `POST /orders/:id/bill` — P1-05, A-232).
4. Else `reprint = receiptPrints > 0`; `receiptPrints += 1`.
5. `number` = the return's number if `returnId` matches a return of this order, else the order number (unknown `returnId` silently falls back).
6. Audit: `action: reprint ? 'pos.receipt.reprint' : 'pos.receipt.print'`, `entity:'order'`, `entityLabel: "<number> receipt printed|reprinted"`, `before: null`, `after: {copy: 'REPRINT'|'ORIGINAL'}`.
7. Return `{printer, copy: reprint ? 'REPRINT' : 'ORIGINAL'}`.

**Response `200`:**

```ts
{
  printer: string;
  copy: 'ORIGINAL' | 'REPRINT' | 'BILL';
}
```

```json
{ "printer": "Receipt Printer", "copy": "ORIGINAL" }
```

Notes: one counter per order, shared by the sale receipt and all its return receipts (printing a return receipt after the sale receipt is a "REPRINT"). **Decision for backend:** keep a single counter to match the FE (the FE does not distinguish), or track per document (`receiptPrints` per return) — if you split, the `copy` of `GET …/returns/:returnId/receipt` must use the return's counter.

**Errors:** `404`. **Transaction:** counter increment + audit in one transaction (use `UPDATE … SET receiptPrints = receiptPrints + 1 RETURNING receiptPrints` to decide ORIGINAL vs REPRINT atomically).

---

## 5. Business rules

**R-01 Saved order lifecycle.** A draft is local (A-201). It becomes an order on Hold or Pay (or Send to kitchen / Print bill / Leave table, which all save `OPEN` first). Type and table are fixed once saved; the table changes only through transfer (A-226, P1-05).

**R-02 Location scope.** Orders belong to one location; every read/write is scoped to `X-Location-Id`. Other-location orders are 404.

**R-03 Order types (A-226, A-227, A-234).** RETAIL needs nothing; TAKEAWAY needs `POS_RESTAURANT`; DINE_IN needs `POS_RESTAURANT` + `TABLE_MANAGEMENT` + a free table at this location; DELIVERY needs `POS_RESTAURANT` + `DELIVERY` + address (≥5 chars) and phone (≥9 chars).

**R-04 One open order per table (A-227) — unless tables are shared.** A table is busy while any order on it is OPEN or HELD. When the business turns on **shared tables** (SET-001 `BusinessSettings.sharedTables`, stored `Tenant.sharedTables`), several OPEN/HELD bills may be on one table and the busy check is skipped (P1-05 R-02a).

**R-05 Numbering (A-220, A-228).** Per location, zero-padded to 6 digits: invoices `"<LOC>-000001"`, returns `"RTN-<LOC>-000001"`, KOTs `"KOT-<LOC>-000001"` — three independent counters. Numbers are allocated after all validation, inside the transaction (no gaps). Seeded demo data uses other prefixes (`OLD-…`, `HX-…`, `PH-MAIN-0001` 4-digit phone orders — A-242, A-290, P1-05) which never collide with the live counters.

**R-06 Line pricing (A-104, A-204, A-220).** For each requested product: unit price = location product `priceOverride` ?? product `basePrice`; `taxMode` from the product (default INCLUSIVE); `serviceCharge` from the location product row (default false); `code`, `name`, `nameTranslations` copied. The product is **unsellable** if it doesn't exist in the tenant, is inactive, has no location row, the row is not `enabled`, or the row is not `isAvailable`. All unsellable ids are reported together (`details.productIds`). Each input line becomes one order line (the FE sends one line per product).

**R-07 Prices are frozen per line.** Once a line exists its unit price, tax mode and service flag never change (quantity increases keep the old price). POS price changes are adjustments of kind `PRICE` (step 0 of totals), not line edits.

**R-08 Adjustment attachment (A-211, A-220).** Each id in `adjustmentIds` must be a tenant adjustment with `status = 'ACTIVE'`, `locationId = current location`, and `orderId` null or equal to this order — else `409 {adjustmentId, reason:'ADJUSTMENT'}` (first failing id). Attaching sets `orderId`. The order's adjustments are all ACTIVE ones with that `orderId`, in creation order.

**R-09 Totals.** Always server-computed with `computeTotals(lines with quantity > 0, {serviceChargeBps, taxRateBps} of the order's location, tenant currency, order.adjustments)` (§5.1). Missing pos settings → rates 0. Recomputed on create, sync, item cancel. Not recomputed on resume/pay/cancel/void/return.

**R-10 Voided adjustments on a saved order.** Voiding an attached adjustment (`POST /pos/adjustments/:id/void`) marks it VOIDED but the mock does not recompute the order; the next `PUT /lines` does (attached list = ACTIVE only). **Decision for backend:** recompute the order's totals in the same transaction as the adjustment void when the order is OPEN/HELD.

**R-11 Hold / resume (A-223).** HELD orders have `openedByDeviceId = null`. Resume sets OPEN + this device. Another device can't resume while it's OPEN elsewhere (`409 {openedByDeviceId}`). `PUT /lines`, payment and bill require OPEN; item cancel and cancel accept OPEN or HELD.

**R-12 Remember delivery address (A-236).** Creating a DELIVERY order with a customer stores the address as the customer's `deliveryAddress` when different.

**R-13 Reductions need approval (A-202, A-223).** After save, any quantity decrease or line removal goes through item cancel with a manager PIN + reason (`pos.item.quantity.decrease` / `pos.item.remove`, employee permission `pos.item.cancel`). A sync that silently reduces → `428 {reason:'QUANTITY_REDUCED'}`. Additions are free.

**R-14 Removing a line takes its item adjustments (A-218).** Removing a whole line voids its LINE-scope discounts / price changes (audited `pos.adjustment.void`, "item removed").

**R-15 One payment method per sale (A-221).** Exactly one SALE payment; split payment is future (REQ-903).

**R-16 Cash.** Tendered ≥ total; `change = tendered − total`.

**R-17 Card.** Simulated approval `AUTH-######` (decision for backend: real terminal).

**R-18 Bank transfer.** Reference required (≤ 40 chars).

**R-19 Credit sale.** Needs a customer; raises `outstanding` by the total; no limit check (A-241).

**R-20 Stock check (A-245, A-256).** On create, sync and payment: `StockService.assertCanSell` (§9.2a) — quantities summed per product (lines with `quantity > 0`); each product needs that many units of **finished stock** on hand at the order's location; any shortfall → `409 {reason:'OUT_OF_STOCK', items:[{productId, name, onHand (≥0)}]}` listing every short product. Every sold product is stock-tracked (A-244): a product with no stock movements has on-hand 0 and cannot be sold.

> **Phase 1:** the full doc turns recipe dishes into ingredient needs (`toMake = max(0, qty − usable prepared units)`, need = `toMake × recipe line qty` per ingredient). There is never an active recipe in Phase 1, so every product takes the "everything else needs finished stock" branch. Prepared plates waiting in the resale queue do **not** reduce the need: a plate cancelled with `RESALE` from an unpaid order never left the product's on-hand (no movement was posted — R-23), so it is already counted in finished stock. Because on-hand 0 means "can't sell", the Phase 1 seed must post `OPENING` stock for every sellable product (P1-12).

**R-21 Stock at payment (A-245, A-259).** `StockService.postSaleStock(order)` (§9.2a). For each line with quantity > 0:

1. take up to `quantity` units from the **prepared queue** (AVAILABLE, remaining > 0, not expired, same product + location, oldest `preparedAt` first); record the use `{orderId, orderNumber, quantity, at}` on each prepared item (`PreparedItemUse` row); `remaining −= used`; status USED when remaining hits 0;
2. post `SALE −quantity` of the product (the **full** quantity — a resold plate stayed in finished stock), reference `{kind:'ORDER', id: order.id, number: order.number}`, note `"<n> from the prepared queue"` when any came from the queue (no note otherwise).
   SALE movements may take on-hand below zero (they were already checked; another terminal may race); all other movement types are refused below zero (`409 INSUFFICIENT_STOCK`, P1-07).

> **Phase 1:** the full doc's step 2 "recipe dish → one `PRODUCTION_CONSUMPTION` movement per ingredient for the `quantity − fromPrepared` servings" never applies (no recipes, A-257 deferred). Every line takes the "other product" branch shown above.

**R-22 Auto-send on pay (A-234).** TAKEAWAY/DELIVERY + `KOT` feature: unsent quantities go to the kitchen at payment; delivery → PREPARING.

**R-23 Kitchen dispositions (A-230, A-246, A-259, SCN-004).** `StockService.postPreparedDisposition(order, line, n, disposition)` (§9.2a). Applied to `n` units cancelled after being sent (only routed items):

- `NOT_PREPARED`: no stock movement, no queue.
- `WASTAGE` / `STAFF_MEAL`: post `WASTAGE|STAFF_MEAL −n` of the product, reference `{kind:'KOT_CANCEL', id: order.id, number: order.number}`, note `"Cancelled after sending to the kitchen"` (refused below zero → `409 INSUFFICIENT_STOCK`).
- `RESALE`: no stock movement; a **prepared-queue** item (`PreparedItem`, P1-07) is created: `{productId, locationId, quantity: n, remaining: n, source:{kind:'KOT_CANCEL', orderId, orderNumber}, status:'AVAILABLE', preparedAt: now, preparedBy: user, expiresAt: now + 4 h}` (default shelf life 4 h — P1-07). The next sale of that product at that location uses it first (R-21).
  The KOT `CANCEL` ticket carries the disposition per item (P1-05).

> **Phase 1:** the full doc's recipe-dish branches (ingredients posted as `WASTAGE`/`STAFF_MEAL` with note `"<name> ×<n> cancelled after cooking"`, or as `PRODUCTION_CONSUMPTION` with note `"<name> ×<n> cooked, kept for resale"` before queueing) never apply — no recipes. Only the "other product" behaviour above is built.

**R-24 Cancel (A-225).** Only OPEN/HELD; manager PIN (`pos.order.cancel` → `pos.order.void`) + reason; one disposition for all sent kitchen food; attached adjustments voided; delivery cancelled; no stock movement except dispositions.

**R-25 Void (A-225).** Only PAID, same local day, no returns; manager PIN (`pos.invoice.void` → `pos.order.void`) + reason; every SALE payment refunded by the same method (credit reduces the balance); the order's posted SALE movements reversed as RETURN (reference VOID) — `StockService.reverseSaleStock`.

> **Phase 1:** "goods/ingredients back" becomes "goods back": only posted `SALE` movements exist to reverse (no ingredient consumption).

**R-26 Returns (A-224, A-246).** Only PAID, within `returnWindowDays` (per location, default 30) of `paidAt`; up to `quantity − returnedQuantity` per line; manager PIN (`pos.return` → `pos.refund`) + reason; refund = units' share of line net after discounts + their share of service charge and tax (§5.2); the final return settles all remaining money (incl. delivery/packaging/other charges and rounding); refund to CASH or ORIGINAL method (credit → balance reduced); goods back in stock (RETURN), or RETURN + WASTAGE when `restock: false`. Status stays PAID.

> **Phase 1:** the full doc's "recipe dishes never go back" exception does not apply (no recipes) — every returned product is restocked (or RETURN + WASTAGE).

**R-27 Customer balance floor.** `outstanding = max(0, outstanding + delta)` on every change from this module.

**R-28 Receipt copies (A-222, A-232).** The first ORIGINAL/REPRINT print of a paid (or cancelled/voided) order is ORIGINAL, every later print is REPRINT (counter per order, shared with return receipts). OPEN/HELD orders print a BILL that doesn't count.

**R-40 Stale bill (REST-007, A-232).** Whenever an order is saved with a different `totals.total.amount` than before and it had `billPrintedAt`, `billPrintedAt` is cleared (the table goes back from BILLING to OCCUPIED). Implement in the repository `save()` used by every write (`OrdersRepository.update(order, previous)`).

**R-41 Audit.** Every write except: create OPEN, sync without hold, `release` (P1-05) is audited (A-004, A-219). Sensitive writes carry the employee + reason (`verified`).

**R-42 Nothing is deleted.** Lines keep cancelled/returned quantities; cancelled/voided orders stay with their approval; adjustments are voided, not deleted.

### 5.1 `computeTotals` — verbatim port (MUST be byte-for-byte equivalent)

The FE cart runs the **same** function (`fe-reference/utils/pos-totals.ts`) to show totals before saving, so the server result must match to the minor unit.

```ts
// ---------- money.ts (relevant parts) ----------
export type CurrencyCode = 'LKR' | 'USD' | 'INR';
export interface Money {
  amount: number;
  currency: CurrencyCode;
}

function assertInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer (minor units), got ${value}`);
  }
}

export function money(amount: number, currency: CurrencyCode): Money {
  assertInteger(amount, 'amount');
  return { amount, currency };
}

/** Multiply by an integer quantity. */
export function multiplyMoney(value: Money, quantity: number): Money {
  assertInteger(quantity, 'quantity');
  return money(value.amount * quantity, value.currency);
}

/**
 * Percentage in basis points (1% = 100 bps) with half-up rounding on integers.
 * e.g. 10% service charge on Rs. 1,000.00 => percentOf(100000 minor, 1000 bps) = 10000.
 */
export function percentOf(value: Money, basisPoints: number): Money {
  assertInteger(basisPoints, 'basisPoints');
  const product = value.amount * basisPoints;
  const sign = product < 0 ? -1 : 1;
  const rounded = sign * Math.floor((Math.abs(product) + 5000) / 10000);
  return money(rounded, value.currency);
}

// ---------- pos-totals.ts ----------
export interface TotalsLine {
  /** Needed to match item-level discounts. */
  productId?: string;
  unitPrice: Money;
  quantity: number;
  taxMode: 'INCLUSIVE' | 'EXCLUSIVE';
  /** Service charge applies to this line at this location (CAT-005). */
  serviceCharge: boolean;
}

export interface TotalsSettings {
  serviceChargeBps: number;
  taxRateBps: number;
}

/** The parts of an approved adjustment the maths needs (ACTIVE ones only). */
export type TotalsAdjustment = Pick<
  SaleAdjustment,
  'id' | 'kind' | 'scope' | 'productId' | 'mode' | 'value' | 'chargeCode' | 'label'
>;

export interface TotalsRowAmount {
  id: string;
  label: string;
  amount: Money;
}

export type SaleTotals = OrderTotals;

/**
 * Sale totals in integer minor units, shared by the POS cart and the Orders API so they
 * never disagree. Half-up rounding via `percentOf`. Order of operations:
 *
 *  0. A POS price change replaces the item's unit price.
 *  1. Item discounts, applied in order to what's left of each line (fixed amounts are capped).
 *  2. Bill discounts, applied in order to what's left of the sale, then spread across lines in
 *     proportion to their net (largest remainder, exact to the cent) so tax and service stay right.
 *  3. Service charge = rate × net of service-charge lines (a SERVICE charge adjustment overrides
 *     the location rate; 0 waives it).
 *  4. Other charges: fixed, or a percentage of the net after discounts. No tax on charges.
 *  5. Tax = rate × net of tax-EXCLUSIVE lines (INCLUSIVE prices already contain it).
 */
export function computeTotals(
  lines: TotalsLine[],
  settings: TotalsSettings,
  currency: CurrencyCode,
  adjustments: TotalsAdjustment[] = [],
): SaleTotals {
  const pct = (amount: number, bps: number) =>
    bps > 0 ? percentOf(money(amount, currency), bps).amount : 0;
  const m = (amount: number) => money(amount, currency);

  // 0. POS price changes (last one per item wins) replace the unit price.
  const unitPrices = lines.map((l) => {
    const override = adjustments
      .filter((a) => a.kind === 'PRICE' && a.productId === l.productId)
      .at(-1);
    return override ? m(override.value) : l.unitPrice;
  });

  // 1. Item discounts.
  const gross = lines.map((l, i) => multiplyMoney(unitPrices[i] ?? l.unitPrice, l.quantity).amount);
  const itemDiscount = lines.map((line, i) => {
    let remaining = gross[i] ?? 0;
    let discount = 0;
    for (const a of adjustments) {
      if (a.kind !== 'DISCOUNT' || a.scope !== 'LINE' || a.productId !== line.productId) continue;
      const amount = Math.min(remaining, a.mode === 'PERCENT' ? pct(remaining, a.value) : a.value);
      remaining -= amount;
      discount += amount;
    }
    return discount;
  });
  const net = gross.map((g, i) => g - (itemDiscount[i] ?? 0));
  const netTotal = net.reduce((s, n) => s + n, 0);

  // 2. Bill discounts, sequential and capped.
  let remaining = netTotal;
  const billDiscounts: TotalsRowAmount[] = [];
  for (const a of adjustments) {
    if (a.kind !== 'DISCOUNT' || a.scope !== 'ORDER') continue;
    const amount = Math.min(remaining, a.mode === 'PERCENT' ? pct(remaining, a.value) : a.value);
    remaining -= amount;
    billDiscounts.push({ id: a.id, label: a.label, amount: m(amount) });
  }
  const billTotal = netTotal - remaining;
  const share = allocate(billTotal, net);
  const final = net.map((n, i) => n - (share[i] ?? 0));
  const finalTotal = final.reduce((s, n) => s + n, 0);

  // 3. Service charge (last override wins).
  const override = adjustments
    .filter((a) => a.kind === 'CHARGE' && a.chargeCode === 'SERVICE')
    .at(-1);
  const serviceChargeBps = override ? override.value : settings.serviceChargeBps;
  const serviceBase = final.reduce((s, n, i) => s + (lines[i]?.serviceCharge ? n : 0), 0);
  const serviceCharge = pct(serviceBase, serviceChargeBps);

  // 4. Other charges.
  const charges = adjustments
    .filter((a) => a.kind === 'CHARGE' && a.chargeCode !== 'SERVICE')
    .map((a) => ({
      id: a.id,
      code: a.chargeCode ?? 'OTHER',
      label: a.label,
      amount: m(a.mode === 'PERCENT' ? pct(finalTotal, a.value) : a.value),
    }));
  const chargesTotal = charges.reduce((s, c) => s + c.amount.amount, 0);

  // 5. Tax on tax-exclusive lines.
  const taxBase = final.reduce((s, n, i) => s + (lines[i]?.taxMode === 'EXCLUSIVE' ? n : 0), 0);
  const tax = pct(taxBase, settings.taxRateBps);

  const lineDiscounts = itemDiscount.reduce((s, d) => s + d, 0);
  return {
    subtotal: m(gross.reduce((s, g) => s + g, 0)),
    lineDiscounts: m(lineDiscounts),
    billDiscounts,
    discountTotal: m(lineDiscounts + billTotal),
    serviceCharge: m(serviceCharge),
    serviceChargeBps,
    serviceOverridden: !!override,
    charges,
    tax: m(tax),
    total: m(finalTotal + serviceCharge + chargesTotal + tax),
    itemCount: lines.reduce((n, l) => n + l.quantity, 0),
    lines: lines.map((l, i) => ({
      productId: l.productId,
      unitPrice: unitPrices[i] ?? l.unitPrice,
      gross: m(gross[i] ?? 0),
      discount: m((itemDiscount[i] ?? 0) + (share[i] ?? 0)),
      net: m(final[i] ?? 0),
    })),
  };
}

/**
 * Split `total` across `weights` proportionally in whole minor units (largest remainder),
 * so the parts always add up exactly to `total`.
 */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (total === 0 || sum === 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((s, p) => s + p, 0);
  const order = exact
    .map((e, i) => ({ i, frac: e - Math.floor(e) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    parts[i] = (parts[i] ?? 0) + 1;
    left -= 1;
  }
  return parts;
}
```

**Step-by-step explanation**

- **Inputs.** `lines` = order lines with `quantity > 0`, in line order, each with its frozen `unitPrice`, `taxMode`, `serviceCharge`. `settings` = the order location's `serviceChargeBps` and `taxRateBps`. `adjustments` = ACTIVE attached adjustments **in creation order** (order matters: sequential discounts compound; the _last_ PRICE / SERVICE override wins).
- **`pct(amount, bps)`** — `0` when `bps ≤ 0`; otherwise `percentOf`: `floor((|amount × bps| + 5000) / 10000)` with the sign restored = half-up rounding to the minor unit. All intermediate values are safe integers (use JS `number` or `bigint`; Postgres `bigint` if you push maths into SQL — but compute in TypeScript to guarantee parity).
- **Step 0 — price changes.** For each line, the last `PRICE` adjustment for the same `productId` replaces the unit price with `value` (minor units). Scope is irrelevant for PRICE (it's always per product).
- **Step 1 — item discounts.** `gross = unitPrice × quantity`. For each `DISCOUNT` + `LINE` adjustment matching the product, in order: PERCENT takes `pct(remaining, value)`; FIXED takes `value`; each is capped at what's left of the line (`Math.min(remaining, …)`) — a line never goes negative. `net = gross − itemDiscount`.
- **Step 2 — bill discounts.** For each `DISCOUNT` + `ORDER` adjustment, in order, applied to what's left of the whole sale (`remaining` starts at `Σ net`): PERCENT of the remainder, or FIXED, capped. Each produces a `billDiscounts` row with its own label. `billTotal = Σ bill discounts` is then spread across the lines **in proportion to each line's net** with `allocate` (largest-remainder method: floor each exact share, then hand out the leftover cents one by one to the largest fractional parts, ties to the lower index) so the shares sum exactly to `billTotal`. `final[i] = net[i] − share[i]`.
- **Step 3 — service charge.** Rate = the `value` of the last `CHARGE` adjustment with `chargeCode = 'SERVICE'` (in bps; `0` waives it) else the location rate. Base = Σ `final` of lines flagged `serviceCharge`. `serviceOverridden = true` iff such an adjustment exists.
- **Step 4 — other charges.** Every `CHARGE` adjustment with `chargeCode ≠ 'SERVICE'` (DELIVERY, PACKAGING, OTHER, or missing → `'OTHER'`): FIXED = `value`; PERCENT = `pct(finalTotal, value)` (percentage of the sale after all discounts, before service/tax). Charges are not taxed and do not carry service charge. Note: CHARGE amounts are **not** capped and not discounted.
- **Step 5 — tax.** Base = Σ `final` of `EXCLUSIVE` lines; `tax = pct(base, taxRateBps)`. INCLUSIVE prices already contain the tax, so nothing is added for them (the tax contained in inclusive prices is not reported).
- **Output.** `subtotal = Σ gross` (after price changes); `lineDiscounts = Σ item discounts`; `discountTotal = lineDiscounts + billTotal`; `total = finalTotal + serviceCharge + chargesTotal + tax`; `itemCount = Σ quantity`; per-line `discount = item discount + bill share`, `net = final`.
- Adjustments of kind `DISCOUNT` with scope `LINE` whose product is not on the order simply have no effect.

**Worked example 1 — item discount + bill discount + service charge + exclusive tax + packaging**

Location: service 10 % (`1000` bps), tax 18 % (`1800` bps), LKR.

| Line | productId | unitPrice | qty | taxMode   | serviceCharge |
| ---- | --------- | --------- | --- | --------- | ------------- |
| A    | P1        | 90 000    | 2   | EXCLUSIVE | true          |
| B    | P2        | 12 000    | 3   | INCLUSIVE | true          |
| C    | P3        | 25 000    | 1   | EXCLUSIVE | false         |

Adjustments in creation order: `a1` DISCOUNT/LINE/P1 PERCENT 1000 (10 %); `a2` DISCOUNT/ORDER FIXED 5 000 ("Rs 50 off"); `a3` CHARGE/ORDER PACKAGING FIXED 5 000 ("Packaging").

| Step                                         | Computation                                                                                                            | Result                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 0                                            | no PRICE adjustments                                                                                                   | unit prices unchanged                             |
| 1 gross                                      | A 90 000×2, B 12 000×3, C 25 000×1                                                                                     | 180 000 / 36 000 / 25 000; subtotal **241 000**   |
| 1 item discount A                            | pct(180 000, 1000) = floor((180 000 000 + 5 000)/10 000) = 18 000; min(180 000, 18 000)                                | 18 000 → net A 162 000                            |
| 1 net                                        |                                                                                                                        | 162 000 / 36 000 / 25 000; netTotal 223 000       |
| 2 bill discount a2                           | min(223 000, 5 000)                                                                                                    | 5 000; billTotal 5 000                            |
| 2 allocate(5 000, [162 000, 36 000, 25 000]) | exact 3 632.287 / 807.175 / 560.538 → floors 3 632 / 807 / 560 (sum 4 999); 1 cent left → largest fraction is C (.538) | shares **3 632 / 807 / 561**                      |
| 2 final                                      | 162 000−3 632, 36 000−807, 25 000−561                                                                                  | 158 368 / 35 193 / 24 439; finalTotal **218 000** |
| 3 service                                    | base A+B = 193 561; pct(193 561, 1000) = floor((193 561 000+5 000)/10 000) = floor(19 356.6)                           | **19 356**                                        |
| 4 charges                                    | a3 FIXED                                                                                                               | 5 000                                             |
| 5 tax                                        | base A+C = 182 807; pct(182 807, 1800) = floor((329 052 600+5 000)/10 000) = floor(32 905.76)                          | **32 905**                                        |
| total                                        | 218 000 + 19 356 + 5 000 + 32 905                                                                                      | **275 261** (Rs 2,752.61)                         |

Result `totals`: `subtotal 241000`, `lineDiscounts 18000`, `billDiscounts [{id:'a2', amount:5000}]`, `discountTotal 23000`, `serviceCharge 19356`, `serviceChargeBps 1000`, `serviceOverridden false`, `charges [{id:'a3', code:'PACKAGING', label:'Packaging', amount:5000}]`, `tax 32905`, `total 275261`, `itemCount 6`, `lines`: A `{gross 180000, discount 21632, net 158368}`, B `{gross 36000, discount 807, net 35193}`, C `{gross 25000, discount 561, net 24439}`.

**Worked example 2 — the test fixture with a 10 % bill discount** (`orders.test.ts`): 2 × Chicken Kottu 90 000 + 3 × Fish Bun 12 000, both INCLUSIVE + service. Gross 216 000; bill 10 % → pct(216 000, 1000) = 21 600; final 194 400; service pct(194 400, 1000) = 19 440; tax 0; **total 213 840** (Rs 2,138.40) — exactly the test's expectation.

### 5.2 Return refund (`refundFor`) — verbatim port and examples

```ts
/** Refund for returned units: their net after discounts + their share of service charge and tax. */
function refundFor(
  order: Order, // the order BEFORE this return is applied
  returning: { line: OrderLine; quantity: number }[],
): { perLine: number[]; total: number } {
  const t = order.totals;
  const netOf = (productId: string) =>
    t.lines.find((l) => l.productId === productId)?.net.amount ?? 0;
  const perLine = returning.map(({ line, quantity }) => {
    const soldNet = netOf(line.productId);
    // Units still returnable share the line's net; the returned ones take their part exactly.
    const remaining = line.quantity - line.returnedQuantity;
    const [share] = allocate(Math.round((soldNet * remaining) / Math.max(line.quantity, 1)), [
      quantity,
      remaining - quantity,
    ]);
    return share ?? 0;
  });
  const serviceBase = order.lines.reduce(
    (s, l) => s + (l.serviceCharge ? netOf(l.productId) : 0),
    0,
  );
  const taxBase = order.lines.reduce(
    (s, l) => s + (l.taxMode === 'EXCLUSIVE' ? netOf(l.productId) : 0),
    0,
  );
  let total = 0;
  returning.forEach(({ line }, i) => {
    const net = perLine[i] ?? 0;
    const service =
      line.serviceCharge && serviceBase
        ? Math.round((t.serviceCharge.amount * net) / serviceBase)
        : 0;
    const tax =
      line.taxMode === 'EXCLUSIVE' && taxBase ? Math.round((t.tax.amount * net) / taxBase) : 0;
    perLine[i] = net + service + tax;
    total += perLine[i] ?? 0;
  });
  return { perLine, total };
}

// In the handler:
//   amount = fullyReturned ? order.totals.total.amount - Σ(previous returns' amount) : total
```

Explanation:

1. For each returned line: the **value still returnable** on that line is `round(lineNet × remaining / quantity)` where `lineNet` is the line's final net (after item + bill discounts) from the stored totals, `quantity` is the line's current quantity and `remaining = quantity − returnedQuantity` (before this return). That value is split between the units being returned now and the ones that stay, with `allocate` — so over several returns the line's net is refunded exactly once.
2. **Service share:** `round(order.serviceCharge × unitsNet / Σ net of service lines)` for service lines.
3. **Tax share:** `round(order.tax × unitsNet / Σ net of EXCLUSIVE lines)` for exclusive lines.
4. Line refund = net share + service share + tax share; return total = Σ.
5. If after this return **every** line is fully returned, the return amount is instead `order total − everything already refunded` — that settles delivery/packaging/other charges (never refunded on partial returns, A-224) and any rounding cents.
   `Math.round` on these non-negative values is half-up.

**Worked example 3 — two returns against worked example 1** (total 275 261, service 19 356 on base 193 561, tax 32 905 on base 182 807):

_Return #1:_ 1 × A and 1 × B.

|                                   | A (qty 2, returned 0)                                    | B (qty 3, returned 0)                                  |
| --------------------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| value still returnable            | round(158 368×2/2) = 158 368                             | round(35 193×3/3) = 35 193                             |
| allocate(·, [returning, staying]) | allocate(158 368,[1,1]) → **79 184**                     | allocate(35 193,[1,2]) → **11 731**                    |
| service share                     | round(19 356×79 184/193 561) = round(7 918.36) = 7 918   | round(19 356×11 731/193 561) = round(1 173.09) = 1 173 |
| tax share                         | round(32 905×79 184/182 807) = round(14 253.01) = 14 253 | INCLUSIVE → 0                                          |
| line refund                       | **101 355**                                              | **12 904**                                             |

Not everything is returned → amount = **114 259**. `RTN-…-000001`, lines `[A 101355, B 12904]`.

_Return #2 (settling):_ 1 × A, 2 × B, 1 × C.

|                  | A (qty 2, returned 1)       | B (qty 3, returned 1)      | C (qty 1, returned 0)                                  |
| ---------------- | --------------------------- | -------------------------- | ------------------------------------------------------ |
| still returnable | round(158 368×1/2) = 79 184 | round(35 193×2/3) = 23 462 | 24 439                                                 |
| net share        | 79 184                      | 23 462                     | 24 439                                                 |
| service          | 7 918                       | round(2 346.19) = 2 346    | not a service line → 0                                 |
| tax              | 14 253                      | 0                          | round(32 905×24 439/182 807) = round(4 398.99) = 4 399 |
| line refund      | 101 355                     | 25 808                     | 28 838                                                 |

Computed sum = 156 001, but every line is now fully returned, so **amount = 275 261 − 114 259 = 161 002** (= 156 001 + 5 000 packaging + 1 cent rounding). The return lines keep the computed amounts (101 355 / 25 808 / 28 838); the return `amount` is 161 002. Total refunded = 275 261 = what was paid.

**Worked example 4 — test fixture** (2 × Kottu 90 000, 3 × Fish Bun 12 000, INCLUSIVE, 10 % service; total 237 600): return 1 Kottu → allocate(180 000,[1,1]) = 90 000 + service round(21 600×90 000/216 000) = 9 000 → **99 000** (Rs 990). Then return the rest → settles 237 600 − 99 000 = **138 600** (Rs 1,386). On a CREDIT sale, returning 1 Fish Bun refunds 12 000 + 1 200 = 13 200 and the balance drops from 237 600 to **224 400**.

---

## 6. State machines

### 6.1 Order status

```mermaid
stateDiagram-v2
    [*] --> OPEN: POST /orders status=OPEN
    [*] --> HELD: POST /orders status=HELD
    HELD --> OPEN: POST /:id/resume
    OPEN --> OPEN: resume (same/no device), PUT /lines, item cancel, bill, send-kitchen, release
    OPEN --> HELD: PUT /lines status=HELD
    HELD --> HELD: item cancel, send-kitchen
    OPEN --> PAID: POST /:id/payments (or delivery-status DELIVERED + payment)
    OPEN --> CANCELLED: POST /:id/cancel (PIN)
    HELD --> CANCELLED: POST /:id/cancel (PIN)
    PAID --> PAID: POST /:id/returns (PIN), receipt print
    PAID --> VOIDED: POST /:id/void (PIN, same day, no returns)
    CANCELLED --> [*]
    VOIDED --> [*]
```

| From                  | Action       | To           | Guard                                  | Illegal →                                             |
| --------------------- | ------------ | ------------ | -------------------------------------- | ----------------------------------------------------- |
| —                     | create       | OPEN / HELD  | type/table/stock/adjustment rules      | —                                                     |
| HELD                  | resume       | OPEN         | —                                      | —                                                     |
| OPEN                  | resume       | OPEN         | `openedByDeviceId` null or this device | `409 {openedByDeviceId}`                              |
| PAID/CANCELLED/VOIDED | resume       | —            |                                        | `409 {status}`                                        |
| OPEN                  | `PUT /lines` | OPEN or HELD | no silent reductions                   | non-OPEN → `409 {status}`                             |
| OPEN                  | pay          | PAID         | stock, method rules                    | non-OPEN → `409 {status}`                             |
| OPEN/HELD             | item cancel  | same         | PIN                                    | others → `409 {status}`                               |
| OPEN/HELD             | cancel       | CANCELLED    | PIN, disposition if kitchen has food   | others → `409 {status}`                               |
| PAID                  | void         | VOIDED       | PIN, same day, no returns              | non-PAID → `409 {status}`; `HAS_RETURNS`; `NOT_TODAY` |
| PAID                  | return       | PAID         | PIN, window, quantities                | non-PAID → `409 {status}`; `WINDOW`                   |

### 6.2 Payment status

`CAPTURED` (SALE or REFUND) → `REFUNDED` only for SALE payments when the order is voided. Refund payments are always `CAPTURED`.

### 6.3 Device claim (`openedByDeviceId`)

`null` → device X on create(OPEN)/resume by X; device X → `null` on hold (create HELD / `PUT` HELD), pay, cancel, `release` (P1-05). Device X → device Y is impossible while OPEN (409).

---

## 7. Sensitive actions used

| Action code                  | Employee permission | Endpoint                 | Reason codes offered (seed `appliesTo`)                                                                                          |
| ---------------------------- | ------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `pos.item.quantity.decrease` | `pos.item.cancel`   | item cancel (partial)    | CUSTOMER_CHANGED, CUSTOMER_CANCELLED, WRONG_ITEM, WRONG_QTY, KITCHEN_MISTAKE, UNAVAILABLE, DUPLICATE, MANAGER_INSTRUCTION, OTHER |
| `pos.item.remove`            | `pos.item.cancel`   | item cancel (whole line) | same as above                                                                                                                    |
| `pos.order.cancel`           | `pos.order.void`    | order cancel             | ITEM list above + DUPLICATE_SALE                                                                                                 |
| `pos.invoice.void`           | `pos.order.void`    | void                     | CUSTOMER_CHANGED, WRONG_ITEM_SOLD, PAYMENT_ERROR, DUPLICATE_SALE, MANAGER_INSTRUCTION, OTHER                                     |
| `pos.return`                 | `pos.refund`        | return                   | CUSTOMER_CHANGED, CUSTOMER_RETURNED, WRONG_ITEM_SOLD, WRONG_ITEM, DAMAGED, COMPLAINT, MANAGER_INSTRUCTION, OTHER                 |

`pos.refund` (sensitive action) exists in the policy but is **not** consumed by any endpoint — a return consumes `pos.return` and writes both `pos.return` and `pos.refund` audit events. Verification semantics (2-minute, single-use, for one action, permission re-checked, reason must apply to the action, OTHER needs a ≥ 3-char comment) are in P1-02 (A-001, A-003, A-005, A-215, A-216). Seed: cashiers hold none of these permissions; managers and owners hold all.

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/orders.test.ts`)

Fixtures: tenant **Pilot** (`ten_01PILOT`), location **Main Restaurant** `loc_01MAIN` (code `MAIN`, service 10 %, VAT 18 %, return window 30 days, footer "Thank you! Come again.", printer "Receipt Printer"), device `dev_01` "Counter POS 1". Users: `cashier@pilot.demo` (Fathima Rizvi, PIN 3333, no approval permissions), `manager@pilot.demo` (Suresh Kumar, PIN 2222), `owner@pilot.demo`. Products at Main: `prd_01K01` Chicken Kottu Rs 900 (INCLUSIVE, service, station Main Kitchen), `prd_01S01` Fish Bun Rs 120 (INCLUSIVE, service, no station), `prd_01D02` Milk Tea (Beverage Bar), `prd_01R06` Mutton Biriyani (not available at Main). `SALE` = 2 × K01 + 3 × S01 = 2 160 + 10 % service 216 = **Rs 2,376**. "paidSale(method)" = create OPEN with SALE then pay (CASH tendered Rs 3,000, or CREDIT). Customers: `cus_01` Nimal owes Rs 2,500; `cus_03`, `cus_05` owe 0.

### POS-008 payment + POS-009 receipt

**T-07-01 Prices on the server, numbers per location, refuses unsellable items.**

- Given cashier on dev_01 at Main and no orders yet,
- When `POST /orders {lines: SALE, adjustmentIds: [], status:'OPEN'}`,
- Then 201 with `number 'MAIN-000001'`, `status 'OPEN'`, `openedByDeviceId 'dev_01'`, totals `subtotal 216000`, `serviceCharge 21600`, `total 237600`, `itemCount 5`.
- When the same request again, then `number 'MAIN-000002'`.
- When `POST /orders` with 1 × `prd_01R06`, then `409 CONFLICT`, `details.productIds = ['prd_01R06']` (and `reason 'UNSELLABLE'`).

**T-07-02 Attaches approved adjustments once, and only active ones.**

- Given a manager-approved bill discount (`POST /pos/adjustments {kind:'DISCOUNT', scope:'ORDER', mode:'PERCENT', value:1000}` with manager PIN for `pos.discount.apply`),
- When `POST /orders {lines: SALE, adjustmentIds:[discount.id], status:'OPEN'}`, then `totals.total = 213840` (2 160 − 216 = 1 944 + 194.40).
- When another order is created with the same `adjustmentIds`, then `409 CONFLICT {reason:'ADJUSTMENT'}`.
- Given a PACKAGING FIXED 5000 charge that was then voided (`system:'SALE_CLEARED'`), when an order is created with it, then `409 CONFLICT`.

**T-07-03 Cash with change; each payment method follows its rules.**

- Given an OPEN order of SALE (total 237600),
- When paying CASH with `tendered 200000`, then `400`, `fieldErrors.tendered = 'validation.tenderedShort'`.
- When paying CASH with `tendered 300000`, then `status 'PAID'`, `payments[0] = {method:'CASH', amount 237600, change 62400}`.
- When paying the same order again, then `409 CONFLICT`.
- Given a new OPEN order, when paying CARD, then `payments[0].reference` matches `/^AUTH-\d{6}$/`.
- Given a new OPEN order, when paying BANK_TRANSFER without reference, then `400 VALIDATION_FAILED`; when paying CREDIT (no customer), then `400`, `fieldErrors.method = 'validation.creditNeedsCustomer'`.
- Given a SALE order for `cus_01` (owes 250000), when paid by CREDIT, then `GET /customers/cus_01` → `outstanding 487600`.

**T-07-04 Builds the receipt and audits print vs reprint.**

- Given a paid cash sale (`MAIN-000001`),
- When `GET /orders/:id/receipt`, then `copy 'ORIGINAL'`, `kind 'SALE'`, `number 'MAIN-000001'`, `business.name 'Pilot Foods & Bakery'`, `location.name 'Main Restaurant'`, `cashier 'Fathima Rizvi'`, `device 'Counter POS 1'`, `total 237600`, `change 62400`, `footer 'Thank you! Come again.'`; lines `['2×Chicken Kottu', '3×Fish Bun']`; row labels `['Subtotal', 'Service charge (10%)']` with `[code, rateBps]` = `[['SUBTOTAL', undefined], ['SERVICE', 1000]]`; payments = `[{label:'Cash tendered', method:'CASH', tendered:true, …}]`.
- When `POST /orders/:id/receipt/print` twice, then `copy 'ORIGINAL'` then `'REPRINT'`; a subsequent `GET …/receipt` has `copy 'REPRINT'`.
- Then (as owner) `GET /audit-events?entityId=<order>` actions newest first = `['pos.receipt.reprint', 'pos.receipt.print', 'pos.order.pay']`.

### POS-010 hold / resume

**T-07-05 Holds, lists and resumes on one terminal at a time.**

- When cashier creates `{lines: SALE, status:'HELD', holdLabel:'Table 4'}`, then `status 'HELD'`, `holdLabel 'Table 4'`, `openedByDeviceId null`.
- When `GET /orders?status=HELD`, then the item numbers = `[held.number]`.
- When paying the held order (CARD), then `409 CONFLICT`.
- When `POST /orders/:id/resume` on dev_01, then `status 'OPEN'`.
- When manager on `dev_02` resumes it, then `409 CONFLICT` (open on another terminal).

**T-07-06 Additions are free; reductions need an approved item cancel.**

- Given a HELD SALE order resumed on dev_01,
- When `PUT /orders/:id/lines` with K01 quantity 1 (+ S01 3), then `428 VERIFICATION_REQUIRED {reason:'QUANTITY_REDUCED'}`.
- When the cashier PIN (3333) is verified for `pos.item.quantity.decrease`, then `403 EMPLOYEE_NOT_AUTHORIZED`.
- When `POST /orders/:id/items/<kottu line>/cancel {quantity:1, verification: manager PIN for pos.item.quantity.decrease, reason CUSTOMER_CHANGED}`, then the line is `{quantity 1, cancelledQuantity 1}` and `totals.total = (900 + 360) × 1.1 = 138600`.
- When `PUT /lines` with K01 1, S01 3, D02 2, then lines `[['K01',1], ['S01',3], ['D02',2]]`.
- When cancelling the whole S01 line (quantity 3) with a verification for `pos.item.quantity.decrease`, then `428 VERIFICATION_REQUIRED {reason:'ACTION_MISMATCH'}` (removing needs `pos.item.remove`).
- Then (owner) the newest `pos.item.quantity.decrease` audit has `entityLabel` containing `'Chicken Kottu 2 → 1'`, `employee.fullName 'Suresh Kumar'`, `reason.code 'CUSTOMER_CHANGED'`.

### POS-011 return

**T-07-07 Refunds returned units with their share of service charge, then settles the rest.**

- Given a paid cash SALE,
- When the cashier PIN is verified for `pos.return`, then `403 EMPLOYEE_NOT_AUTHORIZED`.
- When returning 3 Kottu (only 2 sold) with manager PIN, then `400`, `fieldErrors.lines = 'validation.returnTooMany'`.
- When returning 1 Kottu (CASH), then `returns[0] = {number 'RTN-MAIN-000001', amount 99000, refundMethod 'CASH'}` and the Kottu line `returnedQuantity 1`.
- When returning 1 Kottu + 3 Fish Bun (ORIGINAL), then `returns[1].amount = 138600`, and Σ REFUND payments = 237600.
- When `GET /orders/:id/returns/<returns[0].id>/receipt`, then `kind 'RETURN'`, `number 'RTN-MAIN-000001'`, `originalNumber = order number`, payments `[{method:'CASH', refund:true, …}]`.

**T-07-08 Credit returns reduce the balance; the return window is enforced.**

- Given a CREDIT sale for `cus_03` (owes 237600 after the sale),
- When 1 Fish Bun is returned with ORIGINAL, then `cus_03.outstanding = 224400`.
- Given a paid cash sale whose `paidAt` is 40 days ago, when returning 1 unit, then `409 CONFLICT {reason:'WINDOW', days:30}`.

### POS-012 void / cancel

**T-07-09 Voids today's invoice with a manager PIN and reverses credit.**

- Given a CREDIT sale for `cus_05`,
- When the cashier PIN is verified for `pos.invoice.void`, then `403 EMPLOYEE_NOT_AUTHORIZED`.
- When `POST /orders/:id/void` with manager PIN, reason `DUPLICATE_SALE`, then `status 'VOIDED'`, `cancellation.approvedBy.fullName 'Suresh Kumar'`, `cancellation.reason.code 'DUPLICATE_SALE'`; payments `[[SALE, REFUNDED], [REFUND, CAPTURED]]`; `cus_05.outstanding = 0`.

**T-07-10 Refuses to void after a return or on a later day.**

- Given a paid sale with one return, when voiding with manager PIN, then `409 CONFLICT {reason:'HAS_RETURNS'}`.
- Given a paid sale whose `paidAt` is 36 h ago, when voiding, then `409 CONFLICT {reason:'NOT_TODAY'}`.

**T-07-11 Cancels a held order and voids its discounts.**

- Given a 5 % bill discount (manager PIN) attached to a HELD SALE order,
- When `POST /orders/:id/cancel` with manager PIN for `pos.order.cancel`, reason `CUSTOMER_CANCELLED`, then `status 'CANCELLED'`, `adjustments []`, and the adjustment row is `VOIDED`.
- When resuming the cancelled order, then `409 CONFLICT`.

### SAL-001 list filters

**T-07-12 Filters by order type, payment method and an inclusive date range.**

- Given (manager) one cash and one credit (`cus_05`) sale today, and seeded history (orders of yesterday and before; seeded DINE_IN orders),
- When `GET /orders?from=<start of today>&paymentMethod=CREDIT`, then it contains the credit sale, not the cash sale, and every item has a SALE payment with method CREDIT.
- When `GET /orders?type=DINE_IN&pageSize=100`, then `total > 0` and every item has `type 'DINE_IN'`.
- When `GET /orders?from=<start of yesterday>&to=<start of today − 1 ms>&pageSize=100`, then `total > 0`, every `createdAt` is within `[yesterday, today)`, and today's cash sale is not included.

### Stock at sale (Phase 1)

> **Phase 1:** T-07-13 and T-07-14 are copied from `fe-reference/mocks/handlers/inventory.test.ts` (they exercise this module's stock coupling); T-07-15 is the Phase 1 (no-recipe) version of the RESALE test in `handlers/recipes.test.ts`. Seed figures (`prd_01R03` Fish Rice & Curry on-hand 3 at Main, `prd_01S02` on-hand 0) come from the seed — see P1-12.

**T-07-13 Deducts at payment, refuses overselling, and restocks returns and voids.**

- Given cashier at Main and only 3 `prd_01R03` (Fish Rice & Curry) on hand,
- When `POST /orders` with 4 × `prd_01R03`, then `409 CONFLICT {reason:'OUT_OF_STOCK', items:[{productId:'prd_01R03', onHand:3}]}`.
- When `POST /orders` with 1 × `prd_01S02` (on-hand 0), then `409 CONFLICT {reason:'OUT_OF_STOCK'}`.
- When an order of 2 × `prd_01R03` is created, then on-hand is still 3 (saving doesn't take stock); when it is paid (CARD), then on-hand is 1 and the newest `prd_01R03` movement is `{type:'SALE', quantity:-2, reference:{number: <order number>}}`.
- When 1 unit is returned (ORIGINAL, manager PIN `pos.return`, `CUSTOMER_RETURNED`), then on-hand is 2; when another unit is returned with `restock:false`, then on-hand stays 2 and the two newest movements are `[['WASTAGE',-1], ['RETURN',1]]`.
- Given 5 × `prd_01S01` sold (CARD), on-hand drops by 5; when the invoice is voided (manager PIN `pos.invoice.void`, `WRONG_ITEM_SOLD`), then on-hand is back to its value before the sale and equals the sum of the product's ledger movements.

**T-07-14 Records cancelled prepared food as wastage or staff meal (SCN-004).**

- Given a waiter's DINE_IN order on `tbl_T5` of 3 × `prd_01K01` sent to the kitchen,
- When 1 unit is cancelled with `disposition:'STAFF_MEAL'` (manager PIN `pos.item.quantity.decrease`, `CUSTOMER_CHANGED`), then Chicken Kottu on-hand drops by 1 and its newest movement is `{type:'STAFF_MEAL', quantity:-1, reference:{kind:'KOT_CANCEL'}}`.

**T-07-15 Resell queues the plate; the next sale uses it first.**

- Given a waiter's DINE_IN order on `tbl_T6` of 1 × `prd_01R01` sent to the kitchen,
- When the line is removed with `disposition:'RESALE'` (manager PIN `pos.item.remove`, `CUSTOMER_CANCELLED`), then no stock movement is posted and a `PreparedItem` exists `{productId:'prd_01R01', locationId:'loc_01MAIN', remaining:1, status:'AVAILABLE', source:{kind:'KOT_CANCEL', orderId:<order id>, orderNumber:<order number>}}` with `expiresAt = preparedAt + 4 h`.
- When a cashier sells and pays 1 × `prd_01R01`, then that `PreparedItem` is `{remaining:0, status:'USED'}` with one use `{orderNumber:<paid number>, quantity:1}`, and the sale posted `{type:'SALE', quantity:-1, note:'1 from the prepared queue'}`.

(Further order behaviour is covered by the restaurant and delivery tests in P1-05 §8.)

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/orders/
  orders.module.ts
  orders.controller.ts            // the 13 routes of this doc
  orders.service.ts               // create, syncLines, resume, payOrder, cancelItem, cancel, void, createReturn
  orders.repository.ts            // load (scoped), save (stale-bill rule), toApi mapper
  receipts.service.ts             // buildReceipt, print
  totals/compute-totals.ts        // verbatim port §5.1 (+ allocate, percentOf, money helpers)
  totals/refund-for.ts            // verbatim port §5.2
  totals/compute-totals.spec.ts   // worked examples 1–4 as unit tests
  order-numbering.service.ts      // DocumentSequence allocation (shared with returns + KOTs)
  order-pricing.service.ts        // resolveLines (live price, UNSELLABLE)
  order-type.service.ts           // resolveOrderType, freeTable (exported for 08)
  dto/
    create-order.dto.ts
    update-order-lines.dto.ts
    pay-order.dto.ts
    cancel-item.dto.ts
    cancel-order.dto.ts
    order-approval.dto.ts
    create-return.dto.ts
    print-receipt.dto.ts
    list-orders.query.ts
  mappers/order.mapper.ts         // Prisma rows → Order / Receipt JSON (omit nulls as described)
```

Use `nestjs-zod` (or class-validator mirroring the zod rules) so that error `fieldErrors` keys and i18n messages match §4 exactly. The project's shared zod schemas from `fe-reference/validation/order.ts` can be imported directly if the backend lives in the same monorepo.

### 9.2 Cross-module dependencies

| Needs                                                                                                                                      | From module                           | Used for                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ----------------------------------------- |
| `SensitiveActionService.consume(ctx, verification, actionCode)`                                                                            | auth/identity (P1-02)                 | item cancel, cancel, void, return         |
| `AuditService.record(...)`                                                                                                                 | audit (P1-02)                         | every audited write                       |
| `InventoryService.postMovement(tx, …)`, `assertInStock`                                                                                    | inventory (P1-07)                     | return movements (§4.10 step 14)          |
| `StockService.assertCanSell`, `postSaleStock`, `postPreparedDisposition`, `reverseSaleStock` (+ prepared queue)                            | inventory (P1-07) — see §9.2a         | stock at sale/void/disposition            |
| `KotService.createKots(tx, order, kind, items)`, `routedHere(location, productId)`                                                         | restaurant (P1-05)                    | auto-send, CANCEL tickets                 |
| `DeliveryStatusService.withDeliveryStatus(order, status, by, force?)`                                                                      | delivery (P1-05)                      | auto-send → PREPARING, cancel → CANCELLED |
| `PosSettingsService.get(locationId)` (`serviceChargeBps`, `taxRateBps`, `taxLabel`, `returnWindowDays`, `receiptFooter`, `receiptPrinter`) | POS config (P1-03) / settings (P1-10) | totals, receipts, returns                 |
| `PaymentMethodsService.isEnabled(tenantId, method)`                                                                                        | settings (SET-006, P1-10)             | payment                                   |
| `SaleAdjustmentsRepository` (attach / list active / void)                                                                                  | POS adjustments (P1-03)               | totals                                    |
| `CustomersRepository` (snapshot, balance, lastOrderAt, deliveryAddress)                                                                    | customers (P1-06)                     |                                           |
| `CatalogService` (product + location product: price, availability, station, service flag)                                                  | catalog (P1-03)                       | pricing                                   |
| Tables (`RestaurantTable`)                                                                                                                 | restaurant (P1-05)                    | DINE_IN                                   |

> **Phase 1:** the full doc lists `RecipesService.activeRecipe`, `assertCanSell`, `postSaleStock`, `postPreparedDisposition`, `reverseRecipeConsumption` from the recipes module. In Phase 1 these are `StockService` methods in the inventory module (no `activeRecipe` — there is never one), and `reverseRecipeConsumption` is replaced by `reverseSaleStock`.

Consumers of this module's tables: reports (paid/voided orders, REFUND payments by `createdAt` — P1-09), customer statements (credit sales/returns/voids — P1-06), cash-drawer shifts (CASH payments per device — see §9.5, P1-08), dashboard (P1-09), `GET /customers/:id/orders` (all locations — P1-06).

### 9.2a Stock interface used by orders (`StockService`, P1-07)

`StockService` lives in the inventory module; **P1-07 is the contract** and wins if the two files ever differ. This table is what orders relies on. Every method takes the caller's Prisma transaction `tx` and the request `ctx`, runs inside the order's transaction, and writes movements through `InventoryService.postMovement` (P1-07: SALE may go below zero, every other type is refused below zero with `409 CONFLICT {reason:'INSUFFICIENT_STOCK', productId, onHand}`).

> **Phase 1:** there is never an active recipe, so none of these methods reads or writes recipe data. Recipes will plug in later behind the same four methods (ingredient needs in `assertCanSell`, `PRODUCTION_CONSUMPTION` in `postSaleStock` / `postPreparedDisposition`, ingredient reversal in `reverseSaleStock`) without any change to this module.

| Method                                                                                                                                                                                                                  | Called from                                                 | Phase 1 behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assertCanSell(tx, ctx, locationId: string, lines: { productId: string; quantity: number; name?: string }[]): Promise<void>`                                                                                            | create (§4.3 step 5), sync (§4.4 step 7), pay (§4.6 step 4) | Sum `quantity` per `productId` over lines with `quantity > 0`. For each product, on-hand at `locationId` (sum of its movements; 0 when none) must be ≥ the sum. Shortfalls → `409 CONFLICT {reason:'OUT_OF_STOCK', items:[{productId, name, onHand: max(0, onHand)}]}` listing every short product. Prepared-queue units do not reduce the need (R-20). No writes.                                                                                                                                                                                                                                                                                   |
| `postSaleStock(tx, ctx, order: { id; number; locationId; lines: { productId; name; quantity }[] }, as = { type: 'SALE', kind: 'ORDER' }): Promise<void>`                                                                | pay (§4.6 step 11)                                          | For each line with `quantity > 0`: (1) take up to `quantity` units from the product's usable `PreparedItem`s at `order.locationId` (AVAILABLE, `remaining > 0`, `expiresAt > now`, oldest `preparedAt` first): `remaining −= used`, insert `PreparedItemUse {orderId, orderNumber, quantity, at}`, `status = 'USED'` at 0; (2) post `<as.type> −quantity` (full quantity) of the product, reference `{kind: as.kind, id: order.id, number: order.number}`, note `"<fromPrepared> from the prepared queue"` only when `fromPrepared > 0`. The `as` override (`{type:'STAFF_MEAL', kind:'STAFF_MEAL'}`) is used by staff meals (P1-08), not by orders. |
| `postPreparedDisposition(tx, ctx, order: { id; number; locationId }, line: { productId; name }, quantity: number, disposition: 'NOT_PREPARED' \| 'RESALE' \| 'WASTAGE' \| 'STAFF_MEAL'): Promise<PreparedItem \| null>` | item cancel (§4.7 step 10), cancel (§4.8 step 7)            | `quantity ≤ 0` or `NOT_PREPARED` → nothing, returns `null`. `WASTAGE` / `STAFF_MEAL` → post `<disposition> −quantity` of the product, reference `{kind:'KOT_CANCEL', id: order.id, number: order.number}`, note `"Cancelled after sending to the kitchen"` (may throw `409 INSUFFICIENT_STOCK`); returns `null`. `RESALE` → no movement; create and return a `PreparedItem` `{productId, productName, locationId, quantity, remaining: quantity, source:{kind:'KOT_CANCEL', orderId, orderNumber}, status:'AVAILABLE', preparedAt: now, preparedBy: ctx.userDisplayName, expiresAt: now + 4 h}`.                                                     |
| `reverseSaleStock(tx, ctx, order: { id; number; locationId }): Promise<void>`                                                                                                                                           | void (§4.9 step 10)                                         | Sum this tenant's `SALE` movements with `reference.kind = 'ORDER'` and `reference.id = order.id` per (product, location); for each sum `s < 0` post `RETURN +(−s)`, reference `{kind:'VOID', id: order.id, number: order.number}`, note `"Invoice voided"`. Prepared-queue uses are not re-queued.                                                                                                                                                                                                                                                                                                                                                   |

Returns (§4.10 step 14) do not need a `StockService` method: they post `RETURN` (+ `WASTAGE` when `restock:false`) of the product directly with `InventoryService.postMovement`.

### 9.3 Context

`ctx = { tenantId, userId, userDisplayName, permissions, features, locationId, location: {id, code, name, address}, deviceId | null, tenant: {name, currency, branding, phone, taxRegNo, timeZone} }` built by the auth guard (P1-01/P1-02). `createdBy` everywhere = `ctx.userDisplayName`.

### 9.4 Concurrency

- Every mutating endpoint loads the order with `SELECT … FOR UPDATE` inside `prisma.$transaction` (or uses `version` optimistic locking: `UPDATE … WHERE id=? AND version=?`, 0 rows → `409 CONFLICT {reason:'STALE'}` — **Decision for backend**; the FE handles any 409 by refetching).
- Table occupancy: **do not** add a unique index on `(tenantId, tableId) WHERE status IN ('OPEN','HELD')` — shared tables (R-04) allow several open bills per table. Instead, when `tenant.sharedTables` is off, lock the table row (`SELECT … FROM "RestaurantTable" WHERE id=? FOR UPDATE`) inside the transaction before the busy check, then insert/update the order. Keep a plain index on `(tenantId, tableId, status)` for the lookup.
- Adjustment attachment: `UPDATE "SaleAdjustment" SET "orderId"=$order WHERE id = ANY($ids) AND status='ACTIVE' AND "locationId"=$loc AND ("orderId" IS NULL OR "orderId"=$order)`; if updated count < ids.length → find the first failing id → `409 ADJUSTMENT`.
- Stock: `StockService.assertCanSell` + movements in the same transaction; use `SERIALIZABLE` or per-(product,location) advisory locks as specified in P1-07. `postSaleStock` must lock the `PreparedItem` rows it takes from (`SELECT … FOR UPDATE`, oldest first) so two terminals cannot use the same plate.

### 9.5 Payment device

`Payment` has no device in the API, but cash-drawer shifts (staff module, P1-08, A-283) total CASH payments per device. The mock attributes payments to the order's **creating** `deviceId`. **Decision for backend:** store `Payment.deviceId = ctx.deviceId` (the device that took the money) and have the shift computation use it; fall back to `order.deviceId` when null.

> **Phase 1:** storing `Payment.deviceId` is **required** (not optional) — expected cash per shift (P1-08) is computed from it. Phone deliveries collected by riders have no device and so never hit a drawer (A-280).

### 9.6 Pseudo-code

```ts
// OrdersService.create
async create(ctx: Ctx, dto: CreateOrderDto): Promise<OrderApi> {
  return this.prisma.$transaction(async (tx) => {
    const id = ulid();
    const kind = await this.orderType.resolve(tx, ctx, dto);             // features, table, delivery
    const lines = await this.pricing.resolveLines(tx, ctx, dto.lines);   // 409 UNSELLABLE
    await this.stock.assertCanSell(tx, ctx, ctx.locationId, lines);      // 409 OUT_OF_STOCK
    const customer = dto.customerId ? await this.customers.snapshot(tx, ctx, dto.customerId) : null; // 400
    const adjustments = await this.adjustments.attach(tx, ctx, id, dto.adjustmentIds);             // 409 ADJUSTMENT
    const number = await this.numbering.next(tx, ctx, '');
    const held = dto.status === 'HELD';
    const settings = await this.posSettings.get(tx, ctx.locationId);
    const totals = computeTotals(lines.filter(l => l.quantity > 0).map(toTotalsLine), settings, ctx.tenant.currency, adjustments);
    const order = await this.repo.insert(tx, {
      id, tenantId: ctx.tenantId, locationId: ctx.locationId, number, type: kind.type, status: dto.status,
      table: kind.table, delivery: kind.delivery, deviceId: ctx.deviceId,
      openedByDeviceId: held ? null : ctx.deviceId, customer, lines, totals,
      heldAt: held ? now() : null, holdLabel: held ? dto.holdLabel ?? null : null,
      createdByUserId: ctx.userId, createdByName: ctx.userDisplayName,
    });
    if (kind.delivery && customer) await this.customers.rememberDeliveryAddress(tx, ctx, customer.id, kind.delivery.address);
    if (held) await this.audit.record(tx, ctx, {
      action: 'pos.order.hold', entity: 'order', entityId: id,
      entityLabel: `${number} held${dto.holdLabel ? ` · ${dto.holdLabel}` : ''} · ${formatMoney(totals.total)}`,
      before: null, after: { status: 'HELD', total: totals.total, items: totals.itemCount },
    });
    return this.mapper.toApi(order);
  });
}

// OrdersService.payOrder — also called by DeliveryService (P1-05)
async payOrder(tx: Tx, ctx: Ctx, order: OrderRow, input: PayOrderDto): Promise<OrderRow> {
  if (order.status !== 'OPEN') throw conflict('Order is not open for payment', { status: order.status });
  await this.stock.assertCanSell(tx, ctx, order.locationId, order.lines);
  const total = order.totals.total;
  if (!(await this.paymentMethods.isEnabled(tx, ctx.tenantId, input.method)))
    throw fieldError('method', 'validation.methodOff');
  const extra: Partial<PaymentRow> = {};
  switch (input.method) {
    case 'CASH':
      if (!input.tendered || input.tendered.amount < total.amount) throw fieldError('tendered', 'validation.tenderedShort');
      extra.tenderedAmount = input.tendered.amount;
      extra.changeAmount = input.tendered.amount - total.amount;
      break;
    case 'CARD':
      extra.reference = await this.cardTerminal.authorize(total);          // mock: `AUTH-${100000 + rand(900000)}`
      break;
    case 'BANK_TRANSFER':
      if (!input.reference?.trim()) throw fieldError('reference', 'validation.referenceRequired');
      extra.reference = input.reference.trim();
      break;
    case 'CREDIT':
      if (!order.customerId) throw fieldError('method', 'validation.creditNeedsCustomer');
      await this.customers.addToBalance(tx, ctx, order.customerId, total.amount);   // floor 0; lastOrderAt = now
      break;
  }
  const unsent = order.lines.filter(l => l.quantity > l.sentQuantity);
  if ((order.type === 'TAKEAWAY' || order.type === 'DELIVERY') && unsent.length && ctx.features.has('KOT')) {
    await this.kots.createKots(tx, ctx, order, 'SEND', unsent.map(line => ({ line, quantity: line.quantity - line.sentQuantity })));
    await this.repo.markAllSent(tx, order.id);
    await this.delivery.advance(tx, ctx, order, 'PREPARING', ctx.userDisplayName); // forward only
  }
  const paidAt = now();
  await this.repo.update(tx, order, { status: 'PAID', paidAt, openedByDeviceId: null });
  await this.payments.insert(tx, { orderId: order.id, method: input.method, kind: 'SALE', status: 'CAPTURED',
    amount: total.amount, deviceId: ctx.deviceId, locationId: order.locationId, ...extra,
    createdByUserId: ctx.userId, createdByName: ctx.userDisplayName, createdAt: paidAt });
  await this.stock.postSaleStock(tx, ctx, order);                         // R-21
  if (order.customerId) await this.customers.touchLastOrder(tx, ctx, order.customerId, paidAt);
  await this.audit.record(tx, ctx, { action: 'pos.order.pay', entity: 'order', entityId: order.id,
    entityLabel: `${order.number} · ${input.method.replace('_', ' ')} · ${formatMoney(total)}`,
    before: { status: 'OPEN' }, after: { status: 'PAID', method: input.method, total } });
  return this.repo.reload(tx, order.id);
}

// StockService.postSaleStock (R-21) — Phase 1: no recipe branch
async postSaleStock(tx, ctx, order, as = { type: 'SALE', kind: 'ORDER' }) {
  const reference = { kind: as.kind, id: order.id, number: order.number };
  for (const l of order.lines.filter(x => x.quantity > 0)) {
    const fromPrepared = await this.prepared.take(tx, ctx, l.productId, order.locationId, l.quantity, order); // FIFO, not expired, FOR UPDATE
    await this.inventory.postMovement(tx, { productId: l.productId, locationId: order.locationId, type: as.type,
      quantity: -l.quantity, reference, ...(fromPrepared ? { note: `${fromPrepared} from the prepared queue` } : {}) });
  }
}

// StockService.postPreparedDisposition (R-23) — Phase 1: no recipe branch
async postPreparedDisposition(tx, ctx, order, line, quantity, disposition) {
  if (quantity <= 0 || disposition === 'NOT_PREPARED') return null;
  if (disposition === 'WASTAGE' || disposition === 'STAFF_MEAL') {
    await this.inventory.postMovement(tx, { productId: line.productId, locationId: order.locationId, type: disposition,
      quantity: -quantity, reference: { kind: 'KOT_CANCEL', id: order.id, number: order.number },
      note: 'Cancelled after sending to the kitchen' });                       // may throw 409 INSUFFICIENT_STOCK
    return null;
  }
  return this.prepared.create(tx, ctx, { productId: line.productId, locationId: order.locationId, quantity,
    source: { kind: 'KOT_CANCEL', orderId: order.id, orderNumber: order.number } });   // expiresAt = now + 4 h
}

// StockService.reverseSaleStock (§4.9 step 10)
async reverseSaleStock(tx, ctx, order) {
  const sums = await tx.stockMovement.groupBy({ by: ['productId', 'locationId'], _sum: { quantity: true },
    where: { tenantId: ctx.tenantId, type: 'SALE', referenceKind: 'ORDER', referenceId: order.id } }); // reference column names per P1-07 / P1-11
  for (const s of sums) if ((s._sum.quantity ?? 0) < 0)
    await this.inventory.postMovement(tx, { productId: s.productId, locationId: s.locationId, type: 'RETURN',
      quantity: -(s._sum.quantity!), reference: { kind: 'VOID', id: order.id, number: order.number }, note: 'Invoice voided' });
}

// OrdersService.cancelItem — key arithmetic
const unsent = line.quantity - line.sentQuantity;
const sentCancelled = (await this.kots.routedHere(tx, ctx, line.productId)) ? Math.max(0, dto.quantity - unsent) : 0;
if (sentCancelled > 0 && !dto.disposition) throw fieldError('disposition', 'validation.dispositionRequired');
const verified = await this.sensitive.consume(tx, ctx, dto.verification, removing ? 'pos.item.remove' : 'pos.item.quantity.decrease');
// update line, CANCEL KOT, this.stock.postPreparedDisposition(...), void LINE adjustments when removing, recompute totals, audit

// ReceiptsService.buildReceipt — see §4.11 rules; copy:
const copy = order.status === 'OPEN' || order.status === 'HELD' ? 'BILL' : order.receiptPrints > 0 ? 'REPRINT' : 'ORIGINAL';
```

`formatMoney` used in audit labels = `Intl.NumberFormat('en-LK', {style:'currency', currency, currencyDisplay:'code'}).format(amount/100)` → e.g. `"LKR 2,376.00"` (labels are informational; exact spacing need not match).

### 9.7 Ambiguities summary (Decisions for backend)

1. Seller guard accepts `catalog.view` (§2.1).
2. `deliveryStatus` list filter ignored by the mock (§4.1); phone search not normalised (§4.1).
3. Generic zod messages → use `validation.invalid` (§4 common).
4. Totals not recomputed at pay / after an attached adjustment is voided (R-10, §4.6).
5. Card authorisation simulated (§4.6).
6. `tendered.currency` not checked (§4.6).
7. Item cancel over-quantity key `validation.required` (§4.7); `sentQuantity` of non-routed lines not reduced (§4.7).
8. "Same day" for void uses device time zone → use tenant time zone (§4.9).
9. Void reverses by current recipe state → reverse by posted movements (§4.9). **Phase 1:** settled — `reverseSaleStock` reverses the posted `SALE` movements.
10. Duplicate `lineId`s in a return (§4.10).
11. Receipt print counter shared between sale and return receipts (§4.13).
12. Payment device attribution for cash shifts (§9.5).
13. Optimistic-lock conflict reason name (`STALE`, new) (§9.4).
14. A-246 vs A-230 on whole-order disposition — code/tests require it (§4.8).

### 9.8 Open questions (Phase 1)

1. `StockService.postSaleStock` takes an optional `as` override (`{type:'STAFF_MEAL', kind:'STAFF_MEAL'}`) because the mock reuses it for staff meals (P1-08). P1-07 must keep that parameter (or give staff meals their own method) — confirm when P1-07 and P1-08 are frozen.
2. `PreparedItem` read/dispose endpoints (the kitchen's prepared-queue screen) are owned by P1-07; this module only creates queue entries (RESALE) and consumes them (sale). Whether those endpoints ship in Phase 1 is decided in P1-07.
3. The fixtures keep the seeded tenant name `Pilot Foods & Bakery` (T-07-04, receipt examples) because it is the tenant's display name in the seed, not a reference to the bakery module; if the Phase 1 seed (P1-12) renames the tenant, update those expected values.
