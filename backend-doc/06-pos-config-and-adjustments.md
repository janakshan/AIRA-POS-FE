# 06 — POS configuration reads, sale adjustments (discounts / charges / price changes) and cash-drawer events

> Screens: POS-001 (totals), POS-004 (discounts), POS-005 (charges), POS-006/007 (PIN + reason), POS price change (A-218), "Open drawer" (A-217).
> Behaviour reference: `fe-reference/mocks/handlers/pos.ts` (+ `pos.test.ts`), `fe-reference/mocks/payments.ts`, `fe-reference/mocks/audit.ts` (`requireVerifiedAction`, `recordAudit`), seed in `fe-reference/mocks/db/seed.ts`.
> Totals interplay: `fe-reference/utils/pos-totals.ts`, `fe-reference/utils/money.ts`.
> Types: `fe-reference/types/pos.ts`, `settings.ts` (`PaymentMethodSetting`), `audit.ts` (`SensitiveActionContext`), `sensitive-actions.ts`. Validation: `fe-reference/validation/pos.ts`, `catalog.ts` (`sensitiveActionSchema`), `reason.ts`.
> Global conventions: `01-architecture-and-conventions.md`; PIN/verification flow: `02-auth-and-identity.md`, `03-access-control.md`; audit & reasons: `04-audit-and-reasons.md`. Not repeated here.

---

## 1. Purpose & scope

The POS sale is a **local draft on the device** until Hold/Pay creates a server order (A-201). Because the draft is local, every discount, charge or line price change is first **approved by the server** (`POST /pos/adjustments`): the server checks PIN + permission + reason, stores an immutable `SaleAdjustment` record and writes the audit event. The draft keeps the approved record; when the order is created (`POST /orders`, see `07-orders-and-sales.md`) it references the adjustments by id. Removing one **voids** it (never deleted) (A-211).

| Endpoint                         | Purpose                                                                                                 | Scope                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `GET /pos-settings`              | Tax / service-charge / discount cap / return window / receipt footer & printer for the current location | Location (`X-Location-Id`)              |
| `GET /charge-types`              | Charges offered at the current location (POS-005)                                                       | Location                                |
| `GET /payment-methods`           | Payment methods the business accepts (SET-006)                                                          | Tenant                                  |
| `GET /promotions`                | Promotions configured for the tenant (POS-004)                                                          | Tenant                                  |
| `POST /pos/adjustments`          | Approve + record a discount / charge / line price change                                                | Location (+ device)                     |
| `POST /pos/adjustments/:id/void` | Remove an adjustment (void)                                                                             | Tenant record; location header required |
| `POST /pos/drawer-events`        | Open the cash drawer outside a sale (PIN + reason, audited)                                             | Location (+ device)                     |

Writes to the configuration are **not** in this module:

- `PosSettings` — SET-002 locations (`/settings/locations`, tax, discount cap, return window, footer), SET-007 charges (service rate, A-298), SET-008 printers (`receiptPrinter`, A-306). See the settings doc.
- `ChargeType` — SET-007 `PUT /settings/charges/:locationId` (A-298).
- `PaymentMethodSetting` — SET-006 `PUT /settings/payments` (A-305).
- `Promotion` — **no write endpoint exists** in the prototype (seed only). Decision for backend: add admin CRUD later; for now seed per tenant.

---

## 2. Feature gate & permissions

No endpoint here is feature-gated (the mock calls no `requireFeature`; selling is core).

"Seller" = user holds **`catalog.view` OR `pos.sale.create`**; otherwise `403 FORBIDDEN { permission: 'pos.sale.create' }` (port of `requireSeller`).

| Endpoint                                | Feature | Permission (logged-in user)       | `X-Location-Id` | Sensitive action (employee PIN)                                                                      |
| --------------------------------------- | ------- | --------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /api/v1/pos-settings`              | —       | seller                            | **required**    | —                                                                                                    |
| `GET /api/v1/charge-types`              | —       | seller                            | **required**    | —                                                                                                    |
| `GET /api/v1/payment-methods`           | —       | **none** (any authenticated user) | not needed      | —                                                                                                    |
| `GET /api/v1/promotions`                | —       | seller                            | not needed      | —                                                                                                    |
| `POST /api/v1/pos/adjustments`          | —       | seller                            | **required**    | `pos.discount.apply` / `pos.price.override` / `pos.charge.manage` (see §4.5)                         |
| `POST /api/v1/pos/adjustments/:id/void` | —       | seller                            | **required**    | `pos.charge.manage` / `pos.price.override` when the removal lowers what the customer pays (see §4.6) |
| `POST /api/v1/pos/drawer-events`        | —       | seller                            | **required**    | `pos.drawer.open` (always)                                                                           |

"Required" location = `@RequireLocation()`: missing header → `400 VALIDATION_FAILED` message `X-Location-Id header is required` (no details in the mock; 01 §5.2); foreign header → `403 LOCATION_NOT_ALLOWED { locationId }`.

The logged-in user's permissions only gate access to the endpoint; approval of a sensitive action is by the **verifying employee's** permissions (A-001, A-215). Seed: cashier role has `pos.sale.create`, `pos.drawer.open`, `catalog.view` but **not** `pos.discount.apply`, `pos.price.override`, `pos.charge.manage`; managers/owners have all.

---

## 3. Data model (Prisma)

```prisma
enum AdjustmentKind {
  DISCOUNT
  CHARGE
  PRICE
}

enum AdjustmentScope {
  ORDER
  LINE
}

enum AdjustmentMode {
  PERCENT
  FIXED
}

enum ChargeCode {
  SERVICE
  DELIVERY
  PACKAGING
  OTHER
}

enum AdjustmentStatus {
  ACTIVE
  VOIDED
}

enum PaymentMethod {
  CASH
  CARD
  BANK_TRANSFER
  CREDIT
}

/// Per-location POS settings (REQ-463…483, REQ-896…912). One row per location; created with
/// defaults when the location is created (settings doc). Read here, written by Settings.
model PosSettings {
  tenantId          String
  locationId        String   @id
  serviceChargeBps  Int      @default(0)      /// 1000 = 10 %; applied to lines flagged serviceCharge
  taxRateBps        Int      @default(0)      /// added to tax-EXCLUSIVE lines
  taxLabel          String   @default("Tax")  /// e.g. "VAT"
  maxDiscountBps    Int      @default(5000)   /// cap for manual PERCENT discounts
  returnWindowDays  Int      @default(30)
  receiptFooter     String   @default("Thank you!")
  receiptPrinter    String   @default("Receipt Printer") /// simulated printer (SET-008)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)

  location Location @relation(fields: [locationId], references: [id])

  @@index([tenantId])
}

/// POS-005 charge offered at a location (A-213, A-298). Absent row = not offered there.
model ChargeType {
  tenantId      String
  locationId    String
  code          ChargeCode
  name          String
  mode          AdjustmentMode          /// SERVICE is always PERCENT
  defaultValue  Int?                    /// bps (PERCENT) or minor units (FIXED); null = staff enter it (OTHER)
  automatic     Boolean  @default(false) /// only SERVICE may be automatic
  position      Int                     /// response order: SERVICE, DELIVERY, PACKAGING, OTHER

  @@id([tenantId, locationId, code])
  @@index([tenantId, locationId, position])
}

/// SET-006 business-wide payment methods (A-305). Absent row = enabled. CASH is always enabled.
model PaymentMethodSetting {
  tenantId  String
  method    PaymentMethod
  enabled   Boolean @default(true)

  @@id([tenantId, method])
}

/// POS-004 promotional discount (REQ-485…491). Tenant-wide. Seed only (no admin endpoint yet).
model Promotion {
  tenantId  String
  code      String            /// unique per tenant (exact match)
  name      String            /// becomes the adjustment label, e.g. "Staff 20%"
  mode      AdjustmentMode
  value     Int               /// bps (PERCENT) or minor units (FIXED)
  scope     AdjustmentScope   /// a LINE promotion can't be used on the bill and vice versa
  position  Int               /// response order

  @@id([tenantId, code])
}

