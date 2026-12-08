# 20 — Consolidated Prisma Schema

> **This document is authoritative for the database.** Each of the module docs 02–18 has a "Data model" section written on its own. This doc merges all of them into one `prisma/schema.prisma` that you can paste in directly. Where a module doc's model differs from the one here, **20 is authoritative** (every difference is listed in §4 _Reconciliation notes_).
>
> Validated with `prisma validate` (Prisma CLI 5.22.0). The generated DDL (`prisma migrate diff --from-empty`) and the raw SQL in §5 were applied to PostgreSQL (PGlite, PG 16 compatible) without errors. 85 models, 46 enums.

---

## 1. Conventions used in the schema

| Concern                   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Naming                    | PascalCase models, camelCase fields, **no `@map`/`@@map`**. Table names are the model names (quoted in SQL: `"Order"`, `"StockMovement"`).                                                                                                                                                                                                                                                                                            |
| IDs                       | `String @id`, ULID generated in the service (`<prefix>_<ulid>` recommended, 01 §10). There is no `@default`, so the service always passes an id. Composite natural keys are used where the docs define them (`LocationProduct`, `StockLevel`, `PosSettings`, `ChargeType`, `PinLock`, `DocumentSequence`, …).                                                                                                                         |
| Tenancy                   | Every tenant-owned table has `tenantId String` and an index (or PK) that starts with `tenantId`. Child line tables also carry `tenantId` (for the scope extension), but they are indexed by their parent FK because they are always read through the parent.                                                                                                                                                                          |
| Instants                  | `DateTime @db.Timestamptz(3)`. Serialise as ISO-8601 UTC with milliseconds.                                                                                                                                                                                                                                                                                                                                                           |
| Plain dates               | `DateTime @db.Date` (`Employee.joinedAt`, `RosterAssignment.date`, `AttendanceRecord.date`, `PurchaseOrder.expectedDate`, `ProductionPlan.planDate`, `ProductionBatch.planDate`, `WholesaleInvoice.dueDate`). Prisma returns these as `Date` at UTC midnight. Format them with UTC getters (`d.toISOString().slice(0,10)`) and parse `'YYYY-MM-DD'` as `new Date(s + 'T00:00:00Z')`. Never apply the tenant timezone to a `@db.Date`. |
| Money                     | Integer **minor units**. The column suffix follows the owning doc: `…Minor` (catalog, customers, purchasing, staff) or `…Amount` / `amount` (orders, wholesale). Currency is the tenant currency (`Tenant.currency`). It is only stored where a doc says so (`Product.currency`, `Order.currency`, wholesale documents). See §1.2 for when to use `BigInt`.                                                                           |
| Rates                     | Basis points `Int` (`…Bps`).                                                                                                                                                                                                                                                                                                                                                                                                          |
| Quantities                | `Int`, whole units everywhere (ingredients included, A-255/A-262).                                                                                                                                                                                                                                                                                                                                                                    |
| Enums                     | Each enum is declared once in the _ENUMS_ block, even when several docs use it (`PaymentMethod`, `TaxMode`, `StockUnit`, `ProductKind`, `PreparedDisposition`, …). `UiMode` and `LimitCode` keep **lower-case** values because the FE sends them as-is. Permissions (`'pos.order.void'`) and sensitive-action codes contain dots, so they stay `String` / `String[]`.                                                                 |
| Snapshots                 | Columns named `…Name`, `…Code` or `…Label` beside an id are **point-in-time copies** returned by the API. They are never re-derived.                                                                                                                                                                                                                                                                                                  |
| Actor columns             | `…UserId` = `User.id` (as in `AuditEvent.userId`). `…TenantUserId` = `TenantUser.id`. `…EmployeeId` / `approvedById` = `Employee.id`. These are **not** FKs: they are audit snapshots stored beside the name. Users and employees are never deleted, only deactivated.                                                                                                                                                                |
| Relations / `onDelete`    | `onDelete: Restrict` on every relation (nothing important is hard-deleted). **`Cascade` is used only for "replace-all" child sets**: `ProductBarcode`, `CustomerPhone`, `WholesaleShopPhone`, `EmployeeLocation`, `TenantUserRole`, `TenantUserLocation`, `RecipeLine`, `ProductionFormulaLine`, `ProductionPlanLine` and `PurchaseOrderLine` (draft edits), and `DeviceActivation`.                                                  |
| FKs to `Tenant`           | Only on master/config tables (`Location`, `TenantUser`, `Role`, `Employee`, `Device`, `Category`, `Product`, `Customer`, `Supplier`, …). Transactional rows get their integrity from their parent FKs. Cross-tenant mismatches (a T1 order pointing at a T2 location) are prevented by the service, which always loads parents through the tenant-scoped client (404 otherwise).                                                      |
| Denormalised `locationId` | Where `locationId` is a copy of the parent's location (`Payment`, `OrderReturn`, `Kot`, `OrderDelivery`, `GoodsReceipt`, `ProductionBatch`, `CustomerLedgerEntry`) it has **no FK**. `AuditEvent` has no FKs at all.                                                                                                                                                                                                                  |
| Optimistic locking        | `Order.version`, `PurchaseOrder.version` (`UPDATE … WHERE id=? AND version=?`; 0 rows → 409, 07 §9.4).                                                                                                                                                                                                                                                                                                                                |

### 1.1 Tenant scoping: Prisma client extension

`PrismaService` exposes two clients:

- `prisma.raw` is the plain `PrismaClient`. It is only for auth/bootstrap: login, refresh, `resolveContext`, platform scripts and seeds.
- `prisma.scoped` is `raw.$extends(tenantScope)` and is used by every module.

```ts
// src/common/prisma/tenant-scope.extension.ts
import { Prisma, PrismaClient } from '@prisma/client';
import { ClsServiceManager } from 'nestjs-cls';

/** Global / auth-bootstrap models — NOT auto-scoped (use prisma.raw). */
export const GLOBAL_MODELS: ReadonlySet<Prisma.ModelName> = new Set<Prisma.ModelName>([
  'User', // global login identity (email unique across tenants)
  'Tenant', // the tenant row itself
  'RefreshToken', // has tenantId, but is looked up by tokenHash before any context exists
]);

const TENANT_MODELS: ReadonlySet<string> = new Set(
  Object.values(Prisma.ModelName).filter((m) => !GLOBAL_MODELS.has(m)),
);

export const tenantScope = Prisma.defineExtension({
  name: 'tenant-scope',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (!TENANT_MODELS.has(model)) return query(args);
        const tenantId = ClsServiceManager.getClsService().get<string>('tenantId');
        if (!tenantId) throw new Error(`Tenant context missing for ${model}.${operation}`);
        const a: any = args ?? {};
        switch (operation) {
          case 'create':
            a.data = { ...a.data, tenantId };
            break;
          case 'createMany':
          case 'createManyAndReturn':
            a.data = (Array.isArray(a.data) ? a.data : [a.data]).map((d: any) => ({
              ...d,
              tenantId,
            }));
            break;
          case 'upsert':
            a.where = { ...a.where, tenantId };
            a.create = { ...a.create, tenantId };
            break;
          default: // findUnique(OrThrow), findFirst(OrThrow), findMany, count, aggregate, groupBy,
            // update, updateMany, delete, deleteMany
            a.where = { ...a.where, tenantId };
        }
        return query(a);
      },
    },
  },
});

// usage
export const scoped = (raw: PrismaClient) => raw.$extends(tenantScope);
// scoped.$transaction(async (tx) => …) — the interactive tx client keeps the extension.
```

Rules that go with it:

- **Use unchecked (scalar FK) create inputs** on tenant models, e.g. `{ locationId, productId }` rather than `{ location: { connect } }`. Prisma rejects a scalar `tenantId` mixed with relation-style input.
- `findUnique({ where: { id, tenantId } })` works because Prisma 5 accepts extra non-unique filters in `WhereUniqueInput`. A row from another tenant then comes back as `null`/`P2025`, which maps to **404 `NOT_FOUND`** (01 §6).
- **Nested writes are not scoped.** For example, `order.create({ data: { lines: { create: [...] } } })` does not inject `tenantId` into the lines. Pass `tenantId` explicitly on nested creates. The column is `NOT NULL`, so a miss fails loudly. The simplest rule is to create children with their own `createMany`.
- `$queryRaw` / `$executeRaw` are **never** scoped. Every raw query (reports in 17, stock locks in 11, sequences) must contain `"tenantId" = ${ctx.tenant.id}`.
- Set the CLS `tenantId` in the auth guard, right after `resolveContext` (01 §5.2).
- Optional defence in depth: PostgreSQL RLS policies `USING ("tenantId" = current_setting('app.tenant_id'))`, with `SET LOCAL app.tenant_id` at the start of each transaction. This is not required for go-live.

**Global / non-tenant models:** `User`, `Tenant`, `RefreshToken` (raw client only).
**Platform-managed tenant models** (written only by seeds/platform scripts through `prisma.raw`, read through the scoped client): `TenantFeature`, `TenantLimit`, `Promotion`, `WholesaleRoute`, `IdempotencyKey` (written by an interceptor).

### 1.2 Money, `BigInt` and aggregates

- Unit prices, line amounts, order totals, customer/shop balances and shift amounts are `Int`. That covers up to 2,147,483,647 minor units, i.e. Rs 21.4 M per value, and the validators (05, 07, 15, 16) keep single documents well below it.
- **`BigInt`** is used where the doc's own bounds can exceed 2³¹:
  - `PurchaseOrder.totalMinor` and `GoodsReceipt.totalMinor` (12 rule 13: `quantity ≤ 100 000 × unitCost ≤ 100 000 000` gives up to 10¹³).
  - Ledger tie-breakers `StockMovement.seq` and `CustomerLedgerEntry.seq` (`BIGSERIAL`).
- Prisma returns `BigInt` columns as JS `bigint`. Convert them in the response mapper with `Number(v)`, which is exact below 2⁵³ ≈ 9 × 10¹⁵. Never send a raw `bigint` to `JSON.stringify` (it throws).
- **Aggregates:** PostgreSQL `SUM(int)` returns `bigint`, and `COUNT(*)` returns `bigint`. `$queryRaw` therefore yields `bigint` for every report sum in 17 (period totals across a tenant can exceed 2³¹). Map them with `Number()`, or cast in SQL (`SUM(x)::float8` is not recommended; prefer `::numeric` → string → `Number`). Prisma's `aggregate({ _sum })` on an `Int` column returns `number` but may lose precision past 2⁵³, which is not a concern here.
- Wholesale document money stays `Int`, as in 15. If wholesale invoices ever approach Rs 21 M, move `totalAmount`, `creditAmount` and the `balance…Amount` columns to `BigInt` together.

### 1.3 Append-only tables

These tables are never updated or deleted by the application. Corrections are new rows.

| Table                                            | Why                                         |
| ------------------------------------------------ | ------------------------------------------- |
| `AuditEvent`                                     | 04: immutable audit log                     |
| `StockMovement`                                  | 11: the stock ledger (`balanceAfter` chain) |
| `StockAdjustment`                                | 11: document 1:1 with its movement          |
| `CustomerLedgerEntry`                            | 10 §9.3: account ledger                     |
| `CustomerPayment`                                | 10: "Immutable"                             |
| `DeliveryStatusEvent`                            | 09: status history                          |
| `CashDrawerEvent`                                | 06: drawer openings                         |
| `CashShiftEvent`                                 | 16: cash in/out                             |
| `PreparedItemUse`                                | 13: consumption trail                       |
| `WholesaleCollection`, `WholesaleAllocation`     | 15 rule W-10: allocation stored at creation |
| `WholesaleInvoiceShare`, `WholesaleInvoicePrint` | 15: share/print log                         |

At the database level they are enforced with a trigger that raises on `UPDATE`, `DELETE` and `TRUNCATE` (§5.3). A session-local escape hatch (`SET LOCAL app.allow_append_only_maintenance = 'on'`) exists only for the demo-seed `--reset` (19 §10.3) and for data-protection tooling. An alternative or addition is to `REVOKE UPDATE, DELETE, TRUNCATE ON … FROM app_role` for the runtime DB role.

```sql
CREATE OR REPLACE FUNCTION forbid_append_only_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.allow_append_only_maintenance', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION '% on "%" is not allowed: append-only table', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER "AuditEvent_append_only" BEFORE UPDATE OR DELETE ON "AuditEvent"
  FOR EACH ROW EXECUTE FUNCTION forbid_append_only_mutation();
CREATE TRIGGER "AuditEvent_no_truncate" BEFORE TRUNCATE ON "AuditEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_append_only_mutation();
-- …same for every table in the list (loop in §5.3)
```

`ERRCODE restrict_violation` (23001) reaches Prisma as an unknown DB error. The global filter maps it to **500 `INTERNAL_ERROR`**, because hitting it is a bug.

### 1.4 Document numbering (`DocumentSequence`)

01 §11 is canonical. `nextValue` is **the next number to issue** (default 1). Allocation happens inside the caller's transaction:

```sql
INSERT INTO "DocumentSequence" ("tenantId", scope, key, "nextValue", "updatedAt")
VALUES ($tenantId, $scope, $key, 2, now())
ON CONFLICT ("tenantId", scope, key)
DO UPDATE SET "nextValue" = "DocumentSequence"."nextValue" + 1, "updatedAt" = now()
RETURNING "nextValue" - 1 AS issued;          -- 1, 2, 3 … (row-locked until commit)
```

| scope    | key               | Format                             | Owner                             |
| -------- | ----------------- | ---------------------------------- | --------------------------------- |
| `ORDER`  | `locationId`      | `<LOC>-000001`                     | 07                                |
| `RETURN` | `locationId`      | `RTN-<LOC>-000001`                 | 07                                |
| `KOT`    | `locationId`      | `KOT-<LOC>-000001`                 | 08                                |
| `TENANT` | `ADJ` `TRF`       | `ADJ-000001` …                     | 11, 14                            |
| `TENANT` | `PO` `GRN`        | `PO-000001` …                      | 12                                |
| `TENANT` | `PLN` `BAT`       | `PLN-000001` …                     | 14                                |
| `TENANT` | `WIN` `COL` `WRN` | `WIN-000001` …                     | 15                                |
| `TENANT` | `SML` `SFT`       | `SML-000001` …                     | 16                                |
| `TENANT` | `PAY`             | `PAY-000001`                       | 10                                |
| `TENANT` | `SUP` `SHP`       | `SUP-001`, `SHP-001` (3-digit pad) | 12, 15 (recommended over count+1) |
| `TENANT` | `EMP`             | `E001` (3-digit pad)               | 16                                |

Seed (19 §10.2): set `nextValue = lastUsed + 1`. For example, PO last used 6 → `nextValue = 7` → next issued `PO-000007`.

---

## 2. Model index

