# P1-12 — Seed Data (`prisma/seed.ts`, Phase 1)

> Phase 1 subset of ../19-seed-data.md. Full doc wins on any contradiction until Phase 1 is frozen.

> **In / Out for Phase 1**
>
> - **In:** overview & credentials (§1), tenants / features / limits / locations / roles / users / employees / devices (§2), reasons (§3), POS configuration incl. stations and tables (§4), catalog — sellable products only (§5), customers incl. history and opening balances (§6), inventory: OPENING stock for **every** sellable product, minimum levels, ADJ-000001 / ADJ-000002 (§7), prepared items (resale queue) (§8.1), staff: employees, cash shifts, staff meals (§8.2), deliveries (§8.3), generated report history (§9), seed order / sequences / `seed.ts` sketch (§10), demo scenarios that still apply (§11).
> - **Out:** ingredient / raw-material products and the hidden `INGREDIENTS` category, stock transfer TRF-000001, purchasing (suppliers, POs, GRNs), recipes, bakery production (formulas, plans, batches), wholesale (prices, routes, shops, invoices, collections, returns), the van location `loc_01VAN1` and everything that exists only for it, shift templates, roster, attendance, food-allowance report.

> **Phase 1:** schema names used below are the Phase 1 ones (P1-11). Wherever the full doc posted recipe ingredients (`PRODUCTION_CONSUMPTION`) for a sold / eaten dish, Phase 1 posts the **product itself** (decision D3: there is never an active recipe).

Depends on: P1-01, P1-02, P1-11 (schema). FE sources (the single source of truth for every value below): `fe-reference/mocks/db/seed.ts` (entry point `createSeed()`), `catalog-seed.ts`, `customer-seed.ts`, `customer-history-seed.ts`, `delivery-seed.ts`, `inventory-seed.ts`, `recipe-seed.ts` (prepared items only), `report-history-seed.ts`, `staff-seed.ts`, `index.ts`; scenarios in `fe-reference/mocks/config.ts` and `apps/web/src/features/dev-tools/lib/scenarios.ts`; dashboard simulation in `fe-reference/mocks/handlers/dashboard.ts`; totals in `fe-reference/utils/pos-totals.ts`.

---

## 1. Overview

### 1.1 Purpose

The FE runs against an in-browser MSW mock whose database is built by `createSeed()` (mock `DB_VERSION = 27`) and persisted to `localStorage` under `rbp.mock.db` (`index.ts`; `POST /dev/reset` re-seeds). The backend must ship **`prisma/seed.ts`** that reproduces this demo data in PostgreSQL, so that:

- the FE e2e tests (`apps/web/e2e/*`, e.g. `fixtures.ts` signs in as `owner@pilot.demo`) and the Phase 1 acceptance tests in P1-02 … P1-10 run against the real API unchanged (figures that change because out-of-scope data is not seeded are listed in §12);
- demo logins, PINs, product codes, document numbers and the demo stories (§11) behave exactly as in the mock.

Every value in this doc is copied from the mock seed. Where the mock **computes** something at seed time, the computation is described instead of a value. Backend choices are marked _Decision for backend_; Phase 1 changes are marked `> **Phase 1:**`.

### 1.2 Demo credentials

| Item                                              | Value                                                                                     |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Password of **every** demo user (`DEMO_PASSWORD`) | `demo1234`                                                                                |
| Employee PINs                                     | 4 digits, listed per employee in §2.7 (e.g. owner `1111`, manager `2222`, cashier `3333`) |

Hash both during seeding exactly as the runtime does (P1-02): `passwordHash = argon2id(password)`, `pinHash = argon2id(pin)` and `pinLookup = HMAC-SHA256(PIN_PEPPER, tenantId:pin)` (P1-11 `Employee`). Plaintext never reaches the DB. PINs are unique per tenant among active employees (P1-02 §5.8) — the seed satisfies this.

### 1.3 IDs are fixed — keep the mock ids

IDs are opaque ULIDs at runtime (P1-01 §10), but the **seed keeps the mock's readable ids verbatim** (`ten_01PILOT`, `loc_01MAIN`, `usr_01`, `tu_01`, `emp_01`, `dev_01`, `rol_T1_OWNER`, `cat_01RICE`, `prd_01R01`, `cus_01`, `tbl_T1`, …). FE tests, scenario plans (`scenarios.ts` hard-codes `loc_01MAIN`, `dev_01`, `prd_01K01` …), bookmarks and screenshots depend on them. Rows created at runtime get normal `<prefix>_<ulid>` ids. Generated history rows also use the mock's deterministic ids (`ord_hx_MAIN_12`, `aud_hx_57`, `stm_seed_123` …) so the seed can upsert them (§10).

### 1.4 Idempotency

- `prisma db seed` must be safe to run repeatedly: **upsert by primary key** for every fixed-id row (tenants, locations, roles, users, tenant users, employees, devices, catalog, settings, customers, tables, …), `create`-only fields never overwritten except by `--reset`.
- History rows (orders, stock movements, audit events, shifts, meals …) are generated **relative to "now"** (§9.1). Re-running on another day would shift them, so:
  - default run: generate history only if the demo tenant has none yet (e.g. `order ord_old_1` missing);
  - `--reset` (or env `SEED_RESET=1`): delete all transactional rows of the demo tenants (`ten_01PILOT`, `ten_02GROCERY`) and regenerate. This is the backend replacement for the mock's `POST /dev/reset` (mock-only `/dev/*` routes are **not** implemented).
- _Decision for backend:_ support `SEED_NOW=<ISO>` to pin "now" for deterministic CI runs.

### 1.5 Production seed vs demo seed

| Seed                                                                              | Contents                                                                                                                                                                                                                                                                                                                   | When                                                                                      |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Reference / production** (`seed.ts --prod`, or the tenant-provisioning service) | No tenants, no users. Templates applied **when a tenant is created**: role templates (§2.5), default reasons (P1-02, audit §7), charge-type templates (§4.2 `CHARGE_TEMPLATES`), default POS settings (§4.1 `DEFAULT_POS`), payment methods (§4.3). Feature codes / permission codes are code constants (P1-02), not rows. | Every environment                                                                         |
| **Demo** (`seed.ts`, default in dev/staging/CI)                                   | Everything in this document: 2 tenants, 4 locations, 8 logins, 9 employees, catalog, settings, customers, stock, prepared items, cash shifts, staff meals, deliveries, 30 days of history.                                                                                                                                 | Dev, CI, demo/staging only. **Refuse** to run when `NODE_ENV=production` unless `--prod`. |

> **Phase 1:** the production template no longer creates the hidden per-tenant `INGREDIENTS` category (no Recipes module, no ingredient products). **Onboarding a real customer** must also post an `OPENING` movement for every product they will sell at every selling location (decision D4: on-hand 0 → cannot sell). Use `POST /stock-adjustments` with `kind: 'COUNT'` (P1-07) or a provisioning script that posts `OPENING` through `StockService` — the demo seed does the latter (§7).

---

## 2. Identity & access

### 2.1 Tenants

| id              | code   | name                 | status | currency | defaultLanguage | languages          | timezone     | phone             | branding                                                   |
| --------------- | ------ | -------------------- | ------ | -------- | --------------- | ------------------ | ------------ | ----------------- | ---------------------------------------------------------- |
| `ten_01PILOT`   | `T001` | Pilot Foods & Bakery | ACTIVE | LKR      | en              | `['en','ta','si']` | Asia/Colombo | `+94 11 234 5678` | `{ logoText: 'PF' }`                                       |
| `ten_02GROCERY` | `T002` | Demo Grocery         | TRIAL  | LKR      | en              | `['en','si']`      | Asia/Colombo | —                 | `{ logoText: 'DG', primaryColor: 'oklch(0.56 0.15 155)' }` |

`taxRegNo` not set. Both tenants: `uiMode modern`, `allowStaffUiChoice false`, `palette semantic`, `modernTheme blue`, `sharedTables false`, `customerDisplay null` (= all on) — the column defaults. Below, **T1** = `ten_01PILOT`, **T2** = `ten_02GROCERY`.

### 2.2 Features (`TenantFeature`, codes in P1-02 access §2)

| Tenant | Features (`enabled = true`)                                                              |
| ------ | ---------------------------------------------------------------------------------------- |
| T1     | `POS_RETAIL`, `POS_RESTAURANT`, `KOT`, `TABLE_MANAGEMENT`, `DELIVERY`, `INVENTORY`, `HR` |
| T2     | `POS_RETAIL`, `INVENTORY`                                                                |

> **Phase 1 (decision D1):** T1 no longer gets `PURCHASING`, `RECIPES`, `BAKERY_PRODUCTION`, `WHOLESALE`, `FIELD_SALES`, `ATTENDANCE` (full doc). Do not insert rows for them (an absent row = off). T2 is unchanged: it is the demo tenant for `403 FEATURE_NOT_ENABLED` (P1-02 access test 2, P1-05 T-08-10, T-09-03, P1-08 test 9).

### 2.3 Limits (`TenantLimit`)

| Tenant | locations | devices | users |
| ------ | --------- | ------- | ----- |
| T1     | 10        | 30      | 50    |
| T2     | 1         | 2       | 5     |

### 2.4 Locations

| id             | tenant | code   | name            | type       | address            | isActive |
| -------------- | ------ | ------ | --------------- | ---------- | ------------------ | -------- |
| `loc_01MAIN`   | T1     | `MAIN` | Main Restaurant | RESTAURANT | 42 Hospital Road   | true     |
| `loc_01BAKERY` | T1     | `BAK`  | Bakery Outlet   | BAKERY     | 7 Market Street    | true     |
| `loc_01STORE`  | T1     | `CST`  | Central Store   | WAREHOUSE  | 15 Industrial Lane | true     |
| `loc_02TOWN`   | T2     | `TWN`  | Town Branch     | RETAIL     | 3 Station Road     | true     |

Insert in this order (P1-02 §5.6: the API returns seed order).

> **Phase 1:** `loc_01VAN1` (`VAN1`, Van 1, VAN, "Field sales vehicle (WP CAB-1234)") is **not seeded**. In-scope rows that referenced it in the full doc are dropped with it: user `usr_08` / `tu_08` (`rep@pilot.demo`), employee `emp_09` (Dinesh Kumar, E007), device `dev_07` (Van Tablet), its `PosSettings` row, its van stock and its wholesale documents. Nothing else in Phase 1 references the van. `LocationType.VAN` stays in the enum. Employee code `E007` is therefore unused in T1 (codes are never reused; next runtime code is `E009`, §10.2).

### 2.5 Roles

Id pattern `rol_<T1|T2>_<CODE>`. Permission lists: see **P1-02 (access control §4.1)** (OWNER = all permissions; MANAGER = all except `settings.manage`; others listed there). `OWNER` has `locked: true`.

| id                      | tenant | code           | name            |
| ----------------------- | ------ | -------------- | --------------- |
| `rol_T1_OWNER`          | T1     | OWNER          | Owner / Admin   |
| `rol_T1_MANAGER`        | T1     | MANAGER        | Manager         |
| `rol_T1_CASHIER`        | T1     | CASHIER        | Cashier         |
| `rol_T1_WAITER`         | T1     | WAITER         | Waiter          |
| `rol_T1_KITCHEN`        | T1     | KITCHEN        | Kitchen         |
| `rol_T1_FIELD_SALES`    | T1     | FIELD_SALES    | Field Sales Rep |
| `rol_T1_DELIVERY_RIDER` | T1     | DELIVERY_RIDER | Delivery Rider  |
| `rol_T2_OWNER`          | T2     | OWNER          | Owner / Admin   |
| `rol_T2_CASHIER`        | T2     | CASHIER        | Cashier         |

T2 has **no** MANAGER/WAITER/KITCHEN/FIELD_SALES/DELIVERY_RIDER roles. These seven definitions are also the role templates of the production seed (§1.5).

> **Phase 1:** `rol_T1_FIELD_SALES` is still seeded (it is a role template and the FE lists roles in Settings) but has **no members** in Phase 1. Its wholesale permissions grant nothing while `WHOLESALE` / `FIELD_SALES` are off.