/// An approved discount / charge / line price change. Never deleted; voided instead (A-211).
model SaleAdjustment {
  id                 String           @id                 /// ULID, e.g. adj_<ulid>
  tenantId           String
  locationId         String                               /// location it was approved at
  deviceId           String?                              /// X-Device-Id when recognised
  orderId            String?                              /// set by Orders when attached (one order only)
  kind               AdjustmentKind
  scope              AdjustmentScope
  productId          String?                              /// LINE scope only
  mode               AdjustmentMode
  value              Int                                  /// bps (PERCENT) or minor units (FIXED); PRICE: new unit price
  promotionCode      String?
  chargeCode         ChargeCode?
  label              String                               /// shown on totals / receipt
  previousValue      Int?                                 /// PRICE only: catalog price it replaced (minor units)
  status             AdjustmentStatus @default(ACTIVE)
  reasonCode         String?
  reasonLabel        String?
  reasonComment      String?
  approvedById       String?                              /// Employee id (PIN)
  approvedByName     String?                              /// Employee fullName at the time
  createdByUserId    String
  createdByName      String                               /// User.displayName at the time → `createdBy`
  createdAt          DateTime         @default(now()) @db.Timestamptz(3)
  voidedAt           DateTime?        @db.Timestamptz(3)  /// internal (not in the API type)

  @@index([tenantId, orderId])
  @@index([tenantId, locationId, createdAt])
}

/// Decision for backend: the mock does NOT persist drawer events — it only writes the audit
/// event and returns a generated id. Persisting them is recommended (cash-up / shift reports).
model CashDrawerEvent {
  id            String   @id                   /// drw_<ulid>, returned as `id`
  tenantId      String
  locationId    String
  deviceId      String?
  employeeId    String                         /// verifying employee
  reasonCode    String
  reasonComment String?
  openedByUserId String
  openedAt      DateTime @default(now()) @db.Timestamptz(3)

  @@index([tenantId, locationId, openedAt])
}
```

Field notes:

- **`value` units**: `PERCENT` → basis points (1000 = 10 %, max 10 000); `FIXED` → minor units of the tenant currency. Rates and amounts are integers only.
- **Soft delete**: `SaleAdjustment` is append-only except `status` (→ `VOIDED`), `voidedAt` and `orderId` (set once by Orders). No DELETE endpoint.
- `createdBy` in the API is the **user display name** (string), not an id.
- `approvedBy` / `reason` are `null` when no PIN was needed (default charges, free voids).

---

## 4. Endpoints

Shared types (verbatim, `fe-reference/types/pos.ts`):

```ts
/** Per-location POS settings used for sale totals (REQ-463…483, REQ-896…912). */
export interface PosSettings {
  locationId: LocationId;
  /** Service charge in basis points (1000 = 10%), applied to lines flagged `serviceCharge`. */
  serviceChargeBps: number;
  /** Tax in basis points, added to tax-EXCLUSIVE lines (INCLUSIVE prices already contain it). */
  taxRateBps: number;
  /** e.g. "VAT". */
  taxLabel: string;
  /** Largest percentage discount staff may approve (basis points). */
  maxDiscountBps: number;
  /** Days after sale that returns are accepted. */
  returnWindowDays: number;
  receiptFooter: string;
  /** Simulated receipt printer receipts go to (SET-008). */
  receiptPrinter: string;
}

export type AdjustmentMode = 'PERCENT' | 'FIXED';
export type ChargeCode = 'SERVICE' | 'DELIVERY' | 'PACKAGING' | 'OTHER';

/** POS-005 configurable charge (REQ-463…483). */
export interface ChargeType {
  code: ChargeCode;
  name: string;
  mode: AdjustmentMode;
  /** Basis points (PERCENT) or minor units (FIXED); null = no default (staff enter it). */
  defaultValue: number | null;
  /** Applied to every sale without staff action (e.g. restaurant service charge). */
  automatic: boolean;
}

/** POS-004 promotional discount configured by the admin (REQ-485…491). */
export interface Promotion {
  code: string;
  name: string;
  mode: AdjustmentMode;
  value: number;
  scope: 'ORDER' | 'LINE';
}

export interface SaleAdjustment {
  id: string;
  /** PRICE = POS line price change: `value` is the new unit price (minor units). */
  kind: 'DISCOUNT' | 'CHARGE' | 'PRICE';
  scope: 'ORDER' | 'LINE';
  /** LINE scope only. */
  productId?: string;
  mode: AdjustmentMode;
  /** Basis points (PERCENT) or minor units (FIXED). */
  value: number;
  promotionCode?: string;
  chargeCode?: ChargeCode;
  /** Shown on the receipt/totals, e.g. "Loyalty Rs 100 off", "Delivery". */
  label: string;
  /** PRICE only: the catalog price it replaced. */
  previousValue?: number;
  status: 'ACTIVE' | 'VOIDED';
  reason: { code: string; label: string; comment?: string } | null;
  approvedBy: { id: string; fullName: string } | null;
  createdBy: string;
  createdAt: IsoDateTime;
  locationId: LocationId;
  deviceId: string | null;
}

/** fe-reference/types/audit.ts */
export interface SensitiveActionContext {
  verificationId: string;
  reasonCode: string;
  reasonComment?: string;
}

