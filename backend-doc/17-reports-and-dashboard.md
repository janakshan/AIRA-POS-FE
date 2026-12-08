# 17 — Reports (REP-001…005, REP-007) & Dashboards (DASH-001/002)

> Modules: `reports`, `dashboard`. Read-only; no writes, no audit, no transactions beyond a consistent snapshot read.
> Behaviour reference: `fe-reference/mocks/handlers/reports.ts` (+ `reports.test.ts`), `fe-reference/mocks/reports.ts` (all aggregation definitions), `fe-reference/mocks/handlers/dashboard.ts` (+ `dashboard.test.ts`), `fe-reference/mocks/inventory.ts` (`trackedPairs`, `statusOf`, `levelFor`), `fe-reference/mocks/handlers/staff.ts` (`attendanceRow`, `cashShiftView` reused by REP-007). Types: `fe-reference/types/reports.ts`, `dashboard.ts`.
> Assumptions cited: A-203, A-224, A-225, A-243, A-249, A-282, A-287, A-288, A-289, A-290, A-294, A-296, A-311, A-312.
> REP-006 (audit log) is `GET /audit-events`, specified in `04-audit-and-reasons.md`. CSV export and A4 print are **client-side** (A-288) — no endpoints.
> Conventions (prefix, headers, errors, Money, tenant timezone) are in `01-architecture-and-conventions.md`. Source models: orders/payments/returns/adjustments (`07-orders-and-sales.md`), stock ledger (`11-inventory.md`), KOTs/tables (`08-restaurant…`), wholesale (`15-wholesale.md`), staff (`16-staff-and-hr.md`). Column names below assume those docs; where this doc says "requires column X", that column must exist (add it in 07/20 if missing).

---

## 1. Purpose & scope

| Screen                    | Endpoint                   | What                                                                                                                                                                                           |
| ------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REP-001 Sales summary     | `GET /reports/sales`       | Totals (gross, discounts, charges, tax, sales, refunds, net, orders, items, average) + breakdown by day, hour, payment method, order type, cashier; "other channels" (wholesale, staff meals). |
| REP-002 Product sales     | `GET /reports/products`    | Per product: sold, returned, gross, discount, refunded, net, share.                                                                                                                            |
| REP-003 Location sales    | `GET /reports/locations`   | Per outlet POS net + share + daily series; vans' wholesale as separate rows.                                                                                                                   |
| REP-004 Stock             | `GET /reports/stock`       | Ledger per item × location: opening, in/out by kind, closing, on hand now, status.                                                                                                             |
| REP-005 Voids & discounts | `GET /reports/voids`       | Discounts & price changes, removed items, cancelled orders, voided invoices, refunds — with approver and reason; totals by reason / approver.                                                  |
| REP-007 Staff             | `GET /reports/staff`       | Per employee: rostered, worked, minutes, late, absent, unrostered, sales (as REP-001 by cashier), drawer variance, meals.                                                                      |
| DASH-001                  | `GET /dashboard/summary`   | Today at the current location.                                                                                                                                                                 |
| DASH-002                  | `GET /dashboard/locations` | Today across every location the user can see.                                                                                                                                                  |

No cost of sales / profit (products carry no cost price, A-287).

---

## 2. Feature gate & permissions

| Endpoint                   | Feature                             | Permission                                   | `X-Location-Id`   |
| -------------------------- | ----------------------------------- | -------------------------------------------- | ----------------- |
| `GET /reports/sales`       | —                                   | `report.sales.view`                          | optional (unused) |
| `GET /reports/products`    | —                                   | `report.sales.view`                          | optional          |
| `GET /reports/locations`   | — (WHOLESALE only toggles van rows) | `report.sales.view`                          | optional          |
| `GET /reports/stock`       | `INVENTORY`                         | `report.sales.view`                          | optional          |
| `GET /reports/voids`       | —                                   | `report.sales.view`                          | optional          |
| `GET /reports/staff`       | `HR`                                | **`staff.view`** (not `report.sales.view`)   | optional          |
| `GET /dashboard/summary`   | —                                   | `dashboard.view`                             | **required**      |
| `GET /dashboard/locations` | —                                   | `dashboard.view` **and** `report.sales.view` | optional          |

`ADVANCED_REPORTING` gates nothing (A-288).

**Check order (matters for tests):** authenticate → **permission** → `locationId` param access → **feature**. E.g. a cashier calling `/reports/staff` gets `FORBIDDEN` (permission first); the grocery owner (all permissions, no `HR`) gets `FEATURE_NOT_ENABLED`. For `/reports/stock` the feature check also comes after the permission and location checks. Implement with `@RequirePermission(...)` on the method and an explicit `requireFeature()` call in the service after resolving the scope (or order guards accordingly).

Seed holders: Owner (all), Manager (all but `settings.manage`) have `report.sales.view`, `staff.view`, `dashboard.view`; Cashier, Waiter, Rider, Field Sales have `dashboard.view` only; Kitchen has none of them.

---

## 3. Data model

Reports and dashboards own **no tables**. They read:

| Source              | Model / columns required (see owning doc)                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Orders (07)         | `Order(id, tenantId, locationId, deviceId, number, type, status, paidAt, createdAt, createdByName, createdByEmployeeId?, tableId?, subtotalMinor, discountTotalMinor, serviceChargeMinor, chargesMinor, taxMinor, totalMinor, cancellationAt?, cancellationApprovedByName?, cancellationReasonLabel?)` — persisted copies of `OrderTotals` (`chargesMinor` = Σ `totals.charges[].amount`). |
| Order lines (07)    | `OrderLine(id, orderId, position, productId, code, name, quantity, returnedQuantity, unitPriceMinor, grossMinor, discountMinor, netMinor)` — `gross/discount/net` = `totals.lines[i]`.                                                                                                                                                                                                     |
| Payments (07)       | `Payment(id, orderId, tenantId, locationId, method, kind 'SALE'\|'REFUND', amountMinor, createdAt, createdByName, createdByEmployeeId?)`                                                                                                                                                                                                                                                   |
| Returns (07)        | `OrderReturn(id, orderId, tenantId, locationId, number, amountMinor, createdAt, createdByName, approvedByName, reasonLabel)`, `OrderReturnLine(returnId, lineId, productId, name, quantity, amountMinor)`                                                                                                                                                                                  |
| Adjustments (06/07) | `SaleAdjustment(id, tenantId, orderId, kind, scope, productId?, value, previousValue?, label, status, createdAt, createdByName, approvedByName?, reasonLabel?)`; bill-discount amounts from `Order.totals.billDiscounts[]` (persist as `OrderBillDiscount(orderId, adjustmentId, amountMinor)` or read the JSON).                                                                          |
| Stock ledger (11)   | `StockMovement(tenantId, productId, locationId, type, quantity, at)`, `StockSetting(tenantId, productId, locationId, minStock)`, `LocationProduct(enabled)`, `Recipe(productId, isActive)`                                                                                                                                                                                                 |
| Audit (04)          | `AuditEvent(tenantId, locationId, action, entityId, entityLabel, at, userName, employee, reason)`                                                                                                                                                                                                                                                                                          |
| Wholesale (15)      | `WholesaleInvoice(tenantId, locationId, at, totalMinor, creditMinor, voided)`, `WholesaleReturn(tenantId, locationId, at, creditMinor)`                                                                                                                                                                                                                                                    |
| Staff (16)          | `Employee`, `EmployeeLocation`, `RosterAssignment`, `ShiftTemplate`, `AttendanceRecord`, `CashShift`, `StaffMeal`                                                                                                                                                                                                                                                                          |
| Restaurant (08)     | `Kot(tenantId, locationId, kind 'SEND'\|'CANCEL', status)`, open `DINE_IN` orders with `tableId`                                                                                                                                                                                                                                                                                           |

### 3.1 Recommended indexes (add in the owning modules / 20-prisma-schema)

```prisma
// Order
@@index([tenantId, locationId, paidAt])              // sales in period
@@index([tenantId, locationId, cancellationAt])      // REP-005 cancelled/voided
@@index([tenantId, locationId, status, type])         // dashboard open tables
// Payment (denormalise tenantId + locationId from the order)
@@index([tenantId, locationId, kind, createdAt])     // refunds in period
@@index([orderId])
// OrderReturn
@@index([tenantId, locationId, createdAt])
// SaleAdjustment
@@index([tenantId, locationId, createdAt])
// AuditEvent
@@index([tenantId, action, at])
// StockMovement
@@index([tenantId, locationId, productId, at])
// StaffMeal / CashShift / AttendanceRecord / RosterAssignment — see 16 §3
// WholesaleInvoice / WholesaleReturn
@@index([tenantId, locationId, at])
// Kot
@@index([tenantId, locationId, status])
```

