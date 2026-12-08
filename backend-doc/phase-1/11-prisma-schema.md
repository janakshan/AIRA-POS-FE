# P1-11 — Prisma Schema (Phase 1)

> Phase 1 subset of ../20-prisma-schema.md. Full doc wins on any contradiction until Phase 1 is frozen.

> **In / Out for Phase 1**
>
> - **In:** 55 models — Platform (`DocumentSequence`, `IdempotencyKey`); Identity (`User`, `Tenant`, `Location`, `TenantUser`, `TenantUserRole`, `TenantUserLocation`, `Employee`, `EmployeeLocation`, `Device`, `DeviceActivation`, `RefreshToken`, `EmployeeVerification`, `PinLock`); Access (`Role`, `TenantFeature`, `TenantLimit`); Audit (`Reason`, `AuditEvent`); Catalog (`Category`, `Product`, `ProductBarcode`, `LocationProduct`, `QuickPadLayout`, `KitchenStation`); POS config (`PosSettings`, `ChargeType`, `PaymentMethodSetting`, `Promotion`, `SaleAdjustment`, `CashDrawerEvent`); Orders (`Order`, `OrderLine`, `Payment`, `OrderReturn`, `OrderReturnLine`); Restaurant (`RestaurantTable`, `Kot`, `KotItem`); Delivery (`OrderDelivery`, `DeliveryStatusEvent`); Customers (`Customer`, `CustomerPhone`, `CustomerPayment`, `CustomerLedgerEntry`); Inventory (`StockMovement`, `StockLevel`, `StockAdjustment`); Prepared items (`PreparedItem`, `PreparedItemUse` — RESALE queue only); Staff (`CashShift`, `CashShiftEvent`, `StaffMeal`, `StaffMealLine`). 39 enums. Raw-SQL partial indexes, CHECK constraints and append-only triggers for those tables.
> - **Out:** `StockTransfer(Line)`, `Supplier`, `PurchaseOrder(Line)`, `GoodsReceipt(Line)`, `Recipe`, `RecipeLine`, `ProductionFormula(Line)`, `ProductionPlan(Line)`, `ProductionBatch`, `ProductionBatchConsumption`, all `Wholesale*` models, `ShiftTemplate`, `RosterAssignment`, `AttendanceRecord`; the enums used only by them (`StockTransferStatus`, `PurchaseOrderStatus`, `ProductionPlanStatus`, `ProductionBatchStatus`, `WholesalePaymentMethod`, `ShareChannel`, `ReturnCondition`, `AllocationSource`, `AttendanceMethod`); every back-relation pointing at them.

> **This document is authoritative for the Phase 1 database.** Where a Phase 1 module doc (P1-02 … P1-10) shows a model that differs from §3 here, **this doc wins** (differences are listed in §4 _Reconciliation notes_).
>
> **Validation:** the schema in §3 was checked with `prisma validate` and `prisma format` (Prisma CLI 5.22.0, dummy `DATABASE_URL`) — _valid_. `prisma migrate diff --from-empty --to-schema-datamodel` generates 55 `CREATE TABLE` and 39 `CREATE TYPE` statements without errors. The raw SQL in §5 is copied from the full doc (where it was applied to PostgreSQL 16 / PGlite) minus the statements for out-of-scope tables; it was not re-executed against a database in this pass (no PostgreSQL available offline) — run it once on the first migration (see §5).

> **Phase 1:** later phases only **add** models, enums values are already complete, and the only changes to Phase 1 models will be **new back-relation fields** (e.g. `Product.recipe`, `Location.transfersOut`, `Tenant.suppliers`). Those are Prisma-level only — they generate no DDL on the Phase 1 tables (the FK columns live on the new tables). No Phase 1 column, index or enum changes shape.

---

## 1. Conventions used in the schema

| Concern                   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Naming                    | PascalCase models, camelCase fields, **no `@map`/`@@map`**. Table names are the model names (quoted in SQL: `"Order"`, `"StockMovement"`).                                                                                                                                                                                                                                                                                                                           |
| IDs                       | `String @id`, ULID generated in the service (`<prefix>_<ulid>` recommended, P1-01 §10). There is no `@default`, so the service always passes an id. Composite natural keys are used where the docs define them (`LocationProduct`, `StockLevel`, `PosSettings`, `ChargeType`, `PinLock`, `DocumentSequence`, …).                                                                                                                                                     |
| Tenancy                   | Every tenant-owned table has `tenantId String` and an index (or PK) that starts with `tenantId`. Child line tables also carry `tenantId` (for the scope extension), but they are indexed by their parent FK because they are always read through the parent.                                                                                                                                                                                                         |
| Instants                  | `DateTime @db.Timestamptz(3)`. Serialise as ISO-8601 UTC with milliseconds.                                                                                                                                                                                                                                                                                                                                                                                          |
| Plain dates               | `DateTime @db.Date` — in Phase 1 only `Employee.joinedAt`. Prisma returns these as `Date` at UTC midnight. Format them with UTC getters (`d.toISOString().slice(0,10)`) and parse `'YYYY-MM-DD'` as `new Date(s + 'T00:00:00Z')`. Never apply the tenant timezone to a `@db.Date`.                                                                                                                                                                                   |
| Money                     | Integer **minor units**. The column suffix follows the owning doc: `…Minor` (catalog, customers, staff) or `…Amount` / `amount` (orders). Currency is the tenant currency (`Tenant.currency`). It is only stored where a doc says so (`Product.currency`, `Order.currency`). See §1.2 for `BigInt`.                                                                                                                                                                  |
| Rates                     | Basis points `Int` (`…Bps`).                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Quantities                | `Int`, whole units everywhere.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Enums                     | Each enum is declared once in the _ENUMS_ block, even when several docs use it (`PaymentMethod`, `TaxMode`, `StockUnit`, `ProductKind`, `PreparedDisposition`, …). `UiMode`, `LimitCode`, `ColourPalette` and `ModernTheme` keep **lower-case** values because the FE sends them as-is. Permissions (`'pos.order.void'`) and sensitive-action codes contain dots, so they stay `String` / `String[]`.                                                                |
| Snapshots                 | Columns named `…Name`, `…Code` or `…Label` beside an id are **point-in-time copies** returned by the API. They are never re-derived.                                                                                                                                                                                                                                                                                                                                 |
| Actor columns             | `…UserId` = `User.id` (as in `AuditEvent.userId`). `…TenantUserId` = `TenantUser.id`. `…EmployeeId` / `approvedById` = `Employee.id`. These are **not** FKs: they are audit snapshots stored beside the name. Users and employees are never deleted, only deactivated.                                                                                                                                                                                               |
| Relations / `onDelete`    | `onDelete: Restrict` on every relation (nothing important is hard-deleted). **`Cascade` is used only for "replace-all" child sets**: `ProductBarcode`, `CustomerPhone`, `EmployeeLocation`, `TenantUserRole`, `TenantUserLocation`, and `DeviceActivation`.                                                                                                                                                                                                          |
| FKs to `Tenant`           | Only on master/config tables (`DocumentSequence`, `Location`, `TenantUser`, `Role`, `TenantFeature`, `TenantLimit`, `Employee`, `Device`, `Reason`, `Category`, `Product`, `Promotion`, `PaymentMethodSetting`, `Customer`). Transactional rows get their integrity from their parent FKs. Cross-tenant mismatches (a T1 order pointing at a T2 location) are prevented by the service, which always loads parents through the tenant-scoped client (404 otherwise). |
| Denormalised `locationId` | Where `locationId` is a copy of the parent's location (`Payment`, `OrderReturn`, `Kot`, `OrderDelivery`, `CustomerLedgerEntry`) it has **no FK**. `AuditEvent` has no FKs at all.                                                                                                                                                                                                                                                                                    |
| Optimistic locking        | `Order.version` (`UPDATE … WHERE id=? AND version=?`; 0 rows → 409, P1-04 §9.4).                                                                                                                                                                                                                                                                                                                                                                                     |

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
- `findUnique({ where: { id, tenantId } })` works because Prisma 5 accepts extra non-unique filters in `WhereUniqueInput`. A row from another tenant then comes back as `null`/`P2025`, which maps to **404 `NOT_FOUND`** (P1-01 §7).
- **Nested writes are not scoped.** For example, `order.create({ data: { lines: { create: [...] } } })` does not inject `tenantId` into the lines. Pass `tenantId` explicitly on nested creates. The column is `NOT NULL`, so a miss fails loudly. The simplest rule is to create children with their own `createMany`.
- `$queryRaw` / `$executeRaw` are **never** scoped. Every raw query (reports in P1-09, stock locks in P1-07, sequences) must contain `"tenantId" = ${ctx.tenant.id}`.
- Set the CLS `tenantId` in the auth guard, right after `resolveContext` (P1-01 §5.2).
- Optional defence in depth: PostgreSQL RLS policies `USING ("tenantId" = current_setting('app.tenant_id'))`, with `SET LOCAL app.tenant_id` at the start of each transaction. This is not required for go-live.