/** fe-reference/types/settings.ts */
export interface PaymentMethodSetting {
  method: PaymentMethod; // 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT'
  enabled: boolean;
}
```

Serialisation of `SaleAdjustment`: omit `productId`, `promotionCode`, `chargeCode`, `previousValue` when null; `reason`, `approvedBy`, `deviceId` are always present (`null` when absent); `reason.comment` omitted when absent. `orderId`/`tenantId` are **not** returned.

---

### 4.1 `GET /api/v1/pos-settings`

**Guards**: JWT; `@RequireLocation()`; seller.
**Headers**: `X-Location-Id` (required).
**Query**: none.

**Behaviour**: returns the current location's `PosSettings`. If no row exists the mock returns defaults `{ serviceChargeBps: 0, taxRateBps: 0, taxLabel: 'Tax', maxDiscountBps: 5000, returnWindowDays: 30, receiptFooter: 'Thank you!' }` — **without** `receiptPrinter` (mock gap). Decision for backend: always include `receiptPrinter`, default `'Receipt Printer'` (the Settings module's `DEFAULT_POS`), and create the row when a location is created so the fallback is never needed.

**Response 200** (seed, Main Restaurant):

```json
{
  "locationId": "loc_01MAIN",
  "serviceChargeBps": 1000,
  "taxRateBps": 1800,
  "taxLabel": "VAT",
  "maxDiscountBps": 5000,
  "returnWindowDays": 30,
  "receiptFooter": "Thank you! Come again.",
  "receiptPrinter": "Receipt Printer"
}
```

**Errors**

| Code                   | HTTP | Details                             | When                                         |
| ---------------------- | ---- | ----------------------------------- | -------------------------------------------- |
| `UNAUTHENTICATED`      | 401  | —                                   |                                              |
| `VALIDATION_FAILED`    | 400  | —                                   | No `X-Location-Id`                           |
| `LOCATION_NOT_ALLOWED` | 403  | `{ locationId }`                    | Header not allowed                           |
| `FORBIDDEN`            | 403  | `{ permission: 'pos.sale.create' }` | Neither `catalog.view` nor `pos.sale.create` |

**Side effects**: none.

---

### 4.2 `GET /api/v1/charge-types`

**Guards**: JWT; `@RequireLocation()`; seller.

**Behaviour**: the charge types offered at the current location, in the configured order (SERVICE, DELIVERY, PACKAGING, OTHER — `position` asc). No row → `[]`. A charge that isn't offered must not be returned (A-298).

**Response 200** (`ChargeType[]`, seed Main Restaurant):

```json
[
  {
    "code": "SERVICE",
    "name": "Service charge",
    "mode": "PERCENT",
    "defaultValue": 1000,
    "automatic": true
  },
  {
    "code": "DELIVERY",
    "name": "Delivery",
    "mode": "FIXED",
    "defaultValue": 25000,
    "automatic": false
  },
  {
    "code": "PACKAGING",
    "name": "Packaging",
    "mode": "FIXED",
    "defaultValue": 5000,
    "automatic": false
  },
  {
    "code": "OTHER",
    "name": "Other charge",
    "mode": "FIXED",
    "defaultValue": null,
    "automatic": false
  }
]
```

Seed for other locations: Bakery `PACKAGING (3000), OTHER`; Central Store `OTHER`; Van — none (`[]`); Grocery Town `DELIVERY (30000), OTHER`.

**Errors**: as §4.1. **Side effects**: none.

---

### 4.3 `GET /api/v1/payment-methods`

**Guards**: JWT only (no permission, no location — the mock calls only `resolveContext`).

**Behaviour** (port of `paymentMethodsFor`): always all four methods in the fixed order `CASH, CARD, BANK_TRANSFER, CREDIT`. `CASH` is always `enabled: true`; each other method is `enabled` per the tenant's stored setting, **defaulting to `true`** when no row exists (A-305).

```ts
const ALL: PaymentMethod[] = ['CASH', 'CARD', 'BANK_TRANSFER', 'CREDIT'];
function paymentMethodsFor(
  tenantId: string,
  stored: PaymentMethodSetting[],
): PaymentMethodSetting[] {
  return ALL.map((method) => ({
    method,
    enabled: method === 'CASH' || (stored.find((m) => m.method === method)?.enabled ?? true),
  }));
}
```

**Response 200**:

```json
[
  { "method": "CASH", "enabled": true },
  { "method": "CARD", "enabled": true },
  { "method": "BANK_TRANSFER", "enabled": false },
  { "method": "CREDIT", "enabled": true }
]
```

Consumers: POS payment dialog, customer payments; the Orders module must refuse a disabled method (A-305, see 07). Same function backs `GET /settings/payments`.

**Errors**: `401`; `403 LOCATION_NOT_ALLOWED` if a bad header is sent. **Side effects**: none.

---

### 4.4 `GET /api/v1/promotions`

**Guards**: JWT; seller. No location needed.

**Behaviour**: the tenant's promotions in configured order (`position` asc); `[]` if none.

**Response 200** (`Promotion[]`, seed pilot tenant):

```json
[
  {
    "code": "LOYALTY100",
    "name": "Loyalty Rs 100 off",
    "mode": "FIXED",
    "value": 10000,
    "scope": "ORDER"
  },
  {
    "code": "HAPPYHOUR",
    "name": "Happy hour 15%",
    "mode": "PERCENT",
    "value": 1500,
    "scope": "ORDER"
  },
  { "code": "STAFF20", "name": "Staff 20%", "mode": "PERCENT", "value": 2000, "scope": "LINE" }
]
```

Grocery tenant seed: `[{ "code": "BULK5", "name": "Bulk 5%", "mode": "PERCENT", "value": 500, "scope": "ORDER" }]`.

**Errors**: `401`, `403 FORBIDDEN { permission:'pos.sale.create' }`. **Side effects**: none.

---

### 4.5 `POST /api/v1/pos/adjustments`

Approve + record a discount, a charge, or a line price change **before** it affects the draft (A-211…213, A-218).

**Guards**: JWT; `@RequireLocation()`; seller. Sensitive action per branch (below).
**Headers**: `X-Location-Id` (required), `X-Device-Id` (optional; stored as `deviceId` when recognised, else `null`).

**Request body**:

```ts
export interface CreateAdjustmentRequest {
  kind: 'DISCOUNT' | 'CHARGE' | 'PRICE';
  scope: 'ORDER' | 'LINE';
  productId?: string;
  /** Promotions take mode/value from the server; omit mode/value when set. */
  promotionCode?: string;
  chargeCode?: ChargeCode;
  mode?: AdjustmentMode;
  value?: number;
  label?: string;
  verification?: SensitiveActionContext;
}
```

**Validation — field rules** (`createAdjustmentSchema`):

| Field           | Rule                                                                                                     | i18n key                                             |
| --------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `kind`          | `'DISCOUNT' \| 'CHARGE' \| 'PRICE'`                                                                      | zod default (Decision: `validation.invalid`)         |
| `scope`         | `'ORDER' \| 'LINE'`                                                                                      | zod default                                          |
| `productId`     | optional string, min 1                                                                                   |                                                      |
| `promotionCode` | optional string, min 1                                                                                   |                                                      |
| `chargeCode`    | optional `'SERVICE' \| 'DELIVERY' \| 'PACKAGING' \| 'OTHER'`                                             |                                                      |
| `mode`          | optional `'PERCENT' \| 'FIXED'`                                                                          |                                                      |
| `value`         | optional number, **integer**, ≥ 0                                                                        | non-integer → `validation.priceMinorUnits`           |
| `label`         | optional string, trimmed, ≤ 40                                                                           | `validation.nameMax`                                 |
| `verification`  | optional `{ verificationId: string min 1, reasonCode: string min 1, reasonComment?: string trim ≤ 500 }` | `validation.reasonRequired`, `validation.commentMax` |

**Validation — cross-field rules** (evaluated in this order after the field rules pass; for each path the **first** failing rule's key is reported):

| #   | Condition                                                                  | Path         | Key                              |
| --- | -------------------------------------------------------------------------- | ------------ | -------------------------------- |
| a   | `scope === 'LINE' && !productId`                                           | `productId`  | `validation.required`            |
| b   | `kind === 'CHARGE' && !chargeCode`                                         | `chargeCode` | `validation.required`            |
| c   | `!promotionCode && (mode === undefined \|\| value === undefined)`          | `value`      | `validation.amountRequired`      |
| d   | `mode === 'PERCENT' && value !== undefined && value > 10000`               | `value`      | `validation.percentMax`          |
| e   | `kind === 'DISCOUNT' && !promotionCode && value === 0`                     | `value`      | `validation.amountRequired`      |
| f   | `kind === 'PRICE' && (scope !== 'LINE' \|\| mode !== 'FIXED' \|\| !value)` | `value`      | `validation.priceRequired`       |
| g   | `chargeCode === 'OTHER' && !label`                                         | `label`      | `validation.chargeLabelRequired` |

**Server rules** (port of the handler, in order — see §9.2 for code):

0. **LINE product**: if `scope === 'LINE'`, `productId` must be a product of the tenant (any product; the mock does not check kind/active) → else `400`, `fieldErrors: { productId: 'validation.required' }`, message `Unknown product`.
1. Start with `mode = input.mode ?? 'FIXED'`, `value = input.value ?? 0`.
2. **`kind = 'PRICE'`** (A-218): `previousValue = (LocationProduct.priceOverride at the current location ?? product.basePrice).amount`; `label = "Price " + formatMoney(value)` (e.g. `Price LKR 350.00`); **always** consume `pos.price.override` (even when the new price is higher). Audit action `pos.price.override`.
3. **`kind = 'DISCOUNT'`** (A-212):
   - With `promotionCode`: find the tenant promotion by exact code; if missing **or** `promo.scope !== input.scope` → `400`, `fieldErrors: { promotionCode: 'validation.required' }`, message `Promotion not available`. Otherwise `mode`/`value` are **taken from the promotion** (client values ignored), `label = promo.name`.
   - Without: if `mode === 'PERCENT' && value > PosSettings.maxDiscountBps` → `400`, `fieldErrors: { value: 'validation.discountTooHigh' }`, `details.maxBps = maxDiscountBps`, message `Over the discount limit`. FIXED discounts are not capped (Decision for backend: optionally cap FIXED at the bill total — mock does not). `label = describeValue(mode, value) + " discount"` (e.g. `10% discount`, `LKR 100.00 discount`).
   - **Always** consume `pos.discount.apply`. Audit action `pos.discount.apply`.
4. **`kind = 'CHARGE'`** (A-213):
   - The charge type must be offered at the current location (`ChargeType` row for `chargeCode`) → else `400`, `fieldErrors: { chargeCode: 'validation.required' }`, message `Charge not offered here`.
   - `atDefault = code ∉ {SERVICE, OTHER} && mode === type.mode && value === type.defaultValue`.
   - If `code === 'SERVICE' && mode !== 'PERCENT'` → `400`, `fieldErrors: { mode: 'validation.required' }`, message `Service charge is a percentage`.
   - `label = code === 'OTHER' ? (input.label ?? type.name) : type.name` (client `label` ignored for non-OTHER).
   - If **not** `atDefault` → consume `pos.charge.manage`. (So SERVICE — waive/change — and OTHER always need a PIN; DELIVERY/PACKAGING need one only for a non-default amount.)
   - Audit action: `pos.charge.override` for SERVICE, `pos.charge.add` otherwise.
5. Insert the `SaleAdjustment` (`status: 'ACTIVE'`, `reason`/`approvedBy` from the consumed verification or `null`, `createdBy = user.displayName`, `locationId = current`, `deviceId = ctx.device?.id ?? null`). `promotionCode`, `chargeCode`, `productId` are stored if sent (even on kinds that don't use them — mock behaviour).
6. Audit (§9.3 for the label algorithm):
   - action: as above; entity `sale-adjustment`; entityId = adjustment id;
   - `before`: PRICE → `{ unitPrice: { amount: previousValue, currency } }`, else `null`;
   - `after`: PRICE → `{ unitPrice: { amount: value, currency } }`, else the full `SaleAdjustment`;
   - `verified` (employee + permission + reason) when a verification was consumed.

Validation failures in steps 0–4 happen **before** the verification is consumed, so a rejected request does not burn the PIN verification.

**Sensitive-action errors** (from `SensitiveActionService.consume`, see 03):

| Code                      | HTTP | Details                                                            | When                                                         |
| ------------------------- | ---- | ------------------------------------------------------------------ | ------------------------------------------------------------ |
| `VERIFICATION_REQUIRED`   | 428  | `{ action, permission }`                                           | `verification` missing; id unknown/used/expired              |
| `VERIFICATION_REQUIRED`   | 428  | `{ action, permission, reason: 'ACTION_MISMATCH' }`                | verification issued for another action                       |
| `EMPLOYEE_NOT_AUTHORIZED` | 403  | `{ permission, employee }`                                         | verifying employee no longer holds the permission            |
| `VALIDATION_FAILED`       | 400  | `{ fieldErrors: { reasonCode: 'validation.reasonRequired' } }`     | reason unknown or not applicable to the action (`appliesTo`) |
| `VALIDATION_FAILED`       | 400  | `{ fieldErrors: { reasonComment: 'validation.commentRequired' } }` | reason requires a comment (`OTHER`) and comment < 3 chars    |

**All errors**

| Code                    | HTTP        | Details                             | When                                                                                                                                             |
| ----------------------- | ----------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `UNAUTHENTICATED`       | 401         | —                                   |                                                                                                                                                  |
| `VALIDATION_FAILED`     | 400         | —                                   | No `X-Location-Id`                                                                                                                               |
| `LOCATION_NOT_ALLOWED`  | 403         | `{ locationId }`                    |                                                                                                                                                  |
| `FORBIDDEN`             | 403         | `{ permission: 'pos.sale.create' }` | Not a seller                                                                                                                                     |
| `VALIDATION_FAILED`     | 400         | `{ fieldErrors }`                   | Schema rules a–g; unknown product; promotion not available / wrong scope; `discountTooHigh` (+`maxBps`); charge not offered; SERVICE not PERCENT |
| sensitive-action errors | 428/403/400 | see above                           |                                                                                                                                                  |

**Response 201**: `SaleAdjustment`

```json
{
  "id": "adj_01J9ZB3M5Q7R9S1T3V5W7X9Y1Z",
  "kind": "DISCOUNT",
  "scope": "ORDER",
  "mode": "PERCENT",
  "value": 1000,
  "label": "10% discount",
  "status": "ACTIVE",
  "reason": { "code": "MANAGER_INSTRUCTION", "label": "Manager instruction" },
  "approvedBy": { "id": "emp_02", "fullName": "Suresh Kumar" },
  "createdBy": "Fathima Rizvi",
  "createdAt": "2026-10-15T11:02:31.120Z",
  "locationId": "loc_01MAIN",
  "deviceId": "dev_01"
}
```

Default delivery charge (no PIN):

```json
{
  "id": "adj_01J9ZB4A…",
  "kind": "CHARGE",
  "scope": "ORDER",
  "mode": "FIXED",
  "value": 25000,
  "chargeCode": "DELIVERY",
  "label": "Delivery",
  "status": "ACTIVE",
  "reason": null,
  "approvedBy": null,
  "createdBy": "Fathima Rizvi",
  "createdAt": "2026-10-15T11:03:00.000Z",
  "locationId": "loc_01MAIN",
  "deviceId": "dev_01"
}
```

Line price change:

```json
{
  "id": "adj_01J9ZB5C…",
  "kind": "PRICE",
  "scope": "LINE",
  "productId": "prd_01D03",
  "mode": "FIXED",
  "value": 35000,
  "label": "Price LKR 350.00",
  "previousValue": 40000,
  "status": "ACTIVE",
  "reason": { "code": "PRICE_CORRECTION", "label": "Price correction" },
  "approvedBy": { "id": "emp_02", "fullName": "Suresh Kumar" },
  "createdBy": "Fathima Rizvi",
  "createdAt": "2026-10-15T11:04:10.000Z",
  "locationId": "loc_01MAIN",
  "deviceId": "dev_01"
}
```

**Side effects**: SaleAdjustment insert; verification marked used; one audit event. No stock movements, no numbering.
**Transaction**: consume verification + insert + audit in one transaction (01 §12).

---

### 4.6 `POST /api/v1/pos/adjustments/:id/void`

Remove a discount/charge/price change from the sale. The record is voided (never deleted) and the change audited (A-211).

**Guards**: JWT; `@RequireLocation()`; seller. Conditional sensitive action.

**Request body**:

```ts
export interface VoidAdjustmentRequest {
  verification?: SensitiveActionContext;
  /** System voids (e.g. sale cleared) don't need a verification. */
  system?: 'SALE_CLEARED';
}
```

Validation (`voidAdjustmentSchema`): `verification` optional (`sensitiveActionSchema`), `system` optional literal `'SALE_CLEARED'`. The FE sends `{}` when nothing is needed — treat a missing/empty body as `{}`.

**Rules** (in order):

1. Find adjustment by id **within the tenant** → else `404 NOT_FOUND` (`Adjustment not found`). (The mock does **not** check that it belongs to the current location — Decision for backend: require `adjustment.locationId === currentLocation.id`, else 404.)
2. `status === 'VOIDED'` → `409 CONFLICT`, message `Already removed`. (Mock sends no `details.reason`; Decision for backend: send `{ reason: 'ADJUSTMENT' }` — already in 01 §7.2.)
3. `lowersPrice` (removal lowers what the customer pays) =
   `kind === 'CHARGE' || (kind === 'PRICE' && (previousValue ?? 0) < value)`.
   - Removing a **discount** → never needs a PIN (price goes up) (A-212).
   - Removing a **charge** → needs `pos.charge.manage` (A-213).
   - Reverting a **price change** → needs `pos.price.override` only if the catalog price was **lower** than the changed one (A-218).
4. If `lowersPrice && !system` → consume `pos.price.override` (kind PRICE) or `pos.charge.manage` (kind CHARGE). With `system: 'SALE_CLEARED'` no verification is required at all.
5. Set `status = 'VOIDED'` (and `voidedAt = now`).
6. Audit: action `pos.adjustment.void`, entity `sale-adjustment`, entityId, entityLabel = `["Removed <label>", system === 'SALE_CLEARED' ? "sale cleared" : null, where(ctx)].filter(Boolean).join(' · ')` (e.g. `Removed Packaging · sale cleared · Main Restaurant · Counter POS 1`), `before` = the adjustment (ACTIVE), `after` = the adjustment with `status: 'VOIDED'`, `verified` when consumed.

Security decisions (mock gaps — **Decision for backend**):

- `system: 'SALE_CLEARED'` bypasses the PIN for any seller. The FE uses it only to void **draft** adjustments (not yet attached to an order) when a draft sale is cleared (`use-sale-actions.ts#voidDraftAdjustments`). Recommended: accept `system` only when `orderId IS NULL`; otherwise `409 CONFLICT { reason: 'ADJUSTMENT' }`.
- The mock allows voiding an adjustment that is attached to an order (even a PAID one). Recommended: if `orderId` is set, refuse with `409 CONFLICT { reason: 'ADJUSTMENT' }` — attached adjustments are voided by the Orders module (cancel / void / item removal, see 07). Verify with the FE that the held-order edit flow does not call this endpoint for attached adjustments before enforcing.