### 2.6 Users (global logins) and tenant users

All passwords `demo1234`.

| user id  | email                  | displayName     | tenant user | tenant | role                    | locationIds (`[]` = all)     | employeeId | status |
| -------- | ---------------------- | --------------- | ----------- | ------ | ----------------------- | ---------------------------- | ---------- | ------ |
| `usr_01` | `owner@pilot.demo`     | Nirmala Rajan   | `tu_01`     | T1     | `rol_T1_OWNER`          | `[]`                         | `emp_01`   | ACTIVE |
| `usr_02` | `manager@pilot.demo`   | Suresh Kumar    | `tu_02`     | T1     | `rol_T1_MANAGER`        | `[loc_01MAIN, loc_01BAKERY]` | `emp_02`   | ACTIVE |
| `usr_03` | `cashier@pilot.demo`   | Fathima Rizvi   | `tu_03`     | T1     | `rol_T1_CASHIER`        | `[loc_01MAIN]`               | `emp_03`   | ACTIVE |
| `usr_04` | `waiter@pilot.demo`    | Kasun Perera    | `tu_04`     | T1     | `rol_T1_WAITER`         | `[loc_01MAIN]`               | `emp_04`   | ACTIVE |
| `usr_05` | `kitchen@pilot.demo`   | Arun Selvam     | `tu_05`     | T1     | `rol_T1_KITCHEN`        | `[loc_01MAIN]`               | `emp_05`   | ACTIVE |
| `usr_06` | `owner@grocery.demo`   | Dilani Fernando | `tu_06`     | T2     | `rol_T2_OWNER`          | `[]`                         | `emp_07`   | ACTIVE |
| `usr_07` | `cashier@grocery.demo` | Ravi Shankar    | `tu_07`     | T2     | `rol_T2_CASHIER`        | `[loc_02TOWN]`               | `emp_08`   | ACTIVE |
| `usr_09` | `rider@pilot.demo`     | Sameera Bandara | `tu_09`     | T1     | `rol_T1_DELIVERY_RIDER` | `[loc_01MAIN]`               | `emp_10`   | ACTIVE |

Each tenant user has exactly one role (`TenantUserRole`). `uiMode` not set. Emails stored lower-cased (already are). Location lists are `TenantUserLocation` rows in the order shown (`position` 0, 1, …).

> **Phase 1:** `usr_08` / `tu_08` (`rep@pilot.demo`, Dinesh Kumar, `rol_T1_FIELD_SALES`, `[loc_01VAN1]`, `emp_09`) is not seeded (§2.4). T1 has 6 active sign-ins (full doc: 7).

### 2.7 Employees

`isActive = true` for all. Phone, `monthlyFoodAllowanceMinor` and `joinedAt` come from the staff seed — included here.

| id       | tenant | code | fullName        | jobTitle       | PIN    | locationIds         | phone        | monthlyFoodAllowance | joinedAt      |
| -------- | ------ | ---- | --------------- | -------------- | ------ | ------------------- | ------------ | -------------------- | ------------- |
| `emp_01` | T1     | E001 | Nirmala Rajan   | Owner          | `1111` | MAIN, BAKERY, STORE | +94770000101 | 500000               | today − 380 d |
| `emp_02` | T1     | E002 | Suresh Kumar    | Manager        | `2222` | MAIN, BAKERY        | +94770000102 | 500000               | today − 360 d |
| `emp_03` | T1     | E003 | Fathima Rizvi   | Cashier        | `3333` | MAIN                | +94770000103 | 500000               | today − 340 d |
| `emp_04` | T1     | E004 | Kasun Perera    | Waiter         | `4444` | MAIN                | +94770000104 | 500000               | today − 320 d |
| `emp_05` | T1     | E005 | Arun Selvam     | Head Chef      | `5555` | MAIN                | +94770000105 | 500000               | today − 300 d |
| `emp_06` | T1     | E006 | Priya Nathan    | Cashier        | `6666` | BAKERY              | +94770000106 | 500000               | today − 280 d |
| `emp_07` | T2     | E001 | Dilani Fernando | Owner          | `1111` | TOWN                | —            | default (500000)     | —             |
| `emp_08` | T2     | E002 | Ravi Shankar    | Cashier        | `2222` | TOWN                | —            | default (500000)     | —             |
| `emp_10` | T1     | E008 | Sameera Bandara | Delivery Rider | `8888` | MAIN                | +94770000110 | 500000               | today − 200 d |

(`MAIN` = `loc_01MAIN`, `BAKERY` = `loc_01BAKERY`, `STORE` = `loc_01STORE`, `TOWN` = `loc_02TOWN`.) `joinedAt` = local date (`YYYY-MM-DD`) of `today − (400 − n × 20)` days where `n` = numeric part of the id (`emp_01` → 1). `emp_06` (Priya) has no login. Employee permissions come from the linked tenant user's roles (P1-02); employees without a login (Priya) have none. Locations are `EmployeeLocation` rows in the order shown.

> **Phase 1:** `emp_09` (E007 Dinesh Kumar, Field Sales Rep, PIN `7777`, VAN1) is not seeded. `monthlyFoodAllowanceMinor` is stored (the employee form shows and edits it) although the allowance report (`GET /staff/allowance`) is not built. The T2 employees get the column default 500000 (the mock leaves it unset; the column is `NOT NULL`).

### 2.8 Devices

