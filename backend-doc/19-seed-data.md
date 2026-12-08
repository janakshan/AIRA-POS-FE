# 19 — Seed Data (`prisma/seed.ts`)

> Depends on: `01`, `02`, `03`, `04`, `20` (schema). Read the module docs (05–18) for the table shapes referenced here.
> FE sources (the single source of truth for every value below): `fe-reference/mocks/db/seed.ts` (entry point `createSeed()`), `catalog-seed.ts`, `customer-seed.ts`, `customer-history-seed.ts`, `delivery-seed.ts`, `inventory-seed.ts`, `production-seed.ts`, `purchasing-seed.ts`, `recipe-seed.ts`, `report-history-seed.ts`, `staff-seed.ts`, `wholesale-seed.ts`, `index.ts`; scenarios in `fe-reference/mocks/config.ts` and `apps/web/src/features/dev-tools/lib/scenarios.ts`; dashboard simulation in `fe-reference/mocks/handlers/dashboard.ts`; wholesale balance helpers in `fe-reference/mocks/wholesale.ts`; totals in `fe-reference/utils/pos-totals.ts`.

---

## 1. Overview

### 1.1 Purpose

The FE runs against an in-browser MSW mock whose database is built by `createSeed()` (mock `DB_VERSION = 27`) and persisted to `localStorage` under `rbp.mock.db` (`index.ts`; `POST /dev/reset` re-seeds). The backend must ship **`prisma/seed.ts`** that reproduces this demo data in PostgreSQL, so that:

- the FE e2e tests (`apps/web/e2e/*`, e.g. `fixtures.ts` signs in as `owner@pilot.demo`) and the module acceptance tests in 02–18 run against the real API unchanged;
- demo logins, PINs, product codes, document numbers and the demo stories (SCN-001…009, §11) behave exactly as in the mock.

Every value in this doc is copied from the mock seed. Where the mock **computes** something at seed time, the computation is described instead of a value. Nothing here is invented; backend choices are marked _Decision for backend_.

### 1.2 Demo credentials

| Item                                              | Value                                                                                     |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Password of **every** demo user (`DEMO_PASSWORD`) | `demo1234`                                                                                |
| Employee PINs                                     | 4 digits, listed per employee in §2.7 (e.g. owner `1111`, manager `2222`, cashier `3333`) |