For large tenants, a nightly (or on-write) `DailySalesSummary(tenantId, locationId, date, hour, …)` rollup can serve REP-001/003 and the dashboard; it must reproduce exactly the definitions below (refunds on the refund day/hour). Not required for go-live.

---

## 4. Endpoints

### 4.0 Common: report parameters, scope and period

```ts
export interface ReportParams {
  /** YYYY-MM-DD (local), inclusive. Default: 6 days ago. */
  from?: string;
  /** YYYY-MM-DD (local), inclusive. Default: today. */
  to?: string;
  /** A location id, or 'all' (every location the user can see). Default: all. */
  locationId?: string;
}
export interface ProductSalesParams extends ReportParams {
  categoryId?: string;
}
export interface StockReportParams extends ReportParams {
  categoryId?: string;
  status?: StockStatus;
} // 'OK'|'LOW'|'OUT'
```

**Scope** (`reportContext`):

- `locationId` absent or `'all'` → `locationIds = ctx.locations` ids (the caller's **active**, allowed locations, in `ctx.locations` order). Inactive locations are **excluded** — their history drops out of "all" (mock behaviour; **Decision for backend:** keep).
- Otherwise it must be one of `ctx.locations` → else **`403 FORBIDDEN`** `{ reason: 'LOCATION_ACCESS', locationId }` (test: manager → `loc_01STORE` → `FORBIDDEN`). Not `LOCATION_NOT_ALLOWED`.

**Period** (`periodOf`), all in the **tenant timezone** (mock: browser local time):

1. `from` = query `from` if it matches `^\d{4}-\d{2}-\d{2}$`, else today − 6 days. `to` = query `to` if valid, else today. Invalid values are **silently replaced** by the defaults (no 400).
2. If `from > to` (string compare) swap them.
3. `days` = every local date from `from` to `to` inclusive, **capped at 366 entries**.
4. `start` = `from` 00:00:00.000 local → UTC instant; `end` = `to` 23:59:59.999 local → UTC instant. Membership test `inPeriod(t) = t != null && start <= t <= end` (inclusive). Note: if the range exceeds 366 days, `days` is capped but `start/end` still span the full range (mock) — **Decision for backend:** keep.
5. Response `from`/`to` echo the normalised (possibly swapped/defaulted) dates.

**Local date / hour of an instant**: `localDate(t)` and `localHour(t)` in tenant tz. In SQL: `("paidAt" AT TIME ZONE $tz)::date`, `EXTRACT(HOUR FROM "paidAt" AT TIME ZONE $tz)`.

**Money**: every money field is `{ amount, currency: tenant.currency }`.

**Rounding**: averages and shares use JS `Math.round` (half toward +∞): `averageOrder = Math.round(net / orders)` (0 when orders = 0); `shareBps = Math.round(max(0, x) / Σmax(0, x) × 10000)` (0 when the sum is 0).

### 4.0.1 Core definitions (A-287) — used by REP-001, REP-003, REP-007, DASH

Given `orders` = all orders of the tenant at `locationIds` (any status):

| Term                      | Definition                                                                                                                                                                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sold orders** `salesIn` | orders with `status ∈ {PAID, VOIDED}` and `paidAt ∈ period`. (A voided invoice **was** a sale on its paid day; its void is a refund on the void day.) `CANCELLED`, `OPEN`, `HELD` never count.                                   |
| **Refunds** `refundsIn`   | every `Payment` with `kind = 'REFUND'` and `createdAt ∈ period` on any of `orders` — **regardless of when or whether the order was paid in the period**. Covers returns (A-224) and voids (A-225: a void refunds every payment). |
| `gross`                   | Σ `totals.subtotal` of sold orders (before discounts).                                                                                                                                                                           |
| `discounts`               | Σ `totals.discountTotal` of sold orders (line + bill discounts).                                                                                                                                                                 |
| `charges`                 | Σ (`totals.serviceCharge` + Σ `totals.charges[].amount`) of sold orders.                                                                                                                                                         |
| `tax`                     | Σ `totals.tax` of sold orders (tax on VAT-exclusive lines only, A-203).                                                                                                                                                          |
| `sales`                   | Σ `totals.total` of sold orders ("what customers paid").                                                                                                                                                                         |
| `refunds`                 | Σ refund payment amounts in the period.                                                                                                                                                                                          |
| `net`                     | `sales − refunds`.                                                                                                                                                                                                               |
| `orders`                  | count of sold orders with `status = PAID` (voided excluded).                                                                                                                                                                     |
| `items`                   | over sold orders with `status = PAID`: Σ lines (`quantity − returnedQuantity`) — uses the **current** returned quantity (a return made after the period still reduces the period's items; mock behaviour).                       |
| `averageOrder`            | `Math.round(net / orders)` or 0.                                                                                                                                                                                                 |

Invariant (tested): every breakdown (`byDay`, `byHour`, `byPayment`, `byType`, `byCashier`) sums to `totals.net`, because refunds are always placed in the bucket of **when / how / by whom the money went back**, even when the order was paid before the period.

---

### 4.1 `GET /api/v1/reports/sales` — REP-001

Guards: `@RequirePermission('report.sales.view')`. Query: `ReportParams`.

Response `200` (verbatim):

```ts
export interface SalesFigures {
  /** Before discounts. */ gross: Money;
  discounts: Money;
  /** Service charge and other charges (delivery, packaging…). */ charges: Money;
  tax: Money;
  /** What customers paid (order totals). */ sales: Money;
  /** Returns and voids refunded in the period. */ refunds: Money;
  /** sales − refunds. */ net: Money;
  /** Paid orders not voided. */ orders: number;
  items: number;
  averageOrder: Money;
}

export interface SalesSummaryReport {
  from: string;
  to: string;
  locationIds: LocationId[];
  totals: SalesFigures;
  byDay: { date: string; net: Money; orders: number }[];
  byHour: { hour: number; net: Money; orders: number }[];
  byPayment: { method: PaymentMethod; sales: Money; refunds: Money; net: Money; count: number }[];
  byType: { type: OrderType; net: Money; orders: number }[];
  byCashier: { name: string; net: Money; orders: number; discounts: Money }[];
  /** Not POS sales; shown so nothing is hidden (A-287). */
  channels: {
    wholesale: { invoices: number; total: Money; credit: Money; returns: Money };
    staffMeals: { meals: number; value: Money };
  };
}
```

Breakdown rules:

| Field                 | Rule                                                                                                                                                                                                                                   | Order        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `byDay`               | One entry **per day in `period.days`** (zero-filled). `net[d]` = Σ `total` of sold orders with `localDate(paidAt)=d` − Σ refunds with `localDate(createdAt)=d`. `orders[d]` = count of sold `PAID` orders paid on `d`.                 | `days` order |
| `byHour`              | 24 buckets by `localHour`: sold orders add `total` at their paid hour (and +1 order if `PAID`); refunds subtract at their refund hour. **Only hours with `orders > 0` or `net ≠ 0` are returned.**                                     | hour asc     |
| `byPayment`           | For each sold order, each `SALE` payment adds `amount` to `sales[method]` and +1 to `count[method]`. Each refund adds to `refunds[payment.method]`. `net = sales − refunds`. Only methods that appear.                                 | `net` desc   |
| `byType`              | Sold orders add `total` to `net[order.type]` (+1 order if `PAID`); refunds subtract from `net[refunded order's type]`.                                                                                                                 | `net` desc   |
| `byCashier`           | Sold orders add `total` to `net[order.createdBy]` (+1 order and + `discountTotal` to `discounts` only if `PAID`); refunds subtract from `net[payment.createdBy]` (the person who gave the money back). Name = the stored display name. | `net` desc   |
| `channels.wholesale`  | Live (not voided, A-311) wholesale invoices at `locationIds` with `at ∈ period`: `invoices` = count, `total` = Σ total, `credit` = Σ credit part; `returns` = Σ `credit` of wholesale returns at `locationIds` with `at ∈ period`.     |              |
| `channels.staffMeals` | `RECORDED` (not voided, A-312) staff meals at `locationIds` with `at ∈ period`: count and Σ value.                                                                                                                                     |              |

Ties in sorts: stable (insertion order). **Decision for backend:** break ties by key ascending.

**Decision for backend (cashier identity):** the mock keys cashiers by display name (`Order.createdBy`, `Payment.createdBy` strings). Store `createdByTenantUserId` / employee id on orders and payments and group by id, but return `name` (current or snapshot display name). REP-007 depends on this join (§4.6).

Example (`?from=2026-10-15&to=2026-10-15&locationId=loc_01MAIN`):

```json
{
  "from": "2026-10-15",
  "to": "2026-10-15",
  "locationIds": ["loc_01MAIN"],
  "totals": {
    "gross": { "amount": 812000, "currency": "LKR" },
    "discounts": { "amount": 24360, "currency": "LKR" },
    "charges": { "amount": 61200, "currency": "LKR" },
    "tax": { "amount": 0, "currency": "LKR" },
    "sales": { "amount": 848840, "currency": "LKR" },
    "refunds": { "amount": 66000, "currency": "LKR" },
    "net": { "amount": 782840, "currency": "LKR" },
    "orders": 9,
    "items": 31,
    "averageOrder": { "amount": 86982, "currency": "LKR" }
  },
  "byDay": [{ "date": "2026-10-15", "net": { "amount": 782840, "currency": "LKR" }, "orders": 9 }],
  "byHour": [
    { "hour": 12, "net": { "amount": 412000, "currency": "LKR" }, "orders": 5 },
    { "hour": 13, "net": { "amount": 370840, "currency": "LKR" }, "orders": 4 }
  ],
  "byPayment": [
    {
      "method": "CASH",
      "sales": { "amount": 640840, "currency": "LKR" },
      "refunds": { "amount": 66000, "currency": "LKR" },
      "net": { "amount": 574840, "currency": "LKR" },
      "count": 7
    },
    {
      "method": "CARD",
      "sales": { "amount": 208000, "currency": "LKR" },
      "refunds": { "amount": 0, "currency": "LKR" },
      "net": { "amount": 208000, "currency": "LKR" },
      "count": 2
    }
  ],
  "byType": [
    { "type": "DINE_IN", "net": { "amount": 600000, "currency": "LKR" }, "orders": 6 },
    { "type": "TAKEAWAY", "net": { "amount": 182840, "currency": "LKR" }, "orders": 3 }
  ],
  "byCashier": [
    {
      "name": "Fathima Rizvi",
      "net": { "amount": 782840, "currency": "LKR" },
      "orders": 9,
      "discounts": { "amount": 24360, "currency": "LKR" }
    }
  ],
  "channels": {
    "wholesale": {
      "invoices": 0,
      "total": { "amount": 0, "currency": "LKR" },
      "credit": { "amount": 0, "currency": "LKR" },
      "returns": { "amount": 0, "currency": "LKR" }
    },
    "staffMeals": { "meals": 1, "value": { "amount": 79000, "currency": "LKR" } }
  }
}
```

(Figures illustrative.)

Errors: `UNAUTHENTICATED` 401; `FORBIDDEN` 403 `{permission:'report.sales.view'}`; `FORBIDDEN` 403 `{reason:'LOCATION_ACCESS', locationId}`.

Aggregation SQL (PostgreSQL; `$tz` = tenant timezone; `$locs` text[]; `$start`, `$end` timestamptz):

```sql
-- sold orders (one row each)
WITH sold AS (
  SELECT o.id, o.type, o.status, o."createdByName", o."paidAt",
         o."subtotalMinor", o."discountTotalMinor", o."serviceChargeMinor", o."chargesMinor",
         o."taxMinor", o."totalMinor"
  FROM "Order" o
  WHERE o."tenantId" = $tenant AND o."locationId" = ANY($locs)
    AND o.status IN ('PAID','VOIDED') AND o."paidAt" BETWEEN $start AND $end
),
ref AS (
  SELECT p.id, p.method, p."amountMinor", p."createdAt", p."createdByName", o.type
  FROM "Payment" p JOIN "Order" o ON o.id = p."orderId"
  WHERE p."tenantId" = $tenant AND p."locationId" = ANY($locs)
    AND p.kind = 'REFUND' AND p."createdAt" BETWEEN $start AND $end
)
SELECT
  (SELECT COALESCE(SUM("subtotalMinor"),0) FROM sold)                         AS gross,
  (SELECT COALESCE(SUM("discountTotalMinor"),0) FROM sold)                    AS discounts,
  (SELECT COALESCE(SUM("serviceChargeMinor" + "chargesMinor"),0) FROM sold)   AS charges,
  (SELECT COALESCE(SUM("taxMinor"),0) FROM sold)                              AS tax,
  (SELECT COALESCE(SUM("totalMinor"),0) FROM sold)                            AS sales,
  (SELECT COALESCE(SUM("amountMinor"),0) FROM ref)                            AS refunds,
  (SELECT COUNT(*) FROM sold WHERE status = 'PAID')                           AS orders;
-- items: SUM(l.quantity - l."returnedQuantity") FROM "OrderLine" l JOIN sold s ON s.id = l."orderId" WHERE s.status='PAID'
-- byDay:  GROUP BY ("paidAt" AT TIME ZONE $tz)::date over sold, UNION ALL negative refunds grouped by ("createdAt" AT TIME ZONE $tz)::date
-- byHour: same with EXTRACT(HOUR FROM … AT TIME ZONE $tz)
-- byPayment: sale payments of sold orders GROUP BY method  ⊕  ref GROUP BY method
-- byType / byCashier: sold GROUP BY type/createdByName ⊕ ref GROUP BY type/createdByName
```

Prisma alternative: `groupBy` cannot group by an expression (local date/hour), so use `$queryRaw` for byDay/byHour (or fetch the sold rows' `paidAt,totalMinor,status` and refund rows and bucket in TypeScript — fine up to ~100k rows per request). Run all queries in one `REPEATABLE READ` read-only transaction for a consistent snapshot.

---

### 4.2 `GET /api/v1/reports/products` — REP-002

Guards: `report.sales.view`. Query: `ProductSalesParams` (`categoryId` optional; unknown id simply yields no rows).

Algorithm (`productRows`, A-289):

1. **Sold:** for every sold order with `status = PAID` (voided excluded), each line with `quantity > 0`: `sold += quantity`; `gross += line.gross`; `discount += line.discount`; `net += line.net` (from `totals.lines[i]`; fallback when missing: `gross = net = unitPrice × quantity`, `discount = 0`). `quantity` is the current line quantity (after cancellations; returns are **not** subtracted here).
2. **Returned:** for every order at `locationIds` (any status, paid in any period), every `OrderReturn` with `createdAt ∈ period`, every return line: `returned += quantity`; `refunded += line.amount` (the refund amount of that return line, which includes its share of service charge and tax, A-224).
3. Row key = `productId`; `code`/`name` from the first line seen; `categoryId`/`categoryName` from the current product/category (`''` / `'—'` if missing).
4. `net = net − refunded`; `netQuantity = sold − returned`.
5. `shareBps = round(max(0, net) / Σ_allRows max(0, net) × 10000)` — computed over **all** rows **before** the `categoryId` filter.
6. Sort by `net` desc. Then apply `categoryId` filter.
7. `totals` = Σ over the **filtered** rows of `sold`, `returned`, `gross`, `discount`, `net`.
8. `categories` = distinct `{id, name}` of **all** (unfiltered) rows' categories, sorted by name asc (for the filter dropdown).

**Decision for backend:** step 1 values sales at line net (before service/tax) while step 2 subtracts the refund including service/tax share — net can be slightly understated for returned items. Keep the mock definition (FE totals/tests rely on it) unless the business asks otherwise.

Response (verbatim):

```ts
export interface ProductSalesRow {
  productId: string;
  code: string;
  name: string;
  categoryId: string;
  categoryName: string;
  sold: number;
  returned: number;
  netQuantity: number;
  gross: Money;
  discount: Money;
  refunded: Money;
  /** After discounts, less refunds. */ net: Money;
  /** Basis points of the period's net. */ shareBps: number;
}
export interface ProductSalesReport {
  from: string;
  to: string;
  rows: ProductSalesRow[];
  totals: { sold: number; returned: number; gross: Money; discount: Money; net: Money };
  categories: { id: string; name: string }[];
}
```

```json
{
  "from": "2026-10-09",
  "to": "2026-10-15",
  "rows": [
    {
      "productId": "prd_01K01",
      "code": "K01",
      "name": "Chicken Kottu",
      "categoryId": "cat_01KOTTU",
      "categoryName": "Kottu",
      "sold": 84,
      "returned": 1,
      "netQuantity": 83,
      "gross": { "amount": 7560000, "currency": "LKR" },
      "discount": { "amount": 151200, "currency": "LKR" },
      "refunded": { "amount": 99000, "currency": "LKR" },
      "net": { "amount": 7309800, "currency": "LKR" },
      "shareBps": 2140
    }
  ],
  "totals": {
    "sold": 84,
    "returned": 1,
    "gross": { "amount": 7560000, "currency": "LKR" },
    "discount": { "amount": 151200, "currency": "LKR" },
    "net": { "amount": 7309800, "currency": "LKR" }
  },
  "categories": [{ "id": "cat_01KOTTU", "name": "Kottu" }]
}
```

Errors: as 4.1.

SQL sketch:

```sql
SELECT l."productId", MIN(l.code) code, MIN(l.name) name,
       SUM(l.quantity) sold, SUM(l."grossMinor") gross, SUM(l."discountMinor") discount, SUM(l."netMinor") net
FROM "OrderLine" l JOIN "Order" o ON o.id = l."orderId"
WHERE o."tenantId"=$tenant AND o."locationId"=ANY($locs) AND o.status='PAID'
  AND o."paidAt" BETWEEN $start AND $end AND l.quantity > 0
GROUP BY l."productId";

SELECT rl."productId", MIN(rl.name) name, SUM(rl.quantity) returned, SUM(rl."amountMinor") refunded
FROM "OrderReturnLine" rl JOIN "OrderReturn" r ON r.id = rl."returnId"
WHERE r."tenantId"=$tenant AND r."locationId"=ANY($locs) AND r."createdAt" BETWEEN $start AND $end
GROUP BY rl."productId";
-- full outer merge in TS, join Product/Category for names, then shares/sort/filter.
```

---

### 4.3 `GET /api/v1/reports/locations` — REP-003

Guards: `report.sales.view`. Query: `ReportParams`.

Algorithm:

1. `locations` = tenant locations whose id ∈ `locationIds` (scope; active only for 'all').
2. **POS rows:** locations with `type ∉ {VAN, WAREHOUSE}` → `locationRow` using §4.0.1 on that location's orders: `net`, `orders`, `averageOrder`, `discounts`, `refunds` from `SalesFigures`; `byDay` = REP-001 `byDay` net series (all `period.days`). `channel: 'POS'`. Warehouses are excluded even if they have orders.
3. **Van rows** (only if tenant has feature `WHOLESALE`): locations with `type = VAN` → `wholesaleRow`: `invoices` = live invoices at the van in period; `net = Σ invoice total − Σ return credit` (returns in period at the van); `orders = invoice count`; `averageOrder = round(net / invoices)` or 0; `discounts = 0`; `refunds = Σ return credit`; `byDay` = Σ invoice `total` per local day of `at` (**returns are not subtracted per day** — so `Σ byDay ≠ net` when there were returns; mock behaviour, keep). `channel: 'WHOLESALE'`.
4. `shareBps`: for POS rows `round(max(0, net) / Σ_POS max(0, net) × 10000)`; van rows `0`.
5. Sort: all POS rows first (net desc), then WHOLESALE rows (net desc).
6. `totals` = POS rows only: `net = Σ net` (not clamped), `orders = Σ orders`. Equals REP-001 `totals.net` for the same params (test).

Response (verbatim):

```ts
export interface LocationSalesRow {
  locationId: LocationId;
  name: string;
  /** POS or WHOLESALE (a van's invoices, not POS sales). */ channel: 'POS' | 'WHOLESALE';
  net: Money;
  orders: number;
  averageOrder: Money;
  discounts: Money;
  refunds: Money;
  shareBps: number;
  byDay: { date: string; net: Money }[];
}
export interface LocationSalesReport {
  from: string;
  to: string;
  rows: LocationSalesRow[];
  /** POS only. */ totals: { net: Money; orders: number };
}
```

```json
{
  "from": "2026-09-15",
  "to": "2026-10-15",
  "rows": [
    {
      "locationId": "loc_01MAIN",
      "name": "Main Restaurant",
      "channel": "POS",
      "net": { "amount": 41250000, "currency": "LKR" },
      "orders": 452,
      "averageOrder": { "amount": 91261, "currency": "LKR" },
      "discounts": { "amount": 812000, "currency": "LKR" },
      "refunds": { "amount": 233000, "currency": "LKR" },
      "shareBps": 7012,
      "byDay": [{ "date": "2026-09-15", "net": { "amount": 1380000, "currency": "LKR" } }]
    },
    {
      "locationId": "loc_01BAKERY",
      "name": "Bakery Outlet",
      "channel": "POS",
      "…": "…",
      "shareBps": 2988
    },
    {
      "locationId": "loc_01VAN1",
      "name": "Van 1",
      "channel": "WHOLESALE",
      "net": { "amount": 2950000, "currency": "LKR" },
      "orders": 38,
      "averageOrder": { "amount": 77632, "currency": "LKR" },
      "discounts": { "amount": 0, "currency": "LKR" },
      "refunds": { "amount": 41000, "currency": "LKR" },
      "shareBps": 0,
      "byDay": []
    }
  ],
  "totals": { "net": { "amount": 58830000, "currency": "LKR" }, "orders": 641 }
}
```

Errors: as 4.1.

---

### 4.4 `GET /api/v1/reports/stock` — REP-004

Guards: `report.sales.view`, then scope check, then `INVENTORY` feature (`FEATURE_NOT_ENABLED {feature:'INVENTORY'}`). Query: `StockReportParams`.

Algorithm (`stockRows`, A-243, A-289):

1. **Tracked pairs** (`trackedPairs`) for `locationIds`, excluding products that have an **active recipe** (made-to-order dishes — their stock is their ingredients):
   - every `LocationProduct` with `enabled = true` at those locations;
   - every `StockSetting` (min-stock row) for a tenant product at those locations;
   - every (product, location) that has **any** `StockMovement` at those locations.
2. For each pair whose product exists: row with zeros, `unit = product.stockUnit ?? 'pcs'`, `categoryId = product.categoryId`, `minStock = StockSetting.minStock ?? 0`.
3. For **every** movement of the pair (all time): `onHandNow += q`. If `at < start` → `opening += q`. If `at > end` → ignored for the period. Otherwise by `type`:

| Movement type                               | Column             | Sign                                  |
| ------------------------------------------- | ------------------ | ------------------------------------- |
| `PURCHASE`, `TRANSFER_IN`                   | `received`         | `+= q`                                |
| `PRODUCTION_OUTPUT`                         | `produced`         | `+= q`                                |
| `RETURN`                                    | `returned`         | `+= q`                                |
| `SALE`                                      | `sold`             | `-= q` (q negative → positive figure) |
| `TRANSFER_OUT`                              | `transferredOut`   | `-= q`                                |
| `WASTAGE`                                   | `wasted`           | `-= q`                                |
| `STAFF_MEAL`                                | `staffMeals`       | `-= q`                                |
| `PRODUCTION_CONSUMPTION`                    | `usedInProduction` | `-= q`                                |
| `OPENING`, `ADJUSTMENT` (and anything else) | `adjusted`         | `+= q` (either sign)                  |

4. `closing = opening + received + produced + returned + adjusted − sold − transferredOut − wasted − staffMeals − usedInProduction`. (Equals `onHandNow` when `to` = today and no future-dated movements — tested.)
5. `status = statusOf(onHandNow, minStock)` — **as of now**, not as of `to`: `onHand ≤ 0 → 'OUT'`; else `minStock > 0 && onHand ≤ minStock → 'LOW'`; else `'OK'` (A-249).
6. Sort by `code` asc, then `locationId` asc.
7. Filter by `categoryId` and `status` (after computing). `totals` over filtered rows: Σ `wasted`, `staffMeals`, `received`, `sold`. `categories` from **all** rows (sorted by name).

Voided staff meals show both the `STAFF_MEAL` out and the `RETURN` back (ledger, A-312).

Response (verbatim):

```ts
export interface StockReportRow {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  categoryId: string;
  locationId: LocationId;
  opening: number;
  received: number;
  produced: number;
  returned: number;
  sold: number;
  transferredOut: number;
  wasted: number;
  staffMeals: number;
  usedInProduction: number;
  adjusted: number;
  closing: number;
  onHandNow: number;
  minStock: number;
  status: StockStatus;
}
export interface StockReport {
  from: string;
  to: string;
  rows: StockReportRow[];
  totals: { wasted: number; staffMeals: number; received: number; sold: number };
  categories: { id: string; name: string }[];
}
```

```json
{
  "from": "2026-10-08",
  "to": "2026-10-15",
  "rows": [
    {
      "productId": "prd_01S01",
      "code": "S01",
      "name": "Fish Bun",
      "unit": "pcs",
      "categoryId": "cat_01SHORT",
      "locationId": "loc_01MAIN",
      "opening": 120,
      "received": 60,
      "produced": 0,
      "returned": 2,
      "sold": 95,
      "transferredOut": 0,
      "wasted": 3,
      "staffMeals": 1,
      "usedInProduction": 0,
      "adjusted": 0,
      "closing": 83,
      "onHandNow": 83,
      "minStock": 20,
      "status": "OK"
    }
  ],
  "totals": { "wasted": 3, "staffMeals": 1, "received": 60, "sold": 95 },
  "categories": [{ "id": "cat_01SHORT", "name": "Short eats" }]
}
```

Errors: as 4.1 plus `FEATURE_NOT_ENABLED`.

SQL (one pass, conditional aggregation):

```sql
SELECT m."productId", m."locationId",
  SUM(m.quantity)                                                            AS "onHandNow",
  SUM(m.quantity) FILTER (WHERE m.at < $start)                               AS opening,
  SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type IN ('PURCHASE','TRANSFER_IN')) AS received,
  SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type = 'PRODUCTION_OUTPUT')        AS produced,
  SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type = 'RETURN')                   AS returned,
  -SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type = 'SALE')                    AS sold,
  -SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type = 'TRANSFER_OUT')            AS "transferredOut",
  -SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type = 'WASTAGE')                 AS wasted,
  -SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type = 'STAFF_MEAL')              AS "staffMeals",
  -SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type = 'PRODUCTION_CONSUMPTION')  AS "usedInProduction",
  SUM(m.quantity) FILTER (WHERE m.at BETWEEN $start AND $end AND m.type IN ('OPENING','ADJUSTMENT'))  AS adjusted
FROM "StockMovement" m
WHERE m."tenantId" = $tenant AND m."locationId" = ANY($locs)
GROUP BY m."productId", m."locationId";
```

(`COALESCE(…,0)` each.) Left-join it onto the tracked-pair set (UNION of LocationProduct/StockSetting/movement pairs minus active-recipe products). If 11 keeps a `StockBalance` table, `onHandNow` may come from it, but `opening` must come from the ledger.

---

### 4.5 `GET /api/v1/reports/voids` — REP-005

Guards: `report.sales.view`. Query: `ReportParams`.

Row sources (`voidRows`, A-289) over all orders at `locationIds`:

1. **`discounts`** — for each order with `status ≠ CANCELLED`, each adjustment with `status = ACTIVE`, `kind ≠ CHARGE`, `createdAt ∈ period`:
   - `kind = DISCOUNT`: `scope = ORDER` → amount = that bill discount's amount in `totals.billDiscounts` (matched by adjustment id; 0 if absent); `scope = LINE` → Σ `totals.lines[i].discount` over lines whose `productId = adjustment.productId`.
   - `kind = PRICE`: amount = `max(0, (previousValue ?? value) − value) × quantity` of the **first** line with that `productId` (1 if none).
   - Row: `{ id: adj.id, orderId, orderNumber, locationId: order.locationId, at: adj.createdAt, kind, label, amount, approvedBy: adj.approvedBy?.fullName ?? '—', reason: adj.reason?.label ?? '—', cashier: adj.createdBy }`.
   - Note: adjustments approved on a draft that never became an order are not listed (they have no order).
2. **`cancelled` / `voided`** — orders with a `cancellation` whose `at ∈ period`: row `{ orderId, orderNumber, locationId, at: cancellation.at, amount: totals.total, approvedBy: cancellation.approvedBy.fullName, reason: cancellation.reason.label, cashier: order.createdBy }`; into `voided` if `status = VOIDED`, `cancelled` if `status = CANCELLED`.
3. **`refunds`** — every `OrderReturn` with `createdAt ∈ period`: `{ id, number, orderId, orderNumber, locationId, at: createdAt, items: lines.map(l => '<name> ×<qty>').join(', '), amount, approvedBy: approval.approvedBy.fullName, reason: approval.reason.label, cashier: return.createdBy }`. (Void refunds are listed under `voided`, not here.)
4. **`removedItems`** — audit events (04) of the tenant with `action ∈ {'pos.item.remove','pos.item.quantity.decrease'}`, non-null `locationId ∈ locationIds`, `at ∈ period`: `{ id: event.id, orderId: event.entityId, label: event.entityLabel ?? event.action, locationId: event.locationId, at, approvedBy: event.employee?.fullName ?? '—', reason: event.reason?.label ?? '—', cashier: event.userName }`.
5. Each list sorted `at` desc.
6. **`byReason`** / **`byApprover`**: over `discounts + cancelled + voided + refunds` add `{count+1, amount+row.amount}` keyed by `reason` / `approvedBy`; over `removedItems` add `{count+1, amount+0}`. Sorted by `count` desc (stable). Output `{ reason, count, amount }` / `{ name, count, amount }`.
7. **`totals`**: Σ amounts of `discounts`, `cancelled`, `voided`, `refunds`; `removedItems` = count.

Response (verbatim):

```ts
export interface VoidReportApproval {
  approvedBy: string;
  reason: string;
  cashier: string;
}

export interface VoidsReport {
  from: string;
  to: string;
  discounts: ({
    id: string;
    orderId: string;
    orderNumber: string;
    locationId: LocationId;
    at: IsoDateTime;
    kind: 'DISCOUNT' | 'PRICE';
    label: string;
    amount: Money;
  } & VoidReportApproval)[];
  cancelled: ({
    orderId: string;
    orderNumber: string;
    locationId: LocationId;
    at: IsoDateTime;
    amount: Money;
  } & VoidReportApproval)[];
  voided: ({
    orderId: string;
    orderNumber: string;
    locationId: LocationId;
    at: IsoDateTime;
    amount: Money;
  } & VoidReportApproval)[];
  removedItems: ({
    id: string;
    orderId: string;
    label: string;
    locationId: string | null;
    at: IsoDateTime;
  } & VoidReportApproval)[];
  refunds: ({
    id: string;
    number: string;
    orderId: string;
    orderNumber: string;
    locationId: LocationId;
    at: IsoDateTime;
    items: string;
    amount: Money;
  } & VoidReportApproval)[];
  byReason: { reason: string; count: number; amount: Money }[];
  byApprover: { name: string; count: number; amount: Money }[];
  totals: {
    discounts: Money;
    cancelled: Money;
    voided: Money;
    refunds: Money;
    removedItems: number;
  };
}
```

```json
{
  "from": "2026-10-15",
  "to": "2026-10-15",
  "discounts": [
    {
      "id": "adj_…",
      "orderId": "ord_…",
      "orderNumber": "MAIN-000231",
      "locationId": "loc_01MAIN",
      "at": "2026-10-15T06:01:00.000Z",
      "kind": "DISCOUNT",
      "label": "10% off",
      "amount": { "amount": 13200, "currency": "LKR" },
      "approvedBy": "Suresh Kumar",
      "reason": "Loyal customer",
      "cashier": "Fathima Rizvi"
    }
  ],
  "cancelled": [],
  "voided": [
    {
      "orderId": "ord_…",
      "orderNumber": "MAIN-000232",
      "locationId": "loc_01MAIN",
      "at": "2026-10-15T06:03:00.000Z",
      "amount": { "amount": 132000, "currency": "LKR" },
      "approvedBy": "Suresh Kumar",
      "reason": "Duplicate sale",
      "cashier": "Fathima Rizvi"
    }
  ],
  "removedItems": [],
  "refunds": [
    {
      "id": "ret_…",
      "number": "RTN-MAIN-000012",
      "orderId": "ord_…",
      "orderNumber": "MAIN-000233",
      "locationId": "loc_01MAIN",
      "at": "2026-10-15T06:05:00.000Z",
      "items": "Chicken Kottu ×1",
      "amount": { "amount": 99000, "currency": "LKR" },
      "approvedBy": "Suresh Kumar",
      "reason": "Customer returned item",
      "cashier": "Fathima Rizvi"
    }
  ],
  "byReason": [
    { "reason": "Loyal customer", "count": 1, "amount": { "amount": 13200, "currency": "LKR" } }
  ],
  "byApprover": [
    { "name": "Suresh Kumar", "count": 3, "amount": { "amount": 244200, "currency": "LKR" } }
  ],
  "totals": {
    "discounts": { "amount": 13200, "currency": "LKR" },
    "cancelled": { "amount": 0, "currency": "LKR" },
    "voided": { "amount": 132000, "currency": "LKR" },
    "refunds": { "amount": 99000, "currency": "LKR" },
    "removedItems": 0
  }
}
```

Errors: as 4.1.

---

### 4.6 `GET /api/v1/reports/staff` — REP-007 (A-294)

Guards: `@RequirePermission('staff.view')`, scope check, then feature `HR`. Query: `ReportParams`.

Algorithm (`staffReport`):

1. `employees` = **active** employees of the tenant with at least one `locationIds` entry in scope.
2. **Attendance:** for each employee, for each of their locations **in scope**, for each `date ∈ period.days`: `row = attendanceRow(employee, location, date)` (16 §9.2; 10-min grace, A-282):
   - `rostered += 1` if `row.shift && row.status !== 'UPCOMING'` (rostered shifts up to now);
   - if `row.records.length`: `worked += 1`, `minutes += row.minutes` (open clock-in counts to now);
   - `LATE` → `late += 1`, `lateMinutes += row.lateBy`; `ABSENT` → `absent += 1`; `UNROSTERED` → `unrostered += 1`.
   - (Counts are per **location-day**: an employee who clocks in at two locations on one day counts 2 worked days.)
3. **Sales:** take REP-001 `byCashier` for the scope & period (§4.1; includes `refunds` per name). Join to an employee by **exact `fullName` = cashier name** → add `orders`, `net`, `discounts`, `refunds`. Names with no matching (active, in-scope) employee get their **own row** with `employeeId: null`, `jobTitle: ''` so `Σ rows.net = Σ byCashier.net` (test). **Decision for backend:** join by `createdByEmployeeId` (via the login's linked employee) instead of names, falling back to name rows for logins without an employee.
4. **Drawer:** cash shifts at scope locations with `closedBy` set and `closedAt ∈ period`, whose `closedBy.employeeId` is one of `employees`: `shiftsClosed += 1`, `variance += shift.variance` (16 §9.4), `shortShifts += 1` if variance < 0.
5. **Meals:** `RECORDED` staff meals at scope locations with `at ∈ period` for those employees: `meals += 1`, `mealValue += value`.
6. Rows: employee rows then unmatched-cashier rows; **drop rows with no activity** (`rostered + worked + orders + shiftsClosed + meals = 0` and `net = 0` and `refunds = 0`); sort by `name` asc.
7. `totals` = field-wise Σ over the returned rows (money fields summed by amount).

Response (verbatim):

```ts
/** REP-007 one employee over the period (A-294). */
export interface StaffReportFigures {
  /** Rostered shifts in the period up to now. */ rostered: number;
  /** Days with a clock-in (rostered or not). */ worked: number;
  /** Clocked minutes (an open clock-in counts up to now). */ minutes: number;
  /** Rostered shifts started more than the grace period late. */ late: number;
  lateMinutes: number;
  /** Rostered shifts with no clock-in once the grace period passed. */ absent: number;
  /** Days worked without a rostered shift. */ unrostered: number;
  /** Paid orders (not voided) they rang up. */ orders: number;
  /** Their sales less the refunds they gave (as REP-001 "by cashier"). */ net: Money;
  discounts: Money;
  refunds: Money;
  /** Cash shifts they closed (counted) in the period. */ shiftsClosed: number;
  /** Counted − expected over those shifts; negative = short. */ variance: Money;
  shortShifts: number;
  meals: number;
  mealValue: Money;
}
export interface StaffReportRow extends StaffReportFigures {
  /** Null for sales by someone who isn't on the employee list (e.g. a login without one). */
  employeeId: string | null;
  name: string;
  jobTitle: string;
}
export interface StaffReport {
  from: string;
  to: string;
  locationIds: LocationId[];
  rows: StaffReportRow[];
  totals: StaffReportFigures;
}
```

```json
{
  "from": "2026-09-16",
  "to": "2026-10-15",
  "locationIds": ["loc_01MAIN"],
  "rows": [
    {
      "employeeId": "emp_03",
      "name": "Fathima Rizvi",
      "jobTitle": "Cashier",
      "rostered": 26,
      "worked": 26,
      "minutes": 12480,
      "late": 3,
      "lateMinutes": 55,
      "absent": 0,
      "unrostered": 0,
      "orders": 310,
      "net": { "amount": 28100000, "currency": "LKR" },
      "discounts": { "amount": 540000, "currency": "LKR" },
      "refunds": { "amount": 120000, "currency": "LKR" },
      "shiftsClosed": 0,
      "variance": { "amount": 0, "currency": "LKR" },
      "shortShifts": 0,
      "meals": 2,
      "mealValue": { "amount": 160000, "currency": "LKR" }
    }
  ],
  "totals": {
    "rostered": 120,
    "worked": 124,
    "minutes": 59000,
    "late": 9,
    "lateMinutes": 190,
    "absent": 4,
    "unrostered": 2,
    "orders": 452,
    "net": { "amount": 41250000, "currency": "LKR" },
    "discounts": { "amount": 812000, "currency": "LKR" },
    "refunds": { "amount": 233000, "currency": "LKR" },
    "shiftsClosed": 26,
    "variance": { "amount": -45000, "currency": "LKR" },
    "shortShifts": 4,
    "meals": 18,
    "mealValue": { "amount": 1650000, "currency": "LKR" }
  }
}
```

Errors: 401; `FORBIDDEN {permission:'staff.view'}`; `FORBIDDEN {reason:'LOCATION_ACCESS'}`; `FEATURE_NOT_ENABLED {feature:'HR'}`.

Performance: load once — employees + locations, roster assignments for scope × period, attendance records for scope × period (`date BETWEEN from AND to`), templates — then call the pure `attendanceRow` in memory. Never query per (employee, day).

---

### 4.7 `GET /api/v1/dashboard/summary` — DASH-001

Guards: `@RequireLocation()` (missing header → `400 VALIDATION_FAILED "X-Location-Id header is required"`), `@RequirePermission('dashboard.view')`. No feature gate.

Response (verbatim):

```ts
export interface DashboardSummary {
  asOf: IsoDateTime;
  salesToday: Money;
  ordersToday: number;
  averageOrderValue: Money;
  openTables: number;
  pendingKots: number;
  lowStockItems: number;
  hourlySales: { hour: number; amount: number }[]; // amount = minor units (plain number, NOT Money)
}
```

```json
{
  "asOf": "2026-10-15T08:42:00.000Z",
  "salesToday": { "amount": 9654300, "currency": "LKR" },
  "ordersToday": 61,
  "averageOrderValue": { "amount": 158267, "currency": "LKR" },
  "openTables": 2,
  "pendingKots": 1,
  "lowStockItems": 3,
  "hourlySales": [
    { "hour": 7, "amount": 412300 },
    { "hour": 8, "amount": 655000 },
    { "hour": 13, "amount": 1803400 }
  ]
}
```

#### What the mock does (A-290, A-296)

`summaryFor(ctx, location)`:

- **Sales figures are simulated**: a deterministic PRNG seeded with `locationId | date | demo scenario` produces `hourlySales` for hours `7 … lastHour` where `lastHour = currentHour < 7 ? 22 : min(currentHour, 22)` (each hour `round((1500 + rand·9000) × peak × busy)` rupees × 100; peak ×2.4 at 12, 13, 19, 20; busy ×2.2 in scenario SCN-002), `salesToday = Σ hourly`, `ordersToday = max(1, round(total/100 / (1200 + rand·900)))`, `averageOrderValue = round(total / orders)`. For `type ∈ {WAREHOUSE, VAN}` all sales figures are 0 (`hourlySales` entries still present with amount 0, `ordersToday 0`).
- **Real figures** (counted from data):
  - `openTables` — only when feature `TABLE_MANAGEMENT` and location `type ∈ {RESTAURANT, MIXED}`, else 0: number of **distinct table ids** among the location's orders with `type = DINE_IN`, `status ∈ {OPEN, HELD}`, `table` set.
  - `pendingKots` — only when features `KOT` **and** the same restaurant condition, else 0: KOTs at the location with `kind = 'SEND'` and `status ≠ 'COMPLETED'` (cancel tickets are not work).
  - `lowStockItems` — only when feature `INVENTORY`, else 0: number of tracked pairs at the location (REP-004 step 1) whose level `status ≠ 'OK'` (i.e. `LOW` or `OUT`). (A-296 mentions "with `inventory.view`" but the mock checks only the feature — keep the feature check; the FE hides the tile without `inventory.view`.)

#### Decision for backend — real sales figures

Replace the simulation with the REP-001 definitions (§4.0.1) for **today** (tenant-local day containing `now`) at the location, so the dashboard reconciles with REP-001 for `from = to = today`:

| Field               | Real value                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `salesToday`        | REP-001 `totals.net` for today at the location (sales paid today − refunds made today).                                                                                                                                                                                                                                      |
| `ordersToday`       | REP-001 `totals.orders` (paid today, not voided).                                                                                                                                                                                                                                                                            |
| `averageOrderValue` | `Math.round(salesToday / ordersToday)` or 0.                                                                                                                                                                                                                                                                                 |
| `hourlySales`       | REP-001 `byHour` net per local hour, **zero-filled**, for hours `7 … lastHour` (same window rule as the mock: `lastHour = currentHour < 7 ? 22 : min(currentHour, 22)`), **plus** any hour outside that window that has non-zero net (late-night or early sales). Sorted by hour. `amount` is a plain integer (minor units). |
| `WAREHOUSE` / `VAN` | Keep forcing 0 sales (vans' wholesale invoices are not POS sales); `hourlySales` zero-filled.                                                                                                                                                                                                                                |

`asOf` = server `now` (ISO). The FE polls every 60 s (01 §15) — keep the query cheap (index `Order(tenantId, locationId, paidAt)`, `Payment(tenantId, locationId, kind, createdAt)`); consider a 30 s per-location cache.

Errors: 401; `VALIDATION_FAILED` (no header); `LOCATION_NOT_ALLOWED` 403 (bad header, 01 §5.2); `FORBIDDEN {permission:'dashboard.view'}`.

---

### 4.8 `GET /api/v1/dashboard/locations` — DASH-002 (A-296)

Guards: `@RequirePermission('dashboard.view')` **and** `@RequirePermission('report.sales.view')` (cashier → 403). No location header needed.

Algorithm: for every location in `ctx.locations` (active, allowed — owner sees MAIN, BAKERY, STORE, VAN1; manager MAIN, BAKERY): row = `{ location: {id, code, name, type}, ...summaryFor(location) }` (identical figures to DASH-001 for that location, without `asOf`). Sort rows by `salesToday.amount` desc. Totals: `salesToday = Σ`, `ordersToday = Σ`, `averageOrderValue = round(Σsales / Σorders)` or 0, `lowStockItems = Σ`.

Response (verbatim):

```ts
/** DASH-002: one location's figures for today. */
export interface LocationDashboardRow extends Omit<DashboardSummary, 'asOf'> {
  location: Pick<Location, 'id' | 'code' | 'name' | 'type'>;
}
/** DASH-002 Location Dashboard: today across every location the user can see. */
export interface LocationDashboard {
  asOf: IsoDateTime;
  totals: {
    salesToday: Money;
    ordersToday: number;
    averageOrderValue: Money;
    lowStockItems: number;
  };
  locations: LocationDashboardRow[];
}
```

```json
{
  "asOf": "2026-10-15T08:42:00.000Z",
  "totals": {
    "salesToday": { "amount": 14211000, "currency": "LKR" },
    "ordersToday": 104,
    "averageOrderValue": { "amount": 136644, "currency": "LKR" },
    "lowStockItems": 5
  },
  "locations": [
    {
      "location": {
        "id": "loc_01MAIN",
        "code": "MAIN",
        "name": "Main Restaurant",
        "type": "RESTAURANT"
      },
      "salesToday": { "amount": 9654300, "currency": "LKR" },
      "ordersToday": 61,
      "averageOrderValue": { "amount": 158267, "currency": "LKR" },
      "openTables": 2,
      "pendingKots": 1,
      "lowStockItems": 3,
      "hourlySales": [{ "hour": 7, "amount": 412300 }]
    },
    {
      "location": {
        "id": "loc_01STORE",
        "code": "CST",
        "name": "Central Store",
        "type": "WAREHOUSE"
      },
      "salesToday": { "amount": 0, "currency": "LKR" },
      "ordersToday": 0,
      "averageOrderValue": { "amount": 0, "currency": "LKR" },
      "openTables": 0,
      "pendingKots": 0,
      "lowStockItems": 1,
      "hourlySales": [{ "hour": 7, "amount": 0 }]
    }
  ]
}
```

Errors: 401; `FORBIDDEN {permission:'dashboard.view' | 'report.sales.view'}`.

Performance: compute all locations in **one** set of grouped queries (`GROUP BY locationId`), not one per location.

---

## 5. Business rules

1. **Sale recognition** (A-287): a sale is a `PAID` or `VOIDED` order counted on the tenant-local day/hour of `paidAt`. `CANCELLED` orders were never sales (REP-005 only).
2. **Refund recognition** (A-287): every `REFUND` payment counts on the day/hour it was made, by its method, the refunded order's type and the person who made it — in every breakdown — so each breakdown sums to `net` (tested).
3. `net = sales − refunds`; `orders` excludes voided; `averageOrder = round(net / orders)`.
4. `gross` before discounts; `charges` = service + other charges; `tax` = tax on VAT-exclusive lines (A-203). Sales/charges/tax of an order voided later still count in its paid period (the refund offsets `net`).
5. **Other channels** (A-287): wholesale invoices (not voided, A-311) and staff meals (not voided, A-312, at sale price) are shown separately, never in POS sales. Vans appear on REP-003 as `WHOLESALE` rows only when the tenant has `WHOLESALE`.
6. **Scope** = one accessible location or all active accessible ones; other locations → `FORBIDDEN LOCATION_ACCESS`.
7. **Period** = inclusive local dates, default last 7 days (today − 6 … today), swapped if reversed, invalid → default, ≤ 366 day buckets (A-288).
8. **Timezone**: all day/hour/month boundaries use `Tenant.timezone` (01 §10).
9. **REP-002** values products at line net after discounts, less refunds of that product (A-289); voided orders are excluded entirely from REP-002 sold quantities.
10. **REP-003** POS rows exclude WAREHOUSE and VAN locations; shares are of positive POS net only.
11. **REP-004** is the ledger: opening = before period; closing = opening + in − out; status as of now (A-249, A-289). Made-to-order dishes are excluded.
12. **REP-005** lists exceptions with approver and reason; removed items come from the audit log; amounts per §4.5 (A-289).
13. **REP-007** uses HR-003 attendance rules (10-min grace), REP-001 by-cashier sales, drawer variance on shifts **closed** by the employee, and non-voided meals; inactive employees are excluded; people with nothing in the period are omitted (A-294).
14. **Dashboard** (A-296): DASH-001 is the current location only; DASH-002 is every accessible active location, needs `report.sales.view`, busiest first; each row equals DASH-001 for that location.
15. Reports are **read-only** and never audited.

---

## 6. State machines

None — read-only module. (Order/payment/meal/shift states that feed the reports are defined in 07 and 16.)

---

## 7. Sensitive actions used

None.

---

## 8. Acceptance tests

### From `reports.test.ts`

Seed: 30 days of POS history before today at Main and Bakery (A-290, ~600 orders, `HX-…`), 30 days of HR history (A-295), wholesale history on Van 1.

1. **REP-001 month of history.** Given owner, When `GET /reports/sales?from=<today−30>&to=<today−1>&locationId=all`, Then `totals.orders > 400`; `byDay.length = 30`; Σ `byDay.net` = `totals.net`; Σ `byPayment.net` = `totals.net`; `totals.discounts > 0`; `totals.refunds > 0`; `byCashier` names include `'Fathima Rizvi'` and `'Priya Nathan'`; `channels.wholesale.invoices > 0`; `channels.staffMeals.meals > 0`.
2. **Sale on payment, refund on void/return.** Given owner reads `GET /reports/sales?from=today&to=today&locationId=loc_01MAIN` (before). As cashier: create a 10 % ORDER discount adjustment approved by PIN 2222 (`LOYAL_CUSTOMER`); pay sale A (2× `prd_01K01`, 3× `prd_01S01`) with that discount; pay sale B (same lines) and void it (PIN 2222, `DUPLICATE_SALE`); pay sale C and return 1 kottu (PIN 2222, `CUSTOMER_RETURNED`, refund CASH). As owner read again (after). Then `after.sales − before.sales = A.total + B.total + C.total`; `after.refunds − before.refunds = B.total + refund(C)`; `after.net − before.net = A.total + C.total − refund(C)`; `after.orders − before.orders = 2`; `after.discounts − before.discounts = A.discountTotal + B.discountTotal + C.discountTotal`. `GET /reports/products` (today, Main) row `prd_01K01` has `returned ≥ 1`. `GET /reports/voids` (today, Main): `voided` row for B has `approvedBy:'Suresh Kumar'`, `reason:'Duplicate sale'`; `refunds` row for C has `amount.amount = refund`, `reason:'Customer returned item'`; `discounts` row for A has `kind:'DISCOUNT'`, `approvedBy:'Suresh Kumar'`, `amount.amount = A.discountTotal`.
3. **Refund of an earlier sale lands in the refund period.** Given a sale paid 3 days ago (paidAt and payment createdAt back-dated) and a 1-kottu return today. When `GET /reports/sales` for (today, Main) and for (today−6 … today, all), Then for both: Σ `byDay.net` = Σ `byPayment.net` = Σ `byType.net` = Σ `byCashier.net` = Σ `byHour.net` = `totals.net`.
4. **REP-003 adds up.** Given owner, When `GET /reports/locations?from=<today−30>&to=today&locationId=all`, Then Σ POS rows `net` = `totals.net` = REP-001 `totals.net` for the same params; the `WHOLESALE` row's `name` is `'Van 1'`; Σ POS `shareBps ≥ 9990`.
5. **REP-004 reconciles.** Given owner, When `GET /reports/stock?from=<today−7>&to=today&locationId=loc_01MAIN`, Then for every row `closing = onHandNow`; row `prd_01S01` `closing` = `GET /inventory/prd_01S01` level at Main `onHand`, and `sold > 0`; `totals.staffMeals ≥ 0`.
6. **Access.** Given cashier, When `GET /reports/sales`, Then `FORBIDDEN`. Given manager, When `GET /reports/sales?locationId=loc_01STORE`, Then `FORBIDDEN`; When `GET /reports/locations?locationId=all`, Then row names sorted = `['Bakery Outlet','Main Restaurant']`.
7. **REP-007 per employee.** Given manager, When `GET /reports/staff?from=<today−29>&to=today&locationId=loc_01MAIN`, Then Fathima: `worked > 15`, `minutes > worked × 7 × 60`, `late ≥ 3`; Arun `absent ≥ 2`; Suresh `unrostered = 2`, `shiftsClosed > 10`, `shortShifts > 0`; `totals.meals > 0`; no row named `'Priya Nathan'`; `totals.minutes`, `totals.net`, `totals.variance`, `totals.mealValue` equal the sums of the rows.
8. **REP-007 matches REP-001 by cashier.** Given manager reads Fathima's `orders` for today (before); cashier pays a sale; manager reads `GET /reports/staff` and `GET /reports/sales` for the 30-day Main period. Then `staff.totals.net` = Σ `sales.byCashier.net`; for every `byCashier` entry the staff row with that `name` has equal `net` and `orders`; today's Fathima `orders = before + 1`; today's Kasun `minutes ≥ 89` (open clock-in counts to now).
9. **REP-007 gates.** Given cashier → `FORBIDDEN`. Given grocery owner (`loc_02TOWN`, no device) → `FEATURE_NOT_ENABLED`.

### From `dashboard.test.ts`

10. **DASH-001 counts real tables/tickets.** Given owner at Main with no open dine-in orders, When `GET /dashboard/summary`, Then `openTables 0, pendingKots 0`. When a DINE_IN order on `tbl_T4` (Kottu → Kitchen, Milk Tea → Bar) is sent to the kitchen and another DINE_IN order is opened on `tbl_T5` (not sent), Then `openTables 2, pendingKots 2`. When one KOT is started → ready → completed, Then `openTables 2, pendingKots 1`.
11. **DASH-001 at a store.** Given owner at `loc_01STORE` (no device), When `GET /dashboard/summary`, Then `openTables 0, pendingKots 0, ordersToday 0, salesToday.amount 0`.
12. **DASH-002 owner.** When `GET /dashboard/locations`, Then location ids sorted = `['loc_01BAKERY','loc_01MAIN','loc_01STORE','loc_01VAN1']`; rows sorted by `salesToday` desc; `totals.salesToday` = Σ rows; `totals.ordersToday` = Σ rows; the Main row equals `GET /dashboard/summary` at Main (minus `asOf`).
13. **DASH-002 manager** → ids sorted `['loc_01BAKERY','loc_01MAIN']`.
14. **DASH-002 cashier** → 403.

### Additional backend tests

15. `?from=2026-10-10&to=2026-10-01` → response `from:'2026-10-01', to:'2026-10-10'`, 10 `byDay` entries.
16. `?from=garbage` → defaults (today − 6).
17. A payment at 23:30 local (Asia/Colombo, 18:00Z) is bucketed on that local date and hour 23.
18. REP-002 `categoryId` filter: `shareBps` unchanged vs unfiltered; `totals` only of filtered rows; `categories` still lists all.
19. REP-004 `status=LOW` returns only LOW rows; totals over those rows.
20. Dashboard (real mode): `salesToday` equals REP-001 `totals.net` for today at that location.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/reports/
  reports.module.ts
  reports.controller.ts          # /reports/sales|products|locations|stock|voids|staff
  report-scope.service.ts        # resolveScope(ctx, query) → { locationIds, period }
  period.ts                      # periodOf(), inPeriod(), localDate(), localHour()
  sales-figures.service.ts       # soldOrders(), refunds(), figures(), byDay/Hour/Payment/Type/Cashier, channels()
  product-sales.service.ts
  location-sales.service.ts
  stock-report.service.ts        # uses InventoryQueryService.trackedPairs() from 11
  voids-report.service.ts
  staff-report.service.ts        # uses AttendanceService.attendanceRow(), CashShiftsService.view() from 16
  dto/report-query.dto.ts        # from?, to?, locationId?, categoryId?, status?
  reports.e2e-spec.ts
src/modules/dashboard/
  dashboard.module.ts
  dashboard.controller.ts        # /dashboard/summary, /dashboard/locations
  dashboard.service.ts           # summaryFor(ctx, locations[]) batched
  dashboard.e2e-spec.ts
```

Dependencies: `PrismaService` (read replica optional), `RequestContext`, `SalesFiguresService` (shared by reports, location sales, staff report and dashboard — one implementation of §4.0.1), `InventoryQueryService` (11), `AttendanceService`, `CashShiftsService` (16).

### 9.2 Query DTO

```ts
export class ReportQueryDto {
  @IsOptional() @IsString() from?: string; // invalid format → default (no 400)
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() locationId?: string; // 'all' | id
  @IsOptional() @IsString() categoryId?: string; // products, stock
  @IsOptional() @IsIn(['OK', 'LOW', 'OUT']) status?: StockStatus; // stock — Decision: invalid → 400 validation.invalid (mock: matches nothing)
}
```

### 9.3 Period

```ts
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function periodOf(q: { from?: string; to?: string }, tz: string, now = new Date()) {
  const today = formatInTimeZone(now, tz, 'yyyy-MM-dd');
  const weekAgo = shiftDate(today, -6);
  let from = q.from && DATE.test(q.from) ? q.from : weekAgo;
  let to = q.to && DATE.test(q.to) ? q.to : today;
  if (from > to) [from, to] = [to, from];
  const days: string[] = [];
  for (let d = from; d <= to && days.length < 366; d = shiftDate(d, 1)) days.push(d);
  return {
    from,
    to,
    days,
    start: fromZonedTime(`${from}T00:00:00.000`, tz),
    end: fromZonedTime(`${to}T23:59:59.999`, tz),
  };
}
const shiftDate = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
```

### 9.4 Figures (TypeScript bucketing variant)

```ts
function figures(sold: SoldRow[], refunds: RefundRow[], cur: CurrencyCode): SalesFigures {
  const m = (amount: number) => ({ amount, currency: cur });
  const sum = (f: (o: SoldRow) => number) => sold.reduce((s, o) => s + f(o), 0);
  const sales = sum((o) => o.totalMinor);
  const refundTotal = refunds.reduce((s, r) => s + r.amountMinor, 0);
  const paid = sold.filter((o) => o.status === 'PAID');
  const net = sales - refundTotal;
  return {
    gross: m(sum((o) => o.subtotalMinor)),
    discounts: m(sum((o) => o.discountTotalMinor)),
    charges: m(sum((o) => o.serviceChargeMinor + o.chargesMinor)),
    tax: m(sum((o) => o.taxMinor)),
    sales: m(sales),
    refunds: m(refundTotal),
    net: m(net),
    orders: paid.length,
    items: paid.reduce((s, o) => s + o.itemsNet, 0), // Σ(quantity − returnedQuantity) per order
    averageOrder: m(paid.length ? Math.round(net / paid.length) : 0),
  };
}
```

`byCashier` must return internal `refunds` per name (used by REP-007) but the REP-001 response omits it.

### 9.5 Dashboard batching

```sql
-- today's sold + refunds per location and local hour, one query
SELECT o."locationId", EXTRACT(HOUR FROM o."paidAt" AT TIME ZONE $tz)::int AS hour,
       SUM(o."totalMinor") AS amount, COUNT(*) FILTER (WHERE o.status = 'PAID') AS orders
FROM "Order" o
WHERE o."tenantId"=$t AND o."locationId"=ANY($locs) AND o.status IN ('PAID','VOIDED') AND o."paidAt" BETWEEN $start AND $end
GROUP BY 1, 2
UNION ALL
SELECT p."locationId", EXTRACT(HOUR FROM p."createdAt" AT TIME ZONE $tz)::int, -SUM(p."amountMinor"), 0
FROM "Payment" p
WHERE p."tenantId"=$t AND p."locationId"=ANY($locs) AND p.kind='REFUND' AND p."createdAt" BETWEEN $start AND $end
GROUP BY 1, 2;

-- open tables
SELECT "locationId", COUNT(DISTINCT "tableId") FROM "Order"
WHERE "tenantId"=$t AND "locationId"=ANY($locs) AND type='DINE_IN' AND status IN ('OPEN','HELD') AND "tableId" IS NOT NULL
GROUP BY 1;

-- pending KOTs
SELECT "locationId", COUNT(*) FROM "Kot"
WHERE "tenantId"=$t AND "locationId"=ANY($locs) AND kind='SEND' AND status <> 'COMPLETED' GROUP BY 1;
```

Low stock: reuse 11's level query (on hand per tracked pair vs `minStock`) grouped by location; count `onHand <= 0 OR (minStock > 0 AND onHand <= minStock)`.

### 9.6 Consistency

Wrap each report in `prisma.$transaction(fn, { isolationLevel: 'RepeatableRead' })` (read-only) so totals and breakdowns come from the same snapshot (the "breakdowns sum to net" invariant must hold under concurrent writes).