| Model                        | Owning doc | Purpose                                                                         |
| ---------------------------- | ---------- | ------------------------------------------------------------------------------- |
| `DocumentSequence`           | 01 §11     | Gap-free document number counters (per location / per tenant)                   |
| `IdempotencyKey`             | 01 §12     | Replay store for `Idempotency-Key` on money-moving POSTs (24 h)                 |
| `User`                       | 02         | Global login identity (email + password hash)                                   |
| `Tenant`                     | 02 / 18    | Business account: currency, timezone, languages, branding, status               |
| `Location`                   | 02 / 18    | Shop / kitchen / store / van; `code` used in document numbers                   |
| `TenantUser`                 | 02 / 18    | Membership of a user in a tenant (JWT subject), UI preference, employee link    |
| `TenantUserRole`             | 02 / 18    | Roles of a membership                                                           |
| `TenantUserLocation`         | 18         | Allowed locations of a membership (empty = all)                                 |
| `Employee`                   | 16 (+02)   | Staff member: PIN authority, HR fields, allowance                               |
| `EmployeeLocation`           | 16         | Ordered locations of an employee                                                |
| `Device`                     | 02 / 18    | Registered till / tablet / KDS at a location                                    |
| `DeviceActivation`           | 18         | Simulated pairing code per device                                               |
| `RefreshToken`               | 02         | Rotating refresh tokens (family reuse detection)                                |
| `EmployeeVerification`       | 02 / 03    | Single-use PIN verification for sensitive actions                               |
| `PinLock`                    | 02         | Wrong-PIN counter / lockout per device                                          |
| `Role`                       | 03 / 18    | Role with permission codes; owner role locked                                   |
| `TenantFeature`              | 03         | Purchased modules (platform-managed)                                            |
| `TenantLimit`                | 03 / 18    | Plan limits: locations / devices / users                                        |
| `Reason`                     | 04         | Reason codes for sensitive actions                                              |
| `AuditEvent`                 | 04         | Immutable audit log of every write                                              |
| `Category`                   | 05         | Product category tree                                                           |
| `Product`                    | 05 (+13)   | Product master: sellable items and stock-only ingredients                       |
| `ProductBarcode`             | 05         | Ordered barcodes, unique per tenant                                             |
| `LocationProduct`            | 05         | Per-location enablement, availability, price override, station, quick-pad order |
| `QuickPadLayout`             | 05         | Location or device quick-pad layout                                             |
| `KitchenStation`             | 05 / 18    | Kitchen station + printer at a location                                         |
| `PosSettings`                | 06 / 18    | Per-location service charge, tax, discount cap, return window, receipt          |
| `ChargeType`                 | 06 / 18    | Charges offered at a location                                                   |
| `PaymentMethodSetting`       | 06 / 18    | Business-wide payment method on/off                                             |
| `Promotion`                  | 06         | Seeded promotional discounts                                                    |
| `SaleAdjustment`             | 06 (+07)   | Approved discount / charge / price change, attachable to an order               |
| `CashDrawerEvent`            | 06         | "No sale" drawer openings                                                       |
| `Order`                      | 07         | Sale / restaurant order, totals snapshot, cancellation approval                 |
| `OrderLine`                  | 07         | Order line with quantity counters and price snapshot                            |
| `Payment`                    | 07         | SALE / REFUND payments                                                          |
| `OrderReturn`                | 07         | Return of a paid order (`RTN-`)                                                 |
| `OrderReturnLine`            | 07         | Returned units per line                                                         |
| `RestaurantTable`            | 08         | Dine-in tables (status derived)                                                 |
| `Kot`                        | 08         | Kitchen order ticket (SEND / CANCEL)                                            |
| `KotItem`                    | 08         | KOT items, cancel disposition                                                   |
| `OrderDelivery`              | 09         | Delivery details + status, 1:1 with a DELIVERY order                            |
| `DeliveryStatusEvent`        | 09         | Delivery status history                                                         |
| `Customer`                   | 10         | Customer with outstanding credit                                                |
| `CustomerPhone`              | 10         | Customer phones (unique per tenant)                                             |
| `CustomerPayment`            | 10         | Money received on account (`PAY-`)                                              |
| `CustomerLedgerEntry`        | 10         | Account ledger (opening, credit sales, returns, voids, payments)                |
| `StockMovement`              | 11         | Stock ledger (append-only)                                                      |
| `StockLevel`                 | 11         | Materialised on-hand + min-stock per (product, location)                        |
| `StockAdjustment`            | 11         | Count / add / remove / wastage / staff-meal adjustments (`ADJ-`)                |
| `StockTransfer`              | 11         | Transfers between locations (`TRF-`)                                            |
| `StockTransferLine`          | 11         | Transfer lines (sent / received)                                                |
| `Supplier`                   | 12         | Suppliers                                                                       |
| `PurchaseOrder`              | 12         | Purchase orders (`PO-`)                                                         |
| `PurchaseOrderLine`          | 12         | PO lines (ordered / received, unit cost)                                        |
| `GoodsReceipt`               | 12         | Goods received notes (`GRN-`)                                                   |
| `GoodsReceiptLine`           | 12         | GRN lines, each linked to its PURCHASE movement                                 |
| `Recipe`                     | 13         | Recipe of a made-to-order dish                                                  |
| `RecipeLine`                 | 13         | Ingredient quantity per serving                                                 |
| `PreparedItem`               | 13         | Prepared (e.g. cancelled-after-cooking) units available to resell               |
| `PreparedItemUse`            | 13         | Consumption of prepared units by orders / staff meals                           |
| `ProductionFormula`          | 14         | Bakery formula (yield per run)                                                  |
| `ProductionFormulaLine`      | 14         | Raw materials per run                                                           |
| `ProductionPlan`             | 14         | Daily production plan (`PLN-`)                                                  |
| `ProductionPlanLine`         | 14         | Planned quantity per product → batch                                            |
| `ProductionBatch`            | 14         | Production run (`BAT-`)                                                         |
| `ProductionBatchConsumption` | 14         | Planned / actual raw material use per batch                                     |
| `WholesaleRoute`             | 15         | Van route (seed/admin)                                                          |
| `WholesaleShop`              | 15         | Wholesale customer shop                                                         |
| `WholesaleShopPhone`         | 15         | Shop phones                                                                     |
| `WholesalePrice`             | 15         | Tenant wholesale price list                                                     |
| `WholesaleInvoice`           | 15         | Van invoice (`WIN-`), voided in place                                           |
| `WholesaleInvoiceLine`       | 15         | Invoice lines                                                                   |
| `WholesaleInvoiceShare`      | 15         | Share log                                                                       |
| `WholesaleInvoicePrint`      | 15         | Print log                                                                       |
| `WholesaleCollection`        | 15         | Money collected from a shop (`COL-`)                                            |
| `WholesaleReturn`            | 15         | Goods returned by a shop (`WRN-`)                                               |
| `WholesaleReturnLine`        | 15         | Return lines with condition                                                     |
| `WholesaleAllocation`        | 15         | Where collection / return money was applied                                     |
| `ShiftTemplate`              | 16         | Roster shift templates                                                          |
| `RosterAssignment`           | 16         | Employee shift per location per day                                             |
| `AttendanceRecord`           | 16         | Clock in / out                                                                  |
| `CashShift`                  | 16         | Cash-drawer shift per device (`SFT-`)                                           |
| `CashShiftEvent`             | 16         | Cash in / out during a shift                                                    |
| `StaffMeal`                  | 16         | Staff meal (`SML-`), voidable                                                   |
| `StaffMealLine`              | 16         | Staff meal lines                                                                |

17 (reports) owns **no tables**.

---

## 3. Schema

Paste the following as `prisma/schema.prisma`. Then create the first migration with `prisma migrate dev --create-only --name init`, append §5 to the generated `migration.sql`, and apply it.