All `isActive = true`, already paired. The mock keeps an activation code per device (`String(482913 + i × 7919).slice(-6)`, `i` = index in the full doc's list) with `paired: true`; store it in `DeviceActivation` (P1-11, P1-10 SET-005).

| id       | tenant | location       | name              | type            | activation code |
| -------- | ------ | -------------- | ----------------- | --------------- | --------------- |
| `dev_01` | T1     | `loc_01MAIN`   | Counter POS 1     | POS_TERMINAL    | 482913          |
| `dev_02` | T1     | `loc_01MAIN`   | Waiter Tablet 1   | TABLET          | 490832          |
| `dev_03` | T1     | `loc_01MAIN`   | Kitchen Display   | KITCHEN_DISPLAY | 498751          |
| `dev_04` | T1     | `loc_01BAKERY` | Bakery POS        | POS_TERMINAL    | 506670          |
| `dev_05` | T1     | `loc_01STORE`  | Store Back Office | BACK_OFFICE     | 514589          |
| `dev_06` | T2     | `loc_02TOWN`   | Grocery POS 1     | POS_TERMINAL    | 522508          |

> **Phase 1:** `dev_07` (Van Tablet, `loc_01VAN1`, 530427) is not seeded. T1 has 5 active devices (full doc: 6).

### 2.9 Empty at seed time

PIN failures / locks (`PinLock`), employee verifications, refresh tokens, KOTs, Quick Pad layouts (locations use default order), customer payments, cash-drawer events, stock adjustments other than ADJ-000001 and ADJ-000002 (§7.3), `ORDER` / `RETURN` / `KOT` sequences for POS invoices (see §10.2).

---

## 3. Reasons

Seed the 32 default reasons of **P1-02 (audit & reasons §7)** for **both** tenants (same list, `OTHER` has `requiresComment: true`, `MANAGER_INSTRUCTION` and `OTHER` apply to every action). Keep the list order as `sortOrder`.

> **Phase 1:** reasons whose `appliesTo` lists only out-of-scope actions (e.g. production rejects `BURNT` / `UNDERBAKED`, wholesale void) are still seeded — the list is a template and `GET /reasons` must return all 32 (P1-02 audit test 2).

---

## 4. POS configuration

### 4.1 POS settings per location (`PosSettings`)

| location       | serviceChargeBps | taxRateBps | taxLabel | maxDiscountBps | returnWindowDays | receiptFooter          | receiptPrinter  |
| -------------- | ---------------- | ---------- | -------- | -------------- | ---------------- | ---------------------- | --------------- |
| `loc_01MAIN`   | 1000             | 1800       | VAT      | 5000           | 30               | Thank you! Come again. | Receipt Printer |
| `loc_01BAKERY` | 0                | 1800       | VAT      | 5000           | 30               | Thank you! Come again. | Counter Receipt |
| `loc_01STORE`  | 0                | 1800       | VAT      | 5000           | 30               | Thank you! Come again. | Receipt Printer |
| `loc_02TOWN`   | 0                | 1800       | VAT      | 5000           | 30               | Thank you! Come again. | Receipt Printer |

Default for a location without a row (`DEFAULT_POS`, `handlers/settings.ts`, used by the production seed / location create): `serviceChargeBps 0, taxRateBps 0, taxLabel 'Tax', maxDiscountBps 5000, returnWindowDays 30, receiptFooter 'Thank you!', receiptPrinter 'Receipt Printer'`.

> **Phase 1:** the `loc_01VAN1` row (maxDiscountBps 0, footer "Thank you for your business.") is not seeded.

### 4.2 Charge types per location (`ChargeType`, POS-005)

`defaultValue`: bps for PERCENT, minor units for FIXED, `null` = staff enter it. `position` = row order per location (0-based).

| location       | code      | name           | mode    | defaultValue | automatic |
| -------------- | --------- | -------------- | ------- | ------------ | --------- |
| `loc_01MAIN`   | SERVICE   | Service charge | PERCENT | 1000         | true      |
| `loc_01MAIN`   | DELIVERY  | Delivery       | FIXED   | 25000        | false     |
| `loc_01MAIN`   | PACKAGING | Packaging      | FIXED   | 5000         | false     |
| `loc_01MAIN`   | OTHER     | Other charge   | FIXED   | null         | false     |
| `loc_01BAKERY` | PACKAGING | Packaging      | FIXED   | 3000         | false     |
| `loc_01BAKERY` | OTHER     | Other charge   | FIXED   | null         | false     |
| `loc_01STORE`  | OTHER     | Other charge   | FIXED   | null         | false     |
| `loc_02TOWN`   | DELIVERY  | Delivery       | FIXED   | 30000        | false     |
| `loc_02TOWN`   | OTHER     | Other charge   | FIXED   | null         | false     |

Templates for codes not offered at a location (`CHARGE_TEMPLATES` in `handlers/settings.ts`; production seed): SERVICE PERCENT 1000 automatic; DELIVERY FIXED 25000; PACKAGING FIXED 5000; OTHER FIXED null.

### 4.3 Payment methods (per tenant, SET-006)

Both T1 and T2: `CASH`, `CARD`, `BANK_TRANSFER`, `CREDIT` — all `enabled: true`, in that order (`PaymentMethodSetting` rows).

### 4.4 Promotions (per tenant, POS-004)

`value`: minor units for FIXED, bps for PERCENT. `position` = row order per tenant.

| tenant | code         | name               | mode    | value | scope |
| ------ | ------------ | ------------------ | ------- | ----- | ----- |
| T1     | `LOYALTY100` | Loyalty Rs 100 off | FIXED   | 10000 | ORDER |
| T1     | `HAPPYHOUR`  | Happy hour 15%     | PERCENT | 1500  | ORDER |
| T1     | `STAFF20`    | Staff 20%          | PERCENT | 2000  | LINE  |
| T2     | `BULK5`      | Bulk 5%            | PERCENT | 500   | ORDER |

### 4.5 Kitchen stations and printers (SET-008)

| id                | tenant | location       | code | name           | printerName       |
| ----------------- | ------ | -------------- | ---- | -------------- | ----------------- |
| `st_01KITCHEN`    | T1     | `loc_01MAIN`   | KIT  | Main Kitchen   | Kitchen Printer 1 |
| `st_01BAR`        | T1     | `loc_01MAIN`   | BAR  | Beverage Bar   | Bar Printer       |
| `st_01BAKCOUNTER` | T1     | `loc_01BAKERY` | CTR  | Bakery Counter | Counter Printer   |

Printers are simulated names, not rows: the receipt printer is `PosSettings.receiptPrinter` (§4.1) and the KOT printers are `KitchenStation.printerName`. `GET /settings/printers?locationId=` = `{ locationId, receiptPrinter, stations[] }` (P1-10).

### 4.6 Restaurant tables (REST-001)

All tenant T1, location `loc_01MAIN`. State is derived from open orders; no dine-in order is open at seed time, so all tables start FREE.

| ids                 | names          | area    | seats |
| ------------------- | -------------- | ------- | ----- |
| `tbl_T1` … `tbl_T4` | T1, T2, T3, T4 | Indoor  | 2     |
| `tbl_T5` … `tbl_T8` | T5, T6, T7, T8 | Indoor  | 4     |
| `tbl_O1` … `tbl_O4` | O1, O2, O3, O4 | Outdoor | 4     |
| `tbl_B1` … `tbl_B3` | B1, B2, B3     | Bar     | 2     |

Insert in that order (T1…T8, O1…O4, B1…B3) — 15 tables; `sortOrder` = insert position.

---

## 5. Catalog

All catalog rows: `createdAt = updatedAt = 2026-09-01T00:00:00.000Z`, `imageUrl = null`, `isActive = true` unless stated. `nameTranslations` = `{ ta, si }` where listed, otherwise `{}`. `codeLower = lower(code)`.

### 5.1 Categories

| id               | tenant | parentId       | code     | name              | color                  | sortOrder | ta              | si               |
| ---------------- | ------ | -------------- | -------- | ----------------- | ---------------------- | --------- | --------------- | ---------------- |
| `cat_01RICE`     | T1     | —              | RICE     | Rice & Curry      | `oklch(0.7 0.15 60)`   | 1         | சோறும் கறியும்  | බත් සහ කරි       |
| `cat_01KOTTU`    | T1     | —              | KOTTU    | Kottu             | `oklch(0.62 0.17 30)`  | 2         | கொத்து          | කොත්තු           |
| `cat_01SHORT`    | T1     | —              | SHORT    | Short Eats        | `oklch(0.72 0.14 100)` | 3         | சிற்றுண்டிகள்   | කෙටි කෑම         |
| `cat_01BAKERY`   | T1     | —              | BAKERY   | Bakery            | `oklch(0.6 0.12 330)`  | 4         | பேக்கரி         | බේකරි            |
| `cat_01DRINKS`   | T1     | —              | DRINKS   | Drinks            | `oklch(0.6 0.13 230)`  | 5         | பானங்கள்        | බීම              |
| `cat_01HOPPERS`  | T1     | —              | HOPPERS  | Hoppers           | `oklch(0.74 0.12 85)`  | 6         | அப்பம்          | ආප්ප             |
| `cat_01NOODLES`  | T1     | —              | NOODLES  | Noodles           | `oklch(0.7 0.14 40)`   | 7         | நூடில்ஸ்        | නූඩ්ල්ස්         |
| `cat_01SOUPS`    | T1     | —              | SOUPS    | Soups             | `oklch(0.66 0.1 150)`  | 8         | சூப்            | සුප්             |
| `cat_01DEVILLED` | T1     | —              | DEVILLED | Devilled & Grills | `oklch(0.58 0.18 25)`  | 9         | டெவில் & கிரில் | ඩෙවල් සහ ග්‍රිල් |
| `cat_01DESSERTS` | T1     | —              | DESSERTS | Desserts          | `oklch(0.7 0.12 350)`  | 10        | இனிப்புகள்      | අතුරුපස          |
| `cat_01FRIED`    | T1     | `cat_01RICE`   | FRIED    | Fried Rice        | `oklch(0.72 0.15 75)`  | 1         | பொரித்த சோறு    | ෆ්‍රයිඩ් රයිස්   |
| `cat_01BIRIYANI` | T1     | `cat_01RICE`   | BIRIYANI | Biriyani          | `oklch(0.66 0.15 50)`  | 2         | பிரியாணி        | බුරියානි         |
| `cat_01HOT`      | T1     | `cat_01DRINKS` | HOT      | Hot Drinks        | `oklch(0.58 0.14 30)`  | 1         | சூடான பானங்கள்  | උණු බීම          |
| `cat_01COLD`     | T1     | `cat_01DRINKS` | COLD     | Cold Drinks       | `oklch(0.65 0.12 210)` | 2         | குளிர் பானங்கள் | සිසිල් බීම       |
| `cat_02DAIRY`    | T2     | —              | DAIRY    | Dairy             | `oklch(0.7 0.1 230)`   | 1         | —               | —                |
| `cat_02DRY`      | T2     | —              | DRY      | Dry Goods         | `oklch(0.68 0.12 70)`  | 2         | —               | —                |

> **Phase 1:** the hidden `cat_01INGREDIENTS` category (and the T2 one) is **not** created — there are no ingredient products.

### 5.2 Products — tenant T1 (82 sellable items)

Common: `kind` = ITEM (the mock leaves it unset), `showOnQuickPad = true`, `basePriceMinor` in minor units LKR, `currency = 'LKR'`. `stockUnit` is assigned by the inventory seed from the category: `portion` for RICE/FRIED/BIRIYANI/KOTTU/NOODLES/SOUPS/DEVILLED/DESSERTS, otherwise `pcs`. Barcodes are `ProductBarcode` rows (`position` 0).

Columns `#` = row order = `quickPadOrder` at `loc_01MAIN`; `Station` = `stationId` at Main (`KITCHEN` = `st_01KITCHEN`, `BAR` = `st_01BAR`, `—` = null: bakery and short eats need no KOT); `Main tweak` = per-location overrides on the Main row (§5.5). Tax `INCL` = `INCLUSIVE`.

| #   | id          | code | name                                    | category (`cat_01…`) | basePrice | tax  | barcodes        | active | stockUnit | Station | Main tweak                | ta                    | si                   |
| --- | ----------- | ---- | --------------------------------------- | -------------------- | --------- | ---- | --------------- | ------ | --------- | ------- | ------------------------- | --------------------- | -------------------- |
| 1   | `prd_01R01` | R01  | Chicken Rice & Curry                    | `RICE`               | 80000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 2   | `prd_01R02` | R02  | Vegetable Rice & Curry                  | `RICE`               | 55000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 3   | `prd_01R03` | R03  | Fish Rice & Curry                       | `RICE`               | 75000     | INCL |                 | yes    | portion   | KITCHEN | stockNote "3 left"        |                       |                      |
| 4   | `prd_01R04` | R04  | Egg Fried Rice                          | `FRIED`              | 65000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 5   | `prd_01R05` | R05  | Seafood Fried Rice (Large, extra spicy) | `FRIED`              | 145000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 6   | `prd_01R06` | R06  | Mutton Biriyani                         | `BIRIYANI`           | 125000    | INCL |                 | yes    | portion   | KITCHEN | isAvailable=false         |                       |                      |
| 7   | `prd_01K01` | K01  | Chicken Kottu                           | `KOTTU`              | 90000     | INCL |                 | yes    | portion   | KITCHEN |                           | கோழி கொத்து           | චිකන් කොත්තු         |
| 8   | `prd_01K02` | K02  | Cheese Kottu                            | `KOTTU`              | 110000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 9   | `prd_01K03` | K03  | Egg Kottu                               | `KOTTU`              | 75000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 10  | `prd_01S01` | S01  | Fish Bun                                | `SHORT`              | 12000     | INCL |                 | yes    | pcs       | —       |                           | மீன் பன்              | මාළු පාන්            |
| 11  | `prd_01S02` | S02  | Vegetable Roti                          | `SHORT`              | 9000      | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 12  | `prd_01S03` | S03  | Chicken Roll                            | `SHORT`              | 15000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 13  | `prd_01S04` | S04  | Fish Cutlet                             | `SHORT`              | 8000      | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 14  | `prd_01S05` | S05  | Egg Pastry                              | `SHORT`              | 13000     | INCL |                 | yes    | pcs       | —       | stockNote "2 left"        |                       |                      |
| 15  | `prd_01B01` | B01  | Chocolate Cake Slice                    | `BAKERY`             | 35000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 16  | `prd_01B02` | B02  | Butter Cake Slice                       | `BAKERY`             | 25000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 17  | `prd_01B03` | B03  | Sandwich Bread (450g)                   | `BAKERY`             | 22000     | INCL | `4790001000123` | yes    | pcs       | —       |                           |                       |                      |
| 18  | `prd_01D01` | D01  | Plain Tea                               | `HOT`                | 8000      | INCL |                 | yes    | pcs       | BAR     |                           | வெறும் தேநீர்         | කහට                  |
| 19  | `prd_01D02` | D02  | Milk Tea                                | `HOT`                | 12000     | INCL |                 | yes    | pcs       | BAR     |                           | பால் தேநீர்           | කිරි තේ              |
| 20  | `prd_01D03` | D03  | Iced Coffee                             | `COLD`               | 45000     | INCL |                 | yes    | pcs       | BAR     | priceOverride 40000       |                       |                      |
| 21  | `prd_01D04` | D04  | Faluda (old recipe)                     | `COLD`               | 40000     | INCL |                 | **no** | pcs       | BAR     |                           |                       |                      |
| 22  | `prd_01R07` | R07  | Egg Rice & Curry                        | `RICE`               | 60000     | INCL |                 | yes    | portion   | KITCHEN |                           | முட்டை சோறும் கறியும் | බිත්තර බත් සහ කරි    |
| 23  | `prd_01R08` | R08  | Prawn Rice & Curry                      | `RICE`               | 110000    | INCL |                 | yes    | portion   | KITCHEN |                           | இறால் சோறும் கறியும்  | ඉස්සෝ බත් සහ කරි     |
| 24  | `prd_01R09` | R09  | Mutton Rice & Curry                     | `RICE`               | 120000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 25  | `prd_01R10` | R10  | Lamprais                                | `RICE`               | 135000    | INCL |                 | yes    | portion   | KITCHEN | stockNote "Lunch only"    |                       |                      |
| 26  | `prd_01R11` | R11  | Chicken Fried Rice                      | `FRIED`              | 90000     | INCL |                 | yes    | portion   | KITCHEN |                           | கோழி பொரித்த சோறு     | චිකන් ෆ්‍රයිඩ් රයිස් |
| 27  | `prd_01R12` | R12  | Vegetable Fried Rice                    | `FRIED`              | 60000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 28  | `prd_01R13` | R13  | Nasi Goreng                             | `FRIED`              | 115000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 29  | `prd_01R14` | R14  | Chicken Biriyani                        | `BIRIYANI`           | 110000    | INCL |                 | yes    | portion   | KITCHEN |                           | கோழி பிரியாணி         | චිකන් බුරියානි       |
| 30  | `prd_01R15` | R15  | Vegetable Biriyani                      | `BIRIYANI`           | 75000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 31  | `prd_01R16` | R16  | Egg Biriyani                            | `BIRIYANI`           | 85000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 32  | `prd_01K04` | K04  | Vegetable Kottu                         | `KOTTU`              | 65000     | INCL |                 | yes    | portion   | KITCHEN |                           | மரக்கறி கொத்து        | එළවළු කොත්තු         |
| 33  | `prd_01K05` | K05  | Seafood Kottu                           | `KOTTU`              | 140000    | INCL |                 | yes    | portion   | KITCHEN | isAvailable=false         | கடலுணவு கொத்து        | මුහුදු ආහාර කොත්තු   |
| 34  | `prd_01K06` | K06  | Mutton Kottu                            | `KOTTU`              | 130000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 35  | `prd_01K07` | K07  | Prawn Kottu                             | `KOTTU`              | 125000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 36  | `prd_01K08` | K08  | String Hopper Kottu                     | `KOTTU`              | 85000     | INCL |                 | yes    | portion   | KITCHEN |                           | இடியப்ப கொத்து        | ඉඳිආප්ප කොත්තු       |
| 37  | `prd_01K09` | K09  | Dolphin Kottu                           | `KOTTU`              | 100000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 38  | `prd_01S06` | S06  | Vadai                                   | `SHORT`              | 6000      | INCL |                 | yes    | pcs       | —       |                           | வடை                   | වඩේ                  |
| 39  | `prd_01S07` | S07  | Samosa                                  | `SHORT`              | 8000      | INCL |                 | yes    | pcs       | —       |                           | சமோசா                 | සමෝසා                |
| 40  | `prd_01S08` | S08  | Egg Roti                                | `SHORT`              | 14000     | INCL |                 | yes    | pcs       | —       |                           | முட்டை ரொட்டி         | බිත්තර රොටී          |
| 41  | `prd_01S09` | S09  | Chicken Pastry                          | `SHORT`              | 15000     | INCL |                 | yes    | pcs       | —       | stockNote "4 left"        |                       |                      |
| 42  | `prd_01S10` | S10  | Sausage Bun                             | `SHORT`              | 14000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 43  | `prd_01S11` | S11  | Seeni Sambol Bun                        | `SHORT`              | 10000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 44  | `prd_01S12` | S12  | Fish Patty                              | `SHORT`              | 9000      | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 45  | `prd_01B04` | B04  | Ribbon Cake Slice                       | `BAKERY`             | 28000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 46  | `prd_01B05` | B05  | Swiss Roll Slice                        | `BAKERY`             | 20000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 47  | `prd_01B06` | B06  | Chocolate Eclair                        | `BAKERY`             | 18000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 48  | `prd_01B07` | B07  | Doughnut                                | `BAKERY`             | 12000     | INCL |                 | yes    | pcs       | —       |                           | டோனட்                 | ඩෝනට්                |
| 49  | `prd_01B08` | B08  | Cream Bun                               | `BAKERY`             | 11000     | INCL |                 | yes    | pcs       | —       |                           | கிரீம் பன்            | ක්‍රීම් බනිස්        |
| 50  | `prd_01B09` | B09  | Banana Muffin                           | `BAKERY`             | 18000     | INCL |                 | yes    | pcs       | —       |                           |                       |                      |
| 51  | `prd_01B10` | B10  | Butter Cake (1kg)                       | `BAKERY`             | 240000    | INCL | `4790001000246` | yes    | pcs       | —       |                           |                       |                      |
| 52  | `prd_01D05` | D05  | Coffee                                  | `HOT`                | 20000     | INCL |                 | yes    | pcs       | BAR     |                           | கோப்பி                | කෝපි                 |
| 53  | `prd_01D06` | D06  | Ginger Tea                              | `HOT`                | 10000     | INCL |                 | yes    | pcs       | BAR     |                           | இஞ்சி தேநீர்          | ඉඟුරු තේ             |
| 54  | `prd_01D07` | D07  | Nescafe                                 | `HOT`                | 25000     | INCL |                 | yes    | pcs       | BAR     |                           |                       |                      |
| 55  | `prd_01D08` | D08  | Hot Chocolate                           | `HOT`                | 40000     | INCL |                 | yes    | pcs       | BAR     |                           |                       |                      |
| 56  | `prd_01D09` | D09  | Fresh Lime Juice                        | `COLD`               | 35000     | INCL |                 | yes    | pcs       | BAR     |                           | தேசிக்காய் சாறு       | දෙහි යුෂ             |
| 57  | `prd_01D10` | D10  | Mango Juice                             | `COLD`               | 45000     | INCL |                 | yes    | pcs       | BAR     |                           | மாம்பழச் சாறு         | අඹ යුෂ               |
| 58  | `prd_01D11` | D11  | Woodapple Juice                         | `COLD`               | 40000     | INCL |                 | yes    | pcs       | BAR     | stockNote "Seasonal"      | விளாம்பழச் சாறு       | දිවුල් යුෂ           |
| 59  | `prd_01D12` | D12  | Faluda                                  | `COLD`               | 55000     | INCL |                 | yes    | pcs       | BAR     |                           |                       |                      |
| 60  | `prd_01D13` | D13  | King Coconut                            | `COLD`               | 25000     | INCL |                 | yes    | pcs       | BAR     |                           | செவ்விளநீர்           | තැඹිලි               |
| 61  | `prd_01D14` | D14  | Bottled Water (500ml)                   | `COLD`               | 10000     | INCL | `4790001000512` | yes    | pcs       | BAR     |                           |                       |                      |
| 62  | `prd_01H01` | H01  | Plain Hopper                            | `HOPPERS`            | 5000      | INCL |                 | yes    | pcs       | KITCHEN | stockNote "Evenings only" | வெற்று அப்பம்         | හුදු ආප්ප            |
| 63  | `prd_01H02` | H02  | Egg Hopper                              | `HOPPERS`            | 12000     | INCL |                 | yes    | pcs       | KITCHEN |                           | முட்டை அப்பம்         | බිත්තර ආප්ප          |
| 64  | `prd_01H03` | H03  | Milk Hopper                             | `HOPPERS`            | 8000      | INCL |                 | yes    | pcs       | KITCHEN |                           |                       |                      |
| 65  | `prd_01H04` | H04  | String Hoppers (10)                     | `HOPPERS`            | 25000     | INCL |                 | yes    | pcs       | KITCHEN |                           | இடியப்பம் (10)        | ඉඳිආප්ප (10)         |
| 66  | `prd_01H05` | H05  | Pittu with Curry                        | `HOPPERS`            | 30000     | INCL |                 | yes    | pcs       | KITCHEN |                           | பிட்டு                | පිට්ටු               |
| 67  | `prd_01N01` | N01  | Chicken Noodles                         | `NOODLES`            | 95000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 68  | `prd_01N02` | N02  | Vegetable Noodles                       | `NOODLES`            | 65000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 69  | `prd_01N03` | N03  | Seafood Noodles                         | `NOODLES`            | 130000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 70  | `prd_01N04` | N04  | Egg Noodles                             | `NOODLES`            | 75000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 71  | `prd_01U01` | U01  | Chicken Soup                            | `SOUPS`              | 45000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 72  | `prd_01U02` | U02  | Sweet Corn Soup                         | `SOUPS`              | 40000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 73  | `prd_01U03` | U03  | Hot & Sour Soup                         | `SOUPS`              | 50000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 74  | `prd_01V01` | V01  | Devilled Chicken                        | `DEVILLED`           | 140000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 75  | `prd_01V02` | V02  | Devilled Prawns                         | `DEVILLED`           | 180000    | INCL |                 | yes    | portion   | KITCHEN | isAvailable=false         |                       |                      |
| 76  | `prd_01V03` | V03  | Grilled Fish                            | `DEVILLED`           | 160000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 77  | `prd_01V04` | V04  | Chicken Wings (6)                       | `DEVILLED`           | 110000    | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 78  | `prd_01E01` | E01  | Watalappan                              | `DESSERTS`           | 35000     | INCL |                 | yes    | portion   | KITCHEN |                           | வட்டிலப்பம்           | වටලප්පන්             |
| 79  | `prd_01E02` | E02  | Curd & Treacle                          | `DESSERTS`           | 40000     | INCL |                 | yes    | portion   | KITCHEN |                           | தயிரும் பாணியும்      | කිරි පැණි            |
| 80  | `prd_01E03` | E03  | Ice Cream (2 scoops)                    | `DESSERTS`           | 25000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 81  | `prd_01E04` | E04  | Fruit Salad                             | `DESSERTS`           | 45000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |
| 82  | `prd_01E05` | E05  | Caramel Pudding                         | `DESSERTS`           | 30000     | INCL |                 | yes    | portion   | KITCHEN |                           |                       |                      |

`prd_01D04` (Faluda, old recipe) is **inactive** ("discontinued: kept for history, never sold") but still has an enabled Main row; the API filters it out of sellable lists.

### 5.3 Products — tenant T2 (4 items, tax-EXCLUSIVE)

| id          | code | name          | category      | basePrice | tax  | barcodes        | stockUnit |
| ----------- | ---- | ------------- | ------------- | --------- | ---- | --------------- | --------- |
| `prd_02M01` | M01  | Fresh Milk 1L | `cat_02DAIRY` | 48000     | EXCL | `4792222000017` | pack      |
| `prd_02M02` | M02  | Curd 1kg      | `cat_02DAIRY` | 95000     | EXCL |                 | pack      |
| `prd_02G01` | G01  | Red Rice 5kg  | `cat_02DRY`   | 165000    | EXCL |                 | pack      |
| `prd_02G02` | G02  | Dhal 1kg      | `cat_02DRY`   | 42000     | EXCL |                 | pack      |

### 5.4 Stock-only products

> **Phase 1:** **none.** The full doc's nine `kind = INGREDIENT` products (`ing_01CHICKEN`, `ing_01RICE`, `ing_01VEG`, `ing_01EGG`, `ing_01FLOUR`, `ing_01SUGAR`, `ing_01BUTTER`, `ing_01YEAST`, `ing_01COCOA`) belong to recipes / bakery production and are not seeded. The dishes R01 / R02 / R04 that used them are ordinary stock-tracked products in Phase 1 (§7.1).

### 5.5 Location products (`LocationProduct`)

Common defaults: `enabled = true`, `isAvailable = true`, `priceOverrideMinor = null`, `stockNote` unset, `quickPadOrder` = 1-based position in the list, `stationId` per §5.2 at Main and `null` elsewhere, `serviceCharge = (locationId === 'loc_01MAIN')`.

**`loc_01MAIN`** — all 82 T1 sellable products (including inactive `prd_01D04`) in §5.2 row order. Overrides:

| product                       | override                           |
| ----------------------------- | ---------------------------------- |
| `prd_01R03` Fish Rice & Curry | stockNote `3 left`                 |
| `prd_01R06` Mutton Biriyani   | isAvailable `false`                |
| `prd_01S05` Egg Pastry        | stockNote `2 left`                 |
| `prd_01D03` Iced Coffee       | priceOverride `40000` (base 45000) |
| `prd_01R10` Lamprais          | stockNote `Lunch only`             |
| `prd_01K05` Seafood Kottu     | isAvailable `false`                |
| `prd_01S09` Chicken Pastry    | stockNote `4 left`                 |
| `prd_01D11` Woodapple Juice   | stockNote `Seasonal`               |
| `prd_01H01` Plain Hopper      | stockNote `Evenings only`          |
| `prd_01V02` Devilled Prawns   | isAvailable `false`                |

**`loc_01BAKERY`** — 20 products, `stationId = null`, `serviceCharge = false`, in this `quickPadOrder`:

| #   | product                           | override             |
| --- | --------------------------------- | -------------------- |
| 1   | `prd_01B01` Chocolate Cake Slice  |                      |
| 2   | `prd_01B02` Butter Cake Slice     |                      |
| 3   | `prd_01B03` Sandwich Bread (450g) |                      |
| 4   | `prd_01D01` Plain Tea             | priceOverride `7000` |
| 5   | `prd_01D02` Milk Tea              |                      |
| 6   | `prd_01B04` Ribbon Cake Slice     |                      |
| 7   | `prd_01B05` Swiss Roll Slice      |                      |
| 8   | `prd_01B06` Chocolate Eclair      |                      |
| 9   | `prd_01B07` Doughnut              |                      |
| 10  | `prd_01B08` Cream Bun             |                      |
| 11  | `prd_01B09` Banana Muffin         |                      |
| 12  | `prd_01B10` Butter Cake (1kg)     |                      |
| 13  | `prd_01S01` Fish Bun              |                      |
| 14  | `prd_01S07` Samosa                |                      |
| 15  | `prd_01S10` Sausage Bun           |                      |
| 16  | `prd_01S11` Seeni Sambol Bun      |                      |
| 17  | `prd_01D05` Coffee                |                      |
| 18  | `prd_01D06` Ginger Tea            | priceOverride `9000` |
| 19  | `prd_01D10` Mango Juice           |                      |
| 20  | `prd_01D14` Bottled Water (500ml) |                      |

**`loc_02TOWN`** (T2) — `prd_02M01`, `prd_02M02`, `prd_02G01`, `prd_02G02` (quickPadOrder 1–4), no overrides, `serviceCharge = false`.

`loc_01STORE` has **no** location-product rows (it holds stock only).

---

## 6. Customers

### 6.1 Customers (CUS-001…005)

Common: `createdAt = updatedAt = 2026-09-01T00:00:00.000Z`; `type` default `RETAIL`; phones E.164 (`CustomerPhone` rows), first phone `primary: true`, additional phones `primary: false, label: 'Home'`; `outstandingMinor` in minor units (stored, mutated by credit sales/payments). `lastOrderAt` and `deliveryAddress` are later updated by §6.3 and §8.3 — final values shown.

| id       | tenant | name                      | type      | phones                            | address                       | notes                   | outstanding (final) | lastOrderAt (final) | deliveryAddress (final)                      |
| -------- | ------ | ------------------------- | --------- | --------------------------------- | ----------------------------- | ----------------------- | ------------------- | ------------------- | -------------------------------------------- |
| `cus_01` | T1     | Nimal Perera              | REGULAR   | +94771234567                      | 12 Galle Road, Colombo 03     |                         | 250000              | now − 7 d (12:15)   | —                                            |
| `cus_02` | T1     | Kavitha Sivakumar         | REGULAR   | +94772345678; +94112345678 (Home) | 45 Temple Road, Jaffna        |                         | 0                   | now − 3 d (12:15)   | 45 Temple Road, Jaffna                       |
| `cus_03` | T1     | Mohamed Rizwan            | RETAIL    | +94773456789                      |                               |                         | 0                   | null                | 56 Canal Row, Colombo 01                     |
| `cus_04` | T1     | Anjali Kumari             | RETAIL    | +94714567890                      |                               |                         | 85000               | null                | —                                            |
| `cus_05` | T1     | Suresh Fernando           | RETAIL    | +94705678901                      |                               |                         | 0                   | null                | 18 Park Street, Colombo 02                   |
| `cus_06` | T1     | Dilshan Jayawardena       | RETAIL    | +94766789012                      |                               | Prefers less spicy food | 0                   | null                | 7/2 Lotus Lane, Dehiwala                     |
| `cus_07` | T1     | Tharindu Silva            | RETAIL    | +94757890123                      |                               |                         | 0                   | null                | 221 High Level Road, Nugegoda                |
| `cus_08` | T1     | Priyanka Rajapaksha       | RETAIL    | +94788901234                      |                               |                         | 0                   | null                | Flat 4B, Marine Drive Apartments, Wellawatte |
| `cus_09` | T1     | Colombo Tech Park Canteen | CORPORATE | +94119012345                      | Trace Expert City, Colombo 10 |                         | 1875000             | now − 5 d (12:15)   | —                                            |
| `cus_10` | T1     | Ramesh Nadarajah          | RETAIL    | +94770123456                      |                               |                         | 0                   | null                | 9 School Lane, Kotahena                      |
| `cus_21` | T2     | Nimal Perera              | RETAIL    | +94771234567                      |                               |                         | 120000              | null                | —                                            |
| `cus_22` | T2     | Shanthi Wickramasinghe    | RETAIL    | +94712223344                      |                               |                         | 0                   | null                | —                                            |
| `cus_23` | T2     | Farook Hameed             | RETAIL    | +94763334455                      |                               |                         | 0                   | null                | —                                            |
| `cus_24` | T2     | Lakmini de Silva          | RETAIL    | +94774445566                      |                               |                         | 0                   | null                | —                                            |

Seeded `lastOrderAt` before history: `cus_01` `2026-09-20T07:30:00.000Z`, `cus_02` `2026-09-24T12:10:00.000Z`, others null; history replaces it when a history sale is later (string compare). Delivery orders (§8.3) set `deliveryAddress` only if not already set (`??=`); customer history sets it unconditionally for delivery sales. Same phone `+94771234567` exists in both tenants (cross-tenant isolation demo).

### 6.2 Opening balances ("brought forward", CUS-005)

Computed after §6.3: for every customer, `history = Σ total of its CREDIT history sales`; if `outstanding < history` raise `outstanding` to `history`; `opening = outstanding − history`; if `opening > 0` store `{ amount: opening, at: now − 30 d at 08:15 local }`.

| customer      | outstanding | credit history            | opening balance |
| ------------- | ----------- | ------------------------- | --------------- |
| `cus_01`      | 250000      | 0                         | 250000          |
| `cus_04`      | 85000       | 0                         | 85000           |
| `cus_09`      | 1875000     | 660000 + 495000 = 1155000 | 720000          |
| `cus_21` (T2) | 120000      | 0                         | 120000          |

Stored as a `CustomerLedgerEntry` `{ kind: 'OPENING', reference: 'Brought forward', amountMinor: opening, at }` (P1-11 R33 — there is no opening-balance table). The two `ord_old_6/7` credit sales each get a `CREDIT_SALE` ledger entry `{ reference: <order number>, orderId, locationId, amountMinor: total, at: paidAt }`.

### 6.3 Customer history sales (`customer-history-seed.ts`)

Seven PAID orders, run **first** (so `db.orders` is empty and `index` = 1…7). For each: `id = ord_old_<index>`, `number = OLD-<MAIN|BAK>-<index padded to 4>`, `at = now − days` at **12:15 local**, `createdAt = paidAt = at`, `createdBy = 'Fathima Rizvi'` (`createdByUserId = usr_03`, `createdByEmployeeId = emp_03`), `deviceId = openedByDeviceId = null`, `type` = given or `TAKEAWAY` at Main / `RETAIL` at Bakery, `table = { id: 'tbl_T2', name: 'T2' }` for DINE_IN else null. Lines `oln_old_<n>` (n running 1…), `sentQuantity = quantity`, `unitPrice = location priceOverride ?? basePrice`, `serviceCharge = location row's serviceCharge` (true at Main even for takeaway), `taxMode` from product. Totals via `computeTotals` (P1-04 §5.1) with the location's POS settings, no adjustments; write `totals` **and** the denormalised report columns (P1-11 R24/R25). One payment `pay_old_<index>` `{ method, amount: total, status: CAPTURED, kind: SALE, createdAt: at, createdBy: 'Fathima Rizvi', deviceId: null }`. Delivery sale: `delivery = { address, phone: first phone, status: 'DELIVERED' }`. `customer = { id, name, phone: primary }`.

| id / number               | customer | location | days ago | type                                 | method | lines (product × qty) | total (computed)          |
| ------------------------- | -------- | -------- | -------- | ------------------------------------ | ------ | --------------------- | ------------------------- |
| `ord_old_1` OLD-MAIN-0001 | cus_01   | MAIN     | 22       | TAKEAWAY                             | CASH   | K01×2, D02×2          | 204000 + 10% svc = 224400 |
| `ord_old_2` OLD-BAK-0002  | cus_01   | BAKERY   | 14       | RETAIL                               | CARD   | B01×4, D01×2 (@7000)  | 154000                    |
| `ord_old_3` OLD-MAIN-0003 | cus_01   | MAIN     | 7        | TAKEAWAY                             | CASH   | R01×3                 | 264000                    |
| `ord_old_4` OLD-MAIN-0004 | cus_02   | MAIN     | 17       | DINE_IN (T2)                         | CARD   | R01×2, K02×1          | 297000                    |
| `ord_old_5` OLD-MAIN-0005 | cus_02   | MAIN     | 3        | DELIVERY to `45 Temple Road, Jaffna` | CARD   | K01×2, D03×2 (@40000) | 286000                    |
| `ord_old_6` OLD-MAIN-0006 | cus_09   | MAIN     | 12       | TAKEAWAY                             | CREDIT | S01×30, D01×30        | 660000                    |
| `ord_old_7` OLD-MAIN-0007 | cus_09   | MAIN     | 5        | TAKEAWAY                             | CREDIT | K01×5                 | 495000                    |

(All T1 products are tax-inclusive, so tax = 0; Main adds 10 % service on every line.) These sales go on the stock ledger (§7.2).

> **Phase 1:** R01 lines (ord_old_3, ord_old_4) post `SALE −qty` of `prd_01R01` itself, not recipe ingredients.

---

## 7. Inventory (INV-*)

### 7.1 Stock settings (minimum levels) and final on-hand targets

The ledger is the only stock store: on hand = Σ movements per (product, location) (P1-07). The seed writes an `OPENING` movement per (product, location) dated **now − 30 d at 07:00** whose quantity is chosen so that, after every seeded movement, the on-hand lands on the target below. `minStock` goes in `StockLevel` (`hasSetting = true`).

> **Phase 1 (decision D4):** **every sellable product gets stock at every location where it is enabled** — including the former recipe dishes R01 / R02 / R04 at Main. Only `prd_01S02` is deliberately 0 (the "out of stock" demo; it cannot be sold until restocked).

| location  | product(s)                                                                             | final on hand                                      | minStock |
| --------- | -------------------------------------------------------------------------------------- | -------------------------------------------------- | -------- |
| MAIN      | every enabled product (all 82 §5.2 rows incl. R01, R02, R04 and inactive D04), default | 60; **80** for `cat_01SHORT`                       | 10       |
| MAIN      | `prd_01R03` Fish Rice & Curry                                                          | **3** (LOW)                                        | **5**    |
| MAIN      | `prd_01S05` Egg Pastry                                                                 | **2** (LOW)                                        | **10**   |
| MAIN      | `prd_01S02` Vegetable Roti                                                             | **0** (OUT)                                        | **20**   |
| MAIN      | `prd_01S03` Chicken Roll                                                               | 80                                                 | 10       |
| MAIN      | `prd_01S04` Fish Cutlet                                                                | 80                                                 | 10       |
| BAKERY    | every enabled product (20), default                                                    | 60; 80 for S01/S07/S10/S11                         | 10       |
| BAKERY    | `prd_01B03` Sandwich Bread                                                             | **24** (LOW) = opening 30 − 6 expired (ADJ-000001) | **30**   |
| BAKERY    | `prd_01B01` Chocolate Cake Slice                                                       | 60 (after ADJ-000002 −3 and history sales)         | 10       |
| STORE     | `prd_01B01` / `prd_01B02`                                                              | 40 / 40                                            | 20       |
| STORE     | `prd_01B03`                                                                            | 80                                                 | 20       |
| STORE     | `prd_01S01` / `prd_01S03`                                                              | 100 / 100                                          | 20       |
| TOWN (T2) | M01 / M02 / G01 / G02                                                                  | 40 each                                            | 8        |

Stock units: as §5.2; T2 items `pack`.

> **Phase 1 — differences from the full doc:** R01 / R02 / R04 at Main now have stock (60, min 10) instead of "no stock row"; S03 / S04 at Main are 80 (no GRN-000002 receipts); B03 at Bakery is 24 via opening 30 and ADJ-000001 (no TRF-000001); B01 / B02 at Bakery are plain targets (no production); STORE B01 / B02 = 40 (no GRN-000001), B03 = 80 (no transfer out); no ingredient rows; no VAN1 rows.

### 7.2 How the ledger is built (port this rule)

1. Generate every **non-opening** movement first: history sales (§9), customer history (§6.3), adjustments (§7.3), deliveries (§8.3), staff meals (§8.2).
2. For each (product, location) with a target in §7.1: `opening = max(0, target − Σ(non-opening movements))`. Then raise the opening if needed so the running balance never goes below 0. Skip the opening movement if its quantity ≤ 0.
3. Sort all movements by `at` and compute `balanceAfter` as the running sum per (tenant, product, location); set `StockLevel.onHand` = final balance, `lastMovementAt` = last `at`.

Movement fields: `reference` for openings = `{ kind: 'OPENING', id: null, number: 'Opening stock' }`, `createdBy = 'Nirmala Rajan'` (`createdByUserId = usr_01`). Sales: type `SALE`, `quantity = −qty`, `reference = { kind: 'ORDER', id, number }`, `at = paidAt ?? createdAt`, `createdBy = order.createdBy`. Lines with quantity 0 (taken off before paying) move nothing. Only orders with status **PAID** are on the ledger (VOIDED / CANCELLED are not; returns in history are **not** restocked — goods disposed). Snapshot columns `productName`, `productCode`, `unit` (`stockUnit ?? 'pcs'`) are copied from the product.

> **Phase 1:** every sold line posts `SALE` of the product itself — there are no recipes, so no `PRODUCTION_CONSUMPTION`. Phase 1 seeds only movement types `OPENING`, `SALE`, `WASTAGE`, `STAFF_MEAL`.

Mock movement id prefixes (keep for upsert, optional): `stm_seed_<n>` (inventory), `stm_sml_<n>`, `stm_del_<orderNo>_<productId>`.

### 7.3 Seeded adjustments

| doc        | id           | details                                                                                                                                                                                                                                                                                                                                           |
| ---------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADJ-000001 | `adj_seed_1` | Bakery, `prd_01B03`, kind WASTAGE, quantity 6, before 30, after 24, reason `{ code: 'EXPIRED', label: 'Expired' }`, approvedBy/createdBy Suresh Kumar (`emp_02` / `usr_02`), at now − 4 d 17:00. Movement `WASTAGE −6` with the reason; reference `{ kind: 'ADJUSTMENT', id: 'adj_seed_1', number: 'ADJ-000001' }`; `movementId` = that movement. |
| ADJ-000002 | `adj_seed_2` | Bakery, `prd_01B01`, kind WASTAGE, quantity 3, now − 2 d 19:00, reason `EXPIRED`, approvedBy/createdBy Suresh Kumar, movement note `End of day, past sell-by`, reference `{ kind: 'ADJUSTMENT', id: 'adj_seed_2', number: 'ADJ-000002' }`; `before = balanceAfter + 3`, `after = balanceAfter` of that movement.                                  |

Post each movement **before** inserting its `StockAdjustment` row (`movementId` is a required FK, P1-11 R38).

> **Phase 1:** TRF-000001 (Central Store → Bakery, B03 × 20) is not seeded. ADJ-000002 is kept although it sat in the full doc's bakery-production section — it is a plain stock adjustment.

---

## 8. Back-office modules

> **Phase 1:** purchasing (full doc §8.1), recipes (§8.2), bakery production (§8.4) and wholesale (§8.5) are not seeded. Their numbering (PO, GRN, PLN, BAT, WIN, COL, WRN, TRF) is not used.

### 8.1 Prepared items (resale queue, REC-005, SCN-004)

> **Phase 1 (decision D5):** kept — these are resale-queue rows. The full doc's cooking movements (`PRODUCTION_CONSUMPTION` of ingredients) are **not** posted: a prepared plate of a non-recipe product stays in finished stock and the later SALE posts the full quantity (P1-04 R-21), so the seed writes **no stock movement** for them.

All T1, `loc_01MAIN`, `productName` copied from product. Times relative to now. `preparedById` = the `User.id` of the person (Suresh `usr_02`, Arun `usr_05`).

| id            | product   | qty | remaining | source                                            | status                        | preparedAt / by         | expiresAt  | uses / disposal                                                                                                                                                                                                      | note                            |
| ------------- | --------- | --- | --------- | ------------------------------------------------- | ----------------------------- | ----------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `prep_seed_1` | prd_01R01 | 1   | 1         | `{ kind: 'KOT_CANCEL', orderNumber: 'Table T4' }` | AVAILABLE                     | now − 1 h, Suresh Kumar | now + 3 h  | `[]`                                                                                                                                                                                                                 | Guest left before it was served |
| `prep_seed_2` | prd_01R04 | 1   | 1         | `{ kind: 'KOT_CANCEL', orderNumber: 'Table O2' }` | AVAILABLE (→ EXPIRED derived) | now − 6 h, Suresh Kumar | now − 2 h  | `[]`                                                                                                                                                                                                                 |                                 |
| `prep_seed_3` | prd_01R01 | 2   | 0         | `{ kind: 'MANUAL' }`                              | DISPOSED                      | now − 26 h, Arun Selvam | now − 22 h | uses `[{ orderId: '', orderNumber: 'Walk-in', quantity: 1, at: now − 25 h }]`; disposal `{ outcome: 'STAFF_MEAL', reason: 'End of lunch, given to kitchen staff', quantity: 1, by: 'Suresh Kumar', at: now − 22 h }` | Made extra for the lunch rush   |

Column mapping: `source.kind` → `sourceKind`, `source.orderNumber` → `sourceOrderNumber` (`sourceOrderId` null); uses → `PreparedItemUse` rows; disposal → `disposalOutcome`, `disposalReason`, `disposalQuantity`, `disposedByName`, `disposedAt`.

### 8.2 Staff (HR-*, `staff-seed.ts`)

Employee phones / allowance / joinedAt: §2.7.

> **Phase 1:** shift templates, roster and attendance are **not** seeded (attendance / roster out). Kasun's "clocked in now" record does not exist.

**Cash shifts** on `dev_01` Counter POS 1 at MAIN (`sft_seed_<n>`, `SFT-<6 digits>`, `deviceName 'Counter POS 1'`):

- Old shifts on each non-Sunday from 30 to 3 days ago (oldest first), opened 06:00, closed 22:00. Openers: index `i % 5 == 4` → Kasun (`emp_04`), else Fathima (`emp_03`); closers: `i % 4 == 3` → Kasun, else Suresh (`emp_02`). Over/short cycle `OLD_VARIANCE = [0, 0, −15000, 0, 5000, 0, 0, −10000, 0, 20000, 0, −50000, 0, 0]` indexed `i % 14`. Floats are chained **backwards** from 500000: for i from last to first, `counted = handover`, `float = handover − variance`, `handover −= variance` (history sales have no device, so expected cash = float and counted = float + variance). Store `cashSalesMinor 0`, `cashRefundsMinor 0`, `expectedCashMinor = float`, `varianceMinor = variance` on close.
- Then (n0 = number of old shifts): `n0+1` two days ago, Fathima, float 500000, event `{ id: 'cse_seed_<n>', type: 'CASH_OUT', amount: 150000, note: 'Paid the vegetable supplier', by: 'Fathima Rizvi' (byTenantUserId tu_03), at: opened + 3 h }`, closed 22:00 by Suresh counted 350000; `n0+2` yesterday, float 350000, closed by Suresh counted **330000** (Rs 200 short); `n0+3` **OPEN**, opened `min(today 06:00, now − 1 h)` by Fathima, float 330000. Sequence `SFT` = n0 + 3.

**Staff meals** (`sml_seed_<n>`, `SML-<6 digits>`, all at MAIN, `status 'RECORDED'`, `approvedBy 'Suresh Kumar'` (`emp_02`), `reason { code: 'MEAL_BREAK', label: 'Meal on shift' }`; `unitPrice` = Main priceOverride ?? basePrice; `lineValue = unitPrice × qty`; `value = Σ`; numbered in the order below; `source` = `HR` with `recordedBy 'Suresh Kumar'` (tu_02) when `i % 3 == 0`, else `POS` with `recordedBy 'Fathima Rizvi'` (tu_03)):

1. Older meals, at `dayAt(back, 13:15)`, **only those before the 1st of this month 12:30**: (28, emp_05, R01×1), (25, emp_04, K01×1), (23, emp_03, D02×1), (21, emp_05, R02×1), (19, emp_10, R01×1), (16, emp_04, R01×1), (14, emp_05, K02×1), (12, emp_03, R01×1), (10, emp_04, K01×1), (8, emp_10, D02×1).
2. This month's 10 meals, the i-th (0-based) on day `1 + floor(i × (today.date − 1) / 10)` of this month at 12:30 (if that is in the future: `now − (10 − i)` minutes): emp_05 R01+D02; emp_04 R01; emp_05 R02+D02; emp_04 K01+D02; emp_05 R01+D02; emp_04 R01+K02; emp_05 R02+D02; emp_04 R01+K01; emp_05 R01; emp_04 R01. → Arun this month 398000 (just under the 500000 allowance), Kasun 622000 (122000 over).

Ledger: `STAFF_MEAL −qty` at MAIN per line, note `<employee> · <item> ×<qty>`, reference `{ kind: 'STAFF_MEAL', id, number }`; openings topped up (§7.2).

> **Phase 1:** R01 / R02 lines post `STAFF_MEAL` of the product itself (no recipe ingredients). The allowance figures above are still true of the data; they are shown on the employee screen (`mealsThisMonth`) but the allowance report is not built.

### 8.3 Deliveries (DEL-*, SCN-009, `delivery-seed.ts`)

Six phone orders at MAIN, T1, `type 'DELIVERY'`, numbered **`PH-MAIN-<4 digits>`** (not from the invoice sequence, so POS invoices still start at `MAIN-000001`). Common: `id = ord_del_<no>`, `createdBy = 'Fathima Rizvi'` (dispatcher), `createdAt = now − age minutes`, `deviceId = openedByDeviceId = null`, `table null`, `customer = { id, name, phone: primary }`, `delivery.phone` = primary phone. Lines `oln_del_<n>` with `unitPrice` = Main override ?? base, `serviceCharge false`, `sentQuantity = qty` if status ≥ PREPARING else 0. One `DELIVERY` charge adjustment `adj_del_<no>` `{ kind: 'CHARGE', scope: 'ORDER', mode: 'FIXED', value: 25000, chargeCode: 'DELIVERY', label: 'Delivery', status: 'ACTIVE', reason: null, approvedBy: null, createdBy: 'Fathima Rizvi', locationId: MAIN, deviceId: 'dev_01' }` (a `SaleAdjustment` row with `orderId`). Totals: `computeTotals` with `serviceChargeBps 0`, tax 1800 (all inclusive → 0).

| number       | customer | address                                      | instructions                         | items        | delivery status  | age (min) | paid                                | rider   | total  |
| ------------ | -------- | -------------------------------------------- | ------------------------------------ | ------------ | ---------------- | --------- | ----------------------------------- | ------- | ------ |
| PH-MAIN-0001 | cus_05   | 18 Park Street, Colombo 02                   | Call on arrival — 3rd floor, no lift | K01×2, D03×2 | NEW              | 4         | — (OPEN)                            | —       | 285000 |
| PH-MAIN-0002 | cus_06   | 7/2 Lotus Lane, Dehiwala                     | Less spicy, please                   | K02×1, S01×4 | CONFIRMED        | 12        | — (OPEN)                            | —       | 183000 |
| PH-MAIN-0003 | cus_07   | 221 High Level Road, Nugegoda                |                                      | K03×3        | READY            | 35        | CARD (`reference AUTH-400103`)      | Sameera | 250000 |
| PH-MAIN-0004 | cus_08   | Flat 4B, Marine Drive Apartments, Wellawatte | Gate code 2468                       | K01×1, S03×2 | OUT_FOR_DELIVERY | 50        | — (OPEN, cash on delivery)          | Sameera | 145000 |
| PH-MAIN-0005 | cus_10   | 9 School Lane, Kotahena                      |                                      | K03×2        | DELIVERED        | 180       | CASH (`tendered = total`, change 0) | Sameera | 175000 |
| PH-MAIN-0006 | cus_03   | 56 Canal Row, Colombo 01                     |                                      | K02×1, D03×1 | DELIVERED        | 150       | CARD (`AUTH-400106`)                | Sameera | 175000 |

- Order `status` = PAID if paid else OPEN. Rider = `{ riderId: 'emp_10', riderName: 'Sameera Bandara', assignedAt: time of READY step (or createdAt) }`.
- `delivery.history` (`DeliveryStatusEvent` rows, `seq` 1…) = steps of `NEW → CONFIRMED → PREPARING → READY → OUT_FOR_DELIVERY → DELIVERED` up to the current status; step k at `now − (age − k × max(1, floor(age / (stepsDone + 2))))` minutes; `by` = `Kitchen` for READY, `Sameera Bandara` for OUT_FOR_DELIVERY/DELIVERED, else `Fathima Rizvi`.
- Payment `pay_del_<no>` `{ method, amount: total, status: CAPTURED, kind: SALE, createdAt: paidAt, createdBy: rider for CASH else dispatcher, deviceId: null }`; `paidAt` = last history time for CASH-on-delivery, else `now − (age − 1)` min.
- Paid orders post `SALE` movements at paidAt (`stm_del_<no>_<productId>`); openings topped up.

---

## 9. Generated history

### 9.1 Time base

The mock uses the **browser's local time** (`new Date()`, `setDate`, `setHours`). The backend must compute every "N days ago at HH:MM" in the **tenant timezone** (`Asia/Colombo`, P1-01 §10) relative to the seed's `now` (`SEED_NOW` or the wall clock), then store UTC. `dayAt(daysAgo, h, m)` = local date `today − daysAgo` at `h:m:00.000`; `localDate()` = `YYYY-MM-DD` in tenant tz.

### 9.2 Report history (`report-history-seed.ts`, REP-*)

30 days (days 30…1 ago, never today) of POS sales at Main and the Bakery, with the exceptions REP-005 reports on. No customer, no device, never DELIVERY or CREDIT — so today's POS, invoice numbering, cash shifts, customer history and the delivery board are unaffected. Runs before inventory; openings absorb what was sold (§7.2).

**RNG** — mulberry32, seed `20260901`, one instance shared by both locations (Main first, then Bakery). Port verbatim (JS 32-bit semantics):

```ts
function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
```

Rows are byte-identical to the mock only if the **sequence of `rand()` calls** below is preserved; the dates differ anyway with "now", so treat identical ids/volumes/shapes as the goal.

**Places**

| place | location                  | orders/day        | types (picked uniformly)                     | cashiers (picked uniformly)                |
| ----- | ------------------------- | ----------------- | -------------------------------------------- | ------------------------------------------ |
| MAIN  | `loc_01MAIN` (code MAIN)  | `between(10, 14)` | TAKEAWAY, TAKEAWAY, DINE_IN, DINE_IN, RETAIL | Fathima Rizvi, Fathima Rizvi, Kasun Perera |
| BAK   | `loc_01BAKERY` (code BAK) | `between(8, 10)`  | RETAIL                                       | Priya Nathan                               |

Plus **3 extra orders on Fridays** (`new Date(now − daysAgo × 86400000).getDay() % 6 === 5`).

**Menu** per place = that location's **enabled** location-product rows (in quickPadOrder) whose product is active and not an ingredient, **excluding `prd_01B03`** (bread keeps its low-stock story). Unavailable items (R06, K05, V02) are _not_ excluded.

**Per order** (`seq` per place from 1; `number = HX-<code>-<seq 6 digits>`, `id = ord_hx_<code>_<seq>`), in this exact rand order:

1. Hour: `rand() < 0.45 ? between(11,14) : (rand() < 0.6 ? between(18,21) : between(8,17))`; then minute `between(0,59)`, second `between(0,59)` → `createdAt`.
2. `cashier = pick(cashiers)`, `type = pick(types)`.
3. Lines: `n = between(1,4)`; repeat n times: `item = pick(menu)`; skip if already chosen (no more rand); else `quantity = rand() < 0.7 ? 1 : between(2,4)`. Line `id = oln_hx_<code>_<seq>_<index>`, `unitPrice = override ?? base`, `sentQuantity = RETAIL ? 0 : qty`, `serviceCharge = type === 'DINE_IN' && row.serviceCharge`.
4. `roll = rand()` → outcome: `< 0.03` CANCELLED, `< 0.04` VOIDED, `< 0.06` RETURN, else PAID.
5. `adj = rand()`; adjustments at `createdAt + 1 min`, approvedBy manager `{ id: 'emp_02', fullName: 'Suresh Kumar' }`, `createdBy` cashier, `deviceId null`, id `adj_hx_<code>_<seq>`, status ACTIVE:
   - `adj < 0.08` and not CANCELLED → `pick` one of: `LOYALTY100` FIXED 10000 "Loyalty Rs 100 off" (reason LOYAL_CUSTOMER); `HAPPYHOUR` PERCENT 1500 "Happy hour 15%" (LOYAL_CUSTOMER); no code, PERCENT 1000 "10% discount" (COMPLAINT). Kind DISCOUNT, scope ORDER (`promotionCode` when it has a code). Audit `pos.discount.apply`, label = promo label.
   - else `adj < 0.1` and not CANCELLED → PRICE change on line 0: `value = round(unitPrice × 0.9 / 1000) × 1000`, `previousValue = unitPrice`, scope LINE, `label '<name> price'`, reason PRICE_CORRECTION. Audit `pos.price.override`, label `<name>: Price <old> → <new>` (money formatted with currency, `formatMoney`).
6. `rand() < 0.03` (always drawn) and lines > 1 and not CANCELLED → last line removed: `cancelledQuantity = qty`, `quantity = 0`; audit `pos.item.remove`, label `<name> ×<qty> removed`, reason `pick([CUSTOMER_CHANGED, WRONG_ITEM])`.
7. Totals = `computeTotals(lines, location POS settings, 'LKR', adjustments)`.
8. `paidAt = createdAt + between(2,40) min`; `method = rand() < 0.55 ? CASH : (rand() < 0.9 ? CARD : BANK_TRANSFER)`.
9. Outcome:
   - CANCELLED: status CANCELLED, no payment, no `paidAt`; `cancellation = { reason: pick([CUSTOMER_CHANGED, DUPLICATE_SALE]), approvedBy: manager, at: createdAt + 10 min }`; audit `pos.order.cancel`, label `cancelled · <total>`.
   - Otherwise payment `pay_hx_<code>_<seq>` `{ method, amount: total, status: VOIDED ? 'REFUNDED' : 'CAPTURED', kind: SALE, createdAt: paidAt, createdBy: cashier, reference: CARD → AUTH-<300000+seq>, BANK_TRANSFER → BT-<9000+seq> }`.
   - VOIDED: status VOIDED; `cancellation = { reason: pick([DUPLICATE_SALE, CUSTOMER_CHANGED]), approvedBy: owner { id: 'emp_01', fullName: 'Nirmala Rajan' }, at: paidAt + 25 min }`; refund payment `pay_hx_<code>_<seq>_v` (CAPTURED, kind REFUND, same method/amount); audit `pos.invoice.void` (employee = owner), label `voided · <total> refunded`.
   - RETURN: status stays PAID; first line with quantity > 0 and net > 0 gets `returnedQuantity = 1`; `amount = min(total, round(lineNet / qty × total / max(1, Σ lineNet)))`; at = `paidAt + between(1,48) h` (if in the future → now − 1 h); `reason = pick([CUSTOMER_RETURNED, DAMAGED])`, approvedBy manager; return `{ id: rtn_hx_<code>_<seq>, number: RTN-<code>-H<5 digits per place>, lines: [{ lineId, productId, name, quantity: 1, amount }], amount, refundMethod: method, approval, createdAt, createdBy }` (`restock = false`); refund payment `pay_hx_<code>_<seq>_r`; audit `pos.return`, label `<name> ×1 returned · <amount>`. Not restocked.
10. DINE_IN: `table = { id: 'tbl_T' + between(1,8), name: 'T' + between(1,8) }` (two separate draws — a mock quirk; the backend may use one draw for both).
11. Order: `delivery null`, `customer null`, `deviceId/openedByDeviceId null`, `createdBy` cashier (`createdByUserId` / `createdByEmployeeId`: Fathima `usr_03`/`emp_03`, Kasun `usr_04`/`emp_04`, Priya `usr_02`/`emp_06` — she has no login, see audit below), `paidAt` unless CANCELLED.

**Audit events** (`aud_hx_<n>`): `tenantId T1`, `locationId/locationName` of the place, `deviceId/deviceName null`, `userId` = `usr_03` for Fathima, `usr_04` for Kasun, **`usr_02` for Priya** (she has no login — mock maps to the manager), `userName` = cashier, `employee = { id, code, fullName }` of the approver (manager `emp_02/E002`; owner `emp_01/E001` for voids), `employeeId` denormalised, `permission null`, `entity 'order'`, `entityId` = order id, `entityLabel = '<number> · <label>'`, `before/after null`, `reason`, `at` as above.

Expected volume: ≈ 30 × 12 + Fridays ≈ 370 Main orders and ≈ 30 × 9 + Fridays ≈ 280 Bakery orders; ≈ 3 % cancelled, 1 % voided, 2 % with a return, ≈ 8 % discounted, ≈ 2 % price-changed, ≈ 3 % with an item removed.

> **Phase 1:** history sales of R01 / R02 / R04 post `SALE` of the product (§7.2).

### 9.3 Customer history

Fixed rows — §6.3.

### 9.4 Dashboard figures are simulated in the mock

`handlers/dashboard.ts` (DASH-001/002) **does not read sales from orders**: `salesToday`, `ordersToday`, `averageOrderValue` and `hourlySales` come from an FNV-style PRNG seeded with `<locationId>|<date>|<scenario>`. `openTables`, `pendingKots` and `lowStockItems` are real counts. **The backend computes all dashboard figures from real data (P1-09); nothing to seed.** FE tests must not assert simulated amounts.

---

## 10. Seed order, sequences and `prisma/seed.ts`

### 10.1 Dependency order of inserts

1. `Tenant` → `TenantFeature`, `TenantLimit`
2. `Location`
3. `Role` (permissions from P1-02)
4. `User` (argon2id password) → `Employee` (argon2id PIN + `pinLookup`; phone/allowance/joinedAt) → `EmployeeLocation` → `TenantUser` → `TenantUserRole`, `TenantUserLocation`
5. `Device` (+ `DeviceActivation`)
6. `Reason` (P1-02 audit §7, both tenants)
7. `PosSettings`, `ChargeType`, `PaymentMethodSetting`, `Promotion`, `KitchenStation`, `RestaurantTable`
8. `Category` → `Product` (82 + 4 sellable) → `ProductBarcode` → `LocationProduct`
9. `Customer` (+ `CustomerPhone`)
10. Orders: customer history `ord_old_*` → report history `ord_hx_*` (+ adjustments, payments, returns, audit events) → deliveries `ord_del_*` (+ adjustments, `OrderDelivery`, `DeliveryStatusEvent`)
11. `PreparedItem` (+ `PreparedItemUse`); `CashShift` (+ `CashShiftEvent`); `StaffMeal` (+ `StaffMealLine`)
12. `StockMovement` (all, with computed openings and running `balanceAfter`, §7.2) and `StockLevel` (`onHand`, `minStock`, `hasSetting`); post each adjustment's movement **before** inserting the `StockAdjustment` (ADJ-1, ADJ-2)
13. Customer ledger: `OPENING` entries (§6.2) and `CREDIT_SALE` entries for `ord_old_6/7`; final customer `outstandingMinor`, `lastOrderAt`, `deliveryAddress`
14. `DocumentSequence` (§10.2)

Mock call order for reference (`createSeed`, Phase 1 parts): customerHistory → reportHistory → inventory → preparedItems → deliveries → staff.

### 10.2 Document sequences after seeding

Set `DocumentSequence.nextValue = lastUsed + 1` (P1-01 §11, P1-11 §1.4):

| scope                | key               | tenant | last used                     | next number issued                                                                          |
| -------------------- | ----------------- | ------ | ----------------------------- | ------------------------------------------------------------------------------------------- |
| ORDER (sale invoice) | every location id | T1, T2 | 0                             | `MAIN-000001`, `BAK-000001`, `CST-000001`, `TWN-000001` (HX-/OLD-/PH- numbers don't use it) |
| RETURN, KOT          | every location id | T1, T2 | 0                             | `RTN-MAIN-000001`, `KOT-MAIN-000001`                                                        |
| TENANT               | ADJ               | T1     | 2                             | ADJ-000003                                                                                  |
| TENANT               | SFT               | T1     | n0 + 3 (§8.2)                 | next                                                                                        |
| TENANT               | SML               | T1     | number of meals seeded (§8.2) | next                                                                                        |
| TENANT               | PAY               | T1, T2 | 0                             | PAY-000001                                                                                  |
| TENANT               | EMP               | T1     | 8                             | E009                                                                                        |
| TENANT               | EMP               | T2     | 2                             | E003                                                                                        |

(A row with `lastUsed 0` may simply be omitted — the allocator's `INSERT … ON CONFLICT` starts at 1.)

> **Phase 1:** the TRF, PO, GRN, PLN, BAT, WIN, COL, WRN rows are not created. `EMP` is set explicitly so the next employee is `E009` (P1-08 test 9) even though `E007` (`emp_09`) is not seeded.

### 10.3 `prisma/seed.ts` sketch

```ts
// prisma/seed.ts — run with `prisma db seed` (package.json "prisma.seed": "ts-node prisma/seed.ts")
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';

const prisma = new PrismaClient();
const DEMO_PASSWORD = 'demo1234';
const args = new Set(process.argv.slice(2));
const PROD = args.has('--prod');
const RESET = args.has('--reset') || process.env.SEED_RESET === '1';
const NOW = process.env.SEED_NOW ? new Date(process.env.SEED_NOW) : new Date();
const TZ = 'Asia/Colombo';

async function main() {
  if (process.env.NODE_ENV === 'production' && !PROD)
    throw new Error('Demo seed refused in production');
  if (PROD) return; // reference templates are applied by TenantProvisioningService on tenant create

  if (RESET) await wipeDemoTenants(['ten_01PILOT', 'ten_02GROCERY']); // transactional rows only

  await prisma.$transaction(
    async (tx) => {
      // fixed reference data — upserts (§2–§6 tables)
      await seedTenants(tx); // §2.1–2.3 (Phase 1 features)
      await seedLocations(tx); // §2.4 (no VAN1)
      await seedRoles(tx); // §2.5 (+ P1-02 §4.1 permissions)
      await seedUsersAndEmployees(tx); // §2.6–2.7, argon2id(password), argon2id(pin) + pinLookup
      await seedDevices(tx); // §2.8 (+ DeviceActivation)
      await seedReasons(tx); // §3 → P1-02 audit §7
      await seedPosConfig(tx); // §4.1–4.6
      await seedCatalog(tx); // §5 (sellable products only)
      await seedCustomers(tx); // §6.1
    },
    { timeout: 120_000 },
  );

  if (RESET || !(await prisma.order.findUnique({ where: { id: 'ord_old_1' } }))) {
    const clock = makeClock(NOW, TZ); // dayAt / daysAgo / minutesAgo / localDate in tenant tz
    const ledger = new SeedLedger(); // collects movements, computes openings + balanceAfter (§7.2)
    await prisma.$transaction(
      async (tx) => {
        await seedCustomerHistory(tx, clock, ledger); // §6.3
        await seedReportHistory(tx, clock, ledger); // §9.2 (mulberry32 seed 20260901)
        await seedDeliveries(tx, clock, ledger); // §8.3
        await seedPreparedItems(tx, clock); // §8.1 — no stock movements in Phase 1
        await seedStaff(tx, clock, ledger); // §8.2 cash shifts, staff meals
        await ledger.addAdjustments(ADJUSTMENTS); // §7.3 ADJ-000001, ADJ-000002
        await ledger.flush(tx, TARGETS); // openings for EVERY enabled product, sort by at,
        // balanceAfter, StockLevel, then StockAdjustment rows
        await seedCustomerLedger(tx, clock); // §6.2 OPENING + CREDIT_SALE entries
        await seedSequences(tx); // §10.2
      },
      { timeout: 300_000 },
    );
  }
}

main().finally(() => prisma.$disconnect());
```

Implementation notes:

- Reuse the runtime services where possible (`TotalsService` = port of `computeTotals`, `percentOf` / `allocate` from `fe-reference/utils/money.ts`) so seeded totals equal what the API would compute.
- **Do not** write audit events for seeding itself (the mock doesn't); only the history audit events of §9.2 exist.
- Hash all 9 PINs and 8 passwords once per run (argon2id is slow; ~17 hashes is fine). With `upsert`, skip re-hashing if the row exists and `--reset` wasn't given.
- `--reset` runs inside one transaction with `SET LOCAL app.allow_append_only_maintenance = 'on'` and uses `DELETE … WHERE "tenantId" = ANY($demoTenants)` (P1-11 §5.4).
- After seeding, smoke-test: login `owner@pilot.demo` / `demo1234` → `/me` shows tenant `T001`; PIN `2222` at `loc_01MAIN` verifies Suresh; `GET /inventory?locationId=loc_01MAIN` shows R03 = 3 LOW, S05 = 2 LOW, S02 = 0 OUT and R01 = 60 OK; every enabled `LocationProduct` at MAIN, BAKERY and TOWN except S02@MAIN has `onHand > 0`.

> **Phase 1:** the full doc's smoke check "Lakshmi Stores outstanding 2466000" is dropped (wholesale out).

---

## 11. Demo scenarios — mock-only tooling

`fe-reference/mocks/config.ts` holds the dev-panel state (latency, failure injection, `scenario`) persisted as `rbp.mock.config`. **All of it is mock-only**. Applying a scenario calls the mock-only `/dev/*` endpoints to sign in as the role, sets location/device, optionally runs a `prepare` step through the **normal** API, and opens a screen. The backend does not implement `/dev/*`; against the real API, sign in with the demo credentials instead. The data each Phase 1 story needs is in this seed:

| id      | name                    | sign in as                     | location / device | screen                     | seed data it relies on                                            | `prepare` (normal API calls — usable as an e2e helper)                                                                                                                                                                                  |
| ------- | ----------------------- | ------------------------------ | ----------------- | -------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SCN-001 | Normal Day              | OWNER (`owner@pilot.demo`)     | MAIN / —          | `/`                        | dashboard (real figures in Phase 1, §9.4)                         | —                                                                                                                                                                                                                                       |
| SCN-002 | Busy Restaurant         | MANAGER                        | MAIN / —          | `/sales/tables`            | tables §4.6, menu                                                 | Fill up to (5 + 1 − occupied) free tables with DINE_IN orders from fixed rounds (K01×2+D02×2; R04+K03+D03×2; R01×3+D01×3; K02+R02×2; R05 "Less spicy"+D02), send each to kitchen; start the 3 oldest NEW KOTs and mark the first ready. |
| SCN-003 | Low Stock               | MANAGER                        | MAIN / —          | `/inventory/low-stock`     | §7.1 R03/S05/S02, B03 at Bakery                                   | If fewer than 3 items are low/out at Main, raise `minStock` of OK items to `onHand + 5`.                                                                                                                                                |
| SCN-004 | Cancelled Prepared Food | MANAGER                        | MAIN / —          | `/production/prepared`     | §8.1 prepared items                                               | —                                                                                                                                                                                                                                       |
| SCN-005 | Shift Handover          | MANAGER                        | MAIN / `dev_01`   | `/staff/shifts?tab=drawer` | §8.2 cash shifts (Rs 200 short, one open)                         | —                                                                                                                                                                                                                                       |
| SCN-006 | Permission Denied       | CASHIER (`cashier@pilot.demo`) | MAIN / `dev_01`   | `/reports/sales`           | roles §2.5; void needs manager PIN `2222`, cashier `3333` refused | —                                                                                                                                                                                                                                       |
| SCN-007 | Return / Refund         | CASHIER                        | MAIN / `dev_01`   | `/pos`                     | —                                                                 | If no paid RETAIL sale from today with returnable lines: create RETAIL order S01×4 + S03×2 and pay CASH (tendered = total).                                                                                                             |
| SCN-009 | Delivery                | MANAGER                        | MAIN / —          | `/sales/deliveries`        | §8.3                                                              | —                                                                                                                                                                                                                                       |

> **Phase 1:** SCN-008 (Wholesale Credit, `rep@pilot.demo`, VAN1) is dropped. SCN-003 no longer mentions PO-000004. SCN-004's screen (`/production/prepared`, REC-005) is gated by `RECIPES` in the FE nav (`navigation/nav-config.ts`), so it is **hidden** in Phase 1; the prepared rows still drive the RESALE / prepared-first behaviour at the till (see Open questions).

The scenario plans select the member by role code within tenant code `T001`, so the T1 role codes and tenant code must stay as seeded.

---

## 12. Acceptance-test figures that change because of the Phase 1 seed

The Phase 1 module docs copy the full docs' acceptance tests. Because out-of-scope data is not seeded, these expected values differ — the Phase 1 value is authoritative (also listed in P1-13):

| Test (full-doc id)                             | Full doc expects                                                                                               | Phase 1 seed gives                                                                                                                                                                                   |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11 T2 (`GET /inventory/prd_01B03` levels)      | `[BAKERY 24 LOW, MAIN 60 OK, STORE 60 OK, VAN1 40 OK]`; Bakery `recent` includes `TRANSFER_IN`, `TRANSFER_OUT` | `[BAKERY 24 LOW, MAIN 60 OK, STORE 80 OK]`; Bakery `recent` types = `WASTAGE`, `OPENING`                                                                                                             |
| 11 seed header                                 | `TRF` last = 1                                                                                                 | no TRF sequence                                                                                                                                                                                      |
| 16 #2 (meal moves stock)                       | `ing_01VEG` = V − 2                                                                                            | `prd_01R02` on hand at Main = before − 1 (no ingredients)                                                                                                                                            |
| 16 #4 (same-day void)                          | `ing_01CHICKEN` figures; recipe `availability.prepared` = 0                                                    | stock is checked on `prd_01R01` itself (R01 at Main goes down by the meal quantity and back on void); the exact prepared-queue interaction is defined in P1-08 / P1-07; no recipe availability check |
| 16 #6, #7 (attendance, roster), #1 (allowance) | —                                                                                                              | not built (404)                                                                                                                                                                                      |
| 16 #9                                          | Kasun `clockedIn` set                                                                                          | `clockedIn: null` (no attendance)                                                                                                                                                                    |
| 17 #1                                          | `channels.wholesale.invoices > 0`                                                                              | `channels.wholesale` all zero                                                                                                                                                                        |
| 17 #4                                          | `WHOLESALE` row named `'Van 1'`                                                                                | no wholesale / van row                                                                                                                                                                               |
| 17 #7–#9 (staff report)                        | —                                                                                                              | not built                                                                                                                                                                                            |
| 17 #12 (`GET /dashboard/locations`, owner)     | ids `[BAKERY, MAIN, STORE, VAN1]`                                                                              | ids `['loc_01BAKERY','loc_01MAIN','loc_01STORE']`                                                                                                                                                    |
| 18 seed header                                 | 4 active locations, 6 active devices, 7 active sign-ins                                                        | 3 locations, 5 devices, 6 sign-ins                                                                                                                                                                   |
| 18 #6                                          | 6 more locations (`X0`…`X5`) reach 10, then `X9` → `LIMIT_REACHED`                                             | **7** more (`X0`…`X6`) reach 10, then the next → `409 {reason:'LIMIT_REACHED', max:10}`                                                                                                              |
| 18 #17                                         | 24 tablets OK, the 25th → `LIMIT_REACHED`                                                                      | **25** tablets OK, the 26th → `{reason:'LIMIT_REACHED', limit:'devices', max:30}`                                                                                                                    |
| 18 #21                                         | `limits = [{locations,4,10},{devices,6,30},{users,7,50}]`                                                      | `[{locations,3,10},{devices,5,30},{users,6,50}]`; features `{KOT,true}`, `{ADVANCED_REPORTING,false}`, `{PURCHASING,false}` …                                                                        |

---

## Not in Phase 1

Seed sections of `../19-seed-data.md` not reproduced: §5.4 stock-only products and the `INGREDIENTS` category; §7.3 TRF-000001; §8.1 purchasing (suppliers SUP-001…005, PO-000001…006, GRN-000001/2); §8.2 recipes; §8.3 cooking movements of prepared items; §8.4 bakery formulas, plans PLN-000001…007, batches BAT-000001…015; §8.5 wholesale prices, routes, shops, WIN/COL/WRN documents and van stock; §8.6 shift templates, roster, attendance; location `loc_01VAN1`, user `rep@pilot.demo`, employee `emp_09`, device `dev_07`; scenario SCN-008.

## Open questions

1. SCN-004 / REC-005: the prepared-items queue screen is `RECIPES`-gated in the FE, so staff cannot see the resale queue in Phase 1 although RESALE dispositions create rows. Either accept (plates are simply used first by the next sale and expire after 4 h) or un-gate the screen in the FE and build `GET /prepared-items` — product owner to decide.
2. `rol_T1_FIELD_SALES` is seeded with no members. Drop it from the demo seed if the product owner prefers not to show a wholesale role in Settings.
