# P1-06 — Customers & Credit (POS-003, CUS-001…005)

> Phase 1 subset of ../10-customers.md. Full doc wins on any contradiction until Phase 1 is frozen.

| In for Phase 1                                                                                                                                                                                               | Out for Phase 1                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| All 7 endpoints: `GET /customers`, `GET /customers/:id`, `GET /customers/:id/orders`, `GET /customers/:id/ledger`, `POST /customers` (quick + full), `PATCH /customers/:id`, `POST /customers/:id/payments`. | Wholesale shops (separate entity, not in Phase 1). |
| Customer ledger (`CustomerLedgerEntry`, OPENING / CREDIT_SALE / RETURN / VOID / PAYMENT) and `CustomerLedgerService` used by P1-04 for credit sales, credit returns and voids.                               | Credit limits (none for POS customers).            |
| Payments on account (`PAY-000001` per tenant), phone normalisation, tenant-wide balances.                                                                                                                    | —                                                  |

Cross-references: `P1-NN` = another Phase 1 file (P1-01 foundation, P1-02 identity/access/audit, P1-04 orders & sales, P1-05 restaurant/KOT/delivery, P1-10 settings, P1-12 seed). No feature gate: this module is on for every Phase 1 tenant.

> Conventions (prefix, headers, error envelope, pagination, money, IDs, transactions, audit, sensitive actions) are defined in `01-foundation.md` (P1-01) and `02-identity-access-audit.md` (P1-02). This document does not redefine them.
>
> **Behaviour reference (source of truth):**
>
> - `fe-reference/api-client/endpoints.ts` → `customers.*`
> - `fe-reference/types/customer.ts`
> - `fe-reference/validation/customer.ts`
> - `fe-reference/utils/phone.ts` (`normalizePhone`), `fe-reference/utils/money.ts`
> - `fe-reference/mocks/handlers/customers.ts` + `customers.test.ts`
> - `fe-reference/mocks/handlers/orders.ts` (`updateCustomerBalance`, `payOrder`, void, returns — the writers of `outstanding` / `lastOrderAt`)
> - `fe-reference/mocks/payments.ts` (`paymentMethodOn`)
> - `fe-reference/mocks/db/customer-seed.ts`, `customer-history-seed.ts`
> - `fe-reference/ASSUMPTIONS.md` A-208, A-209, A-210, A-236, A-237, A-238, A-239, A-240, A-241, A-242, A-305

---

## 1. Purpose & scope

Retail/restaurant customers of a tenant ("POS customers"):

| Screen                     | What it needs                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| POS-003                    | Look up a customer by phone (any common format), quick-create with name + phone.                 |
| REST-006 (delivery dialog) | Look up by phone, use saved delivery address (A-236).                                            |
| CUS-001                    | List with search, type filter, "owes money" filter, sorting, tenant-wide balance summary.        |
| CUS-002                    | Full create/edit form: 1–5 phones (exactly one primary), type, address, delivery address, notes. |
| CUS-003                    | Detail with purchase stats across **all** locations.                                             |
| CUS-004                    | Every order of the customer across all locations, newest first.                                  |
| CUS-005                    | Account statement (ledger) with running balance; receive payments on account.                    |

**Customers belong to the tenant, not to a location** (A-237). Balances, stats and history cover every location.

Out of scope here (owned by other docs, but they **write** customer data — see §5 and §9):

- Credit sales, credit returns and voids change `outstanding` → P1-04.
- Delivery orders remember `deliveryAddress` → P1-04 / P1-05 Part B (A-236).
- Wholesale shops are a separate entity, not in Phase 1.

> **Phase 1:** the wholesale cross-reference is reduced to the line above; nothing in this module depends on it.

---

## 2. Feature gate & permissions

**No feature gate.** The customer module is part of the base POS; the mock never calls `requireFeature` for customers.

`X-Location-Id` is **optional** for every endpoint in this module (the mock uses `resolveContext(request)` without `requireLocation`). If present it is validated as usual (`LOCATION_NOT_ALLOWED`) and is used as the `locationId` of a payment received.

| Endpoint                                                         | Permission rule                                                                                                                 |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /customers`                                                 | `customer.view`                                                                                                                 |
| `GET /customers/:id`                                             | `customer.view`                                                                                                                 |
| `GET /customers/:id/orders`                                      | `customer.view`                                                                                                                 |
| `GET /customers/:id/ledger`                                      | `customer.view`                                                                                                                 |
| `POST /customers` (quick create, body has **no** `phones` array) | `pos.sale.create` **OR** `customer.manage` (A-209). If the user lacks both → `403 FORBIDDEN { permission: 'customer.manage' }`. |
| `POST /customers` (full create, body has a `phones` **array**)   | `customer.manage`                                                                                                               |
| `PATCH /customers/:id`                                           | `customer.manage`                                                                                                               |
| `POST /customers/:id/payments`                                   | `pos.drawer.open` **OR** `customer.manage` (A-241). If neither → `403 FORBIDDEN { permission: 'customer.manage' }`.             |

Seeded roles (for tests, see P1-12): Owner = all; Manager = all except `settings.manage`; Cashier = `pos.sale.create`, `pos.drawer.open`, `customer.view`, `customer.manage`, …; Waiter = `pos.sale.create`, `customer.view`, … (**no** `customer.manage`, **no** `pos.drawer.open`); Kitchen = `kot.view`, `kot.manage`, `inventory.view` (no customer permissions).

> Permission checks happen **before** the 404 lookup and before body validation (the mock calls `requirePermission` first). Keep that order so the error codes in §8 match.

---

## 3. Data model (Prisma)

```prisma
enum CustomerType {
  RETAIL
  REGULAR
  CORPORATE
}

enum CustomerLedgerKind {
  OPENING       // balance brought forward from the previous system (seed / migration only)
  CREDIT_SALE   // + order paid with method CREDIT
  RETURN        // − return refunded to CREDIT
  VOID          // − credit sale voided
  PAYMENT       // − money received on account (this module)
}

enum CustomerPaymentMethod {
  CASH
  CARD
  BANK_TRANSFER
}

model Customer {
  id              String       @id            // cus_<ulid>
  tenantId        String
  name            String                       // trimmed, 2..80
  type            CustomerType @default(RETAIL)
  address         String?                      // trimmed, ≤200; never stored as ""
  deliveryAddress String?                      // trimmed, ≤200; never stored as ""
  notes           String?                      // trimmed, ≤500; never stored as ""
  outstandingMinor Int         @default(0)     // unpaid credit, minor units, never < 0
  lastOrderAt     DateTime?    @db.Timestamptz(3)
  createdAt       DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt       DateTime     @updatedAt      @db.Timestamptz(3)

  phones          CustomerPhone[]
  payments        CustomerPayment[]
  ledger          CustomerLedgerEntry[]

  @@index([tenantId, name])
  @@index([tenantId, outstandingMinor])
  @@index([tenantId, lastOrderAt])
  @@index([tenantId, type])
}

/// One row per phone number. A number belongs to ONE customer per tenant (A-208, A-238).
model CustomerPhone {
  id         String   @id                     // cph_<ulid>
  tenantId   String
  customerId String
  number     String                            // E.164, e.g. +94771234567
  label      String?                           // trimmed, ≤20; omitted when blank
  primary    Boolean
  position   Int                               // 0 = primary; then input order
  customer   Customer @relation(fields: [customerId], references: [id], onDelete: Cascade)

  @@unique([tenantId, number])                 // DB-level guarantee of the uniqueness rule
  @@index([customerId, position])
}