**Global / non-tenant models:** `User`, `Tenant`, `RefreshToken` (raw client only).
**Platform-managed tenant models** (written only by seeds/platform scripts through `prisma.raw`, read through the scoped client): `TenantFeature`, `TenantLimit`, `Promotion`, `IdempotencyKey` (written by an interceptor).

### 1.2 Money, `BigInt` and aggregates

- Unit prices, line amounts, order totals, customer balances and shift amounts are `Int`. That covers up to 2,147,483,647 minor units, i.e. Rs 21.4 M per value, and the validators (P1-03, P1-04, P1-08) keep single documents well below it.
- **`BigInt`** in Phase 1 is used only for the ledger tie-breakers `StockMovement.seq` and `CustomerLedgerEntry.seq` (`BIGSERIAL`).

> **Phase 1:** the full schema's other `BigInt` columns (`PurchaseOrder.totalMinor`, `GoodsReceipt.totalMinor`) belong to purchasing and are not in Phase 1.

- Prisma returns `BigInt` columns as JS `bigint`. Convert them in the response mapper with `Number(v)`, which is exact below 2⁵³ ≈ 9 × 10¹⁵. Never send a raw `bigint` to `JSON.stringify` (it throws).
- **Aggregates:** PostgreSQL `SUM(int)` returns `bigint`, and `COUNT(*)` returns `bigint`. `$queryRaw` therefore yields `bigint` for every report sum in P1-09 (period totals across a tenant can exceed 2³¹). Map them with `Number()`, or cast in SQL (`SUM(x)::float8` is not recommended; prefer `::numeric` → string → `Number`). Prisma's `aggregate({ _sum })` on an `Int` column returns `number` but may lose precision past 2⁵³, which is not a concern here.

### 1.3 Append-only tables

These tables are never updated or deleted by the application. Corrections are new rows.

| Table                 | Why                                            |
| --------------------- | ---------------------------------------------- |
| `AuditEvent`          | P1-02 (audit): immutable audit log             |
| `StockMovement`       | P1-07: the stock ledger (`balanceAfter` chain) |
| `StockAdjustment`     | P1-07: document 1:1 with its movement          |
| `CustomerLedgerEntry` | P1-06 §9.3: account ledger                     |
| `CustomerPayment`     | P1-06: "Immutable"                             |
| `DeliveryStatusEvent` | P1-05 (delivery): status history               |
| `CashDrawerEvent`     | P1-03 (POS config): drawer openings            |
| `CashShiftEvent`      | P1-08: cash in/out                             |
| `PreparedItemUse`     | P1-07 (prepared queue): consumption trail      |

> **Phase 1:** the wholesale append-only tables (`WholesaleCollection`, `WholesaleAllocation`, `WholesaleInvoiceShare`, `WholesaleInvoicePrint`) are not in Phase 1.

At the database level they are enforced with a trigger that raises on `UPDATE`, `DELETE` and `TRUNCATE` (§5.3). A session-local escape hatch (`SET LOCAL app.allow_append_only_maintenance = 'on'`) exists only for the demo-seed `--reset` (P1-12 §10.3) and for data-protection tooling. An alternative or addition is to `REVOKE UPDATE, DELETE, TRUNCATE ON … FROM app_role` for the runtime DB role.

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

P1-01 §11 is canonical. `nextValue` is **the next number to issue** (default 1). Allocation happens inside the caller's transaction:

```sql
INSERT INTO "DocumentSequence" ("tenantId", scope, key, "nextValue", "updatedAt")
VALUES ($tenantId, $scope, $key, 2, now())
ON CONFLICT ("tenantId", scope, key)
DO UPDATE SET "nextValue" = "DocumentSequence"."nextValue" + 1, "updatedAt" = now()
RETURNING "nextValue" - 1 AS issued;          -- 1, 2, 3 … (row-locked until commit)
```