```prisma
// =============================================================================
// AIRA POS — consolidated Prisma schema (backend-doc/20-prisma-schema.md)
// PostgreSQL 15+, Prisma 5.x. Shared database, tenantId on every tenant-owned row.
// IDs: ULID strings (optionally "<prefix>_<ulid>"). Money: integer minor units.
// All instants are timestamptz(3); plain calendar dates are `date`.
// =============================================================================

generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// =============================================================================
// ENUMS (declared once, shared by all modules)
// =============================================================================

// ---- 02 identity / 03 access / 18 settings ----------------------------------
enum TenantStatus {
  ACTIVE
  TRIAL
  SUSPENDED
}

enum UiMode {
  modern
  classic
}

/// SET-001 classic screen colours (lower-case: sent as-is by the FE)
enum ColourPalette {
  original
  semantic
}

/// SET-001 modern colour theme (lower-case: sent as-is by the FE)
enum ModernTheme {
  blue
  green
  teal
  purple
  orange
  slate
}

enum LocationType {
  RESTAURANT
  RETAIL
  BAKERY
  WAREHOUSE
  MIXED
  VAN
}

enum UserStatus {
  ACTIVE
  INACTIVE
}

enum DeviceType {
  POS_TERMINAL
  TABLET
  KITCHEN_DISPLAY
  BACK_OFFICE
}

enum FeatureCode {
  POS_RETAIL
  POS_RESTAURANT
  KOT
  TABLE_MANAGEMENT
  DELIVERY
  INVENTORY
  PURCHASING
  RECIPES
  BAKERY_PRODUCTION
  WHOLESALE
  FIELD_SALES
  HR
  ATTENDANCE
  ADVANCED_REPORTING
}

enum LimitCode {
  locations
  devices
  users
}

// ---- 05 catalog ---------------------------------------------------------------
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

// ---- 06 pos config & adjustments ---------------------------------------------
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

// ---- 07 orders ------------------------------------------------------------------
enum OrderType {
  RETAIL
  DINE_IN
  TAKEAWAY
  DELIVERY
}

enum OrderStatus {
  OPEN
  HELD
  PAID
  CANCELLED
  VOIDED
}

enum PaymentKind {
  SALE
  REFUND
}

enum PaymentStatus {
  CAPTURED
  REFUNDED
}

enum PreparedDisposition {
  NOT_PREPARED
  RESALE
  WASTAGE
  STAFF_MEAL
}

// ---- 08 restaurant & kitchen -----------------------------------------------------
enum KotKind {
  SEND
  CANCEL
}

enum KotStatus {
  NEW
  PREPARING
  READY
  COMPLETED
}

// ---- 09 delivery -------------------------------------------------------------------
enum DeliveryStatus {
  NEW
  CONFIRMED
  PREPARING
  READY
  OUT_FOR_DELIVERY
  DELIVERED
  CANCELLED
}

// ---- 10 customers -----------------------------------------------------------------
enum CustomerType {
  RETAIL
  REGULAR
  CORPORATE
}

enum CustomerLedgerKind {
  OPENING
  CREDIT_SALE
  RETURN
  VOID
  PAYMENT
}

enum CustomerPaymentMethod {
  CASH
  CARD
  BANK_TRANSFER
}

// ---- 11 inventory -----------------------------------------------------------------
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

// ---- 12 purchasing ----------------------------------------------------------------
enum PurchaseOrderStatus {
  DRAFT
  ORDERED
  PARTIALLY_RECEIVED
  RECEIVED
  CANCELLED
}

// ---- 13 recipes -------------------------------------------------------------------
enum PreparedStoredStatus {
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

// ---- 14 bakery production ---------------------------------------------------------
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

// ---- 15 wholesale -----------------------------------------------------------------
enum WholesalePaymentMethod {
  CASH
  BANK_TRANSFER
  CHEQUE
}

enum ShareChannel {
  SHARE
  WHATSAPP
  COPY
}

enum ReturnCondition {
  GOOD
  DAMAGED
  EXPIRED
  WASTAGE
}

enum AllocationSource {
  COLLECTION
  RETURN
}

// ---- 16 staff & HR ----------------------------------------------------------------
enum AttendanceMethod {
  PIN
}

enum CashShiftStatus {
  OPEN
  CLOSED
}

enum CashShiftEventType {
  CASH_IN
  CASH_OUT
}

enum StaffMealSource {
  HR
  POS
}

enum StaffMealStatus {
  RECORDED
  VOIDED
}

// =============================================================================
// 01 — PLATFORM (numbering, idempotency)
// =============================================================================

/// 01 §11. Gap-free document numbers, allocated inside the caller's transaction.
/// scope/key: ORDER|RETURN|KOT + locationId (per location); TENANT + prefix (ADJ, TRF, PO, GRN,
/// PLN, BAT, WIN, COL, WRN, SML, SFT, PAY, SUP, SHP, EMP). `nextValue` = the next number to issue.
model DocumentSequence {
  tenantId  String
  scope     String
  key       String
  nextValue Int      @default(1)
  updatedAt DateTime @updatedAt @db.Timestamptz(3)

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)

  @@id([tenantId, scope, key])
}

/// 01 §12 (recommended). Replay store for `Idempotency-Key` on money-moving POSTs. Purge after 24 h.
model IdempotencyKey {
  tenantId     String
  key          String
  method       String
  path         String
  requestHash  String
  statusCode   Int
  responseBody Json
  createdAt    DateTime @default(now()) @db.Timestamptz(3)
  expiresAt    DateTime @db.Timestamptz(3)

  @@id([tenantId, key])
  @@index([expiresAt])
}

// =============================================================================
// 02 — AUTH & IDENTITY  (+ columns written by 18 settings)
// =============================================================================

/// Global login identity (not tenant-scoped).
model User {
  id           String   @id
  email        String   @unique /// lower-cased, trimmed
  displayName  String
  passwordHash String /// argon2id — never returned / audited
  createdAt    DateTime @default(now()) @db.Timestamptz(3)
  updatedAt    DateTime @updatedAt @db.Timestamptz(3)

  memberships TenantUser[]
}

/// Global. `branding` in the API = { logoText, primaryColor?, uiMode, allowStaffUiChoice }.
model Tenant {
  id                 String       @id
  code               String       @unique
  name               String
  status             TenantStatus @default(ACTIVE)
  currency           String       @default("LKR") @db.Char(3)
  timezone           String       @default("Asia/Colombo")
  defaultLanguage    String       @default("en")
  languages          String[]     @default(["en"])
  logoText           String
  primaryColor       String?
  uiMode             UiMode       @default(modern)
  allowStaffUiChoice Boolean      @default(false)
  palette            ColourPalette @default(semantic)
  modernTheme        ModernTheme  @default(blue)
  /// SET-001: several OPEN/HELD bills may share one dine-in table (08 R-02a)
  sharedTables       Boolean      @default(false)
  /// SET-001 CustomerDisplayOptions; null = all on (merge over defaults on read)
  customerDisplay    Json?
  phone              String?
  taxRegNo           String?
  createdAt          DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime     @updatedAt @db.Timestamptz(3)

  sequences       DocumentSequence[]
  locations       Location[]
  tenantUsers     TenantUser[]
  roles           Role[]
  features        TenantFeature[]
  limits          TenantLimit[]
  employees       Employee[]
  devices         Device[]
  reasons         Reason[]
  categories      Category[]
  products        Product[]
  promotions      Promotion[]
  paymentMethods  PaymentMethodSetting[]
  customers       Customer[]
  suppliers       Supplier[]
  wholesaleRoutes WholesaleRoute[]
  wholesaleShops  WholesaleShop[]
  shiftTemplates  ShiftTemplate[]
}

model Location {
  id        String       @id
  tenantId  String
  code      String /// UPPER-CASE, used in document numbers (MAIN-000001)
  name      String
  type      LocationType
  address   String       @default("")
  isActive  Boolean      @default(true)
  createdAt DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt DateTime     @updatedAt @db.Timestamptz(3)

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)

  devices             Device[]
  tenantUserLocations TenantUserLocation[]
  employeeLocations   EmployeeLocation[]
  verifications       EmployeeVerification[]
  posSettings         PosSettings?
  chargeTypes         ChargeType[]
  locationProducts    LocationProduct[]
  quickPadLayouts     QuickPadLayout[]
  kitchenStations     KitchenStation[]
  saleAdjustments     SaleAdjustment[]
  cashDrawerEvents    CashDrawerEvent[]
  orders              Order[]
  tables              RestaurantTable[]
  customerPayments    CustomerPayment[]
  stockMovements      StockMovement[]
  stockLevels         StockLevel[]
  stockAdjustments    StockAdjustment[]
  transfersOut        StockTransfer[]        @relation("TransferFrom")
  transfersIn         StockTransfer[]        @relation("TransferTo")
  purchaseOrders      PurchaseOrder[]
  preparedItems       PreparedItem[]
  productionPlans     ProductionPlan[]
  vanRoutes           WholesaleRoute[]
  wholesaleInvoices   WholesaleInvoice[]
  wholesaleReturns    WholesaleReturn[]
  rosterAssignments   RosterAssignment[]
  attendanceRecords   AttendanceRecord[]
  cashShifts          CashShift[]
  staffMeals          StaffMeal[]

  @@unique([tenantId, code])
  @@index([tenantId, isActive])
}

/// Membership of a User in one tenant (JWT subject).
model TenantUser {
  id         String     @id
  tenantId   String
  userId     String
  employeeId String?    @unique /// PIN authority link (A-002, A-300)
  status     UserStatus @default(ACTIVE)
  uiMode     UiMode? /// personal preference
  createdAt  DateTime   @default(now()) @db.Timestamptz(3)
  updatedAt  DateTime   @updatedAt @db.Timestamptz(3)

  tenant        Tenant               @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  user          User                 @relation(fields: [userId], references: [id], onDelete: Restrict)
  employee      Employee?            @relation(fields: [employeeId], references: [id], onDelete: Restrict)
  roles         TenantUserRole[]
  locations     TenantUserLocation[] /// EMPTY = all locations (incl. future)
  refreshTokens RefreshToken[]

  @@unique([tenantId, userId])
  @@index([tenantId, status])
}

model TenantUserRole {
  tenantId     String
  tenantUserId String
  roleId       String

  tenantUser TenantUser @relation(fields: [tenantUserId], references: [id], onDelete: Cascade)
  role       Role       @relation(fields: [roleId], references: [id], onDelete: Restrict)

  @@id([tenantUserId, roleId])
  @@index([tenantId, roleId])
}

model TenantUserLocation {
  tenantId     String
  tenantUserId String
  locationId   String
  position     Int

  tenantUser TenantUser @relation(fields: [tenantUserId], references: [id], onDelete: Cascade)
  location   Location   @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@id([tenantUserId, locationId])
  @@index([tenantId, locationId])
}

/// 02 + 16 (16 authoritative for HR columns and PIN storage).
model Employee {
  id                        String    @id
  tenantId                  String
  code                      String /// E001…
  fullName                  String
  jobTitle                  String
  phone                     String? /// E.164
  isActive                  Boolean   @default(true)
  monthlyFoodAllowanceMinor Int       @default(500000)
  joinedAt                  DateTime? @db.Date
  pinHash                   String /// argon2id(pin) — never returned
  pinLookup                 String /// HMAC-SHA256(PIN_PEPPER, tenantId:pin) hex — never returned
  createdAt                 DateTime  @default(now()) @db.Timestamptz(3)
  updatedAt                 DateTime  @updatedAt @db.Timestamptz(3)

  tenant        Tenant                 @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  tenantUser    TenantUser?
  locations     EmployeeLocation[]
  verifications EmployeeVerification[]
  roster        RosterAssignment[]
  attendance    AttendanceRecord[]
  meals         StaffMeal[]
  deliveries    OrderDelivery[]

  @@unique([tenantId, code])
  @@unique([tenantId, pinLookup])
  @@index([tenantId, isActive])
}

model EmployeeLocation {
  tenantId   String
  employeeId String
  locationId String
  position   Int

  employee Employee @relation(fields: [employeeId], references: [id], onDelete: Cascade)
  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@id([employeeId, locationId])
  @@index([tenantId, locationId])
}

model Device {
  id         String     @id
  tenantId   String
  locationId String
  name       String
  type       DeviceType
  isActive   Boolean    @default(true)
  uiMode     UiMode? /// till override; null = follow the shop
  createdAt  DateTime   @default(now()) @db.Timestamptz(3)
  updatedAt  DateTime   @updatedAt @db.Timestamptz(3)

  tenant          Tenant            @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  location        Location          @relation(fields: [locationId], references: [id], onDelete: Restrict)
  activation      DeviceActivation?
  quickPadLayouts QuickPadLayout[]
  ordersCreated   Order[]           @relation("OrderDevice")
  ordersOpen      Order[]           @relation("OrderOpenedByDevice")
  cashShifts      CashShift[]

  @@index([tenantId, locationId, isActive])
}

/// 18 SET-005. Simulated pairing code. Never audited.
model DeviceActivation {
  deviceId String   @id
  tenantId String
  code     String /// 6 digits
  paired   Boolean  @default(false)
  issuedAt DateTime @default(now()) @db.Timestamptz(3)

  device Device @relation(fields: [deviceId], references: [id], onDelete: Cascade)

  @@index([tenantId, code])
}

/// Auth-bootstrap table: looked up by tokenHash with the raw client (not auto-scoped).
model RefreshToken {
  id           String    @id
  tenantId     String
  tenantUserId String
  familyId     String
  tokenHash    String    @unique /// sha256 of the opaque token
  deviceId     String?
  userAgent    String?
  ip           String?
  expiresAt    DateTime  @db.Timestamptz(3)
  rotatedAt    DateTime? @db.Timestamptz(3)
  revokedAt    DateTime? @db.Timestamptz(3)
  createdAt    DateTime  @default(now()) @db.Timestamptz(3)

  tenantUser TenantUser @relation(fields: [tenantUserId], references: [id], onDelete: Restrict)

  @@index([tenantUserId])
  @@index([familyId])
  @@index([tenantId])
}

/// 02 §6 / 03 §5. Single-use PIN verification (2 min TTL).
model EmployeeVerification {
  id         String    @id
  tenantId   String
  employeeId String
  locationId String
  deviceId   String?
  action     String /// SensitiveActionCode
  verifiedAt DateTime  @default(now()) @db.Timestamptz(3)
  expiresAt  DateTime  @db.Timestamptz(3)
  usedAt     DateTime? @db.Timestamptz(3)

  employee Employee @relation(fields: [employeeId], references: [id], onDelete: Restrict)
  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@index([tenantId, expiresAt])
  @@index([tenantId, employeeId])
}

/// 02. Wrong-PIN counter per device ('no-device' when none).
model PinLock {
  tenantId    String
  deviceKey   String
  failures    Int       @default(0)
  lockedUntil DateTime? @db.Timestamptz(3)
  updatedAt   DateTime  @updatedAt @db.Timestamptz(3)

  @@id([tenantId, deviceKey])
}

// =============================================================================
// 03 — ACCESS CONTROL
// =============================================================================

model Role {
  id          String   @id
  tenantId    String
  code        String /// OWNER, MANAGER, … (UPPER_SNAKE)
  name        String
  nameLower   String /// case-insensitive uniqueness
  permissions String[] /// Permission codes (03 §3)
  locked      Boolean  @default(false)
  createdAt   DateTime @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)

  tenant      Tenant           @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  tenantUsers TenantUserRole[]

  @@unique([tenantId, code])
  @@unique([tenantId, nameLower])
}

/// Platform-managed entitlement (read-only for tenants).
model TenantFeature {
  tenantId String
  feature  FeatureCode
  enabled  Boolean     @default(true)

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)

  @@id([tenantId, feature])
}

/// Platform-managed plan limit. Absent row = unlimited.
model TenantLimit {
  tenantId String
  code     LimitCode
  max      Int

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)

  @@id([tenantId, code])
}

// =============================================================================
// 04 — AUDIT & REASONS
// =============================================================================

model Reason {
  id              String   @id
  tenantId        String
  code            String
  label           String
  requiresComment Boolean  @default(false)
  appliesTo       String[] @default([]) /// SensitiveActionCode[]; [] = every action
  sortOrder       Int      @default(0)
  isActive        Boolean  @default(true)

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)

  @@unique([tenantId, code])
}

/// APPEND-ONLY. Snapshot columns only (no FKs) so the log survives any later change.
model AuditEvent {
  id           String   @id
  tenantId     String
  locationId   String?
  locationName String?
  deviceId     String?
  deviceName   String?
  userId       String /// User.id of the signed-in login
  userName     String
  employee     Json? /// { id, code, fullName } of PIN approver
  employeeId   String?
  permission   String?
  action       String
  entity       String
  entityId     String
  entityLabel  String?
  before       Json?
  after        Json?
  reason       Json? /// { code, label, comment? }
  at           DateTime @default(now()) @db.Timestamptz(3)

  @@index([tenantId, at(sort: Desc)])
  @@index([tenantId, entity, entityId])
  @@index([tenantId, action, at])
  @@index([tenantId, employeeId])
  @@index([tenantId, locationId, at])
}

// =============================================================================
// 05 — CATALOG
// =============================================================================

model Category {
  id               String   @id
  tenantId         String
  parentId         String?
  code             String
  codeLower        String
  name             String
  nameTranslations Json     @default("{}")
  color            String
  imageUrl         String?  @db.Text
  sortOrder        Int
  isActive         Boolean  @default(true)
  createdAt        DateTime @default(now()) @db.Timestamptz(3)
  updatedAt        DateTime @updatedAt @db.Timestamptz(3)

  tenant   Tenant     @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  parent   Category?  @relation("CategoryTree", fields: [parentId], references: [id], onDelete: Restrict)
  children Category[] @relation("CategoryTree")
  products Product[]

  @@unique([tenantId, codeLower])
  @@index([tenantId, parentId, sortOrder])
}

/// ITEM = sellable; INGREDIENT = stock-only (13).
model Product {
  id                 String      @id
  tenantId           String
  categoryId         String
  code               String
  codeLower          String
  name               String
  nameTranslations   Json        @default("{}")
  description        String?
  imageUrl           String?     @db.Text
  basePriceMinor     Int
  currency           String      @db.Char(3)
  taxMode            TaxMode
  isActive           Boolean     @default(true)
  showOnQuickPad     Boolean     @default(true)
  kind               ProductKind @default(ITEM)
  stockUnit          StockUnit? /// null => 'pcs'
  portionDescription String?     @db.VarChar(80) /// REC-004; all null = no portion
  portionGrams       Int?
  portionPerPack     Int?
  createdAt          DateTime    @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime    @updatedAt @db.Timestamptz(3)

  tenant   Tenant   @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  category Category @relation(fields: [categoryId], references: [id], onDelete: Restrict)

  barcodes                 ProductBarcode[]
  locationProducts         LocationProduct[]
  orderLines               OrderLine[]
  stockMovements           StockMovement[]
  stockLevels              StockLevel[]
  stockAdjustments         StockAdjustment[]
  transferLines            StockTransferLine[]
  purchaseOrderLines       PurchaseOrderLine[]
  goodsReceiptLines        GoodsReceiptLine[]
  recipe                   Recipe?                      @relation("RecipeDish")
  recipeLinesAsIngredient  RecipeLine[]                 @relation("RecipeIngredient")
  preparedItems            PreparedItem[]
  formula                  ProductionFormula?           @relation("FormulaProduct")
  formulaLinesAsIngredient ProductionFormulaLine[]      @relation("FormulaIngredient")
  planLines                ProductionPlanLine[]
  batches                  ProductionBatch[]
  batchConsumption         ProductionBatchConsumption[]
  wholesalePrice           WholesalePrice?
  wholesaleInvoiceLines    WholesaleInvoiceLine[]
  wholesaleReturnLines     WholesaleReturnLine[]
  staffMealLines           StaffMealLine[]

  @@unique([tenantId, codeLower])
  @@index([tenantId, categoryId])
  @@index([tenantId, kind, isActive])
}

/// Unique per tenant across ALL products.
model ProductBarcode {
  id        String @id
  tenantId  String
  productId String
  code      String
  position  Int

  product Product @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@unique([tenantId, code])
  @@index([productId])
}

/// Never deleted: switching off sets enabled=false.
model LocationProduct {
  tenantId           String
  locationId         String
  productId          String
  enabled            Boolean  @default(false)
  isAvailable        Boolean  @default(true)
  priceOverrideMinor Int?
  stockNote          String?
  quickPadOrder      Int
  stationId          String?
  serviceCharge      Boolean  @default(false)
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)

  product  Product         @relation(fields: [productId], references: [id], onDelete: Restrict)
  location Location        @relation(fields: [locationId], references: [id], onDelete: Restrict)
  station  KitchenStation? @relation(fields: [stationId], references: [id], onDelete: Restrict)

  @@id([tenantId, locationId, productId])
  @@index([tenantId, locationId, enabled, quickPadOrder])
  @@index([tenantId, productId])
  @@index([stationId])
}

/// deviceId null = location layout (see raw SQL partial unique).
model QuickPadLayout {
  id             String   @id
  tenantId       String
  locationId     String
  deviceId       String?
  categoryOrder  Json /// string[]
  categoryColors Json /// Record<categoryId, colour>
  productOrder   Json /// Record<categoryId, productId[]>
  updatedAt      DateTime @updatedAt @db.Timestamptz(3)

  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)
  device   Device?  @relation(fields: [deviceId], references: [id], onDelete: Restrict)

  @@unique([tenantId, locationId, deviceId])
}

/// Owned by 05, written by 18 (SET-008).
model KitchenStation {
  id          String   @id
  tenantId    String
  locationId  String
  code        String /// UPPER-CASE, unique per location
  name        String
  printerName String
  createdAt   DateTime @default(now()) @db.Timestamptz(3)

  location         Location          @relation(fields: [locationId], references: [id], onDelete: Restrict)
  locationProducts LocationProduct[]
  kots             Kot[]

  @@unique([tenantId, locationId, code])
  @@index([tenantId, locationId, createdAt])
}

// =============================================================================
// 06 — POS CONFIG & ADJUSTMENTS  (written by 18 settings)
// =============================================================================

/// One row per location (18 calls it LocationPosSettings). Reads fall back to DEFAULT_POS.
model PosSettings {
  locationId       String   @id
  tenantId         String
  serviceChargeBps Int      @default(0)
  taxRateBps       Int      @default(0)
  taxLabel         String   @default("Tax")
  maxDiscountBps   Int      @default(5000)
  returnWindowDays Int      @default(30)
  receiptFooter    String   @default("Thank you!")
  receiptPrinter   String   @default("Receipt Printer")
  updatedAt        DateTime @updatedAt @db.Timestamptz(3)

  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@index([tenantId])
}

/// Charge offered at a location (18 calls it LocationChargeType). Absent row = not offered.
model ChargeType {
  tenantId     String
  locationId   String
  code         ChargeCode
  name         String
  mode         AdjustmentMode
  defaultValue Int? /// bps (PERCENT) or minor units (FIXED)
  automatic    Boolean        @default(false)
  position     Int

  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@id([tenantId, locationId, code])
  @@index([tenantId, locationId, position])
}

/// Business-wide payment method switch (18 calls it TenantPaymentMethod). Absent row = enabled.
model PaymentMethodSetting {
  tenantId String
  method   PaymentMethod
  enabled  Boolean       @default(true)

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)

  @@id([tenantId, method])
}

/// Seed-only promotional discounts.
model Promotion {
  tenantId String
  code     String
  name     String
  mode     AdjustmentMode
  value    Int
  scope    AdjustmentScope
  position Int

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)

  @@id([tenantId, code])
}

/// Approved discount / charge / price change. Never deleted; voided instead.
model SaleAdjustment {
  id              String           @id
  tenantId        String
  locationId      String
  deviceId        String?
  orderId         String? /// set once when attached to an order (07)
  kind            AdjustmentKind
  scope           AdjustmentScope
  productId       String?
  mode            AdjustmentMode
  value           Int
  promotionCode   String?
  chargeCode      ChargeCode?
  label           String
  previousValue   Int?
  status          AdjustmentStatus @default(ACTIVE)
  reasonCode      String?
  reasonLabel     String?
  reasonComment   String?
  approvedById    String? /// Employee id (snapshot)
  approvedByName  String?
  createdByUserId String
  createdByName   String
  createdAt       DateTime         @default(now()) @db.Timestamptz(3)
  voidedAt        DateTime?        @db.Timestamptz(3)

  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)
  order    Order?   @relation(fields: [orderId], references: [id], onDelete: Restrict)

  @@index([tenantId, orderId, status])
  @@index([tenantId, locationId, createdAt])
}

/// APPEND-ONLY. "No sale" drawer openings (persisted per 06 recommendation).
model CashDrawerEvent {
  id             String   @id
  tenantId       String
  locationId     String
  deviceId       String?
  employeeId     String
  reasonCode     String
  reasonComment  String?
  openedByUserId String
  openedAt       DateTime @default(now()) @db.Timestamptz(3)

  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@index([tenantId, locationId, openedAt])
}

// =============================================================================
// 07 — ORDERS & SALES
// =============================================================================

model Order {
  id               String      @id
  tenantId         String
  locationId       String
  number           String /// MAIN-000001 (DocumentSequence ORDER/locationId)
  type             OrderType   @default(RETAIL)
  status           OrderStatus
  tableId          String?
  tableName        String?
  deviceId         String?
  openedByDeviceId String?
  customerId       String?
  customerName     String?
  customerPhone    String?
  holdLabel        String?     @db.VarChar(40)
  heldAt           DateTime?   @db.Timestamptz(3)
  paidAt           DateTime?   @db.Timestamptz(3)
  billPrintedAt    DateTime?   @db.Timestamptz(3)
  receiptPrints    Int         @default(0)
  currency         String      @db.Char(3)
  totals           Json /// exact OrderTotals snapshot

  // Denormalised copies of `totals` for reports (17 §3) — written together with `totals`.
  subtotalAmount      Int @default(0)
  discountTotalAmount Int @default(0)
  serviceChargeAmount Int @default(0)
  chargesAmount       Int @default(0) /// Σ totals.charges[].amount
  taxAmount           Int @default(0)
  totalAmount         Int

  cancellationAt             DateTime? @db.Timestamptz(3)
  cancellationReasonCode     String?
  cancellationReasonLabel    String?
  cancellationReasonComment  String?
  cancellationApprovedById   String?
  cancellationApprovedByName String?

  createdByUserId     String
  createdByName       String
  createdByEmployeeId String? /// login's linked employee (17 staff report)
  createdAt           DateTime @default(now()) @db.Timestamptz(3)
  updatedAt           DateTime @updatedAt @db.Timestamptz(3)
  version             Int      @default(0) /// optimistic lock

  location       Location         @relation(fields: [locationId], references: [id], onDelete: Restrict)
  table          RestaurantTable? @relation(fields: [tableId], references: [id], onDelete: Restrict)
  customer       Customer?        @relation(fields: [customerId], references: [id], onDelete: Restrict)
  device         Device?          @relation("OrderDevice", fields: [deviceId], references: [id], onDelete: Restrict)
  openedByDevice Device?          @relation("OrderOpenedByDevice", fields: [openedByDeviceId], references: [id], onDelete: Restrict)

  lines         OrderLine[]
  payments      Payment[]
  returns       OrderReturn[]
  adjustments   SaleAdjustment[]
  delivery      OrderDelivery?
  kots          Kot[]
  ledgerEntries CustomerLedgerEntry[]

  @@unique([tenantId, locationId, number])
  @@index([tenantId, locationId, createdAt(sort: Desc)])
  @@index([tenantId, locationId, status, type])
  @@index([tenantId, locationId, type])
  @@index([tenantId, locationId, paidAt])
  @@index([tenantId, locationId, cancellationAt])
  @@index([tenantId, customerId])
  @@index([tenantId, tableId, status])
  @@index([tenantId, deviceId])
}

model OrderLine {
  id                String  @id
  tenantId          String
  orderId           String
  sortOrder         Int
  productId         String
  code              String
  name              String
  nameTranslations  Json    @default("{}")
  quantity          Int /// >= 0 (0 = fully cancelled, line stays)
  cancelledQuantity Int     @default(0)
  returnedQuantity  Int     @default(0)
  sentQuantity      Int     @default(0)
  note              String? @db.VarChar(120)
  unitPriceAmount   Int
  taxMode           TaxMode
  serviceCharge     Boolean
  // Denormalised copies of totals.lines[i] for reports (17 §3).
  grossAmount       Int     @default(0)
  discountAmount    Int     @default(0)
  netAmount         Int     @default(0)

  order       Order             @relation(fields: [orderId], references: [id], onDelete: Restrict)
  product     Product           @relation(fields: [productId], references: [id], onDelete: Restrict)
  returnLines OrderReturnLine[]
  kotItems    KotItem[]

  @@index([tenantId, orderId])
  @@index([tenantId, productId])
}

model Payment {
  id                  String        @id
  tenantId            String
  orderId             String
  locationId          String /// denormalised from the order
  deviceId            String? /// device that took / handed out the money (07 §9.5)
  method              PaymentMethod
  kind                PaymentKind
  status              PaymentStatus @default(CAPTURED)
  amount              Int
  tenderedAmount      Int?
  changeAmount        Int?
  reference           String?       @db.VarChar(40)
  returnId            String?
  createdByUserId     String
  createdByName       String
  createdByEmployeeId String?
  createdAt           DateTime      @default(now()) @db.Timestamptz(3)

  order  Order        @relation(fields: [orderId], references: [id], onDelete: Restrict)
  return OrderReturn? @relation(fields: [returnId], references: [id], onDelete: Restrict)

  @@index([orderId])
  @@index([tenantId, orderId])
  @@index([tenantId, locationId, createdAt])
  @@index([tenantId, locationId, kind, createdAt])
  @@index([tenantId, deviceId, method, createdAt])
}

model OrderReturn {
  id                    String        @id
  tenantId              String
  orderId               String
  locationId            String
  number                String /// RTN-MAIN-000001
  amount                Int
  refundMethod          PaymentMethod
  restock               Boolean       @default(true)
  approvalReasonCode    String
  approvalReasonLabel   String
  approvalReasonComment String?
  approvedByEmployeeId  String
  approvedByName        String
  approvedAt            DateTime      @db.Timestamptz(3)
  createdByUserId       String
  createdByName         String
  createdAt             DateTime      @default(now()) @db.Timestamptz(3)

  order         Order                 @relation(fields: [orderId], references: [id], onDelete: Restrict)
  lines         OrderReturnLine[]
  payments      Payment[]
  ledgerEntries CustomerLedgerEntry[]

  @@unique([tenantId, locationId, number])
  @@index([tenantId, orderId])
  @@index([tenantId, locationId, createdAt])
}

model OrderReturnLine {
  id        String @id
  tenantId  String
  returnId  String
  lineId    String
  productId String
  name      String
  quantity  Int
  amount    Int

  return OrderReturn @relation(fields: [returnId], references: [id], onDelete: Restrict)
  line   OrderLine   @relation(fields: [lineId], references: [id], onDelete: Restrict)

  @@index([tenantId, returnId])
  @@index([tenantId, productId])
}

// =============================================================================
// 08 — RESTAURANT & KITCHEN
// =============================================================================

/// Status (FREE/OCCUPIED/BILLING) is derived, never stored.
model RestaurantTable {
  id         String   @id
  tenantId   String
  locationId String
  name       String
  area       String
  seats      Int
  sortOrder  Int      @default(0)
  createdAt  DateTime @default(now()) @db.Timestamptz(3)
  updatedAt  DateTime @updatedAt @db.Timestamptz(3)

  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)
  orders   Order[]

  @@unique([tenantId, locationId, name])
  @@index([tenantId, locationId])
}

model Kot {
  id              String    @id
  tenantId        String
  locationId      String
  number          String /// KOT-MAIN-000001 (DocumentSequence KOT/locationId)
  kind            KotKind
  orderId         String
  orderNumber     String
  orderType       OrderType
  tableName       String?
  stationId       String?
  stationName     String
  status          KotStatus @default(NEW)
  createdByUserId String
  createdByName   String
  createdAt       DateTime  @default(now()) @db.Timestamptz(3)
  startedAt       DateTime? @db.Timestamptz(3)
  readyAt         DateTime? @db.Timestamptz(3)
  completedAt     DateTime? @db.Timestamptz(3)

  order   Order           @relation(fields: [orderId], references: [id], onDelete: Restrict)
  station KitchenStation? @relation(fields: [stationId], references: [id], onDelete: Restrict)
  items   KotItem[]

  @@unique([tenantId, locationId, number])
  @@index([tenantId, locationId, status, createdAt])
  @@index([tenantId, locationId, stationId, status])
  @@index([tenantId, orderId])
}

model KotItem {
  id          String               @id
  tenantId    String
  kotId       String
  sortOrder   Int
  lineId      String
  productId   String
  name        String
  quantity    Int
  note        String?
  disposition PreparedDisposition? /// CANCEL tickets only

  kot  Kot       @relation(fields: [kotId], references: [id], onDelete: Restrict)
  line OrderLine @relation(fields: [lineId], references: [id], onDelete: Restrict)

  @@index([tenantId, kotId])
}

// =============================================================================
// 09 — DELIVERY
// =============================================================================

/// 1:1 with a DELIVERY Order.
model OrderDelivery {
  orderId      String         @id
  tenantId     String
  locationId   String /// denormalised from the order
  address      String         @db.VarChar(200)
  phone        String         @db.VarChar(20)
  instructions String?        @db.VarChar(200)
  status       DeliveryStatus @default(NEW)
  riderId      String? /// Employee id
  riderName    String?
  assignedAt   DateTime?      @db.Timestamptz(3)
  updatedAt    DateTime       @updatedAt @db.Timestamptz(3)

  order   Order                 @relation(fields: [orderId], references: [id], onDelete: Restrict)
  rider   Employee?             @relation(fields: [riderId], references: [id], onDelete: Restrict)
  history DeliveryStatusEvent[]

  @@index([tenantId, locationId, status])
  @@index([tenantId, locationId, riderId, status])
}

/// APPEND-ONLY.
model DeliveryStatusEvent {
  id       String         @id
  tenantId String
  orderId  String
  status   DeliveryStatus
  at       DateTime       @default(now()) @db.Timestamptz(3)
  byName   String
  byUserId String?
  seq      Int

  delivery OrderDelivery @relation(fields: [orderId], references: [orderId], onDelete: Restrict)

  @@unique([orderId, seq])
  @@index([tenantId, orderId, seq])
}

// =============================================================================
// 10 — CUSTOMERS
// =============================================================================

model Customer {
  id               String       @id
  tenantId         String
  name             String
  type             CustomerType @default(RETAIL)
  address          String?
  deliveryAddress  String?
  notes            String?
  outstandingMinor Int          @default(0) /// never < 0
  lastOrderAt      DateTime?    @db.Timestamptz(3)
  createdAt        DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt        DateTime     @updatedAt @db.Timestamptz(3)

  tenant   Tenant                @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  phones   CustomerPhone[]
  payments CustomerPayment[]
  ledger   CustomerLedgerEntry[]
  orders   Order[]

  @@index([tenantId, name])
  @@index([tenantId, outstandingMinor])
  @@index([tenantId, lastOrderAt])
  @@index([tenantId, type])
}

/// A number belongs to ONE customer per tenant.
model CustomerPhone {
  id         String  @id
  tenantId   String
  customerId String
  number     String /// E.164
  label      String?
  primary    Boolean
  position   Int

  customer Customer @relation(fields: [customerId], references: [id], onDelete: Cascade)

  @@unique([tenantId, number])
  @@index([customerId, position])
}

/// APPEND-ONLY. Money received on account (PAY-000001).
model CustomerPayment {
  id               String                @id
  tenantId         String
  customerId       String
  number           String
  amountMinor      Int
  method           CustomerPaymentMethod
  reference        String?
  note             String?
  locationId       String?
  receivedBy       String
  receivedByUserId String
  at               DateTime              @default(now()) @db.Timestamptz(3)

  customer      Customer              @relation(fields: [customerId], references: [id], onDelete: Restrict)
  location      Location?             @relation(fields: [locationId], references: [id], onDelete: Restrict)
  ledgerEntries CustomerLedgerEntry[]

  @@unique([tenantId, number])
  @@index([tenantId, customerId, at])
}

/// APPEND-ONLY account ledger, written in the same tx as every Customer.outstandingMinor change.
model CustomerLedgerEntry {
  id          String             @id
  seq         BigInt             @default(autoincrement())
  tenantId    String
  customerId  String
  kind        CustomerLedgerKind
  reference   String
  orderId     String?
  returnId    String?
  paymentId   String?
  locationId  String?
  amountMinor Int /// signed
  by          String?
  at          DateTime           @db.Timestamptz(3)

  customer Customer         @relation(fields: [customerId], references: [id], onDelete: Restrict)
  order    Order?           @relation(fields: [orderId], references: [id], onDelete: Restrict)
  return   OrderReturn?     @relation(fields: [returnId], references: [id], onDelete: Restrict)
  payment  CustomerPayment? @relation(fields: [paymentId], references: [id], onDelete: Restrict)

  @@unique([tenantId, returnId])
  @@unique([tenantId, paymentId])
  @@index([tenantId, customerId, at, seq])
  @@index([tenantId, orderId])
}

// =============================================================================
// 11 — INVENTORY
// =============================================================================

/// APPEND-ONLY stock ledger. Corrections are new movements.
model StockMovement {
  id                   String             @id
  seq                  BigInt             @default(autoincrement())
  tenantId             String
  productId            String
  locationId           String
  type                 StockMovementType
  quantity             Int /// signed, never 0
  balanceAfter         Int
  productName          String
  productCode          String
  unit                 StockUnit
  referenceKind        StockReferenceKind
  referenceId          String?
  referenceNumber      String?
  reasonCode           String?
  reasonLabel          String?
  reasonComment        String?
  approvedBy           String?
  approvedByEmployeeId String?
  note                 String?
  createdBy            String
  createdByUserId      String?
  at                   DateTime           @default(now()) @db.Timestamptz(3)

  product          Product           @relation(fields: [productId], references: [id], onDelete: Restrict)
  location         Location          @relation(fields: [locationId], references: [id], onDelete: Restrict)
  adjustment       StockAdjustment?
  goodsReceiptLine GoodsReceiptLine?

  @@index([tenantId, productId, locationId, at, seq])
  @@index([tenantId, locationId, at, seq])
  @@index([tenantId, type, at])
  @@index([tenantId, referenceKind, referenceId])
}

/// Materialised balance + min-stock setting (replaces the "StockSetting" table named in 13/14/17).
model StockLevel {
  tenantId       String
  productId      String
  locationId     String
  onHand         Int       @default(0) /// == Σ StockMovement.quantity (invariant)
  minStock       Int       @default(0)
  hasSetting     Boolean   @default(false)
  lastMovementAt DateTime? @db.Timestamptz(3)
  updatedAt      DateTime  @updatedAt @db.Timestamptz(3)

  product  Product  @relation(fields: [productId], references: [id], onDelete: Restrict)
  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@id([tenantId, productId, locationId])
  @@index([tenantId, locationId])
}

/// INV-004 (also bakery finished-goods write-offs). ADJ-000001 per tenant.
model StockAdjustment {
  id                   String              @id
  tenantId             String
  number               String
  productId            String
  productName          String
  unit                 StockUnit
  locationId           String
  kind                 StockAdjustmentKind
  quantity             Int
  before               Int
  after                Int
  movementId           String              @unique
  reasonCode           String
  reasonLabel          String
  reasonComment        String?
  approvedBy           String
  approvedByEmployeeId String
  createdBy            String
  createdByUserId      String
  at                   DateTime            @db.Timestamptz(3)

  product  Product       @relation(fields: [productId], references: [id], onDelete: Restrict)
  location Location      @relation(fields: [locationId], references: [id], onDelete: Restrict)
  movement StockMovement @relation(fields: [movementId], references: [id], onDelete: Restrict)

  @@unique([tenantId, number])
  @@index([tenantId, locationId, at])
}

/// INV-005. TRF-000001 per tenant.
model StockTransfer {
  id                 String              @id
  tenantId           String
  number             String
  fromLocationId     String
  toLocationId       String
  status             StockTransferStatus @default(IN_TRANSIT)
  note               String?
  dispatchedBy       String
  dispatchedByUserId String
  dispatchedAt       DateTime            @db.Timestamptz(3)
  receivedBy         String?
  receivedByUserId   String?
  receivedAt         DateTime?           @db.Timestamptz(3)
  cancelledBy        String?
  cancelledByUserId  String?
  cancelledAt        DateTime?           @db.Timestamptz(3)

  fromLocation Location            @relation("TransferFrom", fields: [fromLocationId], references: [id], onDelete: Restrict)
  toLocation   Location            @relation("TransferTo", fields: [toLocationId], references: [id], onDelete: Restrict)
  lines        StockTransferLine[]

  @@unique([tenantId, number])
  @@index([tenantId, fromLocationId, dispatchedAt])
  @@index([tenantId, toLocationId, dispatchedAt])
  @@index([tenantId, status])
}

model StockTransferLine {
  id               String    @id
  tenantId         String
  transferId       String
  position         Int
  productId        String
  code             String
  name             String
  unit             StockUnit
  quantity         Int
  receivedQuantity Int?

  transfer StockTransfer @relation(fields: [transferId], references: [id], onDelete: Restrict)
  product  Product       @relation(fields: [productId], references: [id], onDelete: Restrict)

  @@unique([transferId, productId])
}

// =============================================================================
// 12 — PURCHASING
// =============================================================================

model Supplier {
  id               String   @id
  tenantId         String
  code             String /// SUP-001
  name             String
  nameLower        String
  contactName      String?
  phone            String?
  email            String?
  address          String?
  paymentTermsDays Int
  note             String?
  isActive         Boolean  @default(true)
  createdAt        DateTime @default(now()) @db.Timestamptz(3)
  updatedAt        DateTime @updatedAt @db.Timestamptz(3)

  tenant         Tenant          @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  purchaseOrders PurchaseOrder[]
  goodsReceipts  GoodsReceipt[]

  @@unique([tenantId, code])
  @@unique([tenantId, nameLower])
  @@index([tenantId, isActive, name])
}

model PurchaseOrder {
  id                String              @id
  tenantId          String
  number            String /// PO-000001
  supplierId        String
  supplierName      String
  locationId        String /// deliver-to
  status            PurchaseOrderStatus @default(DRAFT)
  expectedDate      DateTime?           @db.Date
  totalMinor        BigInt /// can exceed 2^31 (12 rule 13)
  note              String?
  createdBy         String
  createdByUserId   String
  createdAt         DateTime            @default(now()) @db.Timestamptz(3)
  orderedAt         DateTime?           @db.Timestamptz(3)
  cancelledBy       String?
  cancelledByUserId String?
  cancelledAt       DateTime?           @db.Timestamptz(3)
  cancelReason      String?
  version           Int                 @default(0)

  supplier Supplier            @relation(fields: [supplierId], references: [id], onDelete: Restrict)
  location Location            @relation(fields: [locationId], references: [id], onDelete: Restrict)
  lines    PurchaseOrderLine[]
  receipts GoodsReceipt[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, createdAt])
  @@index([tenantId, supplierId, status])
  @@index([tenantId, status])
}

model PurchaseOrderLine {
  id               String    @id
  tenantId         String
  purchaseOrderId  String
  position         Int
  productId        String
  productName      String
  productCode      String
  unit             StockUnit
  quantity         Int
  receivedQuantity Int       @default(0)
  unitCostMinor    Int

  purchaseOrder PurchaseOrder @relation(fields: [purchaseOrderId], references: [id], onDelete: Cascade)
  product       Product       @relation(fields: [productId], references: [id], onDelete: Restrict)

  @@unique([purchaseOrderId, productId])
}

model GoodsReceipt {
  id                  String   @id
  tenantId            String
  number              String /// GRN-000001
  purchaseOrderId     String
  purchaseOrderNumber String
  supplierId          String
  supplierName        String
  locationId          String /// = PO.locationId
  totalMinor          BigInt
  supplierInvoiceRef  String?
  note                String?
  receivedBy          String
  receivedByUserId    String
  receivedAt          DateTime @default(now()) @db.Timestamptz(3)

  purchaseOrder PurchaseOrder      @relation(fields: [purchaseOrderId], references: [id], onDelete: Restrict)
  supplier      Supplier           @relation(fields: [supplierId], references: [id], onDelete: Restrict)
  lines         GoodsReceiptLine[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, receivedAt])
  @@index([tenantId, supplierId])
  @@index([tenantId, purchaseOrderId])
}

model GoodsReceiptLine {
  id               String    @id
  tenantId         String
  goodsReceiptId   String
  position         Int
  productId        String
  productName      String
  productCode      String
  unit             StockUnit
  orderedQuantity  Int
  receivedQuantity Int
  unitCostMinor    Int
  balanceAfter     Int
  stockMovementId  String    @unique

  goodsReceipt  GoodsReceipt  @relation(fields: [goodsReceiptId], references: [id], onDelete: Restrict)
  product       Product       @relation(fields: [productId], references: [id], onDelete: Restrict)
  stockMovement StockMovement @relation(fields: [stockMovementId], references: [id], onDelete: Restrict)

  @@index([goodsReceiptId])
}

// =============================================================================
// 13 — RECIPES & PREPARED ITEMS
// =============================================================================

/// One recipe per dish (Product.kind = ITEM).
model Recipe {
  id            String   @id
  tenantId      String
  productId     String   @unique
  isActive      Boolean
  note          String?  @db.VarChar(200)
  updatedAt     DateTime @updatedAt @db.Timestamptz(3)
  updatedById   String
  updatedByName String

  product Product      @relation("RecipeDish", fields: [productId], references: [id], onDelete: Restrict)
  lines   RecipeLine[]

  @@unique([tenantId, productId])
  @@index([tenantId, isActive])
}

model RecipeLine {
  id           String @id
  tenantId     String
  recipeId     String
  ingredientId String /// Product.kind = INGREDIENT
  quantity     Int
  position     Int

  recipe     Recipe  @relation(fields: [recipeId], references: [id], onDelete: Cascade)
  ingredient Product @relation("RecipeIngredient", fields: [ingredientId], references: [id], onDelete: Restrict)

  @@unique([recipeId, ingredientId])
  @@index([tenantId, ingredientId])
}

/// EXPIRED status is derived (R-14).
model PreparedItem {
  id                String               @id
  tenantId          String
  locationId        String
  productId         String
  productName       String
  quantity          Int
  remaining         Int
  sourceKind        PreparedSourceKind
  sourceOrderId     String? /// no FK: may be a seed label
  sourceOrderNumber String?
  note              String?              @db.VarChar(120)
  status            PreparedStoredStatus @default(AVAILABLE)
  preparedAt        DateTime             @db.Timestamptz(3)
  preparedById      String
  preparedByName    String
  expiresAt         DateTime             @db.Timestamptz(3)
  disposalOutcome   PreparedOutcome?
  disposalReason    String?              @db.VarChar(200)
  disposalQuantity  Int?
  disposedByName    String?
  disposedAt        DateTime?            @db.Timestamptz(3)

  location Location          @relation(fields: [locationId], references: [id], onDelete: Restrict)
  product  Product           @relation(fields: [productId], references: [id], onDelete: Restrict)
  uses     PreparedItemUse[]

  @@index([tenantId, locationId, productId, status, preparedAt])
  @@index([tenantId, locationId, preparedAt])
}

/// APPEND-ONLY. orderId = POS order id OR staff meal id (no FK).
model PreparedItemUse {
  id             String   @id
  tenantId       String
  preparedItemId String
  orderId        String
  orderNumber    String
  quantity       Int
  at             DateTime @db.Timestamptz(3)

  preparedItem PreparedItem @relation(fields: [preparedItemId], references: [id], onDelete: Restrict)

  @@index([tenantId, preparedItemId])
  @@index([tenantId, orderId])
}

// =============================================================================
// 14 — BAKERY PRODUCTION
// =============================================================================

model ProductionFormula {
  id            String    @id
  tenantId      String
  productId     String    @unique
  yieldQuantity Int
  updatedAt     DateTime? @db.Timestamptz(3) /// null while the seeded formula is unchanged
  updatedById   String?
  updatedByName String?

  product Product                 @relation("FormulaProduct", fields: [productId], references: [id], onDelete: Restrict)
  lines   ProductionFormulaLine[]

  @@unique([tenantId, productId])
}

model ProductionFormulaLine {
  id           String @id
  tenantId     String
  formulaId    String
  ingredientId String
  quantity     Int
  position     Int

  formula    ProductionFormula @relation(fields: [formulaId], references: [id], onDelete: Cascade)
  ingredient Product           @relation("FormulaIngredient", fields: [ingredientId], references: [id], onDelete: Restrict)

  @@unique([formulaId, ingredientId])
  @@index([tenantId, ingredientId])
}

model ProductionPlan {
  id              String               @id
  tenantId        String
  number          String /// PLN-000001
  locationId      String
  planDate        DateTime             @db.Date
  status          ProductionPlanStatus @default(DRAFT)
  note            String?              @db.VarChar(200)
  createdById     String
  createdByName   String
  createdAt       DateTime             @default(now()) @db.Timestamptz(3)
  confirmedByName String?
  confirmedAt     DateTime?            @db.Timestamptz(3)
  cancelledByName String?
  cancelledAt     DateTime?            @db.Timestamptz(3)
  cancelReason    String?              @db.VarChar(200)

  location Location             @relation(fields: [locationId], references: [id], onDelete: Restrict)
  lines    ProductionPlanLine[]
  batches  ProductionBatch[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, planDate])
  @@index([tenantId, status])
}

model ProductionPlanLine {
  id               String    @id
  tenantId         String
  planId           String
  productId        String
  productName      String
  productCode      String
  unit             StockUnit
  plannedQuantity  Int
  runs             Int
  expectedQuantity Int
  batchId          String?   @unique /// set on confirm
  position         Int

  plan    ProductionPlan   @relation(fields: [planId], references: [id], onDelete: Cascade)
  product Product          @relation(fields: [productId], references: [id], onDelete: Restrict)
  batch   ProductionBatch? @relation(fields: [batchId], references: [id], onDelete: Restrict)

  @@unique([planId, productId])
}

model ProductionBatch {
  id                  String                @id
  tenantId            String
  number              String /// BAT-000001
  planId              String
  planNumber          String
  planDate            DateTime              @db.Date
  productId           String
  productName         String
  productCode         String
  unit                StockUnit
  locationId          String /// = plan.locationId
  status              ProductionBatchStatus @default(PLANNED)
  runs                Int
  expectedQuantity    Int
  goodQuantity        Int?
  rejectedQuantity    Int?
  rejectReasonCode    String?
  rejectReasonLabel   String?
  rejectReasonComment String?
  startedAt           DateTime?             @db.Timestamptz(3)
  startedByName       String?
  completedAt         DateTime?             @db.Timestamptz(3)
  completedByName     String?
  cancelledAt         DateTime?             @db.Timestamptz(3)
  cancelledByName     String?
  cancelReason        String?               @db.VarChar(200)
  note                String?               @db.VarChar(200)

  plan        ProductionPlan               @relation(fields: [planId], references: [id], onDelete: Restrict)
  product     Product                      @relation(fields: [productId], references: [id], onDelete: Restrict)
  planLine    ProductionPlanLine?
  consumption ProductionBatchConsumption[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, planDate])
  @@index([tenantId, planId])
  @@index([tenantId, productId, locationId, status, completedAt])
}

model ProductionBatchConsumption {
  id              String @id
  tenantId        String
  batchId         String
  ingredientId    String
  plannedQuantity Int
  actualQuantity  Int?
  position        Int

  batch      ProductionBatch @relation(fields: [batchId], references: [id], onDelete: Restrict)
  ingredient Product         @relation(fields: [ingredientId], references: [id], onDelete: Restrict)

  @@unique([batchId, ingredientId])
}

// =============================================================================
// 15 — WHOLESALE & FIELD SALES
// =============================================================================

model WholesaleRoute {
  id            String @id
  tenantId      String
  code          String /// RT-A
  name          String
  days          Int[] /// 0 = Sunday … 6 = Saturday
  vanLocationId String /// Location.type = VAN
  repName       String

  tenant      Tenant          @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  vanLocation Location        @relation(fields: [vanLocationId], references: [id], onDelete: Restrict)
  shops       WholesaleShop[]

  @@unique([tenantId, code])
}

/// Separate from Customer (A-268).
model WholesaleShop {
  id                String   @id
  tenantId          String
  code              String /// SHP-001
  name              String   @db.VarChar(80)
  nameKey           String /// lower(trim(name))
  ownerName         String?  @db.VarChar(80)
  address           String?  @db.VarChar(200)
  area              String?  @db.VarChar(60)
  routeId           String?
  stopOrder         Int
  creditLimitAmount Int /// 0 = no limit
  currency          String   @db.Char(3)
  paymentTermsDays  Int
  notes             String?  @db.VarChar(500)
  isActive          Boolean  @default(true)
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  openingBalance    Int      @default(0)
  openingAt         DateTime @db.Timestamptz(3)

  tenant      Tenant                @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  route       WholesaleRoute?       @relation(fields: [routeId], references: [id], onDelete: Restrict)
  phones      WholesaleShopPhone[]
  invoices    WholesaleInvoice[]
  collections WholesaleCollection[]
  returns     WholesaleReturn[]
  allocations WholesaleAllocation[]

  @@unique([tenantId, code])
  @@unique([tenantId, nameKey])
  @@index([tenantId, routeId, stopOrder])
}

model WholesaleShopPhone {
  id       String  @id
  tenantId String
  shopId   String
  number   String
  label    String? @db.VarChar(20)
  primary  Boolean
  position Int

  shop WholesaleShop @relation(fields: [shopId], references: [id], onDelete: Cascade)

  @@unique([tenantId, number])
  @@index([shopId, position])
}

/// Tenant wholesale price list (VAT inclusive).
model WholesalePrice {
  tenantId      String
  productId     String    @unique
  priceAmount   Int
  updatedAt     DateTime? @db.Timestamptz(3)
  updatedByName String?

  product Product @relation(fields: [productId], references: [id], onDelete: Restrict)

  @@id([tenantId, productId])
}

/// Never edited, never deleted; voided in place (A-311). WIN-000001.
model WholesaleInvoice {
  id                       String                  @id
  tenantId                 String
  number                   String
  shopId                   String
  shopName                 String
  shopPhone                String?
  routeId                  String? /// snapshot of shop.routeId
  locationId               String /// the van
  totalAmount              Int
  taxAmount                Int
  taxLabel                 String
  taxRateBps               Int
  currency                 String                  @db.Char(3)
  paidNowAmount            Int?
  paidNowMethod            WholesalePaymentMethod?
  creditAmount             Int
  dueDate                  DateTime                @db.Date
  creditWarning            Boolean
  balanceBeforeAmount      Int
  balanceAfterAmount       Int
  note                     String?                 @db.VarChar(200)
  createdByName            String
  at                       DateTime                @db.Timestamptz(3)
  voidedAt                 DateTime?               @db.Timestamptz(3)
  voidedByName             String?
  voidApprovedByName       String?
  voidApprovedByEmployeeId String?
  voidReasonCode           String?
  voidReasonLabel          String?
  voidReasonComment        String?
  voidRefundMethod         WholesalePaymentMethod?
  voidRefundAmount         Int?

  shop     WholesaleShop           @relation(fields: [shopId], references: [id], onDelete: Restrict)
  location Location                @relation(fields: [locationId], references: [id], onDelete: Restrict)
  lines    WholesaleInvoiceLine[]
  shares   WholesaleInvoiceShare[]
  prints   WholesaleInvoicePrint[]
  returns  WholesaleReturn[]

  @@unique([tenantId, number])
  @@index([tenantId, shopId, at])
  @@index([tenantId, routeId, at])
  @@index([tenantId, locationId, at])
}

model WholesaleInvoiceLine {
  id               String    @id
  tenantId         String
  invoiceId        String
  productId        String
  code             String
  name             String
  unit             StockUnit
  quantity         Int
  unitPriceAmount  Int
  lineTotalAmount  Int
  returnedQuantity Int       @default(0)
  position         Int

  invoice WholesaleInvoice @relation(fields: [invoiceId], references: [id], onDelete: Restrict)
  product Product          @relation(fields: [productId], references: [id], onDelete: Restrict)

  @@unique([invoiceId, productId])
}

/// APPEND-ONLY.
model WholesaleInvoiceShare {
  id        String       @id
  tenantId  String
  invoiceId String
  channel   ShareChannel
  at        DateTime     @db.Timestamptz(3)
  byName    String

  invoice WholesaleInvoice @relation(fields: [invoiceId], references: [id], onDelete: Restrict)

  @@index([tenantId, invoiceId])
}

/// APPEND-ONLY.
model WholesaleInvoicePrint {
  id        String   @id
  tenantId  String
  invoiceId String
  at        DateTime @db.Timestamptz(3)
  byName    String

  invoice WholesaleInvoice @relation(fields: [invoiceId], references: [id], onDelete: Restrict)

  @@index([tenantId, invoiceId])
}

/// APPEND-ONLY. COL-000001.
model WholesaleCollection {
  id                 String                 @id
  tenantId           String
  number             String
  shopId             String
  shopName           String
  routeId            String?
  amount             Int
  currency           String                 @db.Char(3)
  method             WholesalePaymentMethod
  reference          String?                @db.VarChar(40)
  balanceAfterAmount Int
  note               String?                @db.VarChar(200)
  receivedByName     String
  at                 DateTime               @db.Timestamptz(3)

  shop        WholesaleShop         @relation(fields: [shopId], references: [id], onDelete: Restrict)
  allocations WholesaleAllocation[]

  @@unique([tenantId, number])
  @@index([tenantId, shopId, at])
}

/// WRN-000001.
model WholesaleReturn {
  id                   String   @id
  tenantId             String
  number               String
  shopId               String
  shopName             String
  routeId              String?
  invoiceId            String?
  invoiceNumber        String?
  locationId           String /// van the goods went back into
  creditAmount         Int
  currency             String   @db.Char(3)
  balanceAfterAmount   Int
  reasonCode           String
  reasonLabel          String
  reasonComment        String?
  approvedByName       String
  approvedByEmployeeId String
  recordedByName       String
  at                   DateTime @db.Timestamptz(3)

  shop        WholesaleShop         @relation(fields: [shopId], references: [id], onDelete: Restrict)
  invoice     WholesaleInvoice?     @relation(fields: [invoiceId], references: [id], onDelete: Restrict)
  location    Location              @relation(fields: [locationId], references: [id], onDelete: Restrict)
  lines       WholesaleReturnLine[]
  allocations WholesaleAllocation[]

  @@unique([tenantId, number])
  @@index([tenantId, shopId, at])
  @@index([tenantId, locationId, at])
}

model WholesaleReturnLine {
  id               String          @id
  tenantId         String
  returnId         String
  productId        String
  code             String
  name             String
  unit             StockUnit
  quantity         Int
  condition        ReturnCondition
  unitCreditAmount Int
  lineCreditAmount Int
  position         Int

  ret     WholesaleReturn @relation(fields: [returnId], references: [id], onDelete: Restrict)
  product Product         @relation(fields: [productId], references: [id], onDelete: Restrict)

  @@unique([returnId, productId, condition])
}

/// APPEND-ONLY. targetId = invoice id or the literal "OPENING" (no FK).
model WholesaleAllocation {
  id           String           @id
  tenantId     String
  shopId       String
  source       AllocationSource
  collectionId String?
  returnId     String?
  targetId     String
  targetNumber String
  amount       Int
  position     Int

  shop       WholesaleShop        @relation(fields: [shopId], references: [id], onDelete: Restrict)
  collection WholesaleCollection? @relation(fields: [collectionId], references: [id], onDelete: Restrict)
  ret        WholesaleReturn?     @relation(fields: [returnId], references: [id], onDelete: Restrict)

  @@index([tenantId, shopId])
  @@index([tenantId, targetId])
}

// =============================================================================
// 16 — STAFF & HR  (Employee / EmployeeLocation are in the 02 section)
// =============================================================================

model ShiftTemplate {
  id        String   @id
  tenantId  String
  name      String
  start     String /// "HH:MM" tenant tz
  end       String /// "HH:MM" informational
  createdAt DateTime @default(now()) @db.Timestamptz(3)

  tenant      Tenant             @relation(fields: [tenantId], references: [id], onDelete: Restrict)
  assignments RosterAssignment[]

  @@unique([tenantId, name])
  @@index([tenantId, createdAt])
}

model RosterAssignment {
  id         String   @id
  tenantId   String
  locationId String
  employeeId String
  date       DateTime @db.Date
  templateId String

  employee Employee      @relation(fields: [employeeId], references: [id], onDelete: Restrict)
  template ShiftTemplate @relation(fields: [templateId], references: [id], onDelete: Restrict)
  location Location      @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@unique([tenantId, employeeId, locationId, date])
  @@index([tenantId, locationId, date])
}

model AttendanceRecord {
  id         String           @id
  tenantId   String
  employeeId String
  locationId String
  date       DateTime         @db.Date /// local date of the clock-in
  clockInAt  DateTime         @db.Timestamptz(3)
  clockOutAt DateTime?        @db.Timestamptz(3)
  method     AttendanceMethod @default(PIN)

  employee Employee @relation(fields: [employeeId], references: [id], onDelete: Restrict)
  location Location @relation(fields: [locationId], references: [id], onDelete: Restrict)

  @@index([tenantId, locationId, date])
  @@index([tenantId, employeeId, clockInAt])
}

/// SFT-000001. One OPEN shift per device (raw SQL partial unique).
model CashShift {
  id                 String          @id
  tenantId           String
  number             String
  locationId         String
  deviceId           String
  deviceName         String
  status             CashShiftStatus @default(OPEN)
  openedByEmployeeId String
  openedByName       String
  openedAt           DateTime        @db.Timestamptz(3)
  openingFloatMinor  Int
  closedByEmployeeId String?
  closedByName       String?
  closedAt           DateTime?       @db.Timestamptz(3)
  countedCashMinor   Int?
  note               String?
  cashSalesMinor     Int?
  cashRefundsMinor   Int?
  expectedCashMinor  Int?
  varianceMinor      Int?

  location Location         @relation(fields: [locationId], references: [id], onDelete: Restrict)
  device   Device           @relation(fields: [deviceId], references: [id], onDelete: Restrict)
  events   CashShiftEvent[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, openedAt])
  @@index([tenantId, deviceId, status])
  @@index([tenantId, closedByEmployeeId, closedAt])
}

/// APPEND-ONLY.
model CashShiftEvent {
  id             String             @id
  tenantId       String
  shiftId        String
  type           CashShiftEventType
  amountMinor    Int
  note           String
  byTenantUserId String
  byName         String
  at             DateTime           @db.Timestamptz(3)

  shift CashShift @relation(fields: [shiftId], references: [id], onDelete: Restrict)

  @@index([shiftId, at])
  @@index([tenantId, shiftId])
}

/// SML-000001.
model StaffMeal {
  id                       String          @id
  tenantId                 String
  number                   String
  employeeId               String
  employeeName             String
  locationId               String
  valueMinor               Int
  source                   StaffMealSource @default(HR)
  approvedByEmployeeId     String
  approvedByName           String
  reasonCode               String
  reasonLabel              String
  reasonComment            String?
  recordedByTenantUserId   String
  recordedByName           String
  at                       DateTime        @db.Timestamptz(3)
  status                   StaffMealStatus @default(RECORDED)
  voidedAt                 DateTime?       @db.Timestamptz(3)
  voidedByTenantUserId     String?
  voidedByName             String?
  voidApprovedByEmployeeId String?
  voidApprovedByName       String?
  voidReasonCode           String?
  voidReasonLabel          String?
  voidReasonComment        String?

  employee Employee        @relation(fields: [employeeId], references: [id], onDelete: Restrict)
  location Location        @relation(fields: [locationId], references: [id], onDelete: Restrict)
  lines    StaffMealLine[]

  @@unique([tenantId, number])
  @@index([tenantId, at])
  @@index([tenantId, employeeId, at])
  @@index([tenantId, locationId, at])
}

model StaffMealLine {
  id             String    @id
  tenantId       String
  mealId         String
  position       Int
  productId      String
  code           String
  name           String
  unit           StockUnit
  quantity       Int
  unitPriceMinor Int
  lineValueMinor Int

  meal    StaffMeal @relation(fields: [mealId], references: [id], onDelete: Restrict)
  product Product   @relation(fields: [productId], references: [id], onDelete: Restrict)

  @@index([mealId])
}
```