/// Money received on account (CUS-005). Immutable.
model CustomerPayment {
  id          String                @id        // cpy_<ulid>
  tenantId    String
  customerId  String
  number      String                           // PAY-000001 (per tenant)
  amountMinor Int                              // > 0
  method      CustomerPaymentMethod
  reference   String?                          // ≤40; required for BANK_TRANSFER
  note        String?                          // ≤200
  locationId  String?                          // X-Location-Id at the time, or null
  receivedBy  String                           // user displayName (snapshot)
  receivedByUserId String
  at          DateTime              @default(now()) @db.Timestamptz(3)
  customer    Customer              @relation(fields: [customerId], references: [id])

  @@unique([tenantId, number])
  @@index([tenantId, customerId, at])
}

/// RECOMMENDATION (see §9.3): an append-only account ledger written in the same transaction
/// as every change to `Customer.outstandingMinor`. The mock derives these lines from orders
/// and payments on every read; persisting them gives identical output and O(1) reads.
model CustomerLedgerEntry {
  id          String             @id           // cle_<ulid>
  seq         BigInt             @default(autoincrement()) // tie-break for equal `at`
  tenantId    String
  customerId  String
  kind        CustomerLedgerKind
  reference   String                           // order number, return number, PAY-…, or "Brought forward"
  orderId     String?
  returnId    String?
  paymentId   String?
  locationId  String?
  amountMinor Int                              // signed: + adds to what they owe, − reduces it
  by          String?                          // display name of who did it (null for OPENING)
  at          DateTime           @db.Timestamptz(3)
  customer    Customer           @relation(fields: [customerId], references: [id])

  @@index([tenantId, customerId, at, seq])
  @@unique([tenantId, kind, orderId])          // at most one CREDIT_SALE / VOID per order (nulls allowed)
}
```

Field notes:

| Field                                        | Notes                                                                                                                                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Customer.outstanding` (API)                 | `Money { amount: outstandingMinor, currency: tenant.currency }`. Clamped: every update does `max(0, current + delta)` (mock `updateCustomerBalance`).                                  |
| `Customer.lastOrderAt`                       | Set by the orders module on **every** paid order that has this customer (`= order.paidAt`), and also on a CREDIT sale balance increase (`= now`) (A-242). This module never writes it. |
| `Customer.phones` (API)                      | Array ordered **primary first**, then input order (`cleanPhones`). `label` key omitted when blank.                                                                                     |
| `address` / `deliveryAddress` / `notes`      | Key **omitted** from JSON when null. A blank/whitespace-only string in a request **clears** the field (A-238).                                                                         |
| `CustomerPhone.@@unique([tenantId, number])` | Enforces A-208. Still pre-check in the service so the 409 can name the owner (P2002 alone can't).                                                                                      |
| `currency`                                   | Not stored on customer rows; always the tenant currency (A-108 / P1-01 §10).                                                                                                           |

Response types (verbatim, `fe-reference/types/customer.ts`):

```ts
export type CustomerType = 'RETAIL' | 'REGULAR' | 'CORPORATE';

export interface CustomerPhone {
  /** E.164, e.g. +94771234567. */
  number: string;
  label?: string;
  primary: boolean;
}

export interface Customer {
  id: CustomerId;
  tenantId: TenantId;
  name: string;
  type: CustomerType;
  phones: CustomerPhone[];
  address?: string;
  deliveryAddress?: string;
  notes?: string;
  /** Unpaid credit sales. */
  outstanding: Money;
  lastOrderAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}
```

> Note: the mock's `Customer` JSON **includes `tenantId`** (the record is returned as stored). Keep returning it.

---

## 4. Endpoints

Summary (7 endpoints):

| #   | Method & path                         | Purpose                                    |
| --- | ------------------------------------- | ------------------------------------------ |
| 4.1 | `GET /api/v1/customers`               | CUS-001 list / POS-003 phone lookup        |
| 4.2 | `GET /api/v1/customers/:id`           | CUS-003 detail + stats                     |
| 4.3 | `GET /api/v1/customers/:id/orders`    | CUS-004 orders at every location           |
| 4.4 | `GET /api/v1/customers/:id/ledger`    | CUS-005 statement                          |
| 4.5 | `POST /api/v1/customers`              | POS-003 quick create / CUS-002 full create |
| 4.6 | `PATCH /api/v1/customers/:id`         | CUS-002 edit                               |
| 4.7 | `POST /api/v1/customers/:id/payments` | CUS-005 receive payment on account         |

(7 routes; `POST /customers` has two body variants.)

### Phone normalisation (used by 4.1, 4.5, 4.6)

The server **must** normalise phone input itself — the FE passes raw text (tests send `'078 555 1234'`, `'771234567'`, `'+94 77 123 4567'` straight to the API). Port `normalizePhone` from `fe-reference/utils/phone.ts` **verbatim**:

```ts
const DEFAULT_COUNTRY = '94';
/** Normalize to E.164, or null if it isn't a plausible phone number. */
export function normalizePhone(input: string): string | null {
  const raw = input.trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  let e164: string;
  if (raw.startsWith('+') || raw.startsWith('00')) {
    e164 = `+${raw.startsWith('00') ? digits.slice(2) : digits}`;
  } else if (digits.startsWith(DEFAULT_COUNTRY) && digits.length === 11) {
    e164 = `+${digits}`;
  } else if (digits.startsWith('0') && digits.length === 10) {
    e164 = `+${DEFAULT_COUNTRY}${digits.slice(1)}`;
  } else if (digits.length === 9 && !digits.startsWith('0')) {
    e164 = `+${DEFAULT_COUNTRY}${digits}`;
  } else {
    return null;
  }
  const national = e164.slice(1);
  if (national.length < 8 || national.length > 15) return null;
  if (national.startsWith(DEFAULT_COUNTRY) && national.length !== 11) return null;
  return e164;
}
```

> **Note:** P1-01 §10 says "Sri Lankan input normalisation is client-side; server validates E.164". For **customers** that is not true: the server normalises (mock `phoneSchema` transforms server-side, and the FE sends raw text). **Decision for backend:** normalise server-side for customers; update P1-01 §10 accordingly.

> **Phase 1:** "and suppliers" dropped from the decision above — suppliers (purchasing) are not in Phase 1.

Phone validation for a field (zod `phoneSchema`): trim → if empty → `validation.phoneRequired`; else `normalizePhone(value)`; if `null` → `validation.phoneInvalid`; otherwise the value **becomes** the E.164 string.

Phone digit search helper (port of `phoneMatches`):

```ts
/** "077 110 0105", "0771100105" and "94771100105" all find +94771100105. Needs 3+ digits. */
export const phoneMatches = (e164: string, digits: string | undefined) =>
  !!digits && digits.length >= 3 && (e164.includes(digits) || `0${e164.slice(3)}`.includes(digits));
```

---

### 4.1 `GET /api/v1/customers`

- Guards: `JwtAuthGuard`; `@RequirePermission('customer.view')`. No feature, no `@RequireLocation()`.
- Headers: `Authorization` (required), `X-Location-Id` (optional), `Accept-Language`.

Query params (`CustomerListParams`):

| Param      | Type                           | Default | Rule                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ------------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page`     | int ≥1                         | 1       | standard (P1-01 §9)                                                                                                                                                                                                                                                                                                                                              |
| `pageSize` | int 1..100                     | 25      | standard, clamped to 100                                                                                                                                                                                                                                                                                                                                         |
| `phone`    | string                         | —       | **Exact lookup mode.** Normalise with `normalizePhone`. If it normalises → items = customers having a phone with exactly that E.164 number. If it doesn't normalise (e.g. `'12'`) → `items: []`, `total: 0` (**not** a 400). When `phone` is present, `search`, `type`, `owes` and `sort` are **ignored** and no sort is applied (mock returns insertion order). |
| `search`   | string                         | —       | Trim + lowercase → `q`; `digits = q.replace(/\D/g,'')`. Match if `name.toLowerCase().includes(q)` **or** any phone `phoneMatches(number, digits)`.                                                                                                                                                                                                               |
| `type`     | `RETAIL\|REGULAR\|CORPORATE`   | —       | Exact match. Mock: an unknown value simply matches nothing.                                                                                                                                                                                                                                                                                                      |
| `owes`     | `"true"`                       | —       | Only `"true"` filters (`outstanding > 0`); any other value = no filter.                                                                                                                                                                                                                                                                                          |
| `sort`     | `name\|lastOrder\|outstanding` | `name`  | `name`: `name` asc (locale compare). `lastOrder`: `lastOrderAt` **desc**, nulls last (`(b ?? '') vs (a ?? '')`), tie → name asc. `outstanding`: `outstanding` desc, tie → name asc. Any other value → name asc.                                                                                                                                                  |

Filters combine with AND. Tenant scoping: only `tenantId = ctx.tenant.id`.

Response `200` — `CustomerListResponse`:

```ts
export interface CustomerListResponse extends Paginated<Customer> {
  summary: { totalOutstanding: Money; owingCount: number };
}
```

`summary` is **tenant-wide and ignores every filter** (including `phone`): `owing = all tenant customers with outstanding > 0`; `totalOutstanding = Σ owing.outstanding`, `owingCount = owing.length`.

```json
{
  "items": [
    {
      "id": "cus_09",
      "tenantId": "ten_01PILOT",
      "name": "Colombo Tech Park Canteen",
      "type": "CORPORATE",
      "phones": [{ "number": "+94119012345", "primary": true }],
      "address": "Trace Expert City, Colombo 10",
      "outstanding": { "amount": 1875000, "currency": "LKR" },
      "lastOrderAt": "2026-10-10T06:12:00.000Z",
      "createdAt": "2026-09-01T00:00:00.000Z",
      "updatedAt": "2026-09-01T00:00:00.000Z"
    }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 3,
  "summary": { "totalOutstanding": { "amount": 2210000, "currency": "LKR" }, "owingCount": 3 }
}
```

Errors:

| Code                   | HTTP | When                                           |
| ---------------------- | ---- | ---------------------------------------------- |
| `UNAUTHENTICATED`      | 401  | no/invalid token                               |
| `LOCATION_NOT_ALLOWED` | 403  | bad `X-Location-Id`                            |
| `FORBIDDEN`            | 403  | missing `customer.view` (`details.permission`) |

Side effects: none. Transaction: read-only.

Implementation note: for `search` with digits, a SQL approach is: `EXISTS (SELECT 1 FROM "CustomerPhone" p WHERE p."customerId" = c.id AND (p.number LIKE '%'||$digits||'%' OR ('0'||substr(p.number,4)) LIKE '%'||$digits||'%'))` only when `length(digits) >= 3`, OR `lower(c.name) LIKE '%'||$q||'%'`. Escape `%`/`_` in user input.

---

### 4.2 `GET /api/v1/customers/:id`

- Guards: `@RequirePermission('customer.view')`.
- Path: `id` — customer id. Another tenant's id → `404 NOT_FOUND` ("Customer not found").

Response `200` — `CustomerDetail`:

```ts
export interface CustomerDetail extends Customer {
  stats: {
    /** Paid orders (voided excluded). */
    orderCount: number;
    /** Paid totals minus returns. */
    totalSpent: Money;
    averageOrder: Money;
    lastOrderAt: IsoDateTime | null;
  };
}
```

Stats algorithm (port of `detailOf`, A-239) over **all locations**:

```ts
const orders = orders where tenantId = ctx.tenant.id AND customer.id = customer.id,
               sorted by (paidAt ?? createdAt) DESC;
const paid = orders.filter(o => o.status === 'PAID');          // VOIDED, OPEN, HELD, CANCELLED… excluded
const spent = Σ over paid: o.totals.total.amount − Σ(o.returns[].amount.amount);
stats = {
  orderCount: paid.length,
  totalSpent: money(spent),
  averageOrder: money(paid.length ? Math.round(spent / paid.length) : 0),   // JS Math.round (half up for positives)
  lastOrderAt: paid[0]?.paidAt ?? customer.lastOrderAt,
};
```

```json
{
  "id": "cus_01",
  "tenantId": "ten_01PILOT",
  "name": "Nimal Perera",
  "type": "REGULAR",
  "phones": [{ "number": "+94771234567", "primary": true }],
  "address": "12 Galle Road, Colombo 03",
  "outstanding": { "amount": 250000, "currency": "LKR" },
  "lastOrderAt": "2026-10-12T07:30:00.000Z",
  "createdAt": "2026-09-01T00:00:00.000Z",
  "updatedAt": "2026-09-01T00:00:00.000Z",
  "stats": {
    "orderCount": 3,
    "totalSpent": { "amount": 412500, "currency": "LKR" },
    "averageOrder": { "amount": 137500, "currency": "LKR" },
    "lastOrderAt": "2026-10-12T07:30:00.000Z"
  }
}
```

Errors: 401; 403 `FORBIDDEN {permission:'customer.view'}`; 404 `NOT_FOUND`.

Side effects: none.

---

### 4.3 `GET /api/v1/customers/:id/orders`

- Guards: `@RequirePermission('customer.view')`. **Not** location-scoped: returns orders from **every** location of the tenant (A-237, A-239), regardless of the user's allowed locations (mock does not filter by `ctx.me.locations`).
  - **Decision for backend:** the mock shows orders at locations the user may not access. Keep this (the FE opens a read-only view) unless product decides otherwise.

Query params (`CustomerOrderListParams`):

| Param              | Type                      | Rule                               |
| ------------------ | ------------------------- | ---------------------------------- |
| `page`, `pageSize` | int                       | standard                           |
| `status`           | `OrderStatus` (see P1-04) | exact match; absent = all statuses |

Sort: `(paidAt ?? createdAt)` **desc**.

Response `200` — `Paginated<Order>` (the full `Order` type from P1-04, without `tenantId` — the mock strips it).

Errors: 401; 403 `FORBIDDEN`; 404 `NOT_FOUND` (customer).

Side effects: none.

---

### 4.4 `GET /api/v1/customers/:id/ledger`

- Guards: `@RequirePermission('customer.view')`.
- **Not paginated** — returns a plain array, oldest first.

Response `200` — `CustomerLedgerEntry[]`:

```ts
export type CustomerLedgerKind = 'OPENING' | 'CREDIT_SALE' | 'RETURN' | 'VOID' | 'PAYMENT';

/** CUS-005 statement line: + adds to what they owe, − reduces it. */
export interface CustomerLedgerEntry {
  id: string;
  at: IsoDateTime;
  kind: CustomerLedgerKind;
  /** Invoice, return or payment number. */
  reference: string;
  orderId: string | null;
  locationId: LocationId | null;
  amount: Money;
  /** Balance after this entry. */
  balance: Money;
  by: string | null;
}
```

Ledger line sources (A-240, port of `ledgerOf`):

| Kind          | Source                                                                          | `at`                                      | `reference`                              | `orderId` / `locationId`      | `amount` (signed)       | `by`                               |
| ------------- | ------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------- | ----------------------------- | ----------------------- | ---------------------------------- |
| `OPENING`     | opening balance brought forward (seed/migration)                                | opening date                              | `"Brought forward"`                      | `null` / `null`               | `+opening`              | `null`                             |
| `CREDIT_SALE` | each order of the customer having a payment `kind='SALE'` and `method='CREDIT'` | `order.paidAt ?? creditPayment.createdAt` | `order.number`                           | order id / order location     | `+creditPayment.amount` | `creditPayment.createdBy`          |
| `RETURN`      | each return of such an order with `refundMethod='CREDIT'`                       | `return.createdAt`                        | `return.number` (e.g. `RTN-MAIN-000003`) | order id / order location     | `−return.amount`        | `return.createdBy`                 |
| `VOID`        | such an order with `status='VOIDED'` and a `cancellation`                       | `cancellation.at`                         | `order.number`                           | order id / order location     | `−creditPayment.amount` | `cancellation.approvedBy.fullName` |
| `PAYMENT`     | each `CustomerPayment`                                                          | `payment.at`                              | `payment.number` (`PAY-…`)               | `null` / `payment.locationId` | `−payment.amount`       | `payment.receivedBy`               |

Running balance: sort all lines by `at` ascending (ties: insertion order — use `seq`), then

```ts
let balance = 0;
for (const e of lines) {
  balance = Math.max(0, balance + e.amountMinor);
  e.balance = money(balance);
}
```

The final `balance` equals `Customer.outstanding` (tested invariant). Empty array when the customer never had credit.

```json
[
  {
    "id": "cle_01",
    "at": "2026-08-01T02:30:00.000Z",
    "kind": "OPENING",
    "reference": "Brought forward",
    "orderId": null,
    "locationId": null,
    "amount": { "amount": 1500000, "currency": "LKR" },
    "balance": { "amount": 1500000, "currency": "LKR" },
    "by": null
  },
  {
    "id": "cle_02",
    "at": "2026-10-10T06:12:00.000Z",
    "kind": "CREDIT_SALE",
    "reference": "OLD-MAIN-000004",
    "orderId": "ord_x1",
    "locationId": "loc_01MAIN",
    "amount": { "amount": 187500, "currency": "LKR" },
    "balance": { "amount": 1687500, "currency": "LKR" },
    "by": "Fathima Rizvi"
  },
  {
    "id": "cpy_01",
    "at": "2026-10-15T08:00:00.000Z",
    "kind": "PAYMENT",
    "reference": "PAY-000001",
    "orderId": null,
    "locationId": "loc_01MAIN",
    "amount": { "amount": -100000, "currency": "LKR" },
    "balance": { "amount": 1587500, "currency": "LKR" },
    "by": "Fathima Rizvi"
  }
]
```

`id` values: the mock synthesises `opening_<customerId>`, `sale_<orderId>`, `return_<returnId>`, `void_<orderId>` and the payment id. The FE treats `id` as an opaque React key — any unique string is fine (use the `CustomerLedgerEntry.id`).

Errors: 401; 403 `FORBIDDEN`; 404 `NOT_FOUND`.

---

### 4.5 `POST /api/v1/customers`

Two variants, chosen by the **raw** body (before validation): `full = Array.isArray(body.phones)`.

- Guards: JWT. Permission (custom, in the handler or a dedicated guard):
  ```ts
  if (full || !ctx.permissions.has('pos.sale.create')) requirePermission('customer.manage');
  ```
  i.e. full create → `customer.manage`; quick create → `pos.sale.create` or `customer.manage`.
- Headers: `Authorization`; `X-Location-Id` optional.

Request body (verbatim):

```ts
/**
 * POS-003 quick create sends `phone`; CUS-002 sends the full record with `phones`
 * (exactly one primary).
 */
export interface CreateCustomerRequest {
  name: string;
  phone?: string;
  phones?: CustomerPhoneInput[];
  type?: CustomerType;
  address?: string;
  deliveryAddress?: string;
  notes?: string;
}
export interface CustomerPhoneInput {
  number: string;
  label?: string;
  primary: boolean;
}
```

#### Variant A — quick create (`quickCustomerSchema`, A-209)

| Field                       | Rule                                                                        | i18n key on failure                                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                      | string, trim, length 2..80                                                  | `<2` → `validation.nameMin`; `>80` → `validation.nameMax`                                                                                         |
| `phone`                     | required string; trim; non-empty; `normalizePhone` ≠ null → stored as E.164 | empty → `validation.phoneRequired`; unparseable → `validation.phoneInvalid`; missing/not a string → `validation.invalid` (zod default; no FE key) |
| `type`                      | optional enum `RETAIL\|REGULAR\|CORPORATE`; default `RETAIL`                | `validation.invalid`                                                                                                                              |
| `address`                   | optional string, trim, ≤200                                                 | `validation.invalid` (no FE key)                                                                                                                  |
| `notes`                     | optional string, trim, ≤500                                                 | `validation.invalid` (no FE key)                                                                                                                  |
| `deliveryAddress`, `phones` | not part of the quick schema → stripped/ignored                             | —                                                                                                                                                 |

All field errors are reported together, e.g. `{ name: 'validation.nameMin', phone: 'validation.phoneInvalid' }` for `{ name: 'X', phone: '123' }`.

#### Variant B — full create (`customerFormSchema`, A-238)

| Field                               | Rule                                              | i18n key                                                                         |
| ----------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------- |
| `name`                              | trim, 2..80                                       | `validation.nameMin` / `validation.nameMax`                                      |
| `type`                              | **required** enum                                 | `validation.invalid`                                                             |
| `phones`                            | array, **1..5** items (`MAX_CUSTOMER_PHONES = 5`) | `<1` → `phones: validation.phoneRequired`; `>5` → `phones: validation.phonesMax` |
| `phones[i].number`                  | phone rule above (normalised to E.164)            | `phones.<i>.number: validation.phoneRequired \| validation.phoneInvalid`         |
| `phones[i].label`                   | optional, trim, ≤20                               | `validation.invalid`                                                             |
| `phones[i].primary`                 | boolean, required                                 | `validation.invalid`                                                             |
| exactly one primary                 | `phones.filter(p => p.primary).length === 1`      | `phones: validation.onePrimary` (path = the array itself)                        |
| no duplicates (after normalisation) | each later duplicate                              | `phones.<i>.number: validation.phoneDuplicate`                                   |
| `address`, `deliveryAddress`        | optional, trim, ≤200                              | `validation.invalid`                                                             |
| `notes`                             | optional, trim, ≤500                              | `validation.invalid`                                                             |
| `phone`                             | ignored in this variant                           | —                                                                                |

#### Processing (both variants), in order

1. Permission (above).
2. Validate body → `400 VALIDATION_FAILED { fieldErrors }`.
3. **Phone ownership** (A-208): for each phone (quick: `phone`; full: `phones[i]` in order), if **any** customer of the tenant already has that number → `409 CONFLICT` with
   ```json
   {
     "customerId": "cus_01",
     "customerName": "Nimal Perera",
     "phone": "+94771234567",
     "fieldErrors": { "phone": "validation.phoneTaken" }
   }
   ```
   Field key: quick → `phone`; full → `phones.<i>.number`. Stop at the first clash. (No `reason` key in the mock's details. **Decision for backend:** you may add `reason: 'PHONE_TAKEN'`; the FE only reads `customerId`, `customerName`, `fieldErrors`.)
4. Build the customer:
   - `type`: quick → `input.type ?? 'RETAIL'`; full → `input.type`.
   - `phones`: quick → `[{ number, primary: true }]`; full → `cleanPhones(input.phones)` = primary first (stable), label kept only if non-blank after trim.
   - Text fields: for each of `address`, `deliveryAddress` (full only), `notes`: if provided and non-blank after trim → store trimmed; if blank → leave unset (key omitted in response).
   - `outstanding = 0`, `lastOrderAt = null`, `createdAt = updatedAt = now`.
5. Insert `Customer` + `CustomerPhone` rows (position 0..n).
6. Audit (P1-02): `action: 'customer.create'`, `entity: 'customer'`, `entityId: id`, `entityLabel: name`, `before: null`, `after: <Customer JSON>`.

Response `201` — `Customer`:

```json
{
  "id": "cus_01JAB…",
  "tenantId": "ten_01PILOT",
  "name": "Janani R",
  "type": "RETAIL",
  "phones": [{ "number": "+94785551234", "primary": true }],
  "outstanding": { "amount": 0, "currency": "LKR" },
  "lastOrderAt": null,
  "createdAt": "2026-10-15T08:30:00.000Z",
  "updatedAt": "2026-10-15T08:30:00.000Z"
}
```

Errors:

| Code                | HTTP | details                                            | When                                                                                                        |
| ------------------- | ---- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `UNAUTHENTICATED`   | 401  | —                                                  |                                                                                                             |
| `FORBIDDEN`         | 403  | `{ permission: 'customer.manage' }`                | full create without `customer.manage`; quick create without `pos.sale.create` and without `customer.manage` |
| `VALIDATION_FAILED` | 400  | `{ fieldErrors }`                                  | §4.5 rules                                                                                                  |
| `CONFLICT`          | 409  | `{ customerId, customerName, phone, fieldErrors }` | phone belongs to another customer                                                                           |

Transaction: one tx — phone pre-check (`SELECT … FROM CustomerPhone WHERE tenantId=$1 AND number = ANY($2)`), inserts, audit. Map a racing `P2002` on `CustomerPhone(tenantId, number)` to the same 409 (re-query the owner).

---

### 4.6 `PATCH /api/v1/customers/:id`

- Guards: `@RequirePermission('customer.manage')` (checked **before** the 404 lookup).

Request body — `UpdateCustomerRequest = Partial<CreateCustomerRequest>`; validation = `customerUpdateSchema` = every field of the full form **optional**, plus a legacy `phone`:

| Field                        | Rule (when present)                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `name`                       | trim, 2..80 (`validation.nameMin` / `validation.nameMax`)                           |
| `type`                       | enum                                                                                |
| `phones`                     | the full `phones` rules (1..5, exactly one primary, no duplicates, each normalised) |
| `phone`                      | single phone (legacy quick edit), normalised                                        |
| `address`, `deliveryAddress` | trim, ≤200                                                                          |
| `notes`                      | trim, ≤500                                                                          |

Processing:

1. Find customer (404).
2. Validate (400).
3. Phones:
   - If `phones` given: for each `i`, ownership check excluding this customer (`409` with field `phones.<i>.number`); `nextPhones = cleanPhones(phones)` — **replaces** the whole list (numbers dropped are freed for other customers).
   - Else if `phone` given: ownership check excluding this customer (field `phone`); `nextPhones = [{ number: phone, primary: true }, ...existing.filter(x => x.number !== phone).map(x => ({ ...x, primary: false }))]`. (Note: this can produce 6 phones if the customer had 5 — the mock does not cap it. **Decision for backend:** keep as is or cap at 5 with `validation.phonesMax`.)
   - Else unchanged.
4. Other fields: `name`, `type` replaced when present.
5. Text fields (`address`, `deliveryAddress`, `notes`): **absent** → unchanged; present and blank → **cleared** (set null; key omitted in JSON); present and non-blank → trimmed value.
6. `updatedAt = now`.
7. Audit: `action: 'customer.update'`, `entity: 'customer'`, `entityId`, `entityLabel: updated.name`, `before: <old Customer>`, `after: <new Customer>`.

Response `200` — the updated `Customer`.

Errors: 401; 403 `FORBIDDEN { permission: 'customer.manage' }`; 404 `NOT_FOUND`; 400 `VALIDATION_FAILED`; 409 `CONFLICT { customerId, customerName, phone, fieldErrors }`.

Transaction: one tx. Replace phones with `deleteMany` + `createMany` (unique constraint is checked at statement end — delete first).

---

### 4.7 `POST /api/v1/customers/:id/payments`

Receive money against the customer's account (A-241). **Not** a sensitive (PIN) action.

- Guards: JWT. Permission: `pos.drawer.open` **or** `customer.manage` (else `403 FORBIDDEN { permission: 'customer.manage' }`). Checked before the 404 lookup and before validation.
- Headers: `X-Location-Id` optional — becomes `payment.locationId` (null when absent).

Request body (verbatim):

```ts
export type CustomerPaymentMethod = 'CASH' | 'CARD' | 'BANK_TRANSFER';

export interface ReceiveCustomerPaymentRequest {
  amount: Money;
  method: CustomerPaymentMethod;
  reference?: string;
  note?: string;
}
```

Validation (`receiveCustomerPaymentSchema`):

| Field             | Rule                                                            | i18n key                                   |
| ----------------- | --------------------------------------------------------------- | ------------------------------------------ |
| `amount.amount`   | integer, > 0                                                    | `amount.amount: validation.amountPositive` |
| `amount.currency` | string length 3                                                 | `validation.invalid`                       |
| `method`          | enum `CASH\|CARD\|BANK_TRANSFER`                                | `validation.invalid`                       |
| `reference`       | optional, trim, ≤40; **required when `method = BANK_TRANSFER`** | `reference: validation.referenceRequired`  |
| `note`            | optional, trim, ≤200                                            | `validation.invalid`                       |

> `amount.currency` is not compared with the tenant currency by the mock; the payment is stored in tenant currency. **Decision for backend:** reject a mismatching currency with `VALIDATION_FAILED { fieldErrors: { 'amount.currency': 'validation.invalid' } }` — the FE always sends the tenant currency, so this is safe.

Processing (order matters):

1. Permission.
2. Find customer (404).
3. Validate body (400).
4. Payment method must be enabled for the tenant (SET-006, A-305: CASH is always on; CARD and BANK_TRANSFER can be turned off — see P1-10 payment methods) → else `400 VALIDATION_FAILED { fieldErrors: { method: 'validation.methodOff' } }`.
5. `amount.amount > customer.outstanding` → `400 VALIDATION_FAILED { fieldErrors: { amount: 'validation.amountTooHigh' } }`. (Equal is allowed — settles the account.)
6. Lock the customer row (`SELECT … FOR UPDATE`) — do steps 5–9 under the lock to avoid two cashiers over-collecting.
7. `number = DocumentNumberService.next(tx, { scope: 'TENANT', key: 'PAY', format: 'PAY-{000000}' })` → `PAY-000001`, per tenant.
8. Insert `CustomerPayment { amount, method, reference?, note?, locationId: ctx.currentLocation?.id ?? null, receivedBy: ctx.user.displayName, at: now }`.
9. `Customer.outstanding -= amount`, `updatedAt = at`. Insert ledger entry `PAYMENT` (if the ledger table is used).
10. Audit: `action: 'customer.payment'`, `entity: 'customer'`, `entityId: customer.id`,
    `entityLabel: `${payment.number} · ${customer.name} · ${method.replace('_', ' ')} · ${formatMoney(amount)}`` (e.g. `PAY-000002 · Nimal Perera · BANK TRANSFER · LKR 1,500.00`),
    `before: { outstanding: <Money before> }`, `after: { outstanding: <Money after> }`.

Response `200` — `ReceiveCustomerPaymentResponse` (mock returns 200, not 201):

```ts
export interface CustomerPayment {
  id: string;
  customerId: CustomerId;
  number: string;
  amount: Money;
  method: CustomerPaymentMethod;
  reference?: string;
  note?: string;
  locationId: LocationId | null;
  receivedBy: string;
  at: IsoDateTime;
}
export interface ReceiveCustomerPaymentResponse {
  payment: CustomerPayment;
  customer: Customer;
}
```

```json
{
  "payment": {
    "id": "cpy_01JAB…",
    "customerId": "cus_01",
    "number": "PAY-000001",
    "amount": { "amount": 100000, "currency": "LKR" },
    "method": "CASH",
    "locationId": "loc_01MAIN",
    "receivedBy": "Fathima Rizvi",
    "at": "2026-10-15T08:31:00.000Z"
  },
  "customer": {
    "id": "cus_01",
    "tenantId": "ten_01PILOT",
    "name": "Nimal Perera",
    "type": "REGULAR",
    "phones": [{ "number": "+94771234567", "primary": true }],
    "address": "12 Galle Road, Colombo 03",
    "outstanding": { "amount": 150000, "currency": "LKR" },
    "lastOrderAt": "2026-09-20T07:30:00.000Z",
    "createdAt": "2026-09-01T00:00:00.000Z",
    "updatedAt": "2026-10-15T08:31:00.000Z"
  }
}
```

`reference` / `note` keys omitted when not given.

Errors:

| Code                | HTTP | details                                                 | When                                                          |
| ------------------- | ---- | ------------------------------------------------------- | ------------------------------------------------------------- |
| `FORBIDDEN`         | 403  | `{ permission: 'customer.manage' }`                     | neither `pos.drawer.open` nor `customer.manage` (e.g. waiter) |
| `NOT_FOUND`         | 404  | —                                                       | unknown / other tenant customer                               |
| `VALIDATION_FAILED` | 400  | `fieldErrors.amount.amount = validation.amountPositive` | amount ≤ 0 or not integer                                     |
| `VALIDATION_FAILED` | 400  | `fieldErrors.reference = validation.referenceRequired`  | bank transfer without reference                               |
| `VALIDATION_FAILED` | 400  | `fieldErrors.method = validation.methodOff`             | method disabled in settings                                   |
| `VALIDATION_FAILED` | 400  | `fieldErrors.amount = validation.amountTooHigh`         | amount > outstanding                                          |

Transaction: one tx (lock, number, payment, customer update, ledger entry, audit). Recommended: accept `Idempotency-Key` (P1-01 §12).

---

## 5. Business rules

1. **Tenant-wide** customers; no location ownership. Stats, order history and balances cover every location (A-237).
2. **Phone identity** (A-208): phones are stored in E.164; input in any common Sri Lankan format (`077…`, `77…`, `94…`, `+94 …`, `0094…`) is normalised by `normalizePhone`. Other countries must be entered with `+`/`00`.
3. **One number → one customer per tenant** (A-208, A-238). A clash returns 409 naming the owner (`customerId`, `customerName`). Dropping a number on edit frees it.
4. **1–5 phones, exactly one primary, no duplicates** (A-238). Responses list the primary first.
5. **Quick create** needs only name + phone (+ optional type/address/notes), defaults type `RETAIL`, and is open to sellers (`pos.sale.create`) as well as `customer.manage` (A-209). The **full form** (body with `phones` array) and **all edits** need `customer.manage`.
6. **Blank text clears**: a blank `address`/`deliveryAddress`/`notes` clears the field; "deliver to the same address" = empty `deliveryAddress`, deliveries then fall back to `address` (A-238, A-236).
7. **Outstanding balance** (`outstanding`) = unpaid credit. Changes only through:
   - `+ total` when an order is paid with method `CREDIT` (needs a customer — P1-04, A-221);
   - `− refund amount` when a return of a CREDIT sale is refunded to the original method (P1-04, A-224);
   - `− credit payment amount` when a CREDIT sale is voided (P1-04);
   - `− amount` when a payment is received (this module).
     Every change clamps at 0 (`max(0, …)`).
8. **Statement** (A-240): OPENING, CREDIT_SALE, RETURN, VOID, PAYMENT lines, oldest first, running balance clamped at 0, final balance = `outstanding`. Seeded balances not explained by seeded credit sales appear as `OPENING` "Brought forward".
9. **Payments on account** (A-241): CASH, CARD, or BANK_TRANSFER (reference required); never more than owed; method must be enabled (A-305); numbered `PAY-000001` per tenant; recorded against the current location (or null); audited as `customer.payment`. Waiters can view balances but not take money.
10. **Stats** (A-239): only `PAID` orders count; voided are excluded; `totalSpent` is net of returns; `averageOrder = round(totalSpent / orderCount)`.
11. **Last order date** is updated by every paid sale of the customer (A-242) — written by the orders module.
12. **No delete endpoint** for customers. **No credit limit** for POS customers (A-241).

> **Phase 1:** the source's aside about wholesale-shop credit limits (A-268) is removed — wholesale is not in Phase 1.

13. Customers of another tenant are invisible: any access → 404.

---

## 6. State machines

Customers have no lifecycle status. The only stateful value is the account balance:

```mermaid
stateDiagram-v2
    [*] --> Settled: create (outstanding = 0)
    Settled --> Owing: CREDIT sale paid (+total)
    Owing --> Owing: CREDIT sale (+) / credit return (−) / void (−) / payment (−) with remainder > 0
    Owing --> Settled: payment or return/void brings outstanding to 0
```

| From    | Event                          | To              | Guard / error                                                               |
| ------- | ------------------------------ | --------------- | --------------------------------------------------------------------------- |
| any     | credit sale paid               | Owing           | (P1-04)                                                                     |
| Owing   | payment `amount ≤ outstanding` | Owing / Settled | `amount > outstanding` → 400 `validation.amountTooHigh`                     |
| Settled | payment                        | —               | outstanding = 0 → any positive amount fails with `validation.amountTooHigh` |

---

## 7. Sensitive actions used

None in this module. Receiving a payment is **not** PIN-protected; it is permission-gated and audited (A-241). (Credit returns/voids that change the balance are sensitive actions of the orders module: `pos.return`, `pos.invoice.void`.)

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/customers.test.ts`)

Seed (see P1-12): tenant `ten_01PILOT` has 10 customers `cus_01…cus_10`; `cus_01` Nimal Perera (`+94771234567`, REGULAR, owes Rs 2,500 = 250000); `cus_02` Kavitha Sivakumar (`+94772345678` primary, `+94112345678` label Home, REGULAR, most recent order); `cus_04` Anjali Kumari owes 85000; `cus_09` Colombo Tech Park Canteen (CORPORATE, owes 1875000, opening balance + 2 seeded credit sales). Tenant `ten_02GROCERY` has `cus_21` Nimal Perera with the **same** number `+94771234567` (uniqueness is per tenant). Users: `cashier@pilot.demo` (Fathima Rizvi, Main), `waiter@pilot.demo`, `kitchen@pilot.demo`, `manager@pilot.demo`, `owner@pilot.demo`, `owner@grocery.demo`. Manager PIN `2222`.

### POS-003

**T1 — phone lookup in any format.** For each of `0771234567`, `077 123 4567`, `+94 77 123 4567`, `771234567`:
Given cashier@pilot.demo, When `GET /customers?phone=<value>`, Then `items` names = `['Nimal Perera']` and `items[0].outstanding.amount = 250000`.

**T2 — unknown or invalid phone.** Given cashier, When `GET /customers?phone=0779999999` Then `items = []`; When `GET /customers?phone=12` Then `items = []` (200, not 400).

**T3 — search per tenant.** Given cashier:

- `GET /customers?search=kavi` → ids `['cus_02']`.
- `GET /customers?search=0112345` → ids `['cus_02']` (secondary phone matched in local form).
- `GET /customers?pageSize=4` → `total = 10`, `pageSize = 4`.
  Given owner@grocery.demo: `GET /customers?phone=0771234567` → ids `['cus_21']`; `GET /customers/cus_01` → `404 NOT_FOUND`.

**T4 — quick create normalises and audits.** Given cashier, When `POST /customers { name: '  Janani R  ', phone: '078 555 1234' }`, Then 201 with `name 'Janani R'`, `type 'RETAIL'`, `phones [{ number: '+94785551234', primary: true }]`, `outstanding.amount 0`; and `GET /customers?phone=0785551234` → first item id = created id. Given owner, `GET /audit-events?entity=customer` first item has `action 'customer.create'`, `userName 'Fathima Rizvi'`.

**T5 — duplicate phone and invalid body.** Given cashier:

- `POST /customers { name: 'Someone', phone: '+94771234567' }` → `409 CONFLICT`, `details.customerId = 'cus_01'`, `details.fieldErrors = { phone: 'validation.phoneTaken' }`.
- `POST /customers { name: 'X', phone: '123' }` → `400`, `details.fieldErrors` **equals** `{ name: 'validation.nameMin', phone: 'validation.phoneInvalid' }`.

**T6 — waiter vs kitchen.** Given waiter: `GET /customers?phone=0771234567` → `total 1`; `POST /customers { name: 'Walk In', phone: '0785550000' }` → 201 with `phones[0].number '+94785550000'`; `PATCH /customers/<id> { name: 'Changed' }` → `403 FORBIDDEN { permission: 'customer.manage' }`. Given kitchen: `POST /customers { name: 'Cook', phone: '0785550001' }` → `403 FORBIDDEN { permission: 'customer.manage' }`.

### CUS-001…005

**T7 — filters, sort, summary.** Given manager:

- `GET /customers?owes=true&sort=outstanding` → `[name, outstanding.amount]` = `[['Colombo Tech Park Canteen', 1875000], ['Nimal Perera', 250000], ['Anjali Kumari', 85000]]`; `summary = { totalOutstanding: { amount: 2210000, currency: 'LKR' }, owingCount: 3 }`.
- `GET /customers?type=CORPORATE` → names `['Colombo Tech Park Canteen']`.
- `GET /customers?sort=lastOrder` → first item name `'Kavitha Sivakumar'`.

**T8 — full create/edit with several phones.** Given manager:

- `POST /customers { name: 'Harini Mohan', type: 'REGULAR', phones: [{ number: '078 111 2233', label: 'Home', primary: false }, { number: '0781112234', primary: true }], address: '3 Sea Street, Colombo 11', deliveryAddress: '  ', notes: 'Allergic to nuts' }` → 201, `phones = [{ number: '+94781112234', primary: true }, { number: '+94781112233', primary: false, label: 'Home' }]`, `address` and `notes` set, **no `deliveryAddress` key**.
- `GET /customers?phone=0781112233` → first item = Harini.
- `POST /customers { name: 'Twice', type: 'RETAIL', phones: [{ number: '0785550010', primary: true }, { number: '+94785550010', primary: false }] }` → `400 VALIDATION_FAILED` (duplicate after normalisation).
- `PATCH /customers/<harini> { phones: [{ number: '0781112234', primary: true }, { number: '0771234567', primary: false }] }` → `409 CONFLICT`, `details.customerName 'Nimal Perera'`, `details.fieldErrors = { 'phones.1.number': 'validation.phoneTaken' }`.
- `PATCH /customers/<harini> { phones: [{ number: '0781112233', label: 'Mobile', primary: true }], address: '', deliveryAddress: '9 Beach Road, Negombo' }` → `phones = [{ number: '+94781112233', label: 'Mobile', primary: true }]`, **no `address` key**, `deliveryAddress '9 Beach Road, Negombo'`.
- `GET /customers?phone=0781112234` → `total 0` (dropped number is free).
- Given waiter: `POST /customers { name: 'Full Form', type: 'RETAIL', phones: [{ number: '0785550011', primary: true }] }` → `403 FORBIDDEN`.

**T9 — stats and orders across locations.** Given manager: `GET /customers/cus_01` → `stats.orderCount 3`, `stats.totalSpent.amount > 0`, `stats.averageOrder.amount = round(totalSpent / 3)`. `GET /customers/cus_01/orders` → `total 3`, set of `locationId` = `{loc_01MAIN, loc_01BAKERY}`, every `number` starts with `OLD-`, sorted by `paidAt` desc. `GET /customers/cus_01/orders?status=VOIDED` → `total 0`.

**T10 — statement matches balance.** Given manager: `GET /customers/cus_09/ledger` → kinds `['OPENING', 'CREDIT_SALE', 'CREDIT_SALE']`, last `balance = { amount: 1875000, currency: 'LKR' }`.
Then as cashier at `loc_01MAIN` / `dev_01`: create order `{ lines: [{ productId: 'prd_01K01', quantity: 2 }], customerId: 'cus_09', status: 'OPEN' }`, pay `{ method: 'CREDIT' }`, return 1 unit with `refundMethod: 'ORIGINAL'` (PIN 2222, `pos.return`, `CUSTOMER_RETURNED`); create+pay CREDIT `{ prd_01S01 × 5 }` and void it (PIN 2222, `pos.invoice.void`, `WRONG_ITEM_SOLD`).
Then `GET /customers/cus_09/ledger` → `slice(3)` kinds = `['CREDIT_SALE', 'RETURN', 'CREDIT_SALE', 'VOID']`; the RETURN `reference` matches `/^RTN-MAIN-/`; last `balance` equals `GET /customers/cus_09`.`outstanding`.

**T11 — payments on account.** As waiter at Main: `POST /customers/cus_01/payments { amount: {amount: 50000, currency: 'LKR'}, method: 'CASH' }` → `403 FORBIDDEN`.
As cashier at Main / dev_01:

- `{ amount: 300000, method: 'CASH' }` → `400`, `details.fieldErrors = { amount: 'validation.amountTooHigh' }` (owes 250000).
- `{ amount: 50000, method: 'BANK_TRANSFER' }` (no reference) → `400 VALIDATION_FAILED`.
- `{ amount: 100000, method: 'CASH' }` → 200, `payment` matches `{ number: 'PAY-000001', amount: {amount: 100000, currency: 'LKR'}, receivedBy: 'Fathima Rizvi', locationId: 'loc_01MAIN' }`; `customer.outstanding = { amount: 150000, currency: 'LKR' }`.
- `GET /customers/cus_01/ledger` last entry = `{ kind: 'PAYMENT', reference: 'PAY-000001', amount: {amount: -100000}, balance: {amount: 150000} }`.
- `{ amount: 150000, method: 'BANK_TRANSFER', reference: 'BOC-7781' }` → 200; `GET /customers/cus_01` → `outstanding.amount 0`.
  As owner: `GET /audit-events?action=customer.payment` first item `entityLabel` contains `'PAY-000002 · Nimal Perera · BANK TRANSFER'`.

Additional backend tests (derived from mock behaviour, not in the FE suite):

- `GET /customers?search=ab` with 2 digits only matches names (digits need ≥3).
- `summary` is identical with and without filters.
- Concurrency: two parallel payments that together exceed `outstanding` → exactly one succeeds.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/customers/
  customers.module.ts
  customers.controller.ts          # 7 routes
  customers.service.ts             # list/get/create/update, stats, orders
  customer-ledger.service.ts       # EXPORTED: post(), statement(), applyBalanceDelta()
  customer-payments.service.ts     # receive payment
  phone.util.ts                    # normalizePhone, phoneMatches (verbatim ports)
  customer.mapper.ts               # Prisma → Customer JSON (omit null text keys, phones primary-first, Money)
  dto/
    list-customers.query.dto.ts
    customer-orders.query.dto.ts
    quick-create-customer.dto.ts
    create-customer.dto.ts         # full form
    update-customer.dto.ts
    customer-phone.dto.ts
    receive-payment.dto.ts
  customers.e2e-spec.ts
```

Dependencies: `PrismaService`, `RequestContext`, `AuditService` (P1-02), `DocumentNumberService` (P1-01 §11), `PaymentMethodsService` (P1-10 — `isEnabled(tenantId, method)`), `OrdersReadService` (P1-04 — orders by customer, read-only).

`CustomerLedgerService` is **exported** and injected by the orders module (P1-04) — orders must not touch `Customer.outstandingMinor` directly.

### 9.2 Body-variant dispatch

`ValidationPipe` can't pick a DTO by shape. Use `@Body() raw: unknown` and validate manually:

```ts
@Post()
async create(@Body() raw: Record<string, unknown>, @Ctx() ctx: RequestContext) {
  const full = Array.isArray(raw?.phones);
  if (full || !ctx.permissions.has('pos.sale.create')) this.access.require(ctx, 'customer.manage');
  const dto = full
    ? await validateDto(CreateCustomerDto, raw)       // throws VALIDATION_FAILED with fieldErrors
    : await validateDto(QuickCreateCustomerDto, raw);
  return this.customers.create(ctx, dto, full);
}
```

Phone fields: a custom `@IsCustomerPhone()` decorator that transforms with `normalizePhone` and emits `validation.phoneRequired` / `validation.phoneInvalid`. The `phones` array needs a class-level validator for `validation.onePrimary` (key `phones`) and `validation.phoneDuplicate` (key `phones.<i>.number`), evaluated **after** normalisation.

### 9.3 Ledger: persisted (recommended) vs derived

**Recommendation:** persist `CustomerLedgerEntry` rows. Public API used by orders (P1-04):

```ts
export interface LedgerPostInput {
  customerId: string;
  kind: 'CREDIT_SALE' | 'RETURN' | 'VOID' | 'PAYMENT' | 'OPENING';
  amountMinor: number; // signed (+ owes more, − owes less)
  reference: string; // order number / RTN-… / PAY-… / 'Brought forward'
  orderId?: string;
  returnId?: string;
  paymentId?: string;
  locationId?: string | null;
  by?: string | null;
  at?: Date; // default now
}

@Injectable()
export class CustomerLedgerService {
  /** Lock customer, insert entry, outstanding = max(0, outstanding + amount); CREDIT_SALE also sets lastOrderAt = now. */
  async post(
    tx: Prisma.TransactionClient,
    ctx: RequestContext,
    input: LedgerPostInput,
  ): Promise<void>;
  /** Statement with running balance (clamped at 0), oldest first. */
  async statement(
    tx: Prisma.TransactionClient,
    tenantId: string,
    customerId: string,
  ): Promise<CustomerLedgerEntry[]>;
}
```

Orders module calls (all in the order's transaction):

- pay with `CREDIT`: `post({ kind: 'CREDIT_SALE', amountMinor: +total, reference: order.number, orderId, locationId, by: user })`
- return refunded to CREDIT: `post({ kind: 'RETURN', amountMinor: −refund, reference: ret.number, orderId, returnId, locationId })`
- void of a CREDIT sale: `post({ kind: 'VOID', amountMinor: −creditPaymentAmount, reference: order.number, orderId, locationId, by: approver.fullName })`
- any paid order with a customer: set `Customer.lastOrderAt = paidAt` (separate small update).

Statement algorithm:

```ts
const rows = await tx.customerLedgerEntry.findMany({
  where: { tenantId, customerId },
  orderBy: [{ at: 'asc' }, { seq: 'asc' }],
});
let balance = 0;
return rows.map((r) => {
  balance = Math.max(0, balance + r.amountMinor);
  return {
    id: r.id,
    at: iso(r.at),
    kind: r.kind,
    reference: r.reference,
    orderId: r.orderId,
    locationId: r.locationId,
    amount: money(r.amountMinor),
    balance: money(balance),
    by: r.by,
  };
});
```

If the backend prefers to **derive** the statement like the mock, port `ledgerOf` from `fe-reference/mocks/handlers/customers.ts` exactly (sources in §4.4). Either way the response must be identical.

**Seed/migration:** an `OPENING` entry per customer whose seeded outstanding exceeds its seeded credit sales (`customer-history-seed.ts`), dated `BROUGHT_FORWARD_DAYS` ago 08:00, reference `"Brought forward"`.

### 9.4 Payment pseudo-code

```ts
async receivePayment(ctx, customerId, raw) {
  if (!ctx.permissions.has('pos.drawer.open')) this.access.require(ctx, 'customer.manage');
  return this.prisma.$transaction(async (tx) => {
    const customer = await this.findOr404(tx, ctx.tenant.id, customerId);
    const dto = await validateDto(ReceivePaymentDto, raw);
    if (!(await this.paymentMethods.isEnabled(tx, ctx.tenant.id, dto.method)))
      throw fieldError('method', 'validation.methodOff', `${dto.method} is turned off`);
    await tx.$queryRaw`SELECT 1 FROM "Customer" WHERE id = ${customer.id} FOR UPDATE`;
    const fresh = await tx.customer.findUniqueOrThrow({ where: { id: customer.id } });
    if (dto.amount.amount > fresh.outstandingMinor)
      throw fieldError('amount', 'validation.amountTooHigh', 'More than the customer owes');
    const number = await this.numbers.next(tx, ctx.tenant.id, 'PAY');   // PAY-000001
    const at = new Date();
    const payment = await tx.customerPayment.create({ data: {
      id: newId('cpy'), tenantId: ctx.tenant.id, customerId: fresh.id, number,
      amountMinor: dto.amount.amount, method: dto.method,
      reference: dto.reference || null, note: dto.note || null,
      locationId: ctx.currentLocation?.id ?? null,
      receivedBy: ctx.user.displayName, receivedByUserId: ctx.user.id, at } });
    await this.ledger.post(tx, ctx, { customerId: fresh.id, kind: 'PAYMENT',
      amountMinor: -dto.amount.amount, reference: number, paymentId: payment.id,
      locationId: payment.locationId, by: payment.receivedBy, at });
    const updated = await this.load(tx, fresh.id);
    await this.audit.record(tx, ctx, {
      action: 'customer.payment', entity: 'customer', entityId: fresh.id,
      entityLabel: `${number} · ${fresh.name} · ${dto.method.replace('_', ' ')} · ${formatMoney(money(dto.amount.amount))}`,
      before: { outstanding: money(fresh.outstandingMinor) },
      after: { outstanding: updated.outstanding } });
    return { payment: toPayment(payment), customer: updated };
  });
}
```

### 9.5 Misc

- Use `Intl.Collator` / `localeCompare` semantics for name sorting, or PostgreSQL `ORDER BY name COLLATE "und-x-icu"`; the tests only rely on clear alphabetical differences.
- `formatMoney` (for audit labels) — port from `fe-reference/utils/money.ts` (`Intl.NumberFormat('en-LK', { style: 'currency', currency, currencyDisplay: 'code' })`).
- Never expose `CustomerPhone.id`/`position` in JSON.

---

## Open questions

None new for Phase 1. The source's "Decisions for backend" (§4.1 phone lookup, §4.3 cross-location orders, §4.5 `reason: 'PHONE_TAKEN'`, §4.6 legacy `phone` cap, §4.7 currency check) stand as written.