| scope    | key          | Format               | Owner |
| -------- | ------------ | -------------------- | ----- |
| `ORDER`  | `locationId` | `<LOC>-000001`       | P1-04 |
| `RETURN` | `locationId` | `RTN-<LOC>-000001`   | P1-04 |
| `KOT`    | `locationId` | `KOT-<LOC>-000001`   | P1-05 |
| `TENANT` | `ADJ`        | `ADJ-000001`         | P1-07 |
| `TENANT` | `SML` `SFT`  | `SML-000001` …       | P1-08 |
| `TENANT` | `PAY`        | `PAY-000001`         | P1-06 |
| `TENANT` | `EMP`        | `E001` (3-digit pad) | P1-08 |

> **Phase 1:** the `TRF`, `PO`, `GRN`, `PLN`, `BAT`, `WIN`, `COL`, `WRN`, `SUP`, `SHP` keys are not used (their modules are out). Nothing stops a later phase adding them — `scope`/`key` are free strings.

Seed (P1-12 §10.2): set `nextValue = lastUsed + 1`. For example, ADJ last used 2 → `nextValue = 3` → next issued `ADJ-000003`.

---

## 2. Model index

| Model                  | Owning doc     | Purpose                                                                                                                          |
| ---------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `DocumentSequence`     | P1-01 §11      | Gap-free document number counters (per location / per tenant)                                                                    |
| `IdempotencyKey`       | P1-01 §12      | Replay store for `Idempotency-Key` on money-moving POSTs (24 h)                                                                  |
| `User`                 | P1-02          | Global login identity (email + password hash)                                                                                    |
| `Tenant`               | P1-02 / P1-10  | Business account: currency, timezone, languages, branding, screen style, palette, theme, shared tables, customer display, status |
| `Location`             | P1-02 / P1-10  | Shop / kitchen / store; `code` used in document numbers                                                                          |
| `TenantUser`           | P1-02 / P1-10  | Membership of a user in a tenant (JWT subject), UI preference, employee link                                                     |
| `TenantUserRole`       | P1-02 / P1-10  | Roles of a membership                                                                                                            |
| `TenantUserLocation`   | P1-10          | Allowed locations of a membership (empty = all)                                                                                  |
| `Employee`             | P1-08 (+P1-02) | Staff member: PIN authority, HR fields, allowance figure                                                                         |
| `EmployeeLocation`     | P1-08          | Ordered locations of an employee                                                                                                 |
| `Device`               | P1-02 / P1-10  | Registered till / tablet / KDS at a location                                                                                     |
| `DeviceActivation`     | P1-10          | Simulated pairing code per device                                                                                                |
| `RefreshToken`         | P1-02          | Rotating refresh tokens (family reuse detection)                                                                                 |
| `EmployeeVerification` | P1-02          | Single-use PIN verification for sensitive actions                                                                                |
| `PinLock`              | P1-02          | Wrong-PIN counter / lockout per device                                                                                           |
| `Role`                 | P1-02 / P1-10  | Role with permission codes; owner role locked                                                                                    |
| `TenantFeature`        | P1-02          | Purchased modules (platform-managed)                                                                                             |
| `TenantLimit`          | P1-02 / P1-10  | Plan limits: locations / devices / users                                                                                         |
| `Reason`               | P1-02          | Reason codes for sensitive actions                                                                                               |
| `AuditEvent`           | P1-02          | Immutable audit log of every write                                                                                               |
| `Category`             | P1-03          | Product category tree                                                                                                            |
| `Product`              | P1-03          | Product master (Phase 1: sellable items only)                                                                                    |
| `ProductBarcode`       | P1-03          | Ordered barcodes, unique per tenant                                                                                              |
| `LocationProduct`      | P1-03          | Per-location enablement, availability, price override, station, quick-pad order                                                  |
| `QuickPadLayout`       | P1-03          | Location or device quick-pad layout                                                                                              |
| `KitchenStation`       | P1-03 / P1-10  | Kitchen station + printer at a location                                                                                          |
| `PosSettings`          | P1-03 / P1-10  | Per-location service charge, tax, discount cap, return window, receipt                                                           |
| `ChargeType`           | P1-03 / P1-10  | Charges offered at a location                                                                                                    |
| `PaymentMethodSetting` | P1-03 / P1-10  | Business-wide payment method on/off                                                                                              |
| `Promotion`            | P1-03          | Seeded promotional discounts                                                                                                     |
| `SaleAdjustment`       | P1-03 (+P1-04) | Approved discount / charge / price change, attachable to an order                                                                |
| `CashDrawerEvent`      | P1-03          | "No sale" drawer openings                                                                                                        |
| `Order`                | P1-04          | Sale / restaurant order, totals snapshot, cancellation approval                                                                  |
| `OrderLine`            | P1-04          | Order line with quantity counters and price snapshot                                                                             |
| `Payment`              | P1-04          | SALE / REFUND payments                                                                                                           |
| `OrderReturn`          | P1-04          | Return of a paid order (`RTN-`)                                                                                                  |
| `OrderReturnLine`      | P1-04          | Returned units per line                                                                                                          |
| `RestaurantTable`      | P1-05          | Dine-in tables (status derived)                                                                                                  |
| `Kot`                  | P1-05          | Kitchen order ticket (SEND / CANCEL)                                                                                             |
| `KotItem`              | P1-05          | KOT items, cancel disposition                                                                                                    |
| `OrderDelivery`        | P1-05          | Delivery details + status, 1:1 with a DELIVERY order                                                                             |
| `DeliveryStatusEvent`  | P1-05          | Delivery status history                                                                                                          |
| `Customer`             | P1-06          | Customer with outstanding credit                                                                                                 |
| `CustomerPhone`        | P1-06          | Customer phones (unique per tenant)                                                                                              |
| `CustomerPayment`      | P1-06          | Money received on account (`PAY-`)                                                                                               |
| `CustomerLedgerEntry`  | P1-06          | Account ledger (opening, credit sales, returns, voids, payments)                                                                 |
| `StockMovement`        | P1-07          | Stock ledger (append-only)                                                                                                       |
| `StockLevel`           | P1-07          | Materialised on-hand + min-stock per (product, location)                                                                         |
| `StockAdjustment`      | P1-07          | Count / add / remove / wastage / staff-meal adjustments (`ADJ-`)                                                                 |
| `PreparedItem`         | P1-07          | Prepared (cancelled-after-cooking, RESALE) units available to resell, 4 h                                                        |
| `PreparedItemUse`      | P1-07          | Consumption of prepared units by orders / staff meals                                                                            |
| `CashShift`            | P1-08          | Cash-drawer shift per device (`SFT-`)                                                                                            |
| `CashShiftEvent`       | P1-08          | Cash in / out during a shift                                                                                                     |
| `StaffMeal`            | P1-08          | Staff meal (`SML-`), voidable                                                                                                    |
| `StaffMealLine`        | P1-08          | Staff meal lines                                                                                                                 |