**Response 200**: the voided `SaleAdjustment` (`status: 'VOIDED'`).

**Errors**

| Code                    | HTTP        | Details                            | When                                                     |
| ----------------------- | ----------- | ---------------------------------- | -------------------------------------------------------- |
| `VALIDATION_FAILED`     | 400         | — / `{ fieldErrors }`              | No location header; bad body                             |
| `LOCATION_NOT_ALLOWED`  | 403         | `{ locationId }`                   |                                                          |
| `FORBIDDEN`             | 403         | `{ permission:'pos.sale.create' }` |                                                          |
| `NOT_FOUND`             | 404         | —                                  | Unknown / other tenant                                   |
| `CONFLICT`              | 409         | (mock: none)                       | Already voided                                           |
| sensitive-action errors | 428/403/400 | see §4.5                           | Charge removal / price revert without valid verification |

**Transaction**: consume + status update + audit. Lock the row (`SELECT … FOR UPDATE`) so two terminals can't double-void.

---

### 4.7 `POST /api/v1/pos/drawer-events`

Open the cash drawer outside a sale (simulated kick); always PIN + reason; audited (A-217). Cashiers may approve it themselves (they hold `pos.drawer.open`).

**Guards**: JWT; `@RequireLocation()`; seller; sensitive action `pos.drawer.open`.