Hash both during seeding exactly as the runtime does (02): `passwordHash = argon2id(password)`, `pinHash = argon2id(pin)` (or the HMAC alternative if 02's _Decision for backend_ chose it). Plaintext never reaches the DB. PINs are unique per tenant among active employees (02 §5.8) — the seed satisfies this.

### 1.3 IDs are fixed — keep the mock ids

01 §10 says IDs are opaque ULIDs, but the **seed keeps the mock's readable ids verbatim** (`ten_01PILOT`, `loc_01MAIN`, `usr_01`, `tu_01`, `emp_01`, `dev_01`, `rol_T1_OWNER`, `cat_01RICE`, `prd_01R01`, `cus_01`, `sup_01`, `po_seed_1`, `shp_001`, `tbl_T1`, …). FE tests, scenario plans (`scenarios.ts` hard-codes `loc_01MAIN`, `loc_01VAN1`, `dev_01`, `prd_01K01` …), bookmarks and screenshots depend on them. Rows created at runtime get normal `<prefix>_<ulid>` ids. Generated history rows also use the mock's deterministic ids (`ord_hx_MAIN_12`, `aud_hx_57`, `stm_seed_123` …) so the seed can upsert them (§10).

### 1.4 Idempotency

- `prisma db seed` must be safe to run repeatedly: **upsert by primary key** for every fixed-id row (tenants, locations, roles, users, tenant users, employees, devices, catalog, settings, customers, suppliers, routes, shops, tables, …), `create`-only fields never overwritten except by `--reset`.
- History rows (orders, stock movements, audit events, attendance, shifts …) are generated **relative to "now"** (§9.1). Re-running on another day would shift them, so:
  - default run: generate history only if the demo tenant has none yet (e.g. `order ord_old_1` missing);
  - `--reset` (or env `SEED_RESET=1`): delete all transactional rows of the demo tenants (`ten_01PILOT`, `ten_02GROCERY`) and regenerate. This is the backend replacement for the mock's `POST /dev/reset` (mock-only `/dev/*` routes are **not** implemented — see 00).
- _Decision for backend:_ support `SEED_NOW=<ISO>` to pin "now" for deterministic CI runs.

### 1.5 Production seed vs demo seed

| Seed                                                                              | Contents                                                                                                                                                                                                                                                                                                                                                                  | When                                                                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Reference / production** (`seed.ts --prod`, or the tenant-provisioning service) | No tenants, no users. Templates applied **when a tenant is created**: role templates (§2.5), default reasons (04 §7), charge-type templates (§4.2 `CHARGE_TEMPLATES`), default POS settings (§4.1 `DEFAULT_POS`), the hidden per-tenant `INGREDIENTS` category (13 decision), payment methods (§4.3). Feature codes / permission codes are code constants (03), not rows. | Every environment                                                                         |
| **Demo** (`seed.ts`, default in dev/staging/CI)                                   | Everything in this document: 2 tenants, 5 locations, 9 logins, 10 employees, catalog, settings, customers, stock, purchasing, recipes, bakery, wholesale, HR, deliveries, 30 days of history.                                                                                                                                                                             | Dev, CI, demo/staging only. **Refuse** to run when `NODE_ENV=production` unless `--prod`. |

---

## 2. Identity & access

### 2.1 Tenants

| id              | code   | name                 | status | currency | defaultLanguage | languages          | timezone     | phone             | branding                                                   |
| --------------- | ------ | -------------------- | ------ | -------- | --------------- | ------------------ | ------------ | ----------------- | ---------------------------------------------------------- |
| `ten_01PILOT`   | `T001` | Pilot Foods & Bakery | ACTIVE | LKR      | en              | `['en','ta','si']` | Asia/Colombo | `+94 11 234 5678` | `{ logoText: 'PF' }`                                       |
| `ten_02GROCERY` | `T002` | Demo Grocery         | TRIAL  | LKR      | en              | `['en','si']`      | Asia/Colombo | —                 | `{ logoText: 'DG', primaryColor: 'oklch(0.56 0.15 155)' }` |

`taxRegNo` not set. Both tenants: `uiMode modern`, `allowStaffUiChoice false`, `palette semantic`, `modernTheme blue`, `sharedTables false`, `customerDisplay null` (= all on) — the column defaults. Below, **T1** = `ten_01PILOT`, **T2** = `ten_02GROCERY`.

### 2.2 Features (`TenantFeature`, codes in 03 §2)

| Tenant | Features                                                                                                                                                                         |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1     | `POS_RETAIL`, `POS_RESTAURANT`, `KOT`, `TABLE_MANAGEMENT`, `DELIVERY`, `INVENTORY`, `PURCHASING`, `RECIPES`, `BAKERY_PRODUCTION`, `WHOLESALE`, `FIELD_SALES`, `HR`, `ATTENDANCE` |
| T2     | `POS_RETAIL`, `INVENTORY`                                                                                                                                                        |

### 2.3 Limits (`TenantLimit`)

| Tenant | locations | devices | users |
| ------ | --------- | ------- | ----- |
| T1     | 10        | 30      | 50    |
| T2     | 1         | 2       | 5     |

### 2.4 Locations

| id             | tenant | code   | name            | type       | address                           | isActive |
| -------------- | ------ | ------ | --------------- | ---------- | --------------------------------- | -------- |
| `loc_01MAIN`   | T1     | `MAIN` | Main Restaurant | RESTAURANT | 42 Hospital Road                  | true     |
| `loc_01BAKERY` | T1     | `BAK`  | Bakery Outlet   | BAKERY     | 7 Market Street                   | true     |
| `loc_01STORE`  | T1     | `CST`  | Central Store   | WAREHOUSE  | 15 Industrial Lane                | true     |
| `loc_01VAN1`   | T1     | `VAN1` | Van 1           | VAN        | Field sales vehicle (WP CAB-1234) | true     |
| `loc_02TOWN`   | T2     | `TWN`  | Town Branch     | RETAIL     | 3 Station Road                    | true     |

Insert in this order (02 §5.6: the mock returns seed order).

### 2.5 Roles

Id pattern `rol_<T1|T2>_<CODE>`. Permission lists: see **03-access-control.md §4.1** (OWNER = all permissions; MANAGER = all except `settings.manage`; others listed there). `OWNER` has `locked: true`.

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
| `usr_08` | `rep@pilot.demo`       | Dinesh Kumar    | `tu_08`     | T1     | `rol_T1_FIELD_SALES`    | `[loc_01VAN1]`               | `emp_09`   | ACTIVE |
| `usr_09` | `rider@pilot.demo`     | Sameera Bandara | `tu_09`     | T1     | `rol_T1_DELIVERY_RIDER` | `[loc_01MAIN]`               | `emp_10`   | ACTIVE |

Each tenant user has exactly one role (`TenantUserRole`). `uiMode` not set. Emails stored lower-cased (already are).

### 2.7 Employees

`isActive = true` for all. Phone, `monthlyFoodAllowance` and `joinedAt` are set by the staff seed (§8.6) — included here for convenience.

| id       | tenant | code | fullName        | jobTitle        | PIN    | locationIds         | phone        | monthlyFoodAllowance | joinedAt      |
| -------- | ------ | ---- | --------------- | --------------- | ------ | ------------------- | ------------ | -------------------- | ------------- |
| `emp_01` | T1     | E001 | Nirmala Rajan   | Owner           | `1111` | MAIN, BAKERY, STORE | +94770000101 | 500000               | today − 380 d |
| `emp_02` | T1     | E002 | Suresh Kumar    | Manager         | `2222` | MAIN, BAKERY        | +94770000102 | 500000               | today − 360 d |
| `emp_03` | T1     | E003 | Fathima Rizvi   | Cashier         | `3333` | MAIN                | +94770000103 | 500000               | today − 340 d |
| `emp_04` | T1     | E004 | Kasun Perera    | Waiter          | `4444` | MAIN                | +94770000104 | 500000               | today − 320 d |
| `emp_05` | T1     | E005 | Arun Selvam     | Head Chef       | `5555` | MAIN                | +94770000105 | 500000               | today − 300 d |
| `emp_06` | T1     | E006 | Priya Nathan    | Cashier         | `6666` | BAKERY              | +94770000106 | 500000               | today − 280 d |
| `emp_07` | T2     | E001 | Dilani Fernando | Owner           | `1111` | TOWN                | —            | —                    | —             |
| `emp_08` | T2     | E002 | Ravi Shankar    | Cashier         | `2222` | TOWN                | —            | —                    | —             |
| `emp_09` | T1     | E007 | Dinesh Kumar    | Field Sales Rep | `7777` | VAN1                | +94770000109 | 500000               | today − 220 d |
| `emp_10` | T1     | E008 | Sameera Bandara | Delivery Rider  | `8888` | MAIN                | +94770000110 | 500000               | today − 200 d |

(`MAIN` = `loc_01MAIN`, `BAKERY` = `loc_01BAKERY`, `STORE` = `loc_01STORE`, `VAN1` = `loc_01VAN1`, `TOWN` = `loc_02TOWN`.) `joinedAt` = local date (`YYYY-MM-DD`) of `today − (400 − n × 20)` days where `n` = numeric part of the id (`emp_01` → 1). `emp_06` (Priya) has no login. Employee permissions come from the linked tenant user's roles (03); employees without a login (Priya) have none.

### 2.8 Devices

All `isActive = true`, already paired. The mock keeps an activation code per device (`String(482913 + i × 7919).slice(-6)`, `i` = index in this list) with `paired: true`; store it if the device-pairing model (18, SET-005) has such a column.

| id       | tenant | location       | name              | type            | activation code |
| -------- | ------ | -------------- | ----------------- | --------------- | --------------- |
| `dev_01` | T1     | `loc_01MAIN`   | Counter POS 1     | POS_TERMINAL    | 482913          |
| `dev_02` | T1     | `loc_01MAIN`   | Waiter Tablet 1   | TABLET          | 490832          |
| `dev_03` | T1     | `loc_01MAIN`   | Kitchen Display   | KITCHEN_DISPLAY | 498751          |
| `dev_04` | T1     | `loc_01BAKERY` | Bakery POS        | POS_TERMINAL    | 506670          |
| `dev_05` | T1     | `loc_01STORE`  | Store Back Office | BACK_OFFICE     | 514589          |
| `dev_06` | T2     | `loc_02TOWN`   | Grocery POS 1     | POS_TERMINAL    | 522508          |
| `dev_07` | T1     | `loc_01VAN1`   | Van Tablet        | TABLET          | 530427          |

### 2.9 Empty at seed time

PIN failures / locks (`PinLock`), employee verifications, refresh tokens, KOTs, Quick Pad layouts (`quickPadLayouts: []` — locations use default order), customer payments, stock adjustments other than ADJ-000001 (§7.3) and ADJ-000002 (§8.4), `orderSequences` for POS invoices (see §10.2).

---

## 3. Reasons

Seed the 32 default reasons of **04-audit-and-reasons.md §7** for **both** tenants (same list, `OTHER` has `requiresComment: true`, `MANAGER_INSTRUCTION` and `OTHER` apply to every action). Keep the list order as `sortOrder`.

---

## 4. POS configuration

### 4.1 POS settings per location (`PosSettings`)

| location       | serviceChargeBps | taxRateBps | taxLabel | maxDiscountBps | returnWindowDays | receiptFooter                | receiptPrinter  |
| -------------- | ---------------- | ---------- | -------- | -------------- | ---------------- | ---------------------------- | --------------- |
| `loc_01MAIN`   | 1000             | 1800       | VAT      | 5000           | 30               | Thank you! Come again.       | Receipt Printer |
| `loc_01BAKERY` | 0                | 1800       | VAT      | 5000           | 30               | Thank you! Come again.       | Counter Receipt |
| `loc_01STORE`  | 0                | 1800       | VAT      | 5000           | 30               | Thank you! Come again.       | Receipt Printer |
| `loc_01VAN1`   | 0                | 1800       | VAT      | **0**          | 30               | Thank you for your business. | Receipt Printer |
| `loc_02TOWN`   | 0                | 1800       | VAT      | 5000           | 30               | Thank you! Come again.       | Receipt Printer |

Default for a location without a row (`DEFAULT_POS`, `handlers/settings.ts`, used by the production seed / location create): `serviceChargeBps 0, taxRateBps 0, taxLabel 'Tax', maxDiscountBps 5000, returnWindowDays 30, receiptFooter 'Thank you!', receiptPrinter 'Receipt Printer'`.

### 4.2 Charge types per location (`ChargeType`, POS-005)

`defaultValue`: bps for PERCENT, minor units for FIXED, `null` = staff enter it.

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

`loc_01VAN1` has **no** charge types. Templates for codes not offered at a location (`CHARGE_TEMPLATES` in `handlers/settings.ts`; production seed): SERVICE PERCENT 1000 automatic; DELIVERY FIXED 25000; PACKAGING FIXED 5000; OTHER FIXED null.

### 4.3 Payment methods (per tenant, SET-006)

Both T1 and T2: `CASH`, `CARD`, `BANK_TRANSFER`, `CREDIT` — all `enabled: true`, in that order.

### 4.4 Promotions (per tenant, POS-004)

`value`: minor units for FIXED, bps for PERCENT.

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

Printers are simulated names, not rows: the receipt printer is `PosSettings.receiptPrinter` (§4.1) and the KOT printers are `KitchenStation.printerName`. `GET /settings/printers/:locationId` = `{ locationId, receiptPrinter, stations[] }` (18).

### 4.6 Restaurant tables (REST-001)

All tenant T1, location `loc_01MAIN`. State is derived from open orders; no dine-in order is open at seed time, so all tables start FREE.

| ids                 | names          | area    | seats |
| ------------------- | -------------- | ------- | ----- |
| `tbl_T1` … `tbl_T4` | T1, T2, T3, T4 | Indoor  | 2     |
| `tbl_T5` … `tbl_T8` | T5, T6, T7, T8 | Indoor  | 4     |
| `tbl_O1` … `tbl_O4` | O1, O2, O3, O4 | Outdoor | 4     |
| `tbl_B1` … `tbl_B3` | B1, B2, B3     | Bar     | 2     |

Insert in that order (T1…T8, O1…O4, B1…B3) — 15 tables.

---

## 5. Catalog

All catalog rows: `createdAt = updatedAt = 2026-09-01T00:00:00.000Z`, `imageUrl = null`, `isActive = true` unless stated. `nameTranslations` = `{ ta, si }` where listed, otherwise `{}`.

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

**Ingredients category.** Ingredient products (§5.4) reference `categoryId = 'cat_01INGREDIENTS'`, which the mock never creates as a category row. Per 13's decision, seed a hidden system category per tenant: for T1 use id **`cat_01INGREDIENTS`**, code `INGREDIENTS`, name `Ingredients`, hidden from POS/category lists (mark as system per 05/13). For T2 create it too (runtime id).

### 5.2 Products — tenant T1 (82 sellable items)

Common: `kind` = ITEM (the mock leaves it unset), `showOnQuickPad = true`, `basePrice` in minor units LKR. `stockUnit` is assigned by the inventory seed from the category: `portion` for RICE/FRIED/BIRIYANI/KOTTU/NOODLES/SOUPS/DEVILLED/DESSERTS, otherwise `pcs`.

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

### 5.4 Stock-only products (ingredients and bakery raw materials, tenant T1)

Created by `recipe-seed.ts` (`seedRecipes`) and `production-seed.ts` (`seedProductionMaterials`). Common: `kind = 'INGREDIENT'`, `categoryId = 'cat_01INGREDIENTS'`, `basePrice = 0`, `taxMode = INCLUSIVE`, `barcodes = []`, `showOnQuickPad = false`, `nameTranslations = {}`, `createdAt = updatedAt = 2026-01-01T00:00:00.000Z`. No location-product rows (they are not sold).

| id              | code | name         | stockUnit | portion `{ description, grams, perPack? }`     | used by                                   |
| --------------- | ---- | ------------ | --------- | ---------------------------------------------- | ----------------------------------------- |
| `ing_01CHICKEN` | I01  | Chicken      | portion   | `150 g boneless, curry cut`, 150, perPack 6    | recipes (Main)                            |
| `ing_01RICE`    | I02  | Rice         | portion   | `100 g raw samba (one plate)`, 100, perPack 50 | recipes (Main)                            |
| `ing_01VEG`     | I03  | Vegetables   | portion   | `120 g mixed curry vegetables`, 120            | recipes (Main)                            |
| `ing_01EGG`     | I04  | Egg          | pcs       | `1 large egg`, 55, perPack 30                  | recipes (Main) + bakery formulas (Bakery) |
| `ing_01FLOUR`   | M01  | Wheat Flour  | pack      | `1 kg bag`, 1000                               | bakery                                    |
| `ing_01SUGAR`   | M02  | Sugar        | pack      | `1 kg pack`, 1000                              | bakery                                    |
| `ing_01BUTTER`  | M03  | Butter       | pack      | `250 g block`, 250                             | bakery                                    |
| `ing_01YEAST`   | M04  | Yeast        | pcs       | `10 g sachet`, 10                              | bakery                                    |
| `ing_01COCOA`   | M05  | Cocoa Powder | pack      | `250 g pack`, 250                              | bakery                                    |

Note T1 product codes `M01`/`M02` (raw materials) coincide with T2's `M01`/`M02` (milk/curd) — fine, codes are unique **per tenant**.

### 5.5 Location products (`LocationProduct`)

Common defaults: `enabled = true`, `isAvailable = true`, `priceOverride = null`, `stockNote` unset, `quickPadOrder` = 1-based position in the list, `stationId` per §5.2 at Main and `null` elsewhere, `serviceCharge = (locationId === 'loc_01MAIN')`.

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

`loc_01STORE` and `loc_01VAN1` have **no** location-product rows (they hold stock only; the van sells at wholesale prices, §8.5).

---

## 6. Customers

### 6.1 Customers (CUS-001…005)

Common: `createdAt = updatedAt = 2026-09-01T00:00:00.000Z`; `type` default `RETAIL`; phones E.164, first phone `primary: true`, additional phones `primary: false, label: 'Home'`; `outstanding` in minor units (stored, mutated by credit sales/payments). `lastOrderAt` and `deliveryAddress` are later updated by §6.3 and §8.7 — final values shown.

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

Seeded `lastOrderAt` before history: `cus_01` `2026-09-20T07:30:00.000Z`, `cus_02` `2026-09-24T12:10:00.000Z`, others null; history replaces it when a history sale is later (string compare). Delivery orders (§8.7) set `deliveryAddress` only if not already set (`??=`); customer history sets it unconditionally for delivery sales. Same phone `+94771234567` exists in both tenants (cross-tenant isolation demo).

### 6.2 Opening balances ("brought forward", CUS-005)

Computed after §6.3: for every customer, `history = Σ total of its CREDIT history sales`; if `outstanding < history` raise `outstanding` to `history`; `opening = outstanding − history`; if `opening > 0` store `{ amount: opening, at: now − 30 d at 08:15 local }`.

| customer      | outstanding | credit history            | opening balance |
| ------------- | ----------- | ------------------------- | --------------- |
| `cus_01`      | 250000      | 0                         | 250000          |
| `cus_04`      | 85000       | 0                         | 85000           |
| `cus_09`      | 1875000     | 660000 + 495000 = 1155000 | 720000          |
| `cus_21` (T2) | 120000      | 0                         | 120000          |

### 6.3 Customer history sales (`customer-history-seed.ts`)

Seven PAID orders, run **first** (so `db.orders` is empty and `index` = 1…7). For each: `id = ord_old_<index>`, `number = OLD-<MAIN|BAK>-<index padded to 4>`, `at = now − days` at **12:15 local**, `createdAt = paidAt = at`, `createdBy = 'Fathima Rizvi'`, `deviceId = openedByDeviceId = null`, `type` = given or `TAKEAWAY` at Main / `RETAIL` at Bakery, `table = { id: 'tbl_T2', name: 'T2' }` for DINE_IN else null. Lines `oln_old_<n>` (n running 1…), `sentQuantity = quantity`, `unitPrice = location priceOverride ?? basePrice`, `serviceCharge = location row's serviceCharge` (true at Main even for takeaway), `taxMode` from product. Totals via `computeTotals` (07) with the location's POS settings, no adjustments. One payment `pay_old_<index>` `{ method, amount: total, status: CAPTURED, kind: SALE, createdAt: at, createdBy: 'Fathima Rizvi' }`. Delivery sale: `delivery = { address, phone: first phone, status: 'DELIVERED' }`. `customer = { id, name, phone: primary }`.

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

---

## 7. Inventory (INV-*)

### 7.1 Stock settings (minimum levels) and final on-hand targets

The ledger is the only stock store: on hand = Σ movements per (product, location) (11). The seed writes an `OPENING` movement per (product, location) dated **now − 30 d at 07:00** (raw materials: same; van: now − 15 d at 06:00) whose quantity is chosen so that, after every seeded movement, the on-hand lands on the target below. `minStock` rows go in the stock-settings table keyed `(productId, locationId)`.

| location  | product(s)                                                                       | final on hand                                                                            | minStock                |
| --------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------- |
| MAIN      | every enabled, non-recipe product (all §5.2 items except R01, R02, R04), default | 60; **80** for `cat_01SHORT`                                                             | 10                      |
| MAIN      | `prd_01R03` Fish Rice & Curry                                                    | **3** (LOW)                                                                              | **5**                   |
| MAIN      | `prd_01S05` Egg Pastry                                                           | **2** (LOW)                                                                              | **10**                  |
| MAIN      | `prd_01S02` Vegetable Roti                                                       | **0** (OUT)                                                                              | **20**                  |
| MAIN      | `prd_01S03` Chicken Roll                                                         | 80 + 60 received (GRN-000002) = 140                                                      | 10                      |
| MAIN      | `prd_01S04` Fish Cutlet                                                          | 80 + 20 received (GRN-000002) = 100                                                      | 10                      |
| MAIN      | R01 / R02 / R04 (recipe dishes)                                                  | no stock row, no minStock (sales consume ingredients)                                    | —                       |
| MAIN      | `ing_01CHICKEN` / `ing_01RICE` / `ing_01VEG` / `ing_01EGG`                       | 35 / 60 / 40 / 30                                                                        | 20 / 30 / 15 / 12       |
| BAKERY    | every enabled product (20), default                                              | 60; 80 for S01/S07/S10/S11                                                               | 10                      |
| BAKERY    | `prd_01B03` Sandwich Bread                                                       | **24** (LOW) = opening 10 (+history sold, none) + 20 transfer − 6 expired                | **30**                  |
| BAKERY    | `prd_01B01` / `prd_01B02` cakes                                                  | ≥ 60 — see §8.4 (openings lowered by what was baked, never below what keeps history ≥ 0) | 10                      |
| BAKERY    | `ing_01FLOUR` / `SUGAR` / `BUTTER` / `YEAST` / `COCOA` / `ing_01EGG`             | 18 / 12 / 14 / 10 / 4 / 36                                                               | 10 / 5 / 6 / 4 / 2 / 24 |
| STORE     | `prd_01B01`                                                                      | 40 + 24 (GRN-000001) = 64                                                                | 20                      |
| STORE     | `prd_01B02`                                                                      | 40 + 36 (GRN-000001) = 76                                                                | 20                      |
| STORE     | `prd_01B03`                                                                      | 80 − 20 (TRF-000001) = 60                                                                | 20                      |
| STORE     | `prd_01S01` / `prd_01S03`                                                        | 100 / 100                                                                                | 20                      |
| VAN1      | B01 / B02 / B03 / S01 / S03                                                      | 24 / 24 / 40 / 80 / 50 ("a day's load")                                                  | none set                |
| TOWN (T2) | M01 / M02 / G01 / G02                                                            | 40 each                                                                                  | 8                       |

Stock units: as §5.2/§5.4; T2 items `pack`.

### 7.2 How the mock gets there (port this rule)

The mock builds the ledger in several passes (`inventory-seed.ts`, then each later module "tops up" the openings and re-runs `balanceAfter`). The equivalent single rule for the backend:

1. Generate every **non-opening** movement first (history sales §9, customer history §6.3, transfer/adjustment §7.3, purchases §8.1, prepared-item cooking §8.3, production §8.4, wholesale §8.5, deliveries §8.7, staff meals §8.6).
2. For each (product, location) with a target in §7.1: `opening = max(0, target − Σ(non-opening movements))` (the §7.1 targets already include the purchase receipts, so they are simply part of Σ). Then raise the opening if needed so the running balance never goes below 0 (the mock does this explicitly for the Bakery production items, §8.4; elsewhere it never triggers). Skip the opening movement if its quantity ≤ 0.
3. Sort all movements by `at` and compute `balanceAfter` as the running sum per (tenant, product, location).

Movement fields: `reference` for openings = `{ kind: 'OPENING', id: null, number: 'Opening stock' }`, `createdBy = 'Nirmala Rajan'`. Sales: type `SALE`, `quantity = −qty`, `reference = { kind: 'ORDER', id, number }`, `at = paidAt ?? createdAt`, `createdBy = order.createdBy`. Lines with quantity 0 (taken off before paying) move nothing. Only orders with status **PAID** are on the ledger (VOIDED / CANCELLED are not; returns in history are **not** restocked — goods disposed). A sold product that has an active **recipe** posts `PRODUCTION_CONSUMPTION` of each ingredient (`−qty × recipeQty`, note `<line name> ×<qty>`) instead of a SALE.

Mock movement id prefixes (keep for upsert, optional): `stm_seed_<n>` (inventory), `stm_pur_<n>`, `stm_rec_<n>`, `stm_prd_<n>`, `stm_who_<n>`, `stm_sml_<n>`, `stm_del_<orderNo>_<productId>`.

### 7.3 Seeded transfer and adjustment

| doc        | id           | details                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TRF-000001 | `trf_seed_1` | Central Store → Bakery, `prd_01B03` × 20, status RECEIVED. Dispatched now − 10 d 06:00 by Nirmala Rajan (`TRANSFER_OUT −20` at STORE), received now − 10 d 09:00 by Suresh Kumar (`TRANSFER_IN +20` at BAKERY). Line `{ productId, code: 'B03', name, unit: 'pcs', quantity: 20, receivedQuantity: 20 }`. Reference `{ kind: 'TRANSFER', id: 'trf_seed_1', number: 'TRF-000001' }`. |
| ADJ-000001 | `adj_seed_1` | Bakery, `prd_01B03`, kind WASTAGE, quantity 6, before 30, after 24, reason `{ code: 'EXPIRED', label: 'Expired' }`, approvedBy/createdBy Suresh Kumar, at now − 4 d 17:00. Movement `WASTAGE −6` with the reason; reference `{ kind: 'ADJUSTMENT', id: 'adj_seed_1', number: 'ADJ-000001' }`; `movementId` = that movement.                                                         |

ADJ-000002 is in §8.4.

---

## 8. Back-office modules

### 8.1 Purchasing (PUR-*, `purchasing-seed.ts`)

**Suppliers** (T1; `code = SUP-<3 digits>`; `createdAt = updatedAt = now − 90 d 09:00` unless noted; derived summary fields not stored):

| id       | code    | name                            | contactName      | phone        | email                | address                      | paymentTermsDays | isActive  | note                                                                          |
| -------- | ------- | ------------------------------- | ---------------- | ------------ | -------------------- | ---------------------------- | ---------------- | --------- | ----------------------------------------------------------------------------- |
| `sup_01` | SUP-001 | Perera & Sons Bakery Supplies   | Chaminda Perera  | +94112734561 | orders@pererasons.lk | No. 45, Galle Road, Dehiwala | 14               | true      | Delivers before 7 am. Bread and cake slices.                                  |
| `sup_02` | SUP-002 | Galle Road Short Eats (Pvt) Ltd | Mohamed Nazeer   | +94777123456 | sales@grshorteats.lk | 212 Galle Road, Wellawatte   | 7                | true      |                                                                               |
| `sup_03` | SUP-003 | Lanka Fresh Poultry             | Ruwan Jayasinghe | +94712233445 |                      |                              | 0                | true      | Chicken and eggs. Cash on delivery.                                           |
| `sup_04` | SUP-004 | Ceylon Tea Traders              | Kavitha Raj      | +94812224466 | kavitha@ceylontea.lk | Peradeniya Road, Kandy       | 30               | true      |                                                                               |
| `sup_05` | SUP-005 | Colombo Packaging Co.           | Asanka Silva     | +94115556677 |                      |                              | 30               | **false** | No longer used — boxes now come with the short eats. (`updatedAt` now − 20 d) |

**Purchase orders** (`id = po_seed_<n>`, `number = PO-<6 digits>`; `unitCost` minor units; `total = Σ qty × unitCost`; `createdAt = now − createdDaysAgo` at 10:00; `orderedAt` = same day 11:00 unless DRAFT; `createdBy` Nirmala Rajan unless stated; `expectedDate` local `YYYY-MM-DD` relative to today; line fields `productName/productCode/unit` copied from the product):

| number    | supplier | location | status             | created | lines (product qty @ unitCost, received)         | total   | other                                                                                                                            |
| --------- | -------- | -------- | ------------------ | ------- | ------------------------------------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| PO-000001 | sup_01   | STORE    | RECEIVED           | −12 d   | B01 24 @ 24000 (rcv 24); B02 36 @ 16000 (rcv 36) | 1152000 | expected today − 9; receiptIds `[grn_seed_1]`                                                                                    |
| PO-000002 | sup_02   | MAIN     | CANCELLED          | −7 d    | S01 40 @ 7500                                    | 300000  | expected −5; cancelledBy Nirmala Rajan at now − 6 d 15:00; cancelReason `Raised twice — the fish buns are on the standing order` |
| PO-000003 | sup_02   | MAIN     | PARTIALLY_RECEIVED | −5 d    | S03 60 @ 9500 (rcv 60); S04 50 @ 4500 (rcv 20)   | 795000  | expected −3; createdBy Suresh Kumar; note `Cutlets short — balance promised next delivery`; receiptIds `[grn_seed_2]`            |
| PO-000004 | sup_02   | MAIN     | ORDERED            | −3 d    | S05 40 @ 8000; S02 50 @ 5500                     | 595000  | expected −1 (**overdue**); createdBy Suresh Kumar                                                                                |
| PO-000005 | sup_01   | BAKERY   | ORDERED            | −1 d    | B03 60 @ 15000                                   | 900000  | expected +1; createdBy Suresh Kumar                                                                                              |
| PO-000006 | sup_01   | STORE    | DRAFT              | today   | B03 100 @ 15000; B01 20 @ 24000                  | 1980000 | expected +4; note `Weekend stock for the outlets`; no orderedAt                                                                  |

**Goods receipts** (PURCHASE movements `+receivedQuantity` at the PO's location, reference `{ kind: 'GOODS_RECEIPT', id, number }`, note `<PO number> · <supplier name>`, `createdBy` = receivedBy; GRN line `balanceAfter` = the movement's running balance):

| id           | number     | PO        | received at / by               | lines          | total   | supplierInvoiceRef | note             |
| ------------ | ---------- | --------- | ------------------------------ | -------------- | ------- | ------------------ | ---------------- |
| `grn_seed_1` | GRN-000001 | PO-000001 | now − 9 d 07:00, Nirmala Rajan | B01 24, B02 36 | 1152000 | PSB/INV/4471       |                  |
| `grn_seed_2` | GRN-000002 | PO-000003 | now − 3 d 08:00, Suresh Kumar  | S03 60, S04 20 | 660000  | GRS-10982          | 30 cutlets short |

### 8.2 Recipes (REC-002/003)

T1, Main. `isActive = true`, `updatedAt = 2026-01-01T00:00:00.000Z`, `updatedBy = 'Nirmala Rajan'`. See 13 for the model.

| dish                               | lines (ingredient × qty per plate)         | note                           |
| ---------------------------------- | ------------------------------------------ | ------------------------------ |
| `prd_01R01` Chicken Rice & Curry   | ing_01RICE 1, ing_01CHICKEN 1, ing_01VEG 1 | One chicken portion per plate. |
| `prd_01R04` Egg Fried Rice         | ing_01RICE 1, ing_01EGG 2, ing_01VEG 1     |                                |
| `prd_01R02` Vegetable Rice & Curry | ing_01RICE 1, ing_01VEG 2                  |                                |

### 8.3 Prepared items (REC-005, SCN-004)

All T1, `loc_01MAIN`, `productName` copied from product. Times relative to now.

| id            | product   | qty | remaining | source                                            | status                        | preparedAt / by         | expiresAt  | uses / disposal                                                                                                                                                                                                      | note                            |
| ------------- | --------- | --- | --------- | ------------------------------------------------- | ----------------------------- | ----------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `prep_seed_1` | prd_01R01 | 1   | 1         | `{ kind: 'KOT_CANCEL', orderNumber: 'Table T4' }` | AVAILABLE                     | now − 1 h, Suresh Kumar | now + 3 h  | `[]`                                                                                                                                                                                                                 | Guest left before it was served |
| `prep_seed_2` | prd_01R04 | 1   | 1         | `{ kind: 'KOT_CANCEL', orderNumber: 'Table O2' }` | AVAILABLE (→ EXPIRED derived) | now − 6 h, Suresh Kumar | now − 2 h  | `[]`                                                                                                                                                                                                                 |                                 |
| `prep_seed_3` | prd_01R01 | 2   | 0         | `{ kind: 'MANUAL' }`                              | DISPOSED                      | now − 26 h, Arun Selvam | now − 22 h | uses `[{ orderId: '', orderNumber: 'Walk-in', quantity: 1, at: now − 25 h }]`; disposal `{ outcome: 'STAFF_MEAL', reason: 'End of lunch, given to kitchen staff', quantity: 1, by: 'Suresh Kumar', at: now − 22 h }` | Made extra for the lunch rush   |

Cooking each entry consumed its recipe: `PRODUCTION_CONSUMPTION −recipeQty × quantity` per ingredient at Main, at `preparedAt`, reference `{ kind: 'KOT_CANCEL' | 'ADJUSTMENT', id: null, number: orderNumber ?? 'Prepared queue' }`, note `<dish> ×<qty> cooked, kept for resale` / `made extra`, createdBy preparedBy. Openings are topped up by the same amounts (§7.2 rule handles it).

### 8.4 Bakery production (BAK-*, `production-seed.ts`)

**Formulas** (one batch run; T1):

| product                          | yieldQuantity | lines                                       |
| -------------------------------- | ------------- | ------------------------------------------- |
| `prd_01B03` Sandwich Bread       | 20            | FLOUR 10, SUGAR 1, BUTTER 2, YEAST 4        |
| `prd_01B02` Butter Cake Slice    | 24            | FLOUR 2, SUGAR 3, BUTTER 4, EGG 12          |
| `prd_01B01` Chocolate Cake Slice | 24            | FLOUR 2, SUGAR 3, BUTTER 4, EGG 12, COCOA 1 |

(`ing_01` prefix omitted.) No `updatedAt/updatedBy` on seeded formulas.

**Plans and batches** at `loc_01BAKERY`, baker = Suresh Kumar. One plan per day for days 6…1 ago and today, numbered in that order:

| plan id      | number     | planDate  | status      | batches (number · product · runs · planned · status · good/rejected · reason)                                             |
| ------------ | ---------- | --------- | ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `pln_seed_6` | PLN-000001 | today − 6 | COMPLETED   | BAT-000001 B02 1·24 COMPLETED 24/0; BAT-000002 B01 1·24 COMPLETED 23/1 UNDERBAKED                                         |
| `pln_seed_5` | PLN-000002 | today − 5 | COMPLETED   | BAT-000003 B02 23/1 BURNT; BAT-000004 B01 24/0                                                                            |
| `pln_seed_4` | PLN-000003 | today − 4 | COMPLETED   | BAT-000005 B02 24/0; BAT-000006 B01 22/2 UNDERBAKED                                                                       |
| `pln_seed_3` | PLN-000004 | today − 3 | COMPLETED   | BAT-000007 B02 24/0; BAT-000008 B01 24/0                                                                                  |
| `pln_seed_2` | PLN-000005 | today − 2 | COMPLETED   | BAT-000009 B02 22/2 BURNT; BAT-000010 B01 23/1 UNDERBAKED                                                                 |
| `pln_seed_1` | PLN-000006 | today − 1 | COMPLETED   | BAT-000011 B02 24/0; BAT-000012 B01 23/1 UNDERBAKED                                                                       |
| `pln_seed_0` | PLN-000007 | today     | IN_PROGRESS | BAT-000013 B02 1·24 COMPLETED 22/2 BURNT; BAT-000014 B01 1·24 IN_PROGRESS; BAT-000015 B03 **2 runs · planned 40** PLANNED |

- Batch id `bat_seed_<daysAgo>_<productCode>` (e.g. `bat_seed_6_B02`, `bat_seed_0_B03`). `expectedQuantity = runs × yield`. Reasons: BURNT = `{ code: 'BURNT', label: 'Burnt / over-baked' }`, UNDERBAKED = `{ code: 'UNDERBAKED', label: 'Under-baked' }`.
- Times: history butter start day 05:00, end 07:00; chocolate start 06:00, end 08:30. Today: butter start now − 3 h, end now − 1 h; chocolate start now − 30 min; bread not started.
- `consumption[]` per formula line: `plannedQuantity = qty × runs`; `actualQuantity` = same when started, else null. `startedAt/startedBy` when started, `completedAt/completedBy` when completed.
- Plan: `lines[]` = one per batch `{ productId, productName, productCode, unit, plannedQuantity, runs, expectedQuantity, batchId }`; `createdAt = confirmedAt = (planDate − 1 day) at 16:00`, `createdBy = confirmedBy = Suresh Kumar`. Status: all batches COMPLETED → COMPLETED; any not PLANNED → IN_PROGRESS; else CONFIRMED.
- Ledger (reference `{ kind: 'PRODUCTION_BATCH', id, number }`, createdBy Suresh Kumar, location BAKERY): at start, `PRODUCTION_CONSUMPTION −actual` per ingredient (note `<product> ×<runs> run`); at completion, `PRODUCTION_OUTPUT +(good + rejected)` then `WASTAGE −rejected` with the reject reason.
- Today's bread plan needs 20 flour with 18 on hand → BAK-001 shows a shortage. Bread stays at 24 (LOW) until a bread batch completes.

**ADJ-000002** (`adj_seed_2`): `prd_01B01` WASTAGE 3 at Bakery, now − 2 d 19:00, reason `EXPIRED`, approvedBy/createdBy Suresh Kumar, movement note `End of day, past sell-by`, reference `{ kind: 'ADJUSTMENT', id: 'adj_seed_2', number: 'ADJ-000002' }`; `before = balanceAfter + 3`, `after = balanceAfter` of that movement.

**Openings at the Bakery**: raw materials (incl. Egg at Bakery) = target (§7.1) + everything baking consumed, at now − 30 d 07:00, createdBy Nirmala Rajan; cakes B01/B02: the inventory opening is lowered by the net production movements (output − rejects − write-off), clamped at 0; then for every touched product, if the running balance ever dips below 0 the opening is raised by that dip.

### 8.5 Wholesale (WHO-*, SCN-008, `wholesale-seed.ts`)

Rep = Dinesh Kumar (`emp_09`, `rep@pilot.demo`), van `loc_01VAN1`.

**Wholesale prices** (T1, minor units, VAT inclusive): `prd_01B01` 29000, `prd_01B02` 20000, `prd_01B03` 18000, `prd_01S01` 9500, `prd_01S03` 12000.

**Routes** (`days` = JS weekday numbers, 0 = Sunday):

| id      | code | name                    | days                             | vanLocationId | repName      |
| ------- | ---- | ----------------------- | -------------------------------- | ------------- | ------------ |
| `rte_A` | RT-A | Route A — Town & Market | `[1,3,5,0]` (Mon, Wed, Fri, Sun) | loc_01VAN1    | Dinesh Kumar |
| `rte_B` | RT-B | Route B — Coast         | `[2,4,6]` (Tue, Thu, Sat)        | loc_01VAN1    | Dinesh Kumar |

**Shops** (`id = shp_<3 digits>`, `phones = [{ number, primary: true }]`, `isActive = true`, `createdAt = now − 30 d 09:00`, `creditLimit` minor units, `stopOrder` = position within its route; `openingAt` = opening date or `createdAt`):

| id        | code    | name                  | ownerName         | phone        | address                     | area   | route | stop | creditLimit | terms (days) | openingBalance             | notes                                            |
| --------- | ------- | --------------------- | ----------------- | ------------ | --------------------------- | ------ | ----- | ---- | ----------- | ------------ | -------------------------- | ------------------------------------------------ |
| `shp_001` | SHP-001 | Lakshmi Stores        | Lakshmi Devi      | +94771100101 | 12 Temple Road              | Town   | rte_A | 1    | 2500000     | 14           | 0                          | Takes bread daily; pays on Fridays.              |
| `shp_002` | SHP-002 | Perera Grocery        | Sunil Perera      | +94771100102 | 88 Main Street              | Town   | rte_A | 2    | 3000000     | 14           | 0                          |                                                  |
| `shp_003` | SHP-003 | Hill Street Mini Mart | Anton Fernando    | +94771100103 | 4 Hill Street               | Town   | rte_A | 3    | 1500000     | 14           | 400000 at now − 20 d 09:00 |                                                  |
| `shp_004` | SHP-004 | Fathima Tea Kade      | Fathima Nazeer    | +94771100104 | Bus stand, Market Road      | Market | rte_A | 4    | 1000000     | 7            | 0                          |                                                  |
| `shp_005` | SHP-005 | Coast Bakery Corner   | Ruwan Silva       | +94771100105 | 3 Beach Road                | Coast  | rte_B | 1    | 2500000     | 14           | 0                          |                                                  |
| `shp_006` | SHP-006 | Sea View Stores       | Mohamed Rizan     | +94771100106 | 21 Harbour Lane             | Coast  | rte_B | 2    | 2000000     | 7            | 0                          | Overdue — collect before selling more on credit. |
| `shp_007` | SHP-007 | Nimal Traders         | Nimal Jayasinghe  | +94771100107 | 67 Station Road             | Coast  | rte_B | 3    | 1500000     | 14           | 0                          |                                                  |
| `shp_008` | SHP-008 | Station Canteen       | Kamala Wijesinghe | +94771100108 | Railway station, Platform 1 | Coast  | rte_B | 4    | 1200000     | 7            | 0                          |                                                  |

**Documents.** Events are processed oldest first; on the same day: invoices, then collections, then returns (stable within a kind). Times: invoice `dayAt(daysAgo, 9 + stopOrder, 15)`, collection `…:30`, return `…:45`. Invoice: `unitPrice` = wholesale price, `lineTotal = unitPrice × qty`, `returnedQuantity` 0 (later +returns), `total = Σ lineTotal`, `tax = round(total × 1800 / 11800)` (VAT included), `taxLabel 'VAT'`, `taxRateBps 1800`, `paidNow = { method, amount }` if paid (paid = min(total, paid)) else null, `credit = total − paid`, `dueDate = local date of (at + terms days)`, `creditWarning false`, `balanceBefore` = shop outstanding before, `balanceAfter = before + credit`, `shares []`, `prints [{ at, by: REP }]`, `shopPhone` = first phone, `routeId` = shop route, `locationId` = van, `createdBy` = rep. Ledger: `SALE −qty` at the van per line (note = shop name), reference `{ kind: 'WHOLESALE_INVOICE', id, number }`.

| #   | id            | number     | shop    | days ago | lines                  | total   | paid now     | credit  | balance before → after | tax    |
| --- | ------------- | ---------- | ------- | -------- | ---------------------- | ------- | ------------ | ------- | ---------------------- | ------ |
| 1   | `win_seed_1`  | WIN-000001 | SHP-006 | 13       | B03 30, S01 40         | 920000  | —            | 920000  | 0 → 920000             | 140339 |
| 2   | `win_seed_2`  | WIN-000002 | SHP-001 | 12       | B03 20, S01 50         | 835000  | —            | 835000  | 0 → 835000             | 127373 |
| 3   | `win_seed_3`  | WIN-000003 | SHP-006 | 11       | B03 20, S03 20         | 600000  | CASH 100000  | 500000  | 920000 → 1420000       | 91525  |
| 4   | `win_seed_4`  | WIN-000004 | SHP-008 | 10       | S01 30, S03 15         | 465000  | —            | 465000  | 0 → 465000             | 70932  |
| 5   | `win_seed_5`  | WIN-000005 | SHP-001 | 9        | B03 20, B02 24, S03 30 | 1200000 | CASH 200000  | 1000000 | 835000 → 1835000       | 183051 |
| 6   | `win_seed_6`  | WIN-000006 | SHP-002 | 7        | B03 30, B01 12, S03 20 | 1128000 | CASH 1128000 | 0       | 0 → 0                  | 172068 |
| 7   | `win_seed_7`  | WIN-000007 | SHP-005 | 6        | B03 20, B01 12, B02 12 | 948000  | CASH 300000  | 648000  | 0 → 648000             | 144610 |
| 8   | `win_seed_8`  | WIN-000008 | SHP-001 | 5        | B03 25, B01 24, S01 40 | 1526000 | —            | 1526000 | 1035000 → 2561000      | 232780 |
| 9   | `win_seed_9`  | WIN-000009 | SHP-004 | 5        | S01 20, S03 10         | 310000  | —            | 310000  | 0 → 310000             | 47288  |
| 10  | `win_seed_10` | WIN-000010 | SHP-003 | 3        | B03 15, B02 12         | 510000  | CASH 510000  | 0       | 400000 → 400000        | 77797  |
| 11  | `win_seed_11` | WIN-000011 | SHP-002 | 2        | B03 20, S01 25         | 597500  | —            | 597500  | 0 → 597500             | 91144  |

Collections (`allocations` = FIFO over the shop's open items at that moment — opening balance item id `'OPENING'`, number `'Opening balance'`; `balanceAfter = outstanding − amount`; `receivedBy` rep):

| id           | number     | shop    | days ago | amount | method        | allocations       | balanceAfter |
| ------------ | ---------- | ------- | -------- | ------ | ------------- | ----------------- | ------------ |
| `col_seed_1` | COL-000001 | SHP-001 | 7        | 800000 | CASH          | WIN-000002 800000 | 1035000      |
| `col_seed_2` | COL-000002 | SHP-006 | 4        | 300000 | CASH          | WIN-000001 300000 | 1120000      |
| `col_seed_3` | COL-000003 | SHP-003 | 3        | 400000 | BANK_TRANSFER | OPENING 400000    | 0            |
| `col_seed_4` | COL-000004 | SHP-005 | 1        | 648000 | CASH          | WIN-000007 648000 | 0            |

Return:

| id           | number     | shop    | days ago | invoice                 | lines                                                          | credit | allocations (linked invoice first, then FIFO) | balanceAfter |
| ------------ | ---------- | ------- | -------- | ----------------------- | -------------------------------------------------------------- | ------ | --------------------------------------------- | ------------ |
| `wrn_seed_1` | WRN-000001 | SHP-001 | 5        | `win_seed_2` WIN-000002 | S01 × 10, condition EXPIRED, unitCredit 9500, lineCredit 95000 | 95000  | WIN-000002 35000, WIN-000005 60000            | 2466000      |

Return `reason = { code: 'EXPIRED', label: 'Expired' }`, `approvedBy = recordedBy = rep`; the invoice line's `returnedQuantity += 10`. Ledger: `RETURN +10` (note `<shop> · EXPIRED`) and, because condition ≠ GOOD, `WASTAGE −10` with the reason; reference `{ kind: 'WHOLESALE_RETURN', id, number }`.

Resulting balances (derived, for tests): Lakshmi 2466000 of 2500000 (next credit sale warns); Perera 597500; Hill Street 0; Fathima Tea Kade 310000; Coast Bakery 0; **Sea View 1120000 overdue**; Nimal Traders 0 (no history); **Station Canteen 465000 overdue**.

Van stock: `OPENING` at now − 15 d 06:00 = van target (§7.1) − net of the van movements above (createdBy Nirmala Rajan).

### 8.6 Staff & HR (HR-*, `staff-seed.ts`)

Employee phones / allowance / joinedAt: §2.7.

**Shift templates** (T1): `tpl_MORNING` Morning 06:00–14:00; `tpl_EVENING` Evening 14:00–22:00.

**Roster** (`ros_seed_<n>`): for every day from `max(30, mondayOffset + 7)` days ago through Sunday of the current week (future days included), **skipping Sundays**, one assignment per row:

| employee       | location | template    |
| -------------- | -------- | ----------- |
| emp_03 Fathima | MAIN     | tpl_MORNING |
| emp_05 Arun    | MAIN     | tpl_MORNING |
| emp_04 Kasun   | MAIN     | tpl_EVENING |
| emp_02 Suresh  | MAIN     | tpl_EVENING |
| emp_10 Sameera | MAIN     | tpl_EVENING |
| emp_06 Priya   | BAKERY   | tpl_MORNING |

(`mondayOffset = (today.getDay() + 6) % 7`; loop `back` from the start down to `mondayOffset − 6`.)

**Attendance** (`att_seed_<n>`, `method: 'PIN'`): for `back` = 30 … 1, for each rostered row on that date: skip `emp_05` on back 3 (absent) and the extra absences (`emp_05` 18, `emp_10` 11, `emp_04` 24). Clock-in = shift start + `lateBy` minutes where `lateBy` = 25 for `emp_03` on back 2, else the extra-late value if listed (`emp_03`: 9→18, 17→12; `emp_04`: 12→35, 20→15, 26→22; `emp_10`: 8→14, 15→30; `emp_06`: 22→19), else `−(4 + a % 6)` (early); clock-out = shift end + `(3 + a % 7)` minutes; `a` = number of attendance rows already created. Then Suresh (`emp_02`) on the first two Sundays found from back 30 down to 7: 09:55–14:05 at MAIN. Finally Kasun (`emp_04`) clocked in **now − 90 min** at MAIN, `clockOutAt null`.

**Cash shifts** on `dev_01` Counter POS 1 at MAIN (`sft_seed_<n>`, `SFT-<6 digits>`):

- Old shifts on each non-Sunday from 30 to 3 days ago (oldest first), opened 06:00, closed 22:00. Openers: index `i % 5 == 4` → Kasun (`emp_04`), else Fathima (`emp_03`); closers: `i % 4 == 3` → Kasun, else Suresh (`emp_02`). Over/short cycle `OLD_VARIANCE = [0, 0, −15000, 0, 5000, 0, 0, −10000, 0, 20000, 0, −50000, 0, 0]` indexed `i % 14`. Floats are chained **backwards** from 500000: for i from last to first, `counted = handover`, `float = handover − variance`, `handover −= variance` (history sales have no device, so expected cash = float and counted = float + variance).
- Then (n0 = number of old shifts): `n0+1` two days ago, Fathima, float 500000, event `{ id: 'cse_seed_<n>', type: 'CASH_OUT', amount: 150000, note: 'Paid the vegetable supplier', by: 'Fathima Rizvi', at: opened + 3 h }`, closed 22:00 by Suresh counted 350000; `n0+2` yesterday, float 350000, closed by Suresh counted **330000** (Rs 200 short); `n0+3` **OPEN**, opened `min(today 06:00, now − 1 h)` by Fathima, float 330000. Sequence `SFT` = n0 + 3.

**Staff meals** (`sml_seed_<n>`, `SML-<6 digits>`, all at MAIN, `status 'RECORDED'`, `approvedBy 'Suresh Kumar'`, `reason { code: 'MEAL_BREAK', label: 'Meal on shift' }`; `unitPrice` = Main priceOverride ?? basePrice; `lineValue = unitPrice × qty`; `value = Σ`; numbered in the order below; `source` = `HR` with `recordedBy 'Suresh Kumar'` when `i % 3 == 0`, else `POS` with `recordedBy 'Fathima Rizvi'`):

1. Older meals, at `dayAt(back, 13:15)`, **only those before the 1st of this month 12:30**: (28, emp_05, R01×1), (25, emp_04, K01×1), (23, emp_03, D02×1), (21, emp_05, R02×1), (19, emp_10, R01×1), (16, emp_04, R01×1), (14, emp_05, K02×1), (12, emp_03, R01×1), (10, emp_04, K01×1), (8, emp_10, D02×1).
2. This month's 10 meals, the i-th (0-based) on day `1 + floor(i × (today.date − 1) / 10)` of this month at 12:30 (if that is in the future: `now − (10 − i)` minutes): emp_05 R01+D02; emp_04 R01; emp_05 R02+D02; emp_04 K01+D02; emp_05 R01+D02; emp_04 R01+K02; emp_05 R02+D02; emp_04 R01+K01; emp_05 R01; emp_04 R01. → Arun this month 398000 (just under the 500000 allowance), Kasun 622000 (122000 over).

Ledger: `STAFF_MEAL −qty` at MAIN per line (recipe dishes post their ingredients instead), note `<employee> · <item> ×<qty>`, reference `{ kind: 'STAFF_MEAL', id, number }`; openings topped up (§7.2).

### 8.7 Deliveries (DEL-*, SCN-009, `delivery-seed.ts`)

Six phone orders at MAIN, T1, `type 'DELIVERY'`, numbered **`PH-MAIN-<4 digits>`** (not from the invoice sequence, so POS invoices still start at `MAIN-000001`). Common: `id = ord_del_<no>`, `createdBy = 'Fathima Rizvi'` (dispatcher), `createdAt = now − age minutes`, `deviceId = openedByDeviceId = null`, `table null`, `customer = { id, name, phone: primary }`, `delivery.phone` = primary phone. Lines `oln_del_<n>` with `unitPrice` = Main override ?? base, `serviceCharge false`, `sentQuantity = qty` if status ≥ PREPARING else 0. One `DELIVERY` charge adjustment `adj_del_<no>` `{ kind: 'CHARGE', scope: 'ORDER', mode: 'FIXED', value: 25000, chargeCode: 'DELIVERY', label: 'Delivery', status: 'ACTIVE', reason: null, approvedBy: null, createdBy: 'Fathima Rizvi', locationId: MAIN, deviceId: 'dev_01' }` (also stored in the adjustments table with `orderId`). Totals: `computeTotals` with `serviceChargeBps 0`, tax 1800 (all inclusive → 0).

| number       | customer | address                                      | instructions                         | items        | delivery status  | age (min) | paid                                | rider   | total  |
| ------------ | -------- | -------------------------------------------- | ------------------------------------ | ------------ | ---------------- | --------- | ----------------------------------- | ------- | ------ |
| PH-MAIN-0001 | cus_05   | 18 Park Street, Colombo 02                   | Call on arrival — 3rd floor, no lift | K01×2, D03×2 | NEW              | 4         | — (OPEN)                            | —       | 285000 |
| PH-MAIN-0002 | cus_06   | 7/2 Lotus Lane, Dehiwala                     | Less spicy, please                   | K02×1, S01×4 | CONFIRMED        | 12        | — (OPEN)                            | —       | 183000 |
| PH-MAIN-0003 | cus_07   | 221 High Level Road, Nugegoda                |                                      | K03×3        | READY            | 35        | CARD (`reference AUTH-400103`)      | Sameera | 250000 |
| PH-MAIN-0004 | cus_08   | Flat 4B, Marine Drive Apartments, Wellawatte | Gate code 2468                       | K01×1, S03×2 | OUT_FOR_DELIVERY | 50        | — (OPEN, cash on delivery)          | Sameera | 145000 |
| PH-MAIN-0005 | cus_10   | 9 School Lane, Kotahena                      |                                      | K03×2        | DELIVERED        | 180       | CASH (`tendered = total`, change 0) | Sameera | 175000 |
| PH-MAIN-0006 | cus_03   | 56 Canal Row, Colombo 01                     |                                      | K02×1, D03×1 | DELIVERED        | 150       | CARD (`AUTH-400106`)                | Sameera | 175000 |

- Order `status` = PAID if paid else OPEN. Rider = `{ riderId: 'emp_10', riderName: 'Sameera Bandara', assignedAt: time of READY step (or createdAt) }`.
- `delivery.history` = steps of `NEW → CONFIRMED → PREPARING → READY → OUT_FOR_DELIVERY → DELIVERED` up to the current status; step k at `now − (age − k × max(1, floor(age / (stepsDone + 2))))` minutes; `by` = `Kitchen` for READY, `Sameera Bandara` for OUT_FOR_DELIVERY/DELIVERED, else `Fathima Rizvi`.
- Payment `pay_del_<no>` `{ method, amount: total, status: CAPTURED, kind: SALE, createdAt: paidAt, createdBy: rider for CASH else dispatcher }`; `paidAt` = last history time for CASH-on-delivery, else `now − (age − 1)` min.
- Paid orders post `SALE` movements at paidAt (`stm_del_<no>_<productId>`); openings topped up.

---

## 9. Generated history

### 9.1 Time base

The mock uses the **browser's local time** (`new Date()`, `setDate`, `setHours`). The backend must compute every "N days ago at HH:MM" in the **tenant timezone** (`Asia/Colombo`, 01 §10) relative to the seed's `now` (`SEED_NOW` or the wall clock), then store UTC. `dayAt(daysAgo, h, m)` = local date `today − daysAgo` at `h:m:00.000`; `localDate()` = `YYYY-MM-DD` in tenant tz.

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
   - RETURN: status stays PAID; first line with quantity > 0 and net > 0 gets `returnedQuantity = 1`; `amount = min(total, round(lineNet / qty × total / max(1, Σ lineNet)))`; at = `paidAt + between(1,48) h` (if in the future → now − 1 h); `reason = pick([CUSTOMER_RETURNED, DAMAGED])`, approvedBy manager; return `{ id: rtn_hx_<code>_<seq>, number: RTN-<code>-H<5 digits per place>, lines: [{ lineId, productId, name, quantity: 1, amount }], amount, refundMethod: method, approval, createdAt, createdBy }`; refund payment `pay_hx_<code>_<seq>_r`; audit `pos.return`, label `<name> ×1 returned · <amount>`. Not restocked.
10. DINE_IN: `table = { id: 'tbl_T' + between(1,8), name: 'T' + between(1,8) }` (two separate draws — a mock quirk; the backend may use one draw for both).
11. Order: `delivery null`, `customer null`, `deviceId/openedByDeviceId null`, `createdBy` cashier, `paidAt` unless CANCELLED.

**Audit events** (`aud_hx_<n>`): `tenantId T1`, `locationId/locationName` of the place, `deviceId/deviceName null`, `userId` = `usr_03` for Fathima, `usr_04` for Kasun, **`usr_02` for Priya** (she has no login — mock maps to the manager), `userName` = cashier, `employee = { id, code, fullName }` of the approver (manager `emp_02/E002`; owner `emp_01/E001` for voids), `permission null`, `entity 'order'`, `entityId` = order id, `entityLabel = '<number> · <label>'`, `before/after null`, `reason`, `at` as above. (04: store `employeeId` denormalised.)

Expected volume: ≈ 30 × 12 + Fridays ≈ 370 Main orders and ≈ 30 × 9 + Fridays ≈ 280 Bakery orders; ≈ 3 % cancelled, 1 % voided, 2 % with a return, ≈ 8 % discounted, ≈ 2 % price-changed, ≈ 3 % with an item removed.

### 9.3 Customer history

Fixed rows — §6.3.

### 9.4 Dashboard figures are simulated (mock-only)

`handlers/dashboard.ts` (DASH-001/002) **does not read sales from orders**: `salesToday`, `ordersToday`, `averageOrderValue` and `hourlySales` come from an FNV-style PRNG seeded with `<locationId>|<date>|<scenario>` (hours 07:00…min(now, 22:00), `round((1500 + rand × 9000) × peak × busy)` rupees, peak 2.4 at 12, 13, 19, 20; `busy = 2.2` in SCN-002; 0 for WAREHOUSE/VAN). `openTables`, `pendingKots` and `lowStockItems` are real counts. **The backend computes all dashboard figures from real data (17); nothing to seed.** FE tests must not assert simulated amounts.

---

## 10. Seed order, sequences and `prisma/seed.ts`

### 10.1 Dependency order of inserts

1. `Tenant` → `TenantFeature`, `TenantLimit`
2. `Location`
3. `Role` (permissions from 03)
4. `User` (argon2id password) → `Employee` (argon2id PIN; phone/allowance/joinedAt) → `TenantUser` → `TenantUserRole`
5. `Device` (+ activation codes)
6. `Reason` (04 §7, both tenants)
7. `PosSettings`, `ChargeType`, `PaymentMethodSetting`, `Promotion`, `KitchenStation`, `RestaurantTable`
8. `Category` (incl. `cat_01INGREDIENTS` + T2 ingredients category) → `Product` (82 + 4 sellable, 9 stock-only) → `LocationProduct`
9. `Customer` (+ phones)
10. `Recipe` (+ lines), `ProductionFormula` (+ lines)
11. `Supplier`
12. `WholesalePrice`, `WholesaleRoute`, `WholesaleShop`
13. `ShiftTemplate`
14. Orders: customer history `ord_old_*` → report history `ord_hx_*` (+ adjustments, payments, returns, audit events) → deliveries `ord_del_*` (+ adjustments)
15. `PurchaseOrder` → `GoodsReceipt`; `StockTransfer`; `StockAdjustment` (ADJ-1); `PreparedItem`; `ProductionPlan` → `ProductionBatch` (+ ADJ-2); `WholesaleInvoice` → `WholesaleCollection` / `WholesaleReturn`; `RosterAssignment`; `Attendance`; `CashShift` (+ events); `StaffMeal`
16. `StockMovement` (all, with computed openings and running `balanceAfter`, §7.2) and stock settings (`minStock`); (post each adjustment's movement **before** inserting the adjustment, since `StockAdjustment.movementId` is a required FK in 20) and `balanceAfter` on GRN lines
17. Customer opening balances as `CustomerLedgerEntry` rows of kind `OPENING` (there is no separate opening-balance table — see 20); final customer `outstanding`, `lastOrderAt`, `deliveryAddress`
18. `DocumentSequence` (§10.2)

Mock call order for reference (`createSeed`): customerHistory → recipes → productionMaterials → reportHistory → inventory → purchasing → preparedItems → production → wholesale → deliveries → staff.

### 10.2 Document sequences after seeding

Set `DocumentSequence.nextValue` (01 §11) so the next runtime number follows the seed:

| scope                  | key            | last used                     | next number issued                                                 |
| ---------------------- | -------------- | ----------------------------- | ------------------------------------------------------------------ |
| ORDER (sale invoice)   | every location | 0                             | `MAIN-000001`, `BAK-000001`, … (HX-/OLD-/PH- numbers don't use it) |
| RETURN, KOT            | every location | 0                             | `RTN-MAIN-000001`, `KOT-MAIN-000001`                               |
| TRF                    | T1             | 1                             | TRF-000002                                                         |
| ADJ                    | T1             | 2                             | ADJ-000003                                                         |
| PO                     | T1             | 6                             | PO-000007                                                          |
| GRN                    | T1             | 2                             | GRN-000003                                                         |
| PLN                    | T1             | 7                             | PLN-000008                                                         |
| BAT                    | T1             | 15                            | BAT-000016                                                         |
| WIN                    | T1             | 11                            | WIN-000012                                                         |
| COL                    | T1             | 4                             | COL-000005                                                         |
| WRN                    | T1             | 1                             | WRN-000002                                                         |
| SFT                    | T1             | n0 + 3 (§8.6)                 | next                                                               |
| SML                    | T1             | number of meals seeded (§8.6) | next                                                               |
| PAY (customer payment) | T1, T2         | 0                             | PAY-000001                                                         |

If the backend generates supplier / shop / route codes from a sequence, start after `SUP-005`, `SHP-008`, `RT-B` respectively.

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
      // fixed reference data — upserts (§2–§8 tables)
      await seedTenants(tx); // §2.1–2.3
      await seedLocations(tx); // §2.4
      await seedRoles(tx); // §2.5 (+ 03 §4.1 permissions)
      await seedUsersAndEmployees(tx); // §2.6–2.7, argon2id(password), argon2id(pin)
      await seedDevices(tx); // §2.8
      await seedReasons(tx); // §3 → 04 §7
      await seedPosConfig(tx); // §4.1–4.6
      await seedCatalog(tx); // §5
      await seedCustomers(tx); // §6.1
      await seedRecipesAndFormulas(tx); // §8.2, §8.4 formulas
      await seedSuppliers(tx); // §8.1
      await seedWholesaleMasters(tx); // §8.5 prices, routes, shops
      await seedShiftTemplates(tx); // §8.6
    },
    { timeout: 120_000 },
  );

  if (RESET || !(await prisma.order.findUnique({ where: { id: 'ord_old_1' } }))) {
    const clock = makeClock(NOW, TZ); // dayAt / daysAgo / minutesAgo / localDate in tenant tz
    const ledger = new SeedLedger(); // collects movements, computes openings + balanceAfter (§7.2)
    await prisma.$transaction(
      async (tx) => {
        await seedCustomerHistory(tx, clock, ledger); // §6.3, §6.2
        await seedReportHistory(tx, clock, ledger); // §9.2 (mulberry32 seed 20260901)
        await seedDeliveries(tx, clock, ledger); // §8.7
        await seedPurchasing(tx, clock, ledger); // §8.1
        await seedInventoryDocs(tx, clock, ledger); // §7.3
        await seedPreparedItems(tx, clock, ledger); // §8.3
        await seedProduction(tx, clock, ledger); // §8.4
        await seedWholesaleDocs(tx, clock, ledger); // §8.5
        await seedStaff(tx, clock, ledger); // §8.6 roster, attendance, cash shifts, meals
        await ledger.flush(tx, TARGETS); // openings, sort by at, balanceAfter, minStock
        await seedOpeningBalances(tx, clock); // §6.2
        await seedSequences(tx); // §10.2
      },
      { timeout: 300_000 },
    );
  }
}

main().finally(() => prisma.$disconnect());
```

Implementation notes:

- Reuse the runtime services where possible (`TotalsService` = port of `computeTotals`, the wholesale `allocate/openItems/outstandingOf` helpers from `fe-reference/mocks/wholesale.ts`, `percentOf` / `allocate` from `fe-reference/utils/money.ts`) so seeded totals equal what the API would compute.
- **Do not** write audit events for seeding itself (the mock doesn't); only the history audit events of §9.2 exist.
- Hash all 10 PINs and 9 passwords once per run (argon2id is slow; ~19 hashes is fine). With `upsert`, skip re-hashing if the row exists and `--reset` wasn't given.
- After seeding, smoke-test: login `owner@pilot.demo` / `demo1234` → `/me` shows tenant `T001`; PIN `2222` at `loc_01MAIN` verifies Suresh; `GET /inventory?locationId=loc_01MAIN` shows R03 = 3 LOW, S05 = 2 LOW, S02 = 0 OUT; Lakshmi Stores outstanding 2466000.

---

## 11. Demo scenarios (SCN-001…009) — mock-only tooling

`fe-reference/mocks/config.ts` holds the dev-panel state (`latencyMs` 300, `failure: none | network | server | unauthorized`, `scenario` default `SCN-001`) persisted as `rbp.mock.config`. **All of it is mock-only**: latency/failure injection and the scenario picker are not backend features. Applying a scenario (`features/dev-tools/lib/scenarios.ts`) calls the mock-only `/dev/tenants`, `/dev/tenants/:id/members` and `/dev/impersonate` endpoints to sign in as the role, sets location/device, optionally runs a `prepare` step through the **normal** API, and opens a screen. The backend does not implement `/dev/*` (00); against the real API, sign in with the demo credentials instead. The data each story needs is already in this seed:

| id      | name                    | sign in as                     | location / device | screen                     | seed data it relies on                                            | `prepare` (normal API calls — usable as an e2e helper)                                                                                                                                                                                                                                          |
| ------- | ----------------------- | ------------------------------ | ----------------- | -------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SCN-001 | Normal Day              | OWNER (`owner@pilot.demo`)     | MAIN / —          | `/`                        | dashboard (simulated figures are mock-only, §9.4)                 | —                                                                                                                                                                                                                                                                                               |
| SCN-002 | Busy Restaurant         | MANAGER                        | MAIN / —          | `/sales/tables`            | tables §4.6, menu                                                 | Fill up to (5 + 1 − occupied) free tables with DINE_IN orders from fixed rounds (K01×2+D02×2; R04+K03+D03×2; R01×3+D01×3; K02+R02×2; R05 "Less spicy"+D02), send each to kitchen; start the 3 oldest NEW KOTs and mark the first ready. Mock also multiplies simulated sales × 2.2 (mock-only). |
| SCN-003 | Low Stock               | MANAGER                        | MAIN / —          | `/inventory/low-stock`     | §7.1 R03/S05/S02, B03 at Bakery, PO-000004                        | If fewer than 3 items are low/out at Main, raise `minStock` of OK items to `onHand + 5`.                                                                                                                                                                                                        |
| SCN-004 | Cancelled Prepared Food | MANAGER                        | MAIN / —          | `/production/prepared`     | §8.3 prepared items                                               | —                                                                                                                                                                                                                                                                                               |
| SCN-005 | Shift Handover          | MANAGER                        | MAIN / `dev_01`   | `/staff/shifts?tab=drawer` | §8.6 cash shifts (Rs 200 short, one open)                         | —                                                                                                                                                                                                                                                                                               |
| SCN-006 | Permission Denied       | CASHIER (`cashier@pilot.demo`) | MAIN / `dev_01`   | `/reports/sales`           | roles §2.5; void needs manager PIN `2222`, cashier `3333` refused | —                                                                                                                                                                                                                                                                                               |
| SCN-007 | Return / Refund         | CASHIER                        | MAIN / `dev_01`   | `/pos`                     | —                                                                 | If no paid RETAIL sale from today with returnable lines: create RETAIL order S01×4 + S03×2 and pay CASH (tendered = total).                                                                                                                                                                     |
| SCN-008 | Wholesale Credit        | FIELD_SALES (`rep@pilot.demo`) | VAN1 / —          | `/wholesale/field-sales`   | §8.5 (route every day incl. Sunday)                               | —                                                                                                                                                                                                                                                                                               |
| SCN-009 | Delivery                | MANAGER                        | MAIN / —          | `/sales/deliveries`        | §8.7                                                              | —                                                                                                                                                                                                                                                                                               |

The scenario plans select the member by role code within tenant code `T001`, so the T1 role codes and tenant code must stay as seeded.