P1-09 (reports) owns **no tables**.

---

## 3. Schema

Paste the following as `prisma/schema.prisma`. Then create the first migration with `prisma migrate dev --create-only --name init`, append §5 to the generated `migration.sql`, and apply it.

```prisma
// =============================================================================
// AIRA POS — PHASE 1 Prisma schema (backend-doc/phase-1/11-prisma-schema.md)
// Subset of backend-doc/20-prisma-schema.md. Later phases ADD models/relations; no Phase 1 column changes.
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

/// VAN is kept (FE type); Phase 1 seeds no VAN location and nothing in Phase 1 uses one.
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

/// Phase 1 tenants: POS_RETAIL, POS_RESTAURANT, KOT, TABLE_MANAGEMENT, DELIVERY, INVENTORY, HR = on;
/// PURCHASING, RECIPES, BAKERY_PRODUCTION, WHOLESALE, FIELD_SALES, ATTENDANCE, ADVANCED_REPORTING = off.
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

/// Phase 1: INGREDIENT is kept (FE type) but no ingredient products are created (no Recipes module).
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
/// Phase 1 only WRITES: OPENING, SALE, RETURN, ADJUSTMENT, WASTAGE, STAFF_MEAL.
/// TRANSFER_*, PURCHASE and PRODUCTION_* are kept so the enum (and the FE type) does not change
/// when stock transfers / purchasing / bakery ship.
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

/// Phase 1 only WRITES: OPENING, ORDER, RETURN, VOID, ADJUSTMENT, KOT_CANCEL, STAFF_MEAL.
/// TRANSFER, GOODS_RECEIPT, PRODUCTION_BATCH, WHOLESALE_* are kept for later phases.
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

// ---- prepared items (RESALE queue only; Recipe/RecipeLine are not in Phase 1) ------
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

// ---- 16 staff & HR ----------------------------------------------------------------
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
/// scope/key: ORDER|RETURN|KOT + locationId (per location); TENANT + prefix.
/// Phase 1 prefixes: ADJ, SML, SFT, PAY, EMP. `nextValue` = the next number to issue.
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
  id                 String        @id
  code               String        @unique
  name               String
  status             TenantStatus  @default(ACTIVE)
  currency           String        @default("LKR") @db.Char(3)
  timezone           String        @default("Asia/Colombo")
  defaultLanguage    String        @default("en")
  languages          String[]      @default(["en"])
  logoText           String
  primaryColor       String?
  uiMode             UiMode        @default(modern)
  allowStaffUiChoice Boolean       @default(false)
  palette            ColourPalette @default(semantic)
  modernTheme        ModernTheme   @default(blue)
  /// SET-001: several OPEN/HELD bills may share one dine-in table (08 R-02a)
  sharedTables       Boolean       @default(false)
  /// SET-001 CustomerDisplayOptions; null = all on (merge over defaults on read)
  customerDisplay    Json?
  phone              String?
  taxRegNo           String?
  createdAt          DateTime      @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime      @updatedAt @db.Timestamptz(3)

  sequences      DocumentSequence[]
  locations      Location[]
  tenantUsers    TenantUser[]
  roles          Role[]
  features       TenantFeature[]
  limits         TenantLimit[]
  employees      Employee[]
  devices        Device[]
  reasons        Reason[]
  categories     Category[]
  products       Product[]
  promotions     Promotion[]
  paymentMethods PaymentMethodSetting[]
  customers      Customer[]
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
  preparedItems       PreparedItem[]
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

/// 02 + 16 (16 authoritative for HR columns and PIN storage). monthlyFoodAllowanceMinor is stored
/// (employee form) but the allowance report is not in Phase 1.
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

/// ITEM = sellable; INGREDIENT = stock-only (not created in Phase 1).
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

  barcodes         ProductBarcode[]
  locationProducts LocationProduct[]
  orderLines       OrderLine[]
  stockMovements   StockMovement[]
  stockLevels      StockLevel[]
  stockAdjustments StockAdjustment[]
  preparedItems    PreparedItem[]
  staffMealLines   StaffMealLine[]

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
  createdByEmployeeId String? /// login's linked employee (staff report is a later phase; still written)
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

  product    Product          @relation(fields: [productId], references: [id], onDelete: Restrict)
  location   Location         @relation(fields: [locationId], references: [id], onDelete: Restrict)
  adjustment StockAdjustment?

  @@index([tenantId, productId, locationId, at, seq])
  @@index([tenantId, locationId, at, seq])
  @@index([tenantId, type, at])
  @@index([tenantId, referenceKind, referenceId])
}

/// Materialised balance + min-stock setting (the "StockSetting" of the full docs = this table).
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

/// INV-004. ADJ-000001 per tenant.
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

// =============================================================================
// PREPARED ITEMS — RESALE queue only (P1-07). Recipe / RecipeLine are NOT in Phase 1.
// =============================================================================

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
// STAFF — cash shifts + staff meals (P1-08). Employee / EmployeeLocation are in the identity section.
// Phase 1: no ShiftTemplate / RosterAssignment / AttendanceRecord.
// =============================================================================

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

### 3.1 Self-check (done for this file)

| Check                                        | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma validate` / `prisma format` (5.22.0) | Valid; formatter produced the text above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Every relation has both sides                | Yes — Prisma refuses a one-sided relation; validated. Back-relations removed from `Tenant` (`suppliers`, `wholesaleRoutes`, `wholesaleShops`, `shiftTemplates`), `Location` (`transfersOut`, `transfersIn`, `purchaseOrders`, `productionPlans`, `vanRoutes`, `wholesaleInvoices`, `wholesaleReturns`, `rosterAssignments`, `attendanceRecords`), `Employee` (`roster`, `attendance`), `Product` (`transferLines`, `purchaseOrderLines`, `goodsReceiptLines`, `recipe`, `recipeLinesAsIngredient`, `formula`, `formulaLinesAsIngredient`, `planLines`, `batches`, `batchConsumption`, `wholesalePrice`, `wholesaleInvoiceLines`, `wholesaleReturnLines`) and `StockMovement` (`goodsReceiptLine`). |
| Every referenced model / enum exists         | Yes — 55 models, 39 enums, no reference to a dropped type.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PreparedItem` has no relation to `Recipe`   | Correct — it never had a Prisma relation to `Recipe` (it links to `Product` and `Location` only), so it is unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Enum values the FE sends/receives            | Kept complete: `StockMovementType` (all 11), `StockReferenceKind` (all 12), `ProductKind` (`ITEM`, `INGREDIENT`), `FeatureCode` (all 14), `LocationType` (incl. `VAN`), `PreparedOutcome` / `PreparedSourceKind` / `PreparedStoredStatus` (all).                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Generated DDL                                | `prisma migrate diff --from-empty` → 55 tables, 39 types, no errors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

---

## 4. Reconciliation notes

Every conflict found while merging the module docs is listed below with the choice made. **Where a module doc's model differs from §3, this doc is authoritative.** Items marked **(doc error)** are genuine mistakes in the full module doc. Numbers (R1 …) are the full doc's (`../20-prisma-schema.md` §4); notes about out-of-scope tables only are omitted (R28, R37, R43, R45, R46), and the rest are trimmed to the Phase 1 tables.

### 4.1 Platform / identity / access

| #   | Conflict                                                                                                                                                                                                                                                                           | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | **`DocumentSequence`**: 07 §3.7 defines `(tenantId, locationId, prefix, lastValue)` with `@@id([locationId, prefix])`. 01 §11 defines `(tenantId, scope, key, nextValue)`.                                                                                                         | 01's shape, `@@id([tenantId, scope, key])`. 07's `(location, prefix "" / "RTN-" / "KOT-")` becomes `scope ORDER / RETURN / KOT, key = locationId`. 11's `scope='TENANT', key=prefix` is kept. 16's `{ scope: 'EMPLOYEE', key: tenantId }` becomes `{ scope: 'TENANT', key: 'EMP' }`. `nextValue` = next number to issue (§1.4). This doc is authoritative.                                                                                                                                                                            |
| R2  | **`Tenant.branding`**: 02 has a `branding Json`. 18 has flat `logoText`, `primaryColor`, `uiMode`, `allowStaffUiChoice`.                                                                                                                                                           | 18's flat columns (settings writes them individually; `uiMode` is an enum). `branding` is assembled in the `/me` mapper. `status` default `ACTIVE`, `currency` default `LKR` (`Char(3)`) and `timezone` default `Asia/Colombo` come from 02. The 2026-10-19 business additions are flat columns too: `palette ColourPalette @default(semantic)`, `modernTheme ModernTheme @default(blue)`, `sharedTables Boolean @default(false)`, `customerDisplay Json?` (null = all six options on; merge over the defaults on read — P1-10 §4.1). |
| R3  | **`TenantUser.locationIds String[]`** (02, 01 §5.2 pseudo-code) vs **`TenantUserLocation`** join with `position` (18). 02 explicitly allows either.                                                                                                                                | Join table `TenantUserLocation` (ordered, FK to `Location`). "Empty = all locations" still applies. P1-01 §5.2's `tenantUser.locationIds` = the join rows ordered by `position`.                                                                                                                                                                                                                                                                                                                                                      |
| R4  | **`Employee`** declared in 02 and 16. 02: `monthlyFoodAllowance Int?`, `joinedAt String?`, `locationIds String[]`, no `pinLookup`. 16: `monthlyFoodAllowanceMinor Int @default(500000)`, `joinedAt @db.Date`, `EmployeeLocation`, `pinLookup` + `@@unique([tenantId, pinLookup])`. | 16 (it declares itself authoritative for HR columns and PIN storage). 02's model is superseded. This doc is authoritative.                                                                                                                                                                                                                                                                                                                                                                                                            |
| R5  | `TenantUserRole` / `TenantUserLocation` had no `tenantId` (02, 18).                                                                                                                                                                                                                | `tenantId` added (scope extension + "tenantId on every tenant-owned table", P1-01 §6). Index `[tenantId, roleId]` serves `ROLE_IN_USE`.                                                                                                                                                                                                                                                                                                                                                                                               |
| R6  | **`Role`**: 03 has `updatedAt` and no `nameLower`. 18 has `nameLower` + `@@unique([tenantId, nameLower])` and no `updatedAt`.                                                                                                                                                      | Superset of both.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R7  | **`TenantFeature.feature`**: `String` in 03 and 18. **`TenantLimit.code`**: `String` in 03, enum `LimitCode` in 18.                                                                                                                                                                | Both are enums (`FeatureCode`, `LimitCode`). The value sets are closed (P1-02 access §2) and only the platform writes them.                                                                                                                                                                                                                                                                                                                                                                                                           |
| R8  | `TenantUser` index `[tenantId]` (02) vs `[tenantId, status]` (18).                                                                                                                                                                                                                 | `[tenantId, status]` (also covers `[tenantId]`). `createdAt` / `updatedAt` added.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R9  | `Device`: 02 has no `createdAt`; 18 has it. `DeviceActivation` exists only in 18.                                                                                                                                                                                                  | Superset (+`updatedAt`). `DeviceActivation` included, 1:1 with `Device`.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R10 | `RefreshToken` had no `tenantId`.                                                                                                                                                                                                                                                  | Added (denormalised, lets you revoke a tenant's tokens). It remains a **global** model for the scope extension, because it is looked up by `tokenHash` before a context exists.                                                                                                                                                                                                                                                                                                                                                       |
| R11 | `User` in 18 lacks timestamps; 02 has them.                                                                                                                                                                                                                                        | Superset (02).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| R12 | `Location.address`: 02 `@default("")`, 18 required (3–160 chars).                                                                                                                                                                                                                  | `@default("")` kept. The DTO enforces 3–160 on settings writes. `code` is stored UPPER-CASE (18), with a CHECK in §5.                                                                                                                                                                                                                                                                                                                                                                                                                 |

### 4.2 Catalog / POS config

| #   | Conflict                                                                                                                                                       | Decision                                                                                                                                                                                                                                                                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R13 | **`Product` price column**: `basePriceMinor` (05) vs `basePriceAmount` (13 comment).                                                                           | `basePriceMinor` (05 owns `Product`).                                                                                                                                                                                                                                             |
| R14 | **`Product` portion**: 05 has `portion Json?`. 13 has `portionDescription String? @db.VarChar(80)`, `portionGrams Int?`, `portionPerPack Int?`.                | 13's typed columns. **Phase 1:** they are kept so the table does not change later, but Recipes (their only writer, through the ingredient endpoints) is not built — they stay `null` and the API omits the `PortionDefinition`.                                                   |
| R15 | **`Product.stockUnit`**: 05 / 11 / 16 use `StockUnit?` (null ⇒ `pcs`). 13 uses `StockUnit @default(pcs)` (non-null).                                           | Nullable (every reader does `?? 'pcs'`).                                                                                                                                                                                                                                          |
| R16 | **`Product` uniqueness**: 13 `@@unique([tenantId, code])` vs 05 `@@unique([tenantId, codeLower])`.                                                             | `codeLower` (05) — case-insensitive uniqueness. **(doc error in 13)**                                                                                                                                                                                                             |
| R17 | `Product.recipe` / ingredient relations (13), formula / batch relations (14), wholesale price (15).                                                            | **Phase 1:** none of these back-relations exist. When a later phase adds `Recipe`, `ProductionFormula` or `WholesalePrice`, it adds the named back-relations on `Product` (`RecipeDish`, `RecipeIngredient`, `FormulaProduct`, `FormulaIngredient`) — no DDL change on `Product`. |
| R18 | **`KitchenStation`**: 05 `@@unique([tenantId, locationId, code])` + `createdAt`. 18 `@@unique([locationId, code])`, no `createdAt`.                            | 05 (owner). `code` is UPPER-CASE (18), with a CHECK in §5.                                                                                                                                                                                                                        |
| R19 | **POS settings names**: 06 `PosSettings` / `ChargeType` / `PaymentMethodSetting`. 18 `LocationPosSettings` / `LocationChargeType` / `TenantPaymentMethod`.     | 06 names (06 declares the models and the seed (P1-12 §10.1) uses those names). 18's names are aliases. `ChargeType` PK is `(tenantId, locationId, code)` (06), not `(locationId, code)` (18). This doc is authoritative.                                                          |
| R20 | **`SaleAdjustment`** is defined in 06 (full) and 07 (partial: `order` relation, index `[tenantId, orderId, status]`).                                          | Merged: 06 columns, 07's relation and index (which replaces 06's `[tenantId, orderId]`). `orderId` is nullable (07).                                                                                                                                                              |
| R21 | `PaymentMethod` enum declared in 06, 07 and 18. `TaxMode` in 05 and 07. `StockUnit` in 05, 11 and 13. `ProductKind` in 05 and 13. Plus 9 enums repeated by 18. | Each declared once. The values are identical everywhere.                                                                                                                                                                                                                          |
| R22 | `QuickPadLayout.updatedAt` had no default or `@updatedAt` (05).                                                                                                | `@updatedAt`. Its partial unique for the location layout is in §5.1 (05 already asked for it).                                                                                                                                                                                    |
| R23 | `CashDrawerEvent` is "recommended" in 06 (the mock does not persist it).                                                                                       | Included, append-only.                                                                                                                                                                                                                                                            |

### 4.3 Orders / restaurant / delivery / customers

| #   | Conflict                                                                                                                                                                                                 | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R24 | **Report columns on `Order`** (17 §3): `subtotalMinor, discountTotalMinor, serviceChargeMinor, chargesMinor, taxMinor, totalMinor, createdByEmployeeId`. 07 has only `totals Json` + `totalAmount`.      | Added in 07's naming style: `subtotalAmount`, `discountTotalAmount`, `serviceChargeAmount`, `chargesAmount` (= Σ `totals.charges[].amount`), `taxAmount`, plus the existing `totalAmount`, and `createdByEmployeeId String?`. They are written in the same statement as `totals`. **P1-09's SQL must use these names** (`"totalMinor"` → `"totalAmount"`, and so on). This doc is authoritative.                                                                                                                                                                                                                                                                                                         |
| R25 | **Report columns on `OrderLine`** (17): `position, unitPriceMinor, grossMinor, discountMinor, netMinor`. 07 has `sortOrder`, `unitPriceAmount`.                                                          | 07 names kept (`sortOrder`, `unitPriceAmount`). Added `grossAmount`, `discountAmount`, `netAmount` (= `totals.lines[i]`), rewritten whenever totals are recomputed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| R26 | **`Payment`** (17): `amountMinor`, `createdByEmployeeId?`. 07: `amount`.                                                                                                                                 | `amount` kept. `createdByEmployeeId String?` added. **`Payment.deviceId` adopted** (P1-04 §9.5 / P1-08): cash shifts sum by `p."deviceId"`, falling back to the order's `deviceId` when null. **Phase 1 (decision 4): always store it.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R27 | **`OrderReturn`** (17): `amountMinor`, `approvedByName`, `reasonLabel`. 07: `amount`, `approvedByName`, `approvalReasonLabel`.                                                                           | 07 names. In P1-09, read `amountMinor` → `amount` and `reasonLabel` → `approvalReasonLabel`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R29 | 17 §3 suggests an optional `OrderBillDiscount(orderId, adjustmentId, amountMinor)` and `DailySalesSummary`.                                                                                              | **Not created.** Bill-discount amounts are read from `Order.totals.billDiscounts`. The rollup is deferred (not required for go-live).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| R30 | Indexes requested by 17 §3.1.                                                                                                                                                                            | Added: `Order [tenantId, locationId, paidAt]`, `[tenantId, locationId, cancellationAt]`, `[tenantId, locationId, status, type]` (replaces 07's `[…, status]`), `[tenantId, deviceId]` (cash-shift scan). `Payment [orderId]`, `[tenantId, locationId, kind, createdAt]`. `OrderReturn [tenantId, locationId, createdAt]`. `AuditEvent [tenantId, action, at]` (replaces 04's `[tenantId, action]`). `StockMovement [tenantId, locationId, productId, at]` is **not** added: 11's `[tenantId, productId, locationId, at, seq]` already serves equality on both columns plus the `at` range. `Kot [tenantId, locationId, status]` is covered by the prefix of `[tenantId, locationId, status, createdAt]`. |
| R31 | `Kot.stationId`, `Order.tableId`, `Order.deviceId` / `openedByDeviceId`, `Order.customerId`, `OrderReturnLine.lineId`, `KotItem.lineId`, `OrderDelivery.riderId`, `Payment.returnId` were plain strings. | Real FKs (Restrict). Two relations to `Device` are named `OrderDevice` / `OrderOpenedByDevice`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R32 | **`CustomerLedgerEntry @@unique([tenantId, kind, orderId])`** (10).                                                                                                                                      | **(doc error in 10)** `RETURN` entries carry the order id (P1-06 ledger table), so a second return to CREDIT on the same order would violate the constraint. Replaced with `@@unique([tenantId, returnId])` and `@@unique([tenantId, paymentId])`, plus partial uniques in §5.1: one `CREDIT_SALE` and one `VOID` per order, and one `OPENING` per customer.                                                                                                                                                                                                                                                                                                                                             |
| R33 | 19 §10.1 step 17 seeds a **`CustomerOpeningBalance`**.                                                                                                                                                   | No such table. An opening balance is a `CustomerLedgerEntry` with `kind = OPENING`, `reference = "Brought forward"` (P1-06 §9.3), plus `Customer.outstandingMinor`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| R34 | `DeliveryStatusEvent.seq` had no uniqueness.                                                                                                                                                             | `@@unique([orderId, seq])`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| R35 | `PreparedItem.sourceOrderId` / `PreparedItemUse.orderId` (13).                                                                                                                                           | **No FK.** `sourceOrderId` may be a seed label, and `PreparedItemUse.orderId` is an order id **or** a staff-meal id. Index `[tenantId, orderId]` added for the void reversal lookup.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R-T | _(2026-10-19)_ 07 §9.4 / 08 used to ask for a unique index "one OPEN/HELD order per table".                                                                                                              | **Removed.** Shared tables (`Tenant.sharedTables`) allow several OPEN/HELD bills on one table. When sharing is off, the one-bill rule is enforced in code with a `RestaurantTable` row lock (`SELECT … FOR UPDATE`) — P1-05 R-02a.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### 4.4 Inventory / prepared items / staff

| #   | Conflict                                                                                                                                                          | Decision                                                                                                                                                                                                                                            |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R36 | **`StockSetting(tenantId, productId, locationId, minStock)`** is referenced by 13, 14 and 17. 11 defines **`StockLevel`** (`onHand` + `minStock` + `hasSetting`). | `StockLevel` (11 owns stock). "Upsert `StockSetting.minStock`" = upsert `StockLevel` with `minStock` and `hasSetting = true`, under the same row lock as postings. Any `StockSetting` reference reads as `StockLevel`. This doc is authoritative.   |
| R38 | `StockAdjustment.movementId` is a `@unique` string (11), and 19 §10.1 step 16 says "back-fill `movementId` on adjustments".                                       | Now a **NOT NULL FK** to `StockMovement`, and `StockAdjustment` is append-only. **The seed must post the movement first and then insert the adjustment** with the movement id (same transaction). It must not back-fill. **(doc conflict with 19)** |
| R39 | `onDelete: Cascade` on document lines: `StaffMealLine`, `PreparedItemUse` (13, 16).                                                                               | Changed to **Restrict**. These parents are documents and are never deleted, and a stray delete must not wipe ledger-linked rows. Cascade is kept for replace-all sets (§1).                                                                         |
| R40 | `StaffMealLine.unit String` (16).                                                                                                                                 | `StockUnit` enum (same values).                                                                                                                                                                                                                     |
| R41 | **Plain dates**: `Employee.joinedAt String?` (02).                                                                                                                | `DateTime @db.Date`, like 16. API strings are formatted `YYYY-MM-DD` (§1).                                                                                                                                                                          |
| R44 | `PreparedItem.preparedById` "TenantUser / User id" (13).                                                                                                          | Use **`User.id`**, consistent with `*UserId` everywhere (§1 actor columns). No FK.                                                                                                                                                                  |
| R47 | 11 §3.1 warns that 01 §10 once said "ingredients use decimal units".                                                                                              | P1-01 §10 says integers. Every quantity is `Int`.                                                                                                                                                                                                   |
| R48 | 01 §2 says BigInt for "aggregates".                                                                                                                               | No money column is `BigInt` in Phase 1. P1-09's aggregates are query-time `bigint` values (§1.2), not columns.                                                                                                                                      |

> **Phase 1:** `StockMovementType` / `StockReferenceKind` keep every value, but Phase 1 only writes movement types `OPENING`, `SALE`, `RETURN`, `ADJUSTMENT`, `WASTAGE`, `STAFF_MEAL` and reference kinds `OPENING`, `ORDER`, `RETURN`, `VOID`, `ADJUSTMENT`, `KOT_CANCEL`, `STAFF_MEAL` (P1-07). A RESALE disposition writes **no** movement for a product without a recipe (the plate stays in finished stock; the later SALE posts the full quantity — P1-04 R-21).

### 4.5 Cross-cutting

| #   | Conflict                                                                                                                                                                      | Decision                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| R49 | **Timestamps**: 05, 06, 10, 11 and 16 use `@db.Timestamptz(3)`. 02, 03, 04, 07, 08, 09 and 18 use bare `DateTime`, which Prisma maps to `timestamp(3)` **without time zone**. | Every instant is `@db.Timestamptz(3)` (P1-01 §10: "Store as timestamptz"). **(doc error in 02, 03, 04, 07, 08, 09, 18)** |
| R50 | Tenant FK relations: 05 / 16 declare `tenant Tenant @relation`, the others do not.                                                                                            | FK to `Tenant` on master/config tables only (§1). Transactional tables keep `tenantId` as an indexed scalar.             |
| R51 | `IdempotencyKey`: 01 §12 recommends storing key + tenant + response for 24 h, with no model anywhere.                                                                         | Model added, PK `(tenantId, key)`. Purge rows where `expiresAt < now()` nightly.                                         |
| R52 | `AuditEvent` has no relations (04).                                                                                                                                           | Kept FK-free on purpose. It is append-only and must survive any change to other rows.                                    |

---

## 5. Raw SQL migrations (not expressible in Prisma)

Append this to the `init` migration (`prisma migrate dev --create-only`, then edit `migration.sql`). Every statement below was tested against the full schema's generated DDL; the Phase 1 tables and columns it touches are identical.

> Prisma does not model partial indexes, CHECK constraints or triggers. **Review every later generated migration.** If Prisma emits a `DROP INDEX` for one of the indexes below (drift), delete that line. CHECK constraints and triggers are not touched by Prisma.

### 5.1 Partial unique indexes

> **Phase 1:** `AttendanceRecord_open_per_employee` is omitted (attendance is out).

```sql
-- P1-08: at most one OPEN cash shift per device (race guard for SHIFT_OPEN / DEVICE_SHIFT_OPEN)
CREATE UNIQUE INDEX "CashShift_one_open_per_device"
  ON "CashShift" ("tenantId", "deviceId") WHERE "status" = 'OPEN';