**Request body**:

```ts
/** POS drawer kick outside a sale (PIN + reason, audited). */
export interface DrawerEventRequest {
  verification: SensitiveActionContext;
}
```

Validation (`drawerEventSchema`): `verification` **required** (`sensitiveActionSchema`). Missing → `400 VALIDATION_FAILED fieldErrors.verification` (zod default; Decision: `validation.required`).

**Behaviour**: consume `pos.drawer.open`; generate `id` (`drw_<ulid>`); audit: action `pos.drawer.open`, entity `cash-drawer`, entityId = `ctx.device?.id ?? currentLocation.id`, entityLabel = `["Cash drawer opened", where(ctx)].filter(Boolean).join(' · ')` (e.g. `Cash drawer opened · Main Restaurant · Counter POS 1`), `before: null`, `after: { eventId: id }`, `verified`. (Decision: also insert `CashDrawerEvent`, §3.)

Reasons applicable to `pos.drawer.open` (seed): `CHANGE_FOR_CUSTOMER`, `CASH_PICKUP`, `SHIFT_COUNT`, `MANAGER_INSTRUCTION`, `OTHER` (A-216).

**Response 201**:

```ts
{
  id: string;
  openedAt: string;
} // IsoDateTime
```

```json
{ "id": "drw_01J9ZC0P2R4T6V8X0Z2B4D6F8H", "openedAt": "2026-10-15T11:10:05.000Z" }
```

**Errors**: `400` (header / body), `403 LOCATION_NOT_ALLOWED`, `403 FORBIDDEN`, `428 VERIFICATION_REQUIRED` (e.g. `verificationId: 'x'`), `403 EMPLOYEE_NOT_AUTHORIZED`, `400` reason invalid / comment required.
**Transaction**: consume + (event insert) + audit.

---

## 5. Business rules

1. **Server approval first**: every discount, charge and line price change on a draft is approved and stored server-side before it affects the sale; the order later references it (A-211, A-220).
2. **Discounts** (percentage, amount, promotion; bill or item) always need `pos.discount.apply` + employee PIN + reason (A-212, REQ-222).
3. **Manual percentage discounts** are capped by `PosSettings.maxDiscountBps` of the current location (seed 50 %; Van 0 %) (A-212). Promotions are not capped by it.
4. **Promotions**' mode/value/name come from the server; a LINE promotion can't be applied to the bill and vice versa (A-212).
5. **Charges** are configured per location; a charge not offered there is refused (A-213, A-298).
6. **Charge at its default** (DELIVERY/PACKAGING with the configured mode and value) needs no PIN; a custom amount, any OTHER charge, any SERVICE charge adjustment (waive = 0 or rate change), or removing any charge needs `pos.charge.manage` + PIN + reason (A-213).
7. **Service charge** is always a percentage. The automatic location rate is **not** an adjustment — it comes from `PosSettings.serviceChargeBps`; a `SERVICE` adjustment overrides it (last one wins; 0 waives) (A-203, A-298).
8. **Line price change** (`PRICE`) always needs `pos.price.override` + PIN + reason and records before → after; reverting needs a PIN only if it lowers the price again (A-218).
9. **Removing a discount** needs no PIN (price goes up) (A-212).
10. **Never deleted**: removal = `VOIDED`; clearing a draft sale voids its adjustments with the system reason "Sale cleared" (no PIN) (A-211).
11. **One order per adjustment**: Orders attaches only ACTIVE adjustments of the same location that aren't attached to another order; else `409 CONFLICT { reason: 'ADJUSTMENT', adjustmentId }` (07, A-220). Cancelling/voiding an order or removing a line voids the attached adjustments (audit `pos.adjustment.void`, label `Removed <label> · <why> · <order number>`).
12. **Drawer opening** outside a sale needs a PIN (cashier may approve) + a drawer reason; audited (A-217).
13. **Verification** is per action, single use, valid 2 minutes, and the employee's permission is re-checked at use (A-001, A-215); reasons must apply to the action (`appliesTo`), "Other" requires a ≥ 3-char comment (A-003, A-216).
14. **Payment methods** are business-wide; CASH always on; others default on (A-305).
15. **Totals** order of operations is fixed (A-214) — §9.5.
16. **Audit labels** carry where it happened: `<location name> · <device name>` (device omitted when unknown).

---

## 6. State machine — `SaleAdjustment`

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: POST /pos/adjustments (approved)
    ACTIVE --> ACTIVE: attached to order (orderId set by Orders)
    ACTIVE --> VOIDED: POST /pos/adjustments/:id/void
    ACTIVE --> VOIDED: order cancelled / invoice voided / line removed (Orders)
    VOIDED --> [*]