---

## 4. Reconciliation notes

Every conflict found while merging the module docs is listed below with the choice made. **Where a module doc's model now differs from §3, 20 is authoritative.** Items marked **(doc error)** are genuine mistakes in the module doc. They are recorded here instead of being edited there.

### 4.1 Platform / identity / access (01, 02, 03, 16, 18)

| #   | Conflict                                                                                                                                                                                                                                                                           | Decision                                                                                                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | **`DocumentSequence`**: 07 §3.7 defines `(tenantId, locationId, prefix, lastValue)` with `@@id([locationId, prefix])`. 01 §11 defines `(tenantId, scope, key, nextValue)`.                                                                                                         | 01's shape, `@@id([tenantId, scope, key])`. 07's `(location, prefix "" / "RTN-" / "KOT-")` becomes `scope ORDER / RETURN / KOT, key = locationId`. 11's `scope='TENANT', key=prefix` is kept. 16's `{ scope: 'EMPLOYEE', key: tenantId }` becomes `{ scope: 'TENANT', key: 'EMP' }`. `nextValue` = next number to issue (§1.4). 19 §10.2 lists "scope | key" as `TRF | T1`; read that as `scope TENANT, key TRF, tenant T1`, `nextValue = last used + 1`. 20 is authoritative. |
| R2  | **`Tenant.branding`**: 02 has a `branding Json`. 18 has flat `logoText`, `primaryColor`, `uiMode`, `allowStaffUiChoice`.                                                                                                                                                           | 18's flat columns (settings writes them individually; `uiMode` is an enum). `branding` is assembled in the `/me` mapper. `status` default `ACTIVE`, `currency` default `LKR` (`Char(3)`) and `timezone` default `Asia/Colombo` come from 02.                                                                                                          |
| R3  | **`TenantUser.locationIds String[]`** (02, 01 §5.2 pseudo-code) vs **`TenantUserLocation`** join with `position` (18). 02 explicitly allows either.                                                                                                                                | Join table `TenantUserLocation` (ordered, FK to `Location`). "Empty = all locations" still applies. 01 §5.2's `tenantUser.locationIds` = the join rows ordered by `position`.                                                                                                                                                                         |
| R4  | **`Employee`** declared in 02 and 16. 02: `monthlyFoodAllowance Int?`, `joinedAt String?`, `locationIds String[]`, no `pinLookup`. 16: `monthlyFoodAllowanceMinor Int @default(500000)`, `joinedAt @db.Date`, `EmployeeLocation`, `pinLookup` + `@@unique([tenantId, pinLookup])`. | 16 (it declares itself authoritative for HR columns and PIN storage). 02's model is superseded. 20 is authoritative.                                                                                                                                                                                                                                  |
| R5  | `TenantUserRole` / `TenantUserLocation` had no `tenantId` (02, 18).                                                                                                                                                                                                                | `tenantId` added (scope extension + "tenantId on every tenant-owned table", 01 §6). Index `[tenantId, roleId]` serves `ROLE_IN_USE`.                                                                                                                                                                                                                  |
| R6  | **`Role`**: 03 has `updatedAt` and no `nameLower`. 18 has `nameLower` + `@@unique([tenantId, nameLower])` and no `updatedAt`.                                                                                                                                                      | Superset of both.                                                                                                                                                                                                                                                                                                                                     |
| R7  | **`TenantFeature.feature`**: `String` in 03 and 18. **`TenantLimit.code`**: `String` in 03, enum `LimitCode` in 18.                                                                                                                                                                | Both are enums (`FeatureCode`, `LimitCode`). The value sets are closed (03 §2) and only the platform writes them.                                                                                                                                                                                                                                     |
| R8  | `TenantUser` index `[tenantId]` (02) vs `[tenantId, status]` (18).                                                                                                                                                                                                                 | `[tenantId, status]` (also covers `[tenantId]`). `createdAt` / `updatedAt` added.                                                                                                                                                                                                                                                                     |
| R9  | `Device`: 02 has no `createdAt`; 18 has it. `DeviceActivation` exists only in 18.                                                                                                                                                                                                  | Superset (+`updatedAt`). `DeviceActivation` included, 1:1 with `Device`.                                                                                                                                                                                                                                                                              |
| R10 | `RefreshToken` had no `tenantId`.                                                                                                                                                                                                                                                  | Added (denormalised, lets you revoke a tenant's tokens). It remains a **global** model for the scope extension, because it is looked up by `tokenHash` before a context exists.                                                                                                                                                                       |
| R11 | `User` in 18 lacks timestamps; 02 has them.                                                                                                                                                                                                                                        | Superset (02).                                                                                                                                                                                                                                                                                                                                        |
| R12 | `Location.address`: 02 `@default("")`, 18 required (3–160 chars).                                                                                                                                                                                                                  | `@default("")` kept. The DTO enforces 3–160 on settings writes. `code` is stored UPPER-CASE (18), with a CHECK in §5.                                                                                                                                                                                                                                 |

### 4.2 Catalog / POS config (05, 06, 13, 18)

| #   | Conflict                                                                                                                                                       | Decision                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R13 | **`Product` price column**: `basePriceMinor` (05) vs `basePriceAmount` (13 comment).                                                                           | `basePriceMinor` (05 owns `Product`).                                                                                                                                                                                                                                                                                                                                                                  |
| R14 | **`Product` portion**: 05 has `portion Json?`. 13 has `portionDescription String? @db.VarChar(80)`, `portionGrams Int?`, `portionPerPack Int?`.                | 13's typed columns. Recipes (13) is the only writer (ingredient create/update) and documents the API mapping (`PortionDefinition` omitted when `portionDescription` is null). 05's `portion Json?` is superseded. 20 is authoritative.                                                                                                                                                                 |
| R15 | **`Product.stockUnit`**: 05 / 11 / 12 / 16 use `StockUnit?` (null ⇒ `pcs`). 13 uses `StockUnit @default(pcs)` (non-null).                                      | Nullable (majority; every reader already does `?? 'pcs'`). 13 is superseded.                                                                                                                                                                                                                                                                                                                           |
| R16 | **`Product` uniqueness**: 13 `@@unique([tenantId, code])` vs 05 `@@unique([tenantId, codeLower])`.                                                             | `codeLower` (05). 13's own comment requires case-insensitive uniqueness, which a plain `code` unique does not give. **(doc error in 13)**                                                                                                                                                                                                                                                              |
| R17 | `Product.recipe` / ingredient relations are declared in 13. Formula and batch relations are implied by 14.                                                     | All back-relations live on `Product` with named relations `RecipeDish`, `RecipeIngredient`, `FormulaProduct`, `FormulaIngredient`. `Recipe.productId`, `ProductionFormula.productId` and `WholesalePrice.productId` gained `@unique`, because Prisma requires a unique FK for a 1:1 back-relation. That is equivalent to the per-tenant composite (ULIDs are global). The composites are kept as well. |
| R18 | **`KitchenStation`**: 05 `@@unique([tenantId, locationId, code])` + `createdAt`. 18 `@@unique([locationId, code])`, no `createdAt`.                            | 05 (owner). `code` is UPPER-CASE (18), with a CHECK in §5.                                                                                                                                                                                                                                                                                                                                             |
| R19 | **POS settings names**: 06 `PosSettings` / `ChargeType` / `PaymentMethodSetting`. 18 `LocationPosSettings` / `LocationChargeType` / `TenantPaymentMethod`.     | 06 names (06 declares the models and 19 §10.1 seeds them under those names). 18's names are aliases. `ChargeType` PK is `(tenantId, locationId, code)` (06), not `(locationId, code)` (18). 20 is authoritative.                                                                                                                                                                                       |
| R20 | **`SaleAdjustment`** is defined in 06 (full) and 07 (partial: `order` relation, index `[tenantId, orderId, status]`).                                          | Merged: 06 columns, 07's relation and index (which replaces 06's `[tenantId, orderId]`). `orderId` is nullable (07).                                                                                                                                                                                                                                                                                   |
| R21 | `PaymentMethod` enum declared in 06, 07 and 18. `TaxMode` in 05 and 07. `StockUnit` in 05, 11 and 13. `ProductKind` in 05 and 13. Plus 9 enums repeated by 18. | Each declared once. The values are identical everywhere.                                                                                                                                                                                                                                                                                                                                               |
| R22 | `QuickPadLayout.updatedAt` had no default or `@updatedAt` (05).                                                                                                | `@updatedAt`. Its partial unique for the location layout is in §5.1 (05 already asked for it).                                                                                                                                                                                                                                                                                                         |
| R23 | `CashDrawerEvent` is "recommended" in 06 (the mock does not persist it).                                                                                       | Included, append-only.                                                                                                                                                                                                                                                                                                                                                                                 |