-- P1-04 §9.4 / P1-05: NO unique index on open orders per table — shared tables (Tenant.sharedTables)
-- allow several OPEN/HELD bills per table. The one-bill rule is enforced in code with a
-- RestaurantTable row lock (SELECT ... FOR UPDATE) when sharing is off.

-- P1-04 R-15: exactly one SALE payment per order (drop when split payment ships, A-221)
CREATE UNIQUE INDEX "Payment_one_sale_per_order"
  ON "Payment" ("orderId") WHERE "kind" = 'SALE';

-- P1-03: one location-level Quick Pad layout (deviceId NULL); NULLs are distinct in the @@unique
CREATE UNIQUE INDEX "QuickPadLayout_location_layout"
  ON "QuickPadLayout" ("tenantId", "locationId") WHERE "deviceId" IS NULL;

-- P1-06 (see R32): one CREDIT_SALE and one VOID ledger entry per order; one OPENING per customer
CREATE UNIQUE INDEX "CustomerLedgerEntry_once_per_order"
  ON "CustomerLedgerEntry" ("tenantId", "kind", "orderId")
  WHERE "kind" IN ('CREDIT_SALE', 'VOID');
CREATE UNIQUE INDEX "CustomerLedgerEntry_one_opening"
  ON "CustomerLedgerEntry" ("tenantId", "customerId") WHERE "kind" = 'OPENING';