```

| From   | To                | Trigger                                                       | PIN                               | Audit action                                                                           |
| ------ | ----------------- | ------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------- |
| —      | ACTIVE            | `POST /pos/adjustments`                                       | per §4.5                          | `pos.discount.apply` / `pos.price.override` / `pos.charge.add` / `pos.charge.override` |
| ACTIVE | ACTIVE (+orderId) | `POST /orders` / order lines update with `adjustmentIds` (07) | —                                 | (order audit)                                                                          |
| ACTIVE | VOIDED            | `POST /pos/adjustments/:id/void`                              | per §4.6                          | `pos.adjustment.void`                                                                  |
| ACTIVE | VOIDED            | Orders cancel/void/remove line (07)                           | covered by the order action's PIN | `pos.adjustment.void`                                                                  |
| VOIDED | any               | void again                                                    | —                                 | **409 CONFLICT** `Already removed`                                                     |

Illegal transition error: `409 CONFLICT` (Decision: `details.reason = 'ADJUSTMENT'`).

---

## 7. Sensitive actions used

From `SENSITIVE_ACTIONS` (`fe-reference/types/sensitive-actions.ts`):

| Action code          | Permission           | Label            | Used by                                                                                                               |
| -------------------- | -------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| `pos.discount.apply` | `pos.discount.apply` | Apply discount   | `POST /pos/adjustments` kind DISCOUNT (always)                                                                        |
| `pos.price.override` | `pos.price.override` | Change price     | `POST /pos/adjustments` kind PRICE (always); void of PRICE when `previousValue < value`                               |
| `pos.charge.manage`  | `pos.charge.manage`  | Change charges   | `POST /pos/adjustments` kind CHARGE when not at default (incl. every SERVICE/OTHER); void of CHARGE (unless `system`) |
| `pos.drawer.open`    | `pos.drawer.open`    | Open cash drawer | `POST /pos/drawer-events` (always)                                                                                    |

Audit action strings written by this module: `pos.discount.apply`, `pos.price.override`, `pos.charge.add`, `pos.charge.override`, `pos.adjustment.void`, `pos.drawer.open`. Note the audit action for a charge differs from the sensitive-action code (`pos.charge.manage`); the audit event's `permission` field holds `pos.charge.manage` when a PIN was used.

---

## 8. Acceptance tests

Seed: `cashier@pilot.demo` (Fathima Rizvi, PIN `3333`, role Cashier — lacks discount/price/charge permissions, has `pos.drawer.open`), `manager@pilot.demo` (Suresh Kumar, PIN `2222`, `emp_02`), `owner@pilot.demo`, `cashier@grocery.demo`. Default context: location `loc_01MAIN` (Main Restaurant), device `dev_01` (Counter POS 1). `billDiscount = { kind:'DISCOUNT', scope:'ORDER', mode:'PERCENT', value:1000 }`. `pin(code, action='pos.discount.apply', reason='MANAGER_INSTRUCTION')` = `POST /employee-verifications {pin, action}` (02) then `{verificationId, reasonCode}`.

1. **Config lists** — Given cashier at MAIN, When `GET /charge-types` Then codes `[SERVICE, DELIVERY, PACKAGING, OTHER]`; When `GET /promotions` Then `[LOYALTY100, HAPPYHOUR, STAFF20]`. Given grocery cashier at `loc_02TOWN` with no device, When `GET /charge-types` Then `[DELIVERY, OTHER]`.
2. **Discount needs a manager PIN + reason, audited** — Given cashier, When `POST /pos/adjustments billDiscount` (no verification) Then `428 VERIFICATION_REQUIRED`. When verifying PIN `3333` for `pos.discount.apply` Then `403 EMPLOYEE_NOT_AUTHORIZED { employee:'Fathima Rizvi', permission:'pos.discount.apply' }`. With `pin('2222')` Then 201 `{status:'ACTIVE', label:'10% discount', approvedBy.fullName:'Suresh Kumar', reason.code:'MANAGER_INSTRUCTION', createdBy:'Fathima Rizvi', deviceId:'dev_01'}`. Given owner, newest audit for `entity=sale-adjustment` is `{action:'pos.discount.apply', entityLabel:'Bill: 10% discount · 10% · Main Restaurant · Counter POS 1', employee.fullName:'Suresh Kumar', reason.label:'Manager instruction'}`.
3. **Discount cap and promotions** — Given manager, When billDiscount with `value:6000` + PIN Then `400 VALIDATION_FAILED details.maxBps=5000`. When `{kind:'DISCOUNT', scope:'LINE', productId:'prd_01S01', promotionCode:'STAFF20', mode:'PERCENT', value:9999}` + PIN Then `{mode:'PERCENT', value:2000, label:'Staff 20%'}` (client value ignored). When `{kind:'DISCOUNT', scope:'ORDER', promotionCode:'STAFF20'}` + PIN Then `400 VALIDATION_FAILED` (LINE promotion on the bill).
4. **Charges** — Given cashier, When `{CHARGE, ORDER, DELIVERY, FIXED, 25000}` (default) Then 201 `{label:'Delivery', approvedBy:null}`. Each of `{DELIVERY, FIXED, 40000}`, `{SERVICE, PERCENT, 0}`, `{OTHER, FIXED, 10000, label:'Corkage'}` without verification Then `428 VERIFICATION_REQUIRED details.permission='pos.charge.manage'`. With `pin('2222','pos.charge.manage')` `{SERVICE, PERCENT, 0}` Then `{label:'Service charge', value:0}`. Given manager at `loc_01BAKERY` (no device), When `{CHARGE, DELIVERY, FIXED, 25000}` Then `400 VALIDATION_FAILED` (not offered).
5. **Voids** — Given cashier: create billDiscount (+PIN) and a default `PACKAGING 5000` charge. Void the discount (no body) → `status:'VOIDED'`; void it again → `409 CONFLICT`. Void the packaging without verification → `428 VERIFICATION_REQUIRED`; with `pin('2222','pos.charge.manage')` → `VOIDED`. Create another packaging and void it with `{system:'SALE_CLEARED'}` → OK without PIN. Given owner, audit `pos.adjustment.void` labels newest first: `Removed Packaging · sale cleared · Main Restaurant · Counter POS 1`, `Removed Packaging · Main Restaurant · Counter POS 1`, `Removed 10% discount · Main Restaurant · Counter POS 1`; the second event's `employee.fullName='Suresh Kumar'`.
6. **Policy map** — Every `SENSITIVE_ACTIONS[code].permission` is a known permission. Cashier lacks and manager holds the permissions for `pos.item.remove`, `pos.order.cancel`, `pos.refund`, `pos.discount.apply` (`GET /me` permissions).
7. **PIN-time refusal doesn't lock** — Given cashier, `POST /employee-verifications {pin:'3333', action:'nope'}` → `400 VALIDATION_FAILED`. Six times PIN `3333` for `pos.refund` → each `403 EMPLOYEE_NOT_AUTHORIZED`; then PIN `2222` for `pos.refund` still returns a `verificationId` (no lockout) (02/03).
8. **Verification bound to action, single use** — Given cashier, a verification for `pos.refund` used on billDiscount → `428 { reason:'ACTION_MISMATCH' }`. A `pos.discount.apply` verification works once; reusing it → `428 VERIFICATION_REQUIRED`.
9. **Reasons per action** — `GET /reasons?action=pos.drawer.open` → `[CHANGE_FOR_CUSTOMER, CASH_PICKUP, SHIFT_COUNT, MANAGER_INSTRUCTION, OTHER]`; for `pos.discount.apply` contains `LOYAL_CUSTOMER`, not `CASH_PICKUP` (04). billDiscount with `reasonCode:'CASH_PICKUP'` → `400 VALIDATION_FAILED`.
10. **Drawer** — Given cashier, `POST /pos/drawer-events {verification:{verificationId:'x', reasonCode:'OTHER'}}` → `428 VERIFICATION_REQUIRED`. With `pin('3333','pos.drawer.open','CHANGE_FOR_CUSTOMER')` → 201. Given owner, newest `pos.drawer.open` audit: `{entityLabel:'Cash drawer opened · Main Restaurant · Counter POS 1', employee.fullName:'Fathima Rizvi', permission:'pos.drawer.open', reason.label:'Change for customer', locationName:'Main Restaurant', deviceName:'Counter POS 1'}`.
11. **Line price change** — Given cashier, `{PRICE, LINE, prd_01D03, FIXED, 35000}` without verification → `428`. With `pin('2222','pos.price.override','PRICE_CORRECTION')` → `{kind:'PRICE', previousValue:40000, value:35000}` (Iced Coffee Rs 400 location price). Newest `pos.price.override` audit: `before.unitPrice.amount=40000`, `after.unitPrice.amount=35000`, `employee.fullName='Suresh Kumar'`, `entityLabel` matches `/^Iced Coffee: Price LKR\s?400\.00 → LKR\s?350\.00 · /`. Given cashier, void it with no body → `VOIDED` (raising back needs no PIN).
12. **Audit filters** — Given cashier creates billDiscount (+PIN) and a default PACKAGING charge after time `from`. Given owner: `GET /audit-events?actionPrefix=pos.&from=…` → `total=2`; `sensitive=true` → actions `[pos.discount.apply]`; `employeeId=emp_02` → `total=1`; `search=packaging` → `total=1`; `from=2999-01-01…` → `total=0`. `GET /employees` contains "Suresh Kumar" and items have no `pin` property (04 / staff).

Additional recommended tests (derived from the mock): `GET /pos-settings` without `X-Location-Id` → 400; `GET /payment-methods` as kitchen role → 200 with 4 methods and CASH enabled; SERVICE with `mode:'FIXED'` (+PIN) → `400 fieldErrors.mode`; `{OTHER}` without label → `400 fieldErrors.label='validation.chargeLabelRequired'`; PRICE with `scope:'ORDER'` → `400 fieldErrors.value='validation.priceRequired'`.

---

## 9. Implementation notes for Claude Code

**Module** `src/modules/pos-config/`:

| File                                                                                                                                                | Content                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pos-config.module.ts`                                                                                                                              | imports Prisma, Audit, Access (SensitiveActionService), Catalog (location price lookup) ; exports `PosSettingsService`, `PaymentMethodsService` (used by Orders & Settings)      |
| `pos-config.controller.ts`                                                                                                                          | `GET /pos-settings`, `/charge-types`, `/payment-methods`, `/promotions`                                                                                                          |
| `pos-settings.service.ts`                                                                                                                           | `settingsFor(locationId)` (with defaults), `chargeTypesFor(locationId)`, `promotionsFor(tenantId)`                                                                               |
| `payment-methods.service.ts`                                                                                                                        | `paymentMethodsFor(tenantId)`, `isEnabled(tenantId, method)`                                                                                                                     |
| `adjustments.controller.ts` / `adjustments.service.ts`                                                                                              | `POST /pos/adjustments`, `POST /pos/adjustments/:id/void`; also `attach(tx, ctx, orderId, ids)` and `voidAttached(tx, ctx, order, why)` used by Orders (or keep those in Orders) |
| `drawer.controller.ts` / `drawer.service.ts`                                                                                                        | `POST /pos/drawer-events`                                                                                                                                                        |
| `dto/create-adjustment.dto.ts`, `dto/void-adjustment.dto.ts`, `dto/drawer-event.dto.ts`, `dto/sensitive-action.dto.ts` (shared, maybe in `access/`) |                                                                                                                                                                                  |
| `adjustment.mapper.ts`                                                                                                                              | row → `SaleAdjustment`                                                                                                                                                           |
| `labels.util.ts`                                                                                                                                    | `describeValue`, `formatMoney`, `where`, audit label builders                                                                                                                    |