### 4.3 Orders / restaurant / delivery / customers (07, 08, 09, 10, 17, 19)

| #   | Conflict                                                                                                                                                                                                 | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R24 | **Report columns on `Order`** (17 §3): `subtotalMinor, discountTotalMinor, serviceChargeMinor, chargesMinor, taxMinor, totalMinor, createdByEmployeeId`. 07 has only `totals Json` + `totalAmount`.      | Added in 07's naming style: `subtotalAmount`, `discountTotalAmount`, `serviceChargeAmount`, `chargesAmount` (= Σ `totals.charges[].amount`), `taxAmount`, plus the existing `totalAmount`, and `createdByEmployeeId String?`. They are written in the same statement as `totals`. **17's SQL must use these names** (`"totalMinor"` → `"totalAmount"`, and so on). 20 is authoritative.                                                                                                                                                                                                                                                                                                                |
| R25 | **Report columns on `OrderLine`** (17): `position, unitPriceMinor, grossMinor, discountMinor, netMinor`. 07 has `sortOrder`, `unitPriceAmount`.                                                          | 07 names kept (`sortOrder`, `unitPriceAmount`). Added `grossAmount`, `discountAmount`, `netAmount` (= `totals.lines[i]`), rewritten whenever totals are recomputed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| R26 | **`Payment`** (17): `amountMinor`, `createdByEmployeeId?`. 07: `amount`.                                                                                                                                 | `amount` kept. `createdByEmployeeId String?` added. **`Payment.deviceId` adopted** (07 §9.5 / 16 rule 22): cash shifts sum by `p."deviceId"`, falling back to the order's `deviceId` when null.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| R27 | **`OrderReturn`** (17): `amountMinor`, `approvedByName`, `reasonLabel`. 07: `amount`, `approvedByName`, `approvalReasonLabel`.                                                                           | 07 names. In 17, read `amountMinor` → `amount` and `reasonLabel` → `approvalReasonLabel`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R28 | 17 lists **"Wholesale (14)"** with `totalMinor`, `creditMinor`, `voided`.                                                                                                                                | **(doc error in 17)** Wholesale is 15. Its columns are `totalAmount`, `creditAmount`, and `voidedAt IS NOT NULL` for "voided". Index `[tenantId, locationId, at]` added to `WholesaleInvoice` and `WholesaleReturn` as 17 §3.1 asks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| R29 | 17 §3 suggests an optional `OrderBillDiscount(orderId, adjustmentId, amountMinor)` and `DailySalesSummary`.                                                                                              | **Not created.** Bill-discount amounts are read from `Order.totals.billDiscounts`. The rollup is deferred (not required for go-live).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| R30 | Indexes requested by 17 §3.1.                                                                                                                                                                            | Added: `Order [tenantId, locationId, paidAt]`, `[tenantId, locationId, cancellationAt]`, `[tenantId, locationId, status, type]` (replaces 07's `[…, status]`), `[tenantId, deviceId]` (16 shift scan). `Payment [orderId]`, `[tenantId, locationId, kind, createdAt]`. `OrderReturn [tenantId, locationId, createdAt]`. `AuditEvent [tenantId, action, at]` (replaces 04's `[tenantId, action]`). `StockMovement [tenantId, locationId, productId, at]` is **not** added: 11's `[tenantId, productId, locationId, at, seq]` already serves equality on both columns plus the `at` range. `Kot [tenantId, locationId, status]` is covered by the prefix of `[tenantId, locationId, status, createdAt]`. |
| R31 | `Kot.stationId`, `Order.tableId`, `Order.deviceId` / `openedByDeviceId`, `Order.customerId`, `OrderReturnLine.lineId`, `KotItem.lineId`, `OrderDelivery.riderId`, `Payment.returnId` were plain strings. | Real FKs (Restrict). Two relations to `Device` are named `OrderDevice` / `OrderOpenedByDevice`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| R32 | **`CustomerLedgerEntry @@unique([tenantId, kind, orderId])`** (10).                                                                                                                                      | **(doc error in 10)** `RETURN` entries carry the order id (10 §ledger table), so a second return to CREDIT on the same order would violate the constraint. Replaced with `@@unique([tenantId, returnId])` and `@@unique([tenantId, paymentId])`, plus partial uniques in §5.1: one `CREDIT_SALE` and one `VOID` per order, and one `OPENING` per customer.                                                                                                                                                                                                                                                                                                                                             |
| R33 | 19 §10.1 step 17 seeds a **`CustomerOpeningBalance`**.                                                                                                                                                   | No such table. An opening balance is a `CustomerLedgerEntry` with `kind = OPENING`, `reference = "Brought forward"` (10 §9.3), plus `Customer.outstandingMinor`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| R34 | `DeliveryStatusEvent.seq` had no uniqueness.                                                                                                                                                             | `@@unique([orderId, seq])`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R35 | `PreparedItem.sourceOrderId` / `PreparedItemUse.orderId` (13).                                                                                                                                           | **No FK.** `sourceOrderId` may be a seed label, and `PreparedItemUse.orderId` is an order id **or** a staff-meal id. Index `[tenantId, orderId]` added for the void reversal lookup.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### 4.4 Inventory / purchasing / recipes / production / wholesale / staff (11–16)

| #   | Conflict                                                                                                                                                                                                                                            | Decision                                                                                                                                                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R36 | **`StockSetting(tenantId, productId, locationId, minStock)`** is referenced by 13 (§3.4, R-4, ingredient create/update), 14 (`lowFinishedGoods`) and 17 (tracked pairs). 11 defines **`StockLevel`** (`onHand` + `minStock` + `hasSetting`).        | `StockLevel` (11 owns stock). "Upsert `StockSetting.minStock`" = upsert `StockLevel` with `minStock` and `hasSetting = true`, under the same row lock as postings. 13 / 14 / 17 references to `StockSetting` read as `StockLevel`. 20 is authoritative.                                   |
| R37 | `StockTransferLine`, `PurchaseOrderLine` and `GoodsReceiptLine` had no `tenantId` (11, 12).                                                                                                                                                         | Added (see R5).                                                                                                                                                                                                                                                                           |
| R38 | `StockAdjustment.movementId` / `GoodsReceiptLine.stockMovementId` are `@unique` strings (11, 12), and 19 §10.1 step 16 says "back-fill `movementId` on adjustments and `balanceAfter` on GRN lines".                                                | Both are now **NOT NULL FKs** to `StockMovement`, and `StockAdjustment` is append-only. **The seed must post the movement first and then insert the adjustment / GRN line** with the movement id and `balanceAfter` (same transaction). It must not back-fill. **(doc conflict with 19)** |
| R39 | `onDelete: Cascade` on document lines: `StockTransferLine`, `GoodsReceiptLine`, `StaffMealLine`, `PreparedItemUse`, `ProductionBatchConsumption` (11–16).                                                                                           | Changed to **Restrict**. These parents are documents and are never deleted, and a stray delete must not wipe ledger-linked rows. Cascade is kept for replace-all sets (§1).                                                                                                               |
| R40 | `StaffMealLine.unit String` (16).                                                                                                                                                                                                                   | `StockUnit` enum (same values).                                                                                                                                                                                                                                                           |
| R41 | **Plain dates**: `ProductionPlan.planDate` / `ProductionBatch.planDate` `String @db.Char(10)` (14), `WholesaleInvoice.dueDate String @db.Char(10)` (15), `PurchaseOrder.expectedDate String?` (12 offers either), `Employee.joinedAt String?` (02). | All `DateTime @db.Date`, like 16. That gives index-friendly range queries. API strings are formatted `YYYY-MM-DD` (§1).                                                                                                                                                                   |
| R42 | `Recipe.updatedAt DateTime` with no default (13).                                                                                                                                                                                                   | `@updatedAt` (always set on `PUT /recipes/:productId`). `ProductionFormula.updatedAt` stays nullable and manual (null = seeded, unchanged, 14). `ProductionPlan.createdAt` and `WholesaleShop.createdAt` gained `@default(now())`.                                                        |
| R43 | `ProductionPlanLine.batchId String?` (14).                                                                                                                                                                                                          | `@unique` FK to `ProductionBatch` (1:1, set on confirm).                                                                                                                                                                                                                                  |
| R44 | `Recipe.updatedById` "TenantUser / User id" (13), `PreparedItem.preparedById`, `ProductionPlan.createdById`.                                                                                                                                        | Use **`User.id`**, consistent with `*UserId` everywhere (§1 actor columns). No FK.                                                                                                                                                                                                        |
| R45 | `WholesaleAllocation.targetId` = invoice id **or** `"OPENING"` (15).                                                                                                                                                                                | No FK on `targetId`. `collectionId` / `returnId` are FKs. The relation field to `WholesaleReturn` is named `ret` (as in 15's `WholesaleReturnLine`).                                                                                                                                      |
| R46 | `WholesaleRoute.vanLocationId`, `WholesaleInvoice.locationId`, `WholesaleReturn.locationId/invoiceId`, `WholesaleShopPhone` index.                                                                                                                  | FKs added. `WholesaleShopPhone` gets `@@index([shopId, position])`, mirroring `CustomerPhone`.                                                                                                                                                                                            |
| R47 | 11 §3.1 warns that 01 §10 once said "ingredients use decimal units".                                                                                                                                                                                | 01 §10 now says integers. Every quantity is `Int`.                                                                                                                                                                                                                                        |
| R48 | 01 §2 says BigInt for "aggregates (see 12, 17)".                                                                                                                                                                                                    | Only `PurchaseOrder.totalMinor` / `GoodsReceipt.totalMinor` are stored as `BigInt`. 17's aggregates are query-time `bigint` values (§1.2), not columns.                                                                                                                                   |

### 4.5 Cross-cutting

| #   | Conflict                                                                                                                                                                                      | Decision                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| R49 | **Timestamps**: 05, 06, 10, 11, 12 and 16 use `@db.Timestamptz(3)`. 02, 03, 04, 07, 08, 09, 13, 14, 15 and 18 use bare `DateTime`, which Prisma maps to `timestamp(3)` **without time zone**. | Every instant is `@db.Timestamptz(3)` (01 §10: "Store as timestamptz"). **(doc error in 02, 03, 04, 07, 08, 09, 13, 14, 15, 18)** |
| R50 | Tenant FK relations: 05 / 16 declare `tenant Tenant @relation`, the others do not.                                                                                                            | FK to `Tenant` on master/config tables only (§1). Transactional tables keep `tenantId` as an indexed scalar.                      |
| R51 | `IdempotencyKey`: 01 §12 recommends storing key + tenant + response for 24 h, with no model anywhere.                                                                                         | Model added, PK `(tenantId, key)`. Purge rows where `expiresAt < now()` nightly.                                                  |
| R52 | `AuditEvent` has no relations (04).                                                                                                                                                           | Kept FK-free on purpose. It is append-only and must survive any change to other rows.                                             |

---

## 5. Raw SQL migrations (not expressible in Prisma)

Append this to the `init` migration (`prisma migrate dev --create-only`, then edit `migration.sql`). Every statement was tested against the generated DDL.

> Prisma does not model partial indexes, CHECK constraints or triggers. **Review every later generated migration.** If Prisma emits a `DROP INDEX` for one of the indexes below (drift), delete that line. CHECK constraints and triggers are not touched by Prisma.

### 5.1 Partial unique indexes

```sql
-- 16: at most one OPEN cash shift per device (race guard for SHIFT_OPEN / DEVICE_SHIFT_OPEN)
CREATE UNIQUE INDEX "CashShift_one_open_per_device"
  ON "CashShift" ("tenantId", "deviceId") WHERE "status" = 'OPEN';

-- 16: at most one open attendance record per employee (double clock-in race guard)
CREATE UNIQUE INDEX "AttendanceRecord_open_per_employee"
  ON "AttendanceRecord" ("tenantId", "employeeId") WHERE "clockOutAt" IS NULL;

-- 07 §9.4 / 08: NO unique index on open orders per table any more — shared tables (Tenant.sharedTables)
-- allow several OPEN/HELD bills per table. The one-bill rule is enforced in code with a
-- RestaurantTable row lock (SELECT ... FOR UPDATE) when sharing is off.

-- 07 R-15: exactly one SALE payment per order (drop when split payment ships, A-221)
CREATE UNIQUE INDEX "Payment_one_sale_per_order"
  ON "Payment" ("orderId") WHERE "kind" = 'SALE';

-- 05: one location-level Quick Pad layout (deviceId NULL); NULLs are distinct in the @@unique
CREATE UNIQUE INDEX "QuickPadLayout_location_layout"
  ON "QuickPadLayout" ("tenantId", "locationId") WHERE "deviceId" IS NULL;

-- 10 (see R32): one CREDIT_SALE and one VOID ledger entry per order; one OPENING per customer
CREATE UNIQUE INDEX "CustomerLedgerEntry_once_per_order"
  ON "CustomerLedgerEntry" ("tenantId", "kind", "orderId")
  WHERE "kind" IN ('CREDIT_SALE', 'VOID');
CREATE UNIQUE INDEX "CustomerLedgerEntry_one_opening"
  ON "CustomerLedgerEntry" ("tenantId", "customerId") WHERE "kind" = 'OPENING';
```

### 5.2 CHECK constraints

The services validate all of these first, with friendly error codes. The constraints are the last line of defence, and a violation is a bug that surfaces as 500.

```sql

-- Normalised-key columns (case-insensitive uniques)
ALTER TABLE "User"           ADD CONSTRAINT "User_email_lower_chk"         CHECK ("email" = lower("email"));
ALTER TABLE "Location"       ADD CONSTRAINT "Location_code_upper_chk"      CHECK ("code" = upper("code"));
ALTER TABLE "KitchenStation" ADD CONSTRAINT "KitchenStation_code_upper_chk" CHECK ("code" = upper("code"));
ALTER TABLE "Category"       ADD CONSTRAINT "Category_codeLower_chk"       CHECK ("codeLower" = lower("code"));
ALTER TABLE "Product"        ADD CONSTRAINT "Product_codeLower_chk"        CHECK ("codeLower" = lower("code"));
ALTER TABLE "Role"           ADD CONSTRAINT "Role_nameLower_chk"           CHECK ("nameLower" = lower("name"));
ALTER TABLE "Supplier"       ADD CONSTRAINT "Supplier_nameLower_chk"       CHECK ("nameLower" = lower("name"));
ALTER TABLE "WholesaleShop"  ADD CONSTRAINT "WholesaleShop_nameKey_chk"    CHECK ("nameKey" = lower(btrim("name")));

-- Identity / platform
ALTER TABLE "Tenant"           ADD CONSTRAINT "Tenant_languages_en_chk"   CHECK ('en' = ANY ("languages"));
ALTER TABLE "DocumentSequence" ADD CONSTRAINT "DocumentSequence_next_chk" CHECK ("nextValue" >= 1);
ALTER TABLE "PinLock"          ADD CONSTRAINT "PinLock_failures_chk"      CHECK ("failures" >= 0);
ALTER TABLE "Employee"         ADD CONSTRAINT "Employee_allowance_chk"    CHECK ("monthlyFoodAllowanceMinor" >= 0);
ALTER TABLE "EmployeeVerification" ADD CONSTRAINT "EmployeeVerification_ttl_chk" CHECK ("expiresAt" > "verifiedAt");

-- Catalog / POS config
ALTER TABLE "Product"         ADD CONSTRAINT "Product_price_chk"        CHECK ("basePriceMinor" >= 0);
ALTER TABLE "LocationProduct" ADD CONSTRAINT "LocationProduct_price_chk" CHECK ("priceOverrideMinor" IS NULL OR "priceOverrideMinor" >= 0);
ALTER TABLE "PosSettings"     ADD CONSTRAINT "PosSettings_ranges_chk" CHECK (
  "serviceChargeBps" BETWEEN 0 AND 10000 AND "taxRateBps" BETWEEN 0 AND 10000
  AND "maxDiscountBps" BETWEEN 0 AND 10000 AND "returnWindowDays" BETWEEN 0 AND 365);
ALTER TABLE "ChargeType"      ADD CONSTRAINT "ChargeType_default_chk"   CHECK ("defaultValue" IS NULL OR "defaultValue" >= 0);
ALTER TABLE "SaleAdjustment"  ADD CONSTRAINT "SaleAdjustment_value_chk" CHECK (
  "value" >= 0 AND ("mode" <> 'PERCENT' OR "value" <= 10000));

-- Orders / restaurant
ALTER TABLE "Order"     ADD CONSTRAINT "Order_amounts_chk" CHECK ("totalAmount" >= 0 AND "receiptPrints" >= 0 AND "version" >= 0);
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_qty_chk" CHECK (
  "quantity" >= 0 AND "cancelledQuantity" >= 0 AND "sentQuantity" >= 0
  AND "returnedQuantity" BETWEEN 0 AND "quantity" AND "unitPriceAmount" >= 0);
  -- NB: sentQuantity may exceed quantity for non-routed lines (07 §cancel item) — no check on that.
ALTER TABLE "Payment"   ADD CONSTRAINT "Payment_amount_chk" CHECK (
  "amount" > 0 AND ("tenderedAmount" IS NULL OR "tenderedAmount" >= 0) AND ("changeAmount" IS NULL OR "changeAmount" >= 0));
ALTER TABLE "OrderReturn"     ADD CONSTRAINT "OrderReturn_amount_chk"   CHECK ("amount" >= 0);
ALTER TABLE "OrderReturnLine" ADD CONSTRAINT "OrderReturnLine_qty_chk"  CHECK ("quantity" > 0 AND "amount" >= 0);
ALTER TABLE "KotItem"         ADD CONSTRAINT "KotItem_qty_chk"          CHECK ("quantity" > 0);
ALTER TABLE "RestaurantTable" ADD CONSTRAINT "RestaurantTable_seats_chk" CHECK ("seats" > 0);

-- Customers
ALTER TABLE "Customer"        ADD CONSTRAINT "Customer_outstanding_chk" CHECK ("outstandingMinor" >= 0);
ALTER TABLE "CustomerPayment" ADD CONSTRAINT "CustomerPayment_amount_chk" CHECK ("amountMinor" > 0);
ALTER TABLE "CustomerLedgerEntry" ADD CONSTRAINT "CustomerLedgerEntry_sign_chk" CHECK (
  CASE WHEN "kind" IN ('OPENING', 'CREDIT_SALE') THEN "amountMinor" > 0 ELSE "amountMinor" < 0 END);

-- Inventory
ALTER TABLE "StockMovement"     ADD CONSTRAINT "StockMovement_qty_chk"     CHECK ("quantity" <> 0);
ALTER TABLE "StockMovement"     ADD CONSTRAINT "StockMovement_balance_chk" CHECK ("type" = 'SALE' OR "balanceAfter" >= 0);
ALTER TABLE "StockLevel"        ADD CONSTRAINT "StockLevel_min_chk"        CHECK ("minStock" >= 0);
ALTER TABLE "StockAdjustment"   ADD CONSTRAINT "StockAdjustment_qty_chk"   CHECK ("quantity" >= 0);
ALTER TABLE "StockTransfer"     ADD CONSTRAINT "StockTransfer_route_chk"   CHECK ("fromLocationId" <> "toLocationId");
ALTER TABLE "StockTransferLine" ADD CONSTRAINT "StockTransferLine_qty_chk" CHECK (
  "quantity" >= 1 AND ("receivedQuantity" IS NULL OR "receivedQuantity" BETWEEN 0 AND "quantity"));

-- Purchasing
ALTER TABLE "Supplier"          ADD CONSTRAINT "Supplier_terms_chk" CHECK ("paymentTermsDays" BETWEEN 0 AND 365);
ALTER TABLE "PurchaseOrder"     ADD CONSTRAINT "PurchaseOrder_total_chk" CHECK ("totalMinor" >= 0);
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_chk" CHECK (
  "quantity" BETWEEN 1 AND 100000 AND "receivedQuantity" BETWEEN 0 AND "quantity"
  AND "unitCostMinor" BETWEEN 0 AND 100000000);
ALTER TABLE "GoodsReceipt"      ADD CONSTRAINT "GoodsReceipt_total_chk" CHECK ("totalMinor" >= 0);
ALTER TABLE "GoodsReceiptLine"  ADD CONSTRAINT "GoodsReceiptLine_qty_chk" CHECK ("receivedQuantity" > 0 AND "unitCostMinor" >= 0);

-- Recipes / production
ALTER TABLE "RecipeLine"      ADD CONSTRAINT "RecipeLine_qty_chk" CHECK ("quantity" BETWEEN 1 AND 100000);
ALTER TABLE "PreparedItem"    ADD CONSTRAINT "PreparedItem_qty_chk" CHECK (
  "quantity" BETWEEN 1 AND 100 AND "remaining" BETWEEN 0 AND "quantity");
ALTER TABLE "PreparedItemUse" ADD CONSTRAINT "PreparedItemUse_qty_chk" CHECK ("quantity" > 0);
ALTER TABLE "ProductionFormula"     ADD CONSTRAINT "ProductionFormula_yield_chk" CHECK ("yieldQuantity" >= 1);
ALTER TABLE "ProductionFormulaLine" ADD CONSTRAINT "ProductionFormulaLine_qty_chk" CHECK ("quantity" >= 1);
ALTER TABLE "ProductionPlanLine"    ADD CONSTRAINT "ProductionPlanLine_qty_chk" CHECK (
  "plannedQuantity" >= 1 AND "runs" >= 1 AND "expectedQuantity" >= "plannedQuantity");
ALTER TABLE "ProductionBatch"       ADD CONSTRAINT "ProductionBatch_qty_chk" CHECK (
  ("goodQuantity" IS NULL OR "goodQuantity" >= 0) AND ("rejectedQuantity" IS NULL OR "rejectedQuantity" >= 0));

-- Wholesale
ALTER TABLE "WholesaleRoute" ADD CONSTRAINT "WholesaleRoute_days_chk" CHECK ("days" <@ ARRAY[0,1,2,3,4,5,6]);
ALTER TABLE "WholesaleShop"  ADD CONSTRAINT "WholesaleShop_chk" CHECK (
  "creditLimitAmount" >= 0 AND "paymentTermsDays" BETWEEN 0 AND 120);
ALTER TABLE "WholesalePrice" ADD CONSTRAINT "WholesalePrice_price_chk" CHECK ("priceAmount" > 0);
ALTER TABLE "WholesaleInvoiceLine" ADD CONSTRAINT "WholesaleInvoiceLine_qty_chk" CHECK (
  "quantity" > 0 AND "returnedQuantity" BETWEEN 0 AND "quantity");
ALTER TABLE "WholesaleReturnLine"  ADD CONSTRAINT "WholesaleReturnLine_qty_chk" CHECK ("quantity" > 0);
ALTER TABLE "WholesaleCollection"  ADD CONSTRAINT "WholesaleCollection_amount_chk" CHECK ("amount" > 0);

-- Staff
ALTER TABLE "AttendanceRecord" ADD CONSTRAINT "AttendanceRecord_times_chk" CHECK ("clockOutAt" IS NULL OR "clockOutAt" >= "clockInAt");
ALTER TABLE "CashShift"        ADD CONSTRAINT "CashShift_float_chk" CHECK ("openingFloatMinor" >= 0);
ALTER TABLE "CashShiftEvent"   ADD CONSTRAINT "CashShiftEvent_amount_chk" CHECK ("amountMinor" > 0);
ALTER TABLE "StaffMealLine"    ADD CONSTRAINT "StaffMealLine_qty_chk" CHECK ("quantity" BETWEEN 1 AND 50);

```

### 5.3 Append-only triggers

```sql
CREATE OR REPLACE FUNCTION forbid_append_only_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Escape hatch for demo-seed resets / GDPR tooling only:  SET LOCAL app.allow_append_only_maintenance = 'on';
  IF current_setting('app.allow_append_only_maintenance', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION '% on "%" is not allowed: append-only table', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'AuditEvent', 'StockMovement', 'StockAdjustment', 'CustomerLedgerEntry', 'CustomerPayment',
    'DeliveryStatusEvent', 'CashDrawerEvent', 'CashShiftEvent', 'PreparedItemUse',
    'WholesaleCollection', 'WholesaleAllocation', 'WholesaleInvoiceShare', 'WholesaleInvoicePrint'
  ] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_append_only_mutation()',
                   t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_append_only_mutation()',
                   t || '_no_truncate', t);
  END LOOP;
END
$$;
```

### 5.4 Other recommended database work

- **Stock consistency check** (11 §3.3), run nightly or in CI. It must return no rows:
  `SELECT l.* FROM "StockLevel" l WHERE l."onHand" <> (SELECT COALESCE(SUM(m.quantity),0) FROM "StockMovement" m WHERE m."tenantId"=l."tenantId" AND m."productId"=l."productId" AND m."locationId"=l."locationId");`
- **Idempotency purge**: `DELETE FROM "IdempotencyKey" WHERE "expiresAt" < now();` (hourly).
- **Verification purge**: `DELETE FROM "EmployeeVerification" WHERE "expiresAt" < now() - interval '1 day';` (daily).
- **Refresh-token purge**: delete rows whose `expiresAt` or `revokedAt` is older than 30 days.
- **Seed reset** (19 §10.3 `--reset`): run inside one transaction with `SET LOCAL app.allow_append_only_maintenance = 'on';`. `TRUNCATE` of append-only tables is also blocked, so use `DELETE … WHERE "tenantId" = ANY($demoTenants)`.