```

### 5.2 CHECK constraints

The services validate all of these first, with friendly error codes. The constraints are the last line of defence, and a violation is a bug that surfaces as 500.

> **Phase 1:** the constraints on `Supplier`, `WholesaleShop`, `StockTransfer(Line)`, purchasing, `RecipeLine`, production, wholesale and `AttendanceRecord` are omitted.

```sql
-- Normalised-key columns (case-insensitive uniques)
ALTER TABLE "User"           ADD CONSTRAINT "User_email_lower_chk"         CHECK ("email" = lower("email"));
ALTER TABLE "Location"       ADD CONSTRAINT "Location_code_upper_chk"      CHECK ("code" = upper("code"));
ALTER TABLE "KitchenStation" ADD CONSTRAINT "KitchenStation_code_upper_chk" CHECK ("code" = upper("code"));
ALTER TABLE "Category"       ADD CONSTRAINT "Category_codeLower_chk"       CHECK ("codeLower" = lower("code"));
ALTER TABLE "Product"        ADD CONSTRAINT "Product_codeLower_chk"        CHECK ("codeLower" = lower("code"));
ALTER TABLE "Role"           ADD CONSTRAINT "Role_nameLower_chk"           CHECK ("nameLower" = lower("name"));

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
  -- NB: sentQuantity may exceed quantity for non-routed lines (P1-04 §cancel item) — no check on that.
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