Dependencies: `SensitiveActionService.consume(tx, ctx, verification, actionCode)` (03), `AuditService.record(tx, ctx, …)` (04), `TotalsService.computeTotals` lives in `common/money` or Orders (01 table) — port §9.5 there.

### 9.1 Formatting helpers

```ts
/** "10%" / "15.5%" for PERCENT; "LKR 250.00" for FIXED (currency code, not symbol). */
const describeValue = (mode: 'PERCENT' | 'FIXED', value: number, currency: CurrencyCode) =>
  mode === 'PERCENT' ? `${value / 100}%` : formatMoney({ amount: value, currency });

/** Port of @rbp/utils formatMoney with locale en-LK, currencyDisplay 'code', 2 decimals. */
const formatMoney = (m: Money) =>
  new Intl.NumberFormat('en-LK', {
    style: 'currency',
    currency: m.currency,
    currencyDisplay: 'code',
  }).format(m.amount / 100); // e.g. "LKR 1,250.00" (may contain a NBSP)

/** "Main Restaurant · Counter POS 1" — where it happened. */
const where = (ctx: RequestContext) =>
  [ctx.currentLocation?.name, ctx.device?.name].filter(Boolean).join(' · ');
```

### 9.2 Create adjustment (port)

```ts
async create(ctx: RequestContext, input: CreateAdjustmentDto): Promise<SaleAdjustment> {
  return prisma.$transaction(async (tx) => {
    const location = ctx.currentLocation!;
    const currency = ctx.tenant.currency;

    let product: Product | null = null;
    if (input.scope === 'LINE') {
      product = await tx.product.findFirst({ where: { id: input.productId, tenantId: ctx.tenant.id } });
      if (!product) throw fieldError('productId', 'validation.required', 'Unknown product');
    }

    let mode = input.mode ?? 'FIXED';
    let value = input.value ?? 0;
    let label: string;
    let verified: VerifiedAction | undefined;
    let action: string;
    let previousValue: number | undefined;

    if (input.kind === 'PRICE') {
      const row = await tx.locationProduct.findUnique({ where: pk(ctx.tenant.id, location.id, product!.id) });
      previousValue = row?.priceOverrideMinor ?? product!.basePriceMinor;
      label = `Price ${formatMoney({ amount: value, currency })}`;
      verified = await sensitive.consume(tx, ctx, input.verification, 'pos.price.override');
      action = 'pos.price.override';
    } else if (input.kind === 'DISCOUNT') {
      if (input.promotionCode) {
        const promo = await tx.promotion.findUnique({ where: { tenantId_code: { tenantId: ctx.tenant.id, code: input.promotionCode } } });
        if (!promo || promo.scope !== input.scope)
          throw fieldError('promotionCode', 'validation.required', 'Promotion not available');
        ({ mode, value } = promo);
        label = promo.name;
      } else {
        const max = (await posSettings.settingsFor(location.id)).maxDiscountBps;
        if (mode === 'PERCENT' && value > max)
          throw fieldError('value', 'validation.discountTooHigh', 'Over the discount limit', { maxBps: max });
        label = `${describeValue(mode, value, currency)} discount`;
      }
      verified = await sensitive.consume(tx, ctx, input.verification, 'pos.discount.apply');
      action = 'pos.discount.apply';
    } else {
      const type = (await posSettings.chargeTypesFor(location.id)).find((c) => c.code === input.chargeCode);
      if (!type) throw fieldError('chargeCode', 'validation.required', 'Charge not offered here');
      const atDefault = type.code !== 'SERVICE' && type.code !== 'OTHER'
        && mode === type.mode && value === type.defaultValue;
      if (type.code === 'SERVICE' && mode !== 'PERCENT')
        throw fieldError('mode', 'validation.required', 'Service charge is a percentage');
      label = type.code === 'OTHER' ? (input.label ?? type.name) : type.name;
      if (!atDefault) verified = await sensitive.consume(tx, ctx, input.verification, 'pos.charge.manage');
      action = type.code === 'SERVICE' ? 'pos.charge.override' : 'pos.charge.add';
    }

    const adjustment = await tx.saleAdjustment.create({ data: {
      id: newId('adj'), tenantId: ctx.tenant.id, locationId: location.id, deviceId: ctx.device?.id ?? null,
      kind: input.kind, scope: input.scope, productId: input.productId ?? null,
      mode, value, promotionCode: input.promotionCode ?? null, chargeCode: input.chargeCode ?? null,
      label, previousValue: previousValue ?? null, status: 'ACTIVE',
      reasonCode: verified?.reason.code ?? null, reasonLabel: verified?.reason.label ?? null,
      reasonComment: verified?.reason.comment ?? null,
      approvedById: verified?.employee.id ?? null, approvedByName: verified?.employee.fullName ?? null,
      createdByUserId: ctx.user.id, createdByName: ctx.user.displayName,
    } });
    const dto = toSaleAdjustment(adjustment);

    await audit.record(tx, ctx, {
      action, entity: 'sale-adjustment', entityId: dto.id,
      entityLabel: adjustmentAuditLabel(ctx, input, dto, product?.name ?? null, currency),
      before: previousValue !== undefined ? { unitPrice: { amount: previousValue, currency } } : null,
      after: previousValue !== undefined ? { unitPrice: { amount: value, currency } } : dto,
      ...(verified ? { verified } : {}),
    });
    return dto;
  });
}
```

### 9.3 Audit labels (port — exact strings matter, tests compare them)

```ts
function adjustmentAuditLabel(ctx, input, a: SaleAdjustment, productName: string | null, currency) {
  const head =
    a.previousValue !== undefined
      ? // A price change reads old → new ("Iced Coffee: Price LKR 400.00 → LKR 350.00").
        `${productName}: Price ${formatMoney({ amount: a.previousValue, currency })} → ${formatMoney({ amount: a.value, currency })}`
      : `${productName ? `${productName}: ` : input.kind === 'DISCOUNT' ? 'Bill: ' : ''}${a.label}`;
  return [
    head,
    ...(a.previousValue !== undefined ? [] : [describeValue(a.mode, a.value, currency)]),
    where(ctx),
  ].join(' · ');
}
// Examples:
//   "Bill: 10% discount · 10% · Main Restaurant · Counter POS 1"
//   "Fish Bun: Staff 20% · 20% · Main Restaurant · Counter POS 1"
//   "Delivery · LKR 250.00 · Main Restaurant · Counter POS 1"
//   "Iced Coffee: Price LKR 400.00 → LKR 350.00 · Main Restaurant · Counter POS 1"

const voidAuditLabel = (ctx, a: SaleAdjustment, system?: 'SALE_CLEARED') =>
  [`Removed ${a.label}`, system === 'SALE_CLEARED' ? 'sale cleared' : null, where(ctx)]
    .filter(Boolean)
    .join(' · ');

const drawerAuditLabel = (ctx) => ['Cash drawer opened', where(ctx)].filter(Boolean).join(' · ');
```

### 9.4 Void (port)