-- Prepared items (RESALE queue)
ALTER TABLE "PreparedItem"    ADD CONSTRAINT "PreparedItem_qty_chk" CHECK (
  "quantity" BETWEEN 1 AND 100 AND "remaining" BETWEEN 0 AND "quantity");
ALTER TABLE "PreparedItemUse" ADD CONSTRAINT "PreparedItemUse_qty_chk" CHECK ("quantity" > 0);

-- Staff
ALTER TABLE "CashShift"        ADD CONSTRAINT "CashShift_float_chk" CHECK ("openingFloatMinor" >= 0);
ALTER TABLE "CashShiftEvent"   ADD CONSTRAINT "CashShiftEvent_amount_chk" CHECK ("amountMinor" > 0);
ALTER TABLE "StaffMealLine"    ADD CONSTRAINT "StaffMealLine_qty_chk" CHECK ("quantity" BETWEEN 1 AND 50);
```

### 5.3 Append-only triggers

> **Phase 1:** the four wholesale tables are removed from the loop.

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
    'DeliveryStatusEvent', 'CashDrawerEvent', 'CashShiftEvent', 'PreparedItemUse'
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

- **Stock consistency check** (P1-07), run nightly or in CI. It must return no rows:
  `SELECT l.* FROM "StockLevel" l WHERE l."onHand" <> (SELECT COALESCE(SUM(m.quantity),0) FROM "StockMovement" m WHERE m."tenantId"=l."tenantId" AND m."productId"=l."productId" AND m."locationId"=l."locationId");`
- **Idempotency purge**: `DELETE FROM "IdempotencyKey" WHERE "expiresAt" < now();` (hourly).
- **Verification purge**: `DELETE FROM "EmployeeVerification" WHERE "expiresAt" < now() - interval '1 day';` (daily).
- **Refresh-token purge**: delete rows whose `expiresAt` or `revokedAt` is older than 30 days.
- **Prepared-item expiry**: `EXPIRED` is derived (`expiresAt < now()` while `AVAILABLE`), so no job is needed (P1-07).
- **Seed reset** (P1-12 §10.3 `--reset`): run inside one transaction with `SET LOCAL app.allow_append_only_maintenance = 'on';`. `TRUNCATE` of append-only tables is also blocked, so use `DELETE … WHERE "tenantId" = ANY($demoTenants)`.

---

## Not in Phase 1

Models (added by later phases, with their back-relations on the Phase 1 models): `StockTransfer`, `StockTransferLine` (stock transfers); `Supplier`, `PurchaseOrder`, `PurchaseOrderLine`, `GoodsReceipt`, `GoodsReceiptLine` (purchasing); `Recipe`, `RecipeLine` (recipes); `ProductionFormula`, `ProductionFormulaLine`, `ProductionPlan`, `ProductionPlanLine`, `ProductionBatch`, `ProductionBatchConsumption` (bakery); `WholesaleRoute`, `WholesaleShop`, `WholesaleShopPhone`, `WholesalePrice`, `WholesaleInvoice`, `WholesaleInvoiceLine`, `WholesaleInvoiceShare`, `WholesaleInvoicePrint`, `WholesaleCollection`, `WholesaleReturn`, `WholesaleReturnLine`, `WholesaleAllocation` (wholesale); `ShiftTemplate`, `RosterAssignment`, `AttendanceRecord` (attendance / roster). Enums: `StockTransferStatus`, `PurchaseOrderStatus`, `ProductionPlanStatus`, `ProductionBatchStatus`, `WholesalePaymentMethod`, `ShareChannel`, `ReturnCondition`, `AllocationSource`, `AttendanceMethod`. Their DDL, CHECKs, partial index (`AttendanceRecord_open_per_employee`) and triggers are in `../20-prisma-schema.md`.

## Open questions

1. `Product.portionDescription/portionGrams/portionPerPack` stay in the table (always `null` in Phase 1) so Recipes needs no migration on `Product`. If the team prefers a minimal table, they can be dropped now and added by the Recipes phase — confirm.
2. The raw SQL in §5 was not re-run against PostgreSQL in this pass (no database offline). Run the first migration in CI before freezing.