```ts
async void(ctx, id: string, input: VoidAdjustmentDto) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.saleAdjustment.findFirst({ where: { id, tenantId: ctx.tenant.id } }); // + FOR UPDATE
    if (!existing) throw new ApiException('NOT_FOUND', 404, 'Adjustment not found');
    if (existing.status === 'VOIDED') throw new ApiException('CONFLICT', 409, 'Already removed' /*, { reason: 'ADJUSTMENT' } */);
    // Removing something that lowers what the customer pays needs a PIN; raising it doesn't.
    const lowersPrice = existing.kind === 'CHARGE'
      || (existing.kind === 'PRICE' && (existing.previousValue ?? 0) < existing.value);
    const verified = lowersPrice && !input.system
      ? await sensitive.consume(tx, ctx, input.verification,
          existing.kind === 'PRICE' ? 'pos.price.override' : 'pos.charge.manage')
      : undefined;
    const before = toSaleAdjustment(existing);
    const updated = await tx.saleAdjustment.update({ where: { id }, data: { status: 'VOIDED', voidedAt: new Date() } });
    const after = toSaleAdjustment(updated);
    await audit.record(tx, ctx, {
      action: 'pos.adjustment.void', entity: 'sale-adjustment', entityId: id,
      entityLabel: voidAuditLabel(ctx, before, input.system), before, after,
      ...(verified ? { verified } : {}),
    });
    return after;
  });
}
```

### 9.5 Totals interplay (port of `fe-reference/utils/pos-totals.ts` — shared with Orders)

The POS cart and the server compute totals with the **same** function; only `ACTIVE` adjustments are passed in, in creation order. Port verbatim (01 §10 for `percentOf`).

```ts
/** Half-up percentage in basis points on integer minor units. */
export function percentOf(amount: number, bps: number): number {
  const product = amount * bps;
  const sign = product < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(product) + 5000) / 10000);
}

/** Split `total` across `weights` proportionally in whole minor units (largest remainder). */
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
    parts[i] += 1;
    left -= 1;
  }
  return parts;
}

export interface TotalsLine {
  productId?: string;
  unitPrice: Money;
  quantity: number;
  taxMode: TaxMode;
  serviceCharge: boolean;
}
export interface TotalsSettings {
  serviceChargeBps: number;
  taxRateBps: number;
}
export type TotalsAdjustment = Pick<
  SaleAdjustment,
  'id' | 'kind' | 'scope' | 'productId' | 'mode' | 'value' | 'chargeCode' | 'label'
>;

/**
 *  0. A POS price change replaces the item's unit price (last one per product wins).
 *  1. Item discounts, applied in order to what's left of each line (fixed amounts are capped).
 *  2. Bill discounts, applied in order to what's left of the sale, then spread across lines in
 *     proportion to their net (largest remainder) so tax and service stay right.
 *  3. Service charge = rate × net of service-charge lines (a SERVICE charge adjustment overrides
 *     the location rate — last one wins; 0 waives it).
 *  4. Other charges: fixed, or a percentage of the net after discounts. No tax on charges.
 *  5. Tax = rate × net of tax-EXCLUSIVE lines (INCLUSIVE prices already contain it).
 */
export function computeTotals(
  lines: TotalsLine[],
  settings: TotalsSettings,
  currency: CurrencyCode,
  adjustments: TotalsAdjustment[] = [],
): OrderTotals {
  const pct = (amount: number, bps: number) => (bps > 0 ? percentOf(amount, bps) : 0);
  const m = (amount: number) => ({ amount, currency });

  const unitPrices = lines.map((l) => {
    const override = adjustments
      .filter((a) => a.kind === 'PRICE' && a.productId === l.productId)
      .at(-1);
    return override ? m(override.value) : l.unitPrice;
  });

  const gross = lines.map((l, i) => unitPrices[i].amount * l.quantity);
  const itemDiscount = lines.map((line, i) => {
    let remaining = gross[i];
    let discount = 0;
    for (const a of adjustments) {
      if (a.kind !== 'DISCOUNT' || a.scope !== 'LINE' || a.productId !== line.productId) continue;
      const amount = Math.min(remaining, a.mode === 'PERCENT' ? pct(remaining, a.value) : a.value);
      remaining -= amount;
      discount += amount;
    }
    return discount;
  });
  const net = gross.map((g, i) => g - itemDiscount[i]);
  const netTotal = net.reduce((s, n) => s + n, 0);

  let remaining = netTotal;
  const billDiscounts: { id: string; label: string; amount: Money }[] = [];
  for (const a of adjustments) {
    if (a.kind !== 'DISCOUNT' || a.scope !== 'ORDER') continue;
    const amount = Math.min(remaining, a.mode === 'PERCENT' ? pct(remaining, a.value) : a.value);
    remaining -= amount;
    billDiscounts.push({ id: a.id, label: a.label, amount: m(amount) });
  }
  const billTotal = netTotal - remaining;
  const share = allocate(billTotal, net);
  const final = net.map((n, i) => n - share[i]);
  const finalTotal = final.reduce((s, n) => s + n, 0);

  const override = adjustments
    .filter((a) => a.kind === 'CHARGE' && a.chargeCode === 'SERVICE')
    .at(-1);
  const serviceChargeBps = override ? override.value : settings.serviceChargeBps;
  const serviceBase = final.reduce((s, n, i) => s + (lines[i].serviceCharge ? n : 0), 0);
  const serviceCharge = pct(serviceBase, serviceChargeBps);

  const charges = adjustments
    .filter((a) => a.kind === 'CHARGE' && a.chargeCode !== 'SERVICE')
    .map((a) => ({
      id: a.id,
      code: a.chargeCode ?? 'OTHER',
      label: a.label,
      amount: m(a.mode === 'PERCENT' ? pct(finalTotal, a.value) : a.value),
    }));
  const chargesTotal = charges.reduce((s, c) => s + c.amount.amount, 0);

  const taxBase = final.reduce((s, n, i) => s + (lines[i].taxMode === 'EXCLUSIVE' ? n : 0), 0);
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
      unitPrice: unitPrices[i],
      gross: m(gross[i]),
      discount: m(itemDiscount[i] + share[i]),
      net: m(final[i]),
    })),
  };
}
```

`OrderTotals` (verbatim, `fe-reference/types/order.ts`):

```ts
export interface OrderTotals {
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
```

Worked example (Main, settings `{serviceChargeBps:1000, taxRateBps:1800}`): one line Chicken Kottu Rs 900 × 2 (INCLUSIVE, serviceCharge) and adjustment 10 % bill discount → gross 180000; bill discount 18000; final 162000; service 16200; tax 0 (inclusive); total 178200.

### 9.6 Orders attach (for reference — implemented in 07)

```ts
// each id: ACTIVE, same tenant, same location as the order, orderId null or this order
// else 409 CONFLICT { reason: 'ADJUSTMENT', adjustmentId, message: 'Discount or charge is no longer valid' }
// then set orderId; totals use only ACTIVE adjustments with this orderId.
```

### 9.7 DTO notes

- `CreateAdjustmentDto`: `@IsIn(['DISCOUNT','CHARGE','PRICE'])`, `@IsIn(['ORDER','LINE'])`, `@IsOptional() @IsInt({message:'validation.priceMinorUnits'}) @Min(0) value`, `@IsOptional() @MaxLength(40,{message:'validation.nameMax'})` label (trim first); cross-field rules a–g in a class-level custom validator that emits the exact paths/keys of §4.5 in order (first key per path wins).
- `SensitiveActionDto`: `verificationId` non-empty; `reasonCode` non-empty (`validation.reasonRequired`); `reasonComment` trimmed ≤ 500 (`validation.commentMax`). Reason applicability / comment-required checks are done by `SensitiveActionService`, not the DTO.
- `VoidAdjustmentDto`: `system?: 'SALE_CLEARED'` (`@Equals('SALE_CLEARED')`).
- `DrawerEventDto`: `verification` required (`@ValidateNested`, `@IsDefined({message:'validation.required'})`).

### 9.8 Decisions for backend (summary)

1. `GET /pos-settings` fallback must include `receiptPrinter: 'Receipt Printer'`; create the row with the location.
2. Promotions have no admin endpoint — seed per tenant; add CRUD later (add `isActive`, validity dates if needed).
3. LINE product check accepts any tenant product (incl. inactive/ingredients) — consider restricting to products sold at the location.
4. FIXED manual discounts are uncapped.
5. Void: require same location; refuse when attached to an order; accept `system:'SALE_CLEARED'` only for unattached adjustments.
6. Void of an already-voided adjustment: add `details.reason = 'ADJUSTMENT'`.
7. Persist `CashDrawerEvent` (mock only audits).
8. Fields not used by a kind (`promotionCode` on CHARGE/PRICE, `chargeCode` on DISCOUNT/PRICE) are stored/echoed by the mock — consider stripping them.
9. Zod-default messages (enums, missing `verification`) → `validation.invalid` / `validation.required`.
