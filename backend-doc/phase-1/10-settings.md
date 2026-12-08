# P1-10 — Settings (SET-001…010)

> Phase 1 subset of ../18-settings.md. Full doc wins on any contradiction until Phase 1 is frozen.

| In for Phase 1                                                                                                                                                                                                                                                                                                                                                                                                                                   | Out for Phase 1                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| **Everything in full-doc 18** — all 29 `/settings/*` endpoints: SET-001 business (incl. `palette`, `modernTheme`, `sharedTables`, `customerDisplay`, `uiMode`, `allowStaffUiChoice`), SET-002 locations, SET-003 users, SET-004 roles, SET-005 devices, SET-006 payment methods, SET-007 charges, SET-008 printers & kitchen stations, SET-009 languages, SET-010 features (read-only); plus the `PUT /me/preferences` summary (owned by P1-02). | Nothing removed. Pairing-code consume endpoint is future in the full doc too. |

**Not in Phase 1** (not built — `404`, or `403 FEATURE_NOT_ENABLED` where a feature gate exists): purchasing, recipes (except the PreparedItem resale queue in P1-07), bakery production, wholesale / field sales, stock transfers, attendance / roster / food allowance, the staff report, mock-only `/dev/*`. Their FE screens stay hidden because their features are OFF (§3.3, §4.29).

Phase 1 dependencies: `PUT /settings/devices/:id` uses P1-08 `CashShiftsService.hasOpenShift(deviceId)` for `DEVICE_SHIFT_OPEN`. Cross-references: P1-01 foundation · P1-02 identity / access / audit (full-doc 02, 03, 04) · P1-03 catalog & POS config · P1-04 orders · P1-05 restaurant / KOT / delivery · P1-06 customers · P1-08 staff, shifts, meals · P1-11 Prisma schema · P1-12 seed.

---

> Module: `settings`. Screens: SET-001 Business, SET-002 Locations, SET-003 Users (sign-ins), SET-004 Roles, SET-005 Devices, SET-006 Payment methods, SET-007 Charges, SET-008 Printers & kitchen stations, SET-009 Languages, SET-010 Features & plan (read-only).
> Behaviour reference: `fe-reference/mocks/handlers/settings.ts` (SET-002/003/004/007), `fe-reference/mocks/handlers/settings-system.ts` (SET-001/005/006/008/009/010 — **working-tree version incl. screen-style / UI-mode fields**), `settings.test.ts`, `fe-reference/mocks/payments.ts`, types `fe-reference/types/settings.ts`, `identity.ts`, `saas.ts`, validation `fe-reference/validation/settings.ts`, UI-mode resolution `apps/web/src/features/ui-mode/resolve-ui-mode.ts`.
> Assumptions cited: A-105, A-111, A-203, A-206, A-213, A-222, A-283, A-297…A-308.
> Conventions (prefix, headers, error envelope, IDs, money, audit, transactions) are in P1-01; tenant/user/role/device identity models and `/me`, permissions and guards, and audit are in P1-02; POS consumers of these settings (`GET /pos-settings`, `GET /charge-types`, `GET /payment-methods`) in P1-03 Part B / P1-04. This doc owns the **admin write side**.

---

## 1. Purpose & scope

Tenant administration for the business owner. Every endpoint needs **`settings.manage`** (only the seeded `Owner / Admin` role has it, A-297) and acts **tenant-wide**: an admin sees every location of the tenant, **including inactive ones**, regardless of their own location list. No PIN is asked (the owner is signed in); every write is audited (`settings.*` actions) with before → after; **passwords, PINs and activation codes are never recorded** (A-297).

Business-rule violations return `409 CONFLICT` with `details.reason` (`LAST_ADMIN`, `SELF_DEACTIVATE`, `ROLE_LOCKED`, `ROLE_IN_USE`, `STATION_IN_USE`, `LIMIT_REACHED`, `CURRENT_LOCATION`, `LAST_LOCATION`, `DEVICE_SHIFT_OPEN`). Uniqueness clashes return **`409 CONFLICT` with `details.fieldErrors`** (no `reason`) — e.g. `{ code: 'validation.codeTaken' }`.

Also covered here: the **screen style ("UI mode")** settings — shop default (`BusinessSettings.uiMode`), "staff may choose" (`allowStaffUiChoice`), per-device override (`Device.uiMode`) and the personal choice saved by `PUT /me/preferences` (owned by 02; summarised in §4.30) — plus the business-wide additions of 2026-10-19 on SET-001: **classic colour palette** (`palette`), **modern colour theme** (`modernTheme`), **shared tables** (`sharedTables`, behaviour in P1-05 R-02a) and **customer display options** (`customerDisplay`).

---

## 2. Feature gate & permissions

| Endpoint                                   | Feature  | Permission                | `X-Location-Id`                                                                                                                                |
| ------------------------------------------ | -------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| all `/settings/*` (29 endpoints)           | **none** | `settings.manage`         | optional — used only as the default `locationId` for `GET /settings/charges` and `GET /settings/printers`, and for the `CURRENT_LOCATION` rule |
| `PUT /me/preferences` (§4.30, owned by 02) | none     | none (any signed-in user) | optional                                                                                                                                       |

Guard: `@RequirePermission('settings.manage')` at controller level. Missing → `403 FORBIDDEN { permission: 'settings.manage' }` (test: manager gets 403 on every settings read).

Location lookups in this module use **tenant-wide** resolution (`tenantLocation`): any location of the tenant (active or not); unknown/other tenant → `404 NOT_FOUND "Location not found"`. They do **not** use the caller's allowed-location list.

---

## 3. Data model

> Several of these models are shared with P1-02 (identity: `Tenant`, `User`, `TenantUser`, `Role`, `Device`, `Location`) and P1-03 Part A (catalog: `KitchenStation`, `LocationProduct`). Columns listed here are the ones settings reads/writes; merge into the canonical models in P1-11.

### 3.1 Enums

```prisma
enum TenantStatus { ACTIVE TRIAL SUSPENDED }
enum LocationType { RESTAURANT RETAIL BAKERY WAREHOUSE MIXED VAN }
enum UserStatus   { ACTIVE INACTIVE }
enum DeviceType   { POS_TERMINAL TABLET KITCHEN_DISPLAY BACK_OFFICE }
enum PaymentMethod { CASH CARD BANK_TRANSFER CREDIT }
enum ChargeCode   { SERVICE DELIVERY PACKAGING OTHER }
enum AdjustmentMode { PERCENT FIXED }
enum UiMode       { modern classic }          // lower-case values (FE sends 'modern' | 'classic')
enum LimitCode    { locations devices users } // lower-case values
// FeatureCode: POS_RETAIL POS_RESTAURANT KOT TABLE_MANAGEMENT DELIVERY INVENTORY PURCHASING RECIPES
//              BAKERY_PRODUCTION WHOLESALE FIELD_SALES HR ATTENDANCE ADVANCED_REPORTING  (saas.ts order)
// LanguageCode: en ta si
```

### 3.2 Tenant (SET-001, SET-009, SET-010)

```prisma
model Tenant {
  id                 String       @id
  code               String       @unique
  name               String                       // 2–60
  status             TenantStatus                 // platform-managed (ADR-011)
  currency           String                       // 'LKR' | 'USD' | 'INR' — read-only in settings
  timezone           String                       // IANA, e.g. 'Asia/Colombo'
  defaultLanguage    String       @default("en")  // SET-009
  languages          String[]     @default(["en"]) // canonical order en, ta, si; 'en' always present
  logoText           String                       // 1–3, stored UPPER-CASE
  primaryColor       String?                      // any CSS colour ≤60, null = app default
  uiMode             UiMode       @default(modern) // shop default screen style
  allowStaffUiChoice Boolean      @default(false)
  palette            ColourPalette @default(semantic) // classic screen colours
  modernTheme        ModernTheme  @default(blue)  // modern colour theme
  sharedTables       Boolean      @default(false) // several bills per dine-in table (P1-05 R-02a)
  customerDisplay    Json?                        // CustomerDisplayOptions; null = all on
  phone              String?                      // ≤30, printed on receipts
  taxRegNo           String?                      // ≤30, printed on receipts
  createdAt          DateTime     @default(now())
  updatedAt          DateTime     @updatedAt
}
```

API mapping (P1-02 `/me`): `Tenant.branding = { logoText, primaryColor? (omit when null), uiMode, allowStaffUiChoice, palette, modernTheme }`; `Tenant.sharedTables = sharedTables`; `Tenant.customerDisplay = { ...DEFAULT_CUSTOMER_DISPLAY, ...customerDisplay }`. The mock omits these until the business is first saved; returning them always is fine (FE treats absent as `modern` / `false` / `semantic` / `blue` / `false` / all on).

### 3.3 Plan entitlements (SET-010, read-only here)

```prisma
model TenantFeature {
  tenantId String
  feature  String          // FeatureCode
  enabled  Boolean @default(true)
  @@id([tenantId, feature])
}

model TenantLimit {
  tenantId String
  code     LimitCode
  max      Int             // absent row = unlimited (null in API)
  @@id([tenantId, code])
}
```

Seed (full-doc 19; Phase 1 seed is P1-12): pilot `ten_01PILOT` features = all except `ADVANCED_REPORTING`; limits `locations 10, devices 30, users 50`. Grocery `ten_02GROCERY` (TRIAL): `POS_RETAIL, INVENTORY`; limits `1 / 2 / 5`. Only the platform changes these (ADR-011, A-308).

> **Phase 1:** Phase 1 tenants have exactly these features **enabled**: `POS_RETAIL`, `POS_RESTAURANT`, `KOT`, `TABLE_MANAGEMENT`, `DELIVERY`, `INVENTORY`, `HR`. These are **OFF**: `PURCHASING`, `RECIPES`, `BAKERY_PRODUCTION`, `WHOLESALE`, `FIELD_SALES`, `ATTENDANCE`, `ADVANCED_REPORTING`. So the pilot seed differs from the full doc (which enables everything except `ADVANCED_REPORTING`); exact seed rows (incl. the grocery trial tenant) are in P1-12. Limits are unchanged. See §4.29.

### 3.4 Location + POS settings (SET-002, SET-007, SET-008)

```prisma
model Location {
  id        String       @id
  tenantId  String
  code      String                 // 2–8, [A-Za-z0-9_-], stored UPPER-CASE; unique per tenant case-insensitive
  name      String                 // 2–60
  type      LocationType
  address   String                 // 3–160
  isActive  Boolean      @default(true)
  createdAt DateTime     @default(now())
  updatedAt DateTime     @updatedAt

  posSettings LocationPosSettings?
  charges     LocationChargeType[]

  @@unique([tenantId, code])       // store code upper-cased → case-insensitive by construction
  @@index([tenantId, isActive])
}

/** Created on first write (posRow); reads fall back to DEFAULT_POS. */
model LocationPosSettings {
  locationId       String   @id
  tenantId         String
  serviceChargeBps Int      @default(0)              // written ONLY by SET-007 (single source, A-298)
  taxRateBps       Int      @default(0)              // 0–10000
  taxLabel         String   @default("Tax")          // 1–12
  maxDiscountBps   Int      @default(5000)           // 0–10000
  returnWindowDays Int      @default(30)             // 0–365
  receiptFooter    String   @default("Thank you!")   // ≤120
  receiptPrinter   String   @default("Receipt Printer") // 2–40, written ONLY by SET-008
  updatedAt        DateTime @updatedAt

  location Location @relation(fields: [locationId], references: [id])
  @@index([tenantId])
}

/** SET-007: one row per OFFERED charge code. Not offered = no row. */
model LocationChargeType {
  tenantId     String
  locationId   String
  code         ChargeCode
  name         String           // 2–40
  mode         AdjustmentMode
  defaultValue Int?             // bps (PERCENT) or minor units (FIXED); null = staff enter it (OTHER)
  automatic    Boolean @default(false)
  position     Int              // canonical order SERVICE, DELIVERY, PACKAGING, OTHER

  location Location @relation(fields: [locationId], references: [id])
  @@id([locationId, code])
  @@index([tenantId])
}
```

`DEFAULT_POS` (used when no `LocationPosSettings` row exists, and as the initial values of a created row):

```ts
const DEFAULT_POS = {
  serviceChargeBps: 0,
  taxRateBps: 0,
  taxLabel: 'Tax',
  maxDiscountBps: 5000,
  returnWindowDays: 30,
  receiptFooter: 'Thank you!',
  receiptPrinter: 'Receipt Printer',
};
```

`CHARGE_TEMPLATES` (what a not-offered code looks like on SET-007):

```ts
const CHARGE_TEMPLATES = {
  SERVICE: {
    code: 'SERVICE',
    name: 'Service charge',
    mode: 'PERCENT',
    defaultValue: 1000,
    automatic: true,
  },
  DELIVERY: {
    code: 'DELIVERY',
    name: 'Delivery',
    mode: 'FIXED',
    defaultValue: 25000,
    automatic: false,
  },
  PACKAGING: {
    code: 'PACKAGING',
    name: 'Packaging',
    mode: 'FIXED',
    defaultValue: 5000,
    automatic: false,
  },
  OTHER: {
    code: 'OTHER',
    name: 'Other charge',
    mode: 'FIXED',
    defaultValue: null,
    automatic: false,
  },
};
```

### 3.5 Users & roles (SET-003, SET-004)

```prisma
model User {                       // global login identity (P1-02)
  id           String @id
  email        String @unique      // stored lower-case, trimmed; unique across ALL tenants
  displayName  String              // 2–60
  passwordHash String              // argon2id; never returned, never audited
}

model TenantUser {                 // membership (P1-02)
  id         String     @id
  tenantId   String
  userId     String
  status     UserStatus @default(ACTIVE)
  employeeId String?    @unique   // one sign-in per employee (A-300)
  uiMode     UiMode?              // personal screen style (PUT /me/preferences)
  roles      TenantUserRole[]
  locations  TenantUserLocation[] // EMPTY = all locations, including future ones
  @@unique([tenantId, userId])
  @@index([tenantId, status])
}

model TenantUserRole     { tenantUserId String; roleId String;     @@id([tenantUserId, roleId]) @@index([roleId]) }
model TenantUserLocation { tenantUserId String; locationId String; position Int; @@id([tenantUserId, locationId]) }

model Role {
  id          String   @id
  tenantId    String
  code        String               // UPPER_SNAKE from name, unique per tenant (OWNER, MANAGER, SENIOR_CASHIER, …)
  name        String               // 2–40, unique per tenant case-insensitive
  nameLower   String               // for the case-insensitive unique
  permissions String[]             // Permission codes (saas.ts PERMISSIONS), deduplicated
  locked      Boolean  @default(false)   // Owner/Admin: can't be edited or deleted
  createdAt   DateTime @default(now())
  @@unique([tenantId, code])
  @@unique([tenantId, nameLower])
}
```

### 3.6 Devices (SET-005)

```prisma
model Device {
  id         String     @id
  tenantId   String
  locationId String
  name       String                // 2–40
  type       DeviceType
  isActive   Boolean    @default(true)
  uiMode     UiMode?               // till override; null = follow the shop
  createdAt  DateTime   @default(now())
  @@index([tenantId, locationId, isActive])
}

model DeviceActivation {
  deviceId  String   @id
  tenantId  String
  code      String                 // 6 digits "100000"–"999999"
  paired    Boolean  @default(false)
  issuedAt  DateTime @default(now())
  @@index([tenantId, code])
}
```

### 3.7 Payment methods (SET-006)

```prisma
model TenantPaymentMethod {
  tenantId String
  method   PaymentMethod
  enabled  Boolean
  @@id([tenantId, method])
}
```

Missing rows mean **enabled** (`paymentMethodsFor` defaults to `true`); `CASH` is always reported and treated as enabled.

### 3.8 Kitchen stations (SET-008; model owned by catalog 05)

```prisma
model KitchenStation {
  id          String @id           // "st_<ulid>"
  tenantId    String
  locationId  String               // fixed: a station never moves location
  code        String               // 2–6, [A-Za-z0-9_-], UPPER-CASE, unique per location (case-insensitive)
  name        String               // 2–40
  printerName String               // 2–40
  @@unique([locationId, code])
  @@index([tenantId, locationId])
}
```

`productCount` = number of `LocationProduct` rows at the station's location with `stationId = station.id` (enabled or not).

---

## 4. Endpoints

All paths under `/api/v1`. All guarded by `settings.manage`. Every write runs in one transaction with its audit event (`AuditService.record(tx, ctx, …)`); audit `locationId/deviceId` come from the request context (04). Lists are **plain arrays**.

Common helper behaviour:

- `checkLimit(limit, inUse)`: `max = TenantLimit(tenant, limit)?.max`; if `max` defined and `inUse >= max` → `409 CONFLICT "Your plan allows <max> <limit>"` with `details = { reason: 'LIMIT_REACHED', limit, max }` (FE message `Your plan allows {{max}} {{limit}}`). `inUse` = current count of **active** locations / active devices / active tenant users of the tenant.
- `fieldConflict(fieldErrors)`: `409 CONFLICT` with `details = { fieldErrors }`.

---

### SET-001 Business

#### 4.1 `GET /api/v1/settings/business`

Response `200` (verbatim):

```ts
export type UiMode = 'modern' | 'classic';
/** Classic screen colours: `original` = old Venmean POS colours; `semantic` = colour by meaning. */
export type ColourPalette = 'original' | 'semantic';
/** Modern colour theme (main colour, highlights, side menu). */
export type ModernTheme = 'blue' | 'green' | 'teal' | 'purple' | 'orange' | 'slate';

/** What the customer-facing second screen may show (shop-wide, set by the owner). */
export interface CustomerDisplayOptions {
  /** Use a customer display at all; off = no second screen on any till. */ enabled: boolean;
  /** Item lines with prices; off = item count and totals only. */ showItems: boolean;
  /** Discount, service charge, other charge and tax rows under the subtotal. */ showBreakdown: boolean;
  /** Cash received and change on the payment and thank-you screens. */ showCashChange: boolean;
  /** Promo slides on the idle screen. */ showSlides: boolean;
  /** The payment QR. */ showQr: boolean;
}
export const DEFAULT_CUSTOMER_DISPLAY: CustomerDisplayOptions = {
  enabled: true,
  showItems: true,
  showBreakdown: true,
  showCashChange: true,
  showSlides: true,
  showQr: true,
};

export interface BusinessSettings {
  name: string;
  /** 1–3 letters shown as the logo badge. */ logoText: string;
  /** null = the app's default colour. */ primaryColor: string | null;
  phone: string; // '' when unset
  taxRegNo: string; // '' when unset
  timezone: string;
  /** Read-only: changing it would re-value every price. */ currency: Tenant['currency'];
  /** Default screen style for every till (tills can override it on SET-005). */ uiMode: UiMode;
  /** Staff may pick their own screen style. */ allowStaffUiChoice: boolean;
  /** Classic colours, for every till and person. */ palette: ColourPalette;
  /** Modern colour theme; `primaryColor` (when set) replaces its main colour. */ modernTheme: ModernTheme;
  /** Several bills may be open on one dine-in table (P1-05 R-02a). */ sharedTables: boolean;
  /** Always the full object: stored value merged over DEFAULT_CUSTOMER_DISPLAY. */ customerDisplay: CustomerDisplayOptions;
}
```

```json
{
  "name": "Pilot Foods & Bakery",
  "logoText": "PF",
  "primaryColor": null,
  "phone": "+94 11 234 5678",
  "taxRegNo": "",
  "timezone": "Asia/Colombo",
  "currency": "LKR",
  "uiMode": "modern",
  "allowStaffUiChoice": false,
  "palette": "semantic",
  "modernTheme": "blue",
  "sharedTables": false,
  "customerDisplay": {
    "enabled": true,
    "showItems": true,
    "showBreakdown": true,
    "showCashChange": true,
    "showSlides": true,
    "showQr": true
  }
}
```

Errors: 401; `FORBIDDEN {permission:'settings.manage'}`.

#### 4.2 `PUT /api/v1/settings/business`

Request: `BusinessRequest = Omit<BusinessSettings, 'currency'>` (a `currency` key, if sent, is stripped/ignored).

Validation (`businessSchema`):

| Field                | Rule                                                                                                                                                                   | Key                                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `name`               | trimmed, 2–60                                                                                                                                                          | `validation.nameMin` / `validation.nameMax`              |
| `logoText`           | trimmed, 1–3                                                                                                                                                           | `validation.required` / `validation.logoTextMax`         |
| `primaryColor`       | trimmed string ≤60 **or null** (required key)                                                                                                                          | `validation.invalid`                                     |
| `phone`              | trimmed string ≤30 (required key; `''` allowed)                                                                                                                        | `validation.invalid`                                     |
| `taxRegNo`           | trimmed string ≤30 (required key; `''` allowed)                                                                                                                        | `validation.invalid`                                     |
| `timezone`           | string, min 1                                                                                                                                                          | `validation.required`                                    |
| `uiMode`             | `'modern' \| 'classic'`, **default `'modern'` when absent**                                                                                                            | `validation.invalid`                                     |
| `allowStaffUiChoice` | boolean, **default `false` when absent**                                                                                                                               | `validation.invalid`                                     |
| `palette`            | `'original' \| 'semantic'`, **default `'semantic'` when absent**                                                                                                       | `validation.invalid`                                     |
| `modernTheme`        | `'blue' \| 'green' \| 'teal' \| 'purple' \| 'orange' \| 'slate'`, **default `'blue'` when absent**                                                                     | `validation.invalid`                                     |
| `sharedTables`       | boolean, **default `false` when absent**                                                                                                                               | `validation.invalid`                                     |
| `customerDisplay`    | object of 6 booleans (`enabled, showItems, showBreakdown, showCashChange, showSlides, showQr`), each **default `true`** when absent; whole object defaults to all-true | `validation.invalid` (key e.g. `customerDisplay.showQr`) |

**Decision for backend:** also validate `timezone` is a valid IANA zone (`Intl.supportedValuesOf('timeZone')`) → `400 {fieldErrors:{timezone:'validation.invalid'}}` (mock accepts any non-empty string; a bad zone would break every day boundary).

Write:

- `name`, `timezone` replaced.
- Branding replaced as a whole: `logoText = body.logoText.toUpperCase()`; `primaryColor = body.primaryColor || null` (null or `''` clears); `uiMode = body.uiMode`; `allowStaffUiChoice = body.allowStaffUiChoice`; `palette = body.palette`; `modernTheme = body.modernTheme`.
- `sharedTables = body.sharedTables` (turning it off leaves already-shared tables as they are — P1-05 R-02a); `customerDisplay = body.customerDisplay` (stored whole, after defaults).
- `phone = body.phone || null`; `taxRegNo = body.taxRegNo || null` (`''` clears).
- `currency`, `defaultLanguage`, `languages`, `status` untouched.

Response `200`: `BusinessSettings` (after).

Errors: 401; `FORBIDDEN`; `VALIDATION_FAILED {fieldErrors}`.

Side effects: audit `action: 'settings.business.update'`, `entity: 'tenant'`, `entityId: tenantId`, `entityLabel: <new name>`, `before`/`after`: `BusinessSettings`. Effects visible immediately: `GET /me` → `tenant.name`, `tenant.branding` (`logoText`, `primaryColor`, `uiMode`, `allowStaffUiChoice`, `palette`, `modernTheme`), `tenant.sharedTables` (next order create / transfer), `tenant.customerDisplay` (customer screens re-read `/me`); receipts' `business = { name, logoText, phone, taxRegNo }` (P1-04, A-303).

---

### SET-002 Locations

```ts
/** SET-002: the location's POS settings minus the service rate (set on SET-007). Receipt printer is set on SET-008. */
export type LocationPosSettings = Omit<
  PosSettings,
  'locationId' | 'serviceChargeBps' | 'receiptPrinter'
>;
// = { taxRateBps: number; taxLabel: string; maxDiscountBps: number; returnWindowDays: number; receiptFooter: string }

export interface Location {
  id;
  tenantId;
  code: string;
  name: string;
  type: LocationType;
  address: string;
  isActive: boolean;
}

export interface SettingsLocation extends Location {
  pos: LocationPosSettings;
  serviceChargeBps: number;
  /** Logins that can open it (including "all locations" logins). */
  userCount: number;
}

export interface LocationRequest {
  code: string;
  name: string;
  type: LocationType;
  address: string;
  isActive?: boolean;
  pos: LocationPosSettings;
}
```

`locationView(location)`: `pos` and `serviceChargeBps` from `LocationPosSettings` (or `DEFAULT_POS` when no row); `userCount` = **ACTIVE** tenant users whose location list is empty (all) or contains the location. The mock's `pos` object also carries `receiptPrinter` (leak from destructuring) — **Decision for backend:** omit it, per the type (FE doesn't read it; request bodies strip it).

#### 4.3 `GET /api/v1/settings/locations`

All tenant locations **including inactive**, as `SettingsLocation[]`. Order: creation order (seed order MAIN, BAK, CST, VAN1) — order by `createdAt, id`.

```json
[
  {
    "id": "loc_01MAIN",
    "tenantId": "ten_01PILOT",
    "code": "MAIN",
    "name": "Main Restaurant",
    "type": "RESTAURANT",
    "address": "42 Hospital Road",
    "isActive": true,
    "pos": {
      "taxRateBps": 1800,
      "taxLabel": "VAT",
      "maxDiscountBps": 5000,
      "returnWindowDays": 30,
      "receiptFooter": "Thank you! Come again."
    },
    "serviceChargeBps": 1000,
    "userCount": 5
  }
]
```

#### 4.4 `POST /api/v1/settings/locations`

Validation (`locationSchema`):

| Field                  | Rule                                                   | Key                                                                                                            |
| ---------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `code`                 | trimmed, 2–8, `^[A-Za-z0-9_-]+$`, then **upper-cased** | `validation.codeRequired` / `validation.codeMax` / `validation.codeFormat`                                     |
| `name`                 | trimmed, 2–60                                          | `validation.nameMin` / `validation.nameMax`                                                                    |
| `type`                 | `RESTAURANT\|RETAIL\|BAKERY\|WAREHOUSE\|MIXED\|VAN`    | `validation.invalid`                                                                                           |
| `address`              | trimmed, 3–160                                         | `validation.addressRequired` / `validation.invalid`                                                            |
| `isActive`             | optional boolean (default `true`)                      |                                                                                                                |
| `pos.taxLabel`         | trimmed, 1–12                                          | `validation.required` / `validation.invalid`                                                                   |
| `pos.taxRateBps`       | int 0–10000                                            | missing → `validation.amountRequired`; <0 → `validation.quantityNotNegative`; >10000 → `validation.percentMax` |
| `pos.maxDiscountBps`   | int 0–10000                                            | same as above                                                                                                  |
| `pos.returnWindowDays` | int 0–365                                              | missing → `validation.quantityRequired`; <0 → `validation.quantityNotNegative`; >365 → `validation.daysMax`    |
| `pos.receiptFooter`    | trimmed ≤120 (`''` allowed)                            | `validation.noteMax`                                                                                           |

Checks, in order: body → if `isActive` (default true) `checkLimit('locations', activeLocations)` → code unique in tenant (case-insensitive) else `409 CONFLICT "Location code already used" {fieldErrors:{code:'validation.codeTaken'}}`.

Write: create `Location`; create `LocationPosSettings` = `DEFAULT_POS` overlaid with `body.pos` (so `serviceChargeBps 0`, `receiptPrinter 'Receipt Printer'`); **no charges** (no `LocationChargeType` rows) and **no products** switched on (A-299). The FE pre-fills `pos` from an existing location ("copies the tax settings", A-299) — the server just stores what it receives.

Response `201`: `SettingsLocation` (e.g. `{ code: 'GAL', isActive: true, userCount: 1 }` — only the all-locations owner can open it).

Errors: 401; `FORBIDDEN`; `VALIDATION_FAILED`; `CONFLICT {reason:'LIMIT_REACHED', limit:'locations', max}`; `CONFLICT {fieldErrors:{code:'validation.codeTaken'}}`.

Side effects: audit `settings.location.create`, `entity: 'location'`, `entityLabel: name`, `before: null`, `after: SettingsLocation`. The new location appears immediately in `/me.locations` of all-locations users (and can be selected).

#### 4.5 `PUT /api/v1/settings/locations/:id`

Body: `LocationRequest` (same schema). Checks, in order:

1. Location in tenant → else `404 "Location not found"`.
2. Body validation.
3. `isActive = body.isActive ?? location.isActive`.
4. Code unique excluding self → `409 {fieldErrors:{code:'validation.codeTaken'}}`.
5. **Deactivating** (`was active && !isActive`):
   - `ctx.currentLocation?.id === id` → `409 "You can't deactivate the location you're working in" {reason:'CURRENT_LOCATION'}`.
   - active locations count ≤ 1 → `409 "At least one location must stay active" {reason:'LAST_LOCATION'}`.
6. **Reactivating** (`was inactive && isActive`) → `checkLimit('locations', activeLocations)`.
7. Update `code, name, type, address, isActive`; upsert `LocationPosSettings` with `body.pos` (created on first write; `serviceChargeBps`/`receiptPrinter` untouched).

Not checked (mock): open orders/shifts/devices at the location when deactivating. **Decision for backend:** keep allowing (history is kept; devices there stop resolving because P1-01 §5.2 resolves devices only at active allowed locations).

Response `200`: `SettingsLocation`.

Errors: 401; `FORBIDDEN`; `NOT_FOUND`; `VALIDATION_FAILED`; `CONFLICT` (`codeTaken` / `CURRENT_LOCATION` / `LAST_LOCATION` / `LIMIT_REACHED`).

Side effects: audit `settings.location.update`, before/after `SettingsLocation`. A deactivated location disappears from every user's `/me.locations`, sign-in and location switching (users sending it as `X-Location-Id` get `403 LOCATION_NOT_ALLOWED` and are sent to choose another, A-299), but stays listed (and re-activatable) here.

---

### SET-003 Users (sign-ins)

```ts
export interface SettingsUser {
  id: TenantUserId;
  userId: UserId;
  email: string;
  displayName: string;
  status: UserStatus; // 'ACTIVE' | 'INACTIVE'
  roles: { id: RoleId; name: string }[];
  /** Empty = all locations. */ locationIds: LocationId[];
  employee: { id: EmployeeId; fullName: string } | null;
  /** The signed-in admin's own login. */ isYou: boolean;
}
export interface SettingsUserListParams {
  search?: string;
  status?: UserStatus;
}
export interface UserRequest {
  email: string;
  displayName: string;
  roleIds: string[];
  /** Empty = all locations. */ locationIds: string[];
  employeeId?: string | null;
  status?: UserStatus;
}
export interface UserCreateRequest extends UserRequest {
  password: string;
}
export interface PasswordResetRequest {
  password: string;
}
```

Validation (`userSchema`, `userCreateSchema`, `passwordResetSchema`):

| Field                      | Rule                                     | Key                                                    |
| -------------------------- | ---------------------------------------- | ------------------------------------------------------ |
| `email`                    | valid email, then trimmed + lower-cased  | `validation.email`                                     |
| `displayName`              | trimmed 2–60                             | `validation.nameMin` / `validation.nameMax`            |
| `roleIds`                  | array of non-empty strings, min 1        | `validation.rolesRequired`                             |
| `locationIds`              | array of non-empty strings (empty = all) |                                                        |
| `employeeId`               | optional, non-empty string or `null`     |                                                        |
| `status`                   | optional `ACTIVE\|INACTIVE`              |                                                        |
| `password` (create, reset) | 8–64 chars                               | `validation.passwordMin8` (max → `validation.invalid`) |

`roles` in the view are in the role table's order filtered to the user's `roleIds`; `employee` from the linked employee.

#### 4.6 `GET /api/v1/settings/users?search=&status=`

All tenant users (**any status**). Filters: `status` exact; `search` lower-cased, matches `displayName` or `email` substring. Sort `displayName` asc. Response `SettingsUser[]`.

```json
[
  {
    "id": "tu_03",
    "userId": "usr_03",
    "email": "cashier@pilot.demo",
    "displayName": "Fathima Rizvi",
    "status": "ACTIVE",
    "roles": [{ "id": "rol_T1_CASHIER", "name": "Cashier" }],
    "locationIds": ["loc_01MAIN"],
    "employee": { "id": "emp_03", "fullName": "Fathima Rizvi" },
    "isYou": false
  }
]
```

#### 4.7 `POST /api/v1/settings/users`

Checks, in order:

1. Body (`userCreateSchema`).
2. `status = body.status ?? 'ACTIVE'`; if `ACTIVE` → `checkLimit('users', activeTenantUsers)`.
3. Email unique across **all** `User`s (global login identity, P1-01 §6) → `409 "Email already used" {fieldErrors:{email:'validation.emailTaken'}}`. **Decision for backend:** the prototype assumes one membership per user (P1-02); if multi-tenant memberships are added later, attach the existing `User` instead of failing.
4. `checkUserRefs`: every `roleIds` is a role of this tenant → else `400 VALIDATION_FAILED "Unknown role" {fieldErrors:{roleIds:'validation.rolesRequired'}}`; every `locationIds` is a location of this tenant (active or not) → else `400 "Unknown location" {fieldErrors:{locationIds:'validation.locationRequired'}}`; if `employeeId`: employee of this tenant → else `404 "Employee not found"`; employee already linked to another tenant user → `409 "That employee already has a sign-in" {fieldErrors:{employeeId:'validation.employeeHasLogin'}}`.
5. Create `User { email, displayName, passwordHash: argon2id(password) }` and `TenantUser { roles, locations, employeeId?, status }`.

Response `201`: `SettingsUser` (test: `email` lower-cased `'priya@pilot.demo'`, `status 'ACTIVE'`, `employee.fullName 'Priya Nathan'`).

Errors: 401; `FORBIDDEN`; `VALIDATION_FAILED`; `NOT_FOUND`; `CONFLICT` (`LIMIT_REACHED`, `emailTaken`, `employeeHasLogin`).

Side effects: audit `settings.user.create`, `entity: 'user'`, `entityId: tenantUser.id`, `entityLabel: displayName`, `before: null`, `after: SettingsUser without isYou` (**never the password**). Linking an employee immediately gives that employee's PIN the roles' authority (A-300; test: Priya's PIN 6666 can now approve `pos.drawer.open`).

#### 4.8 `PUT /api/v1/settings/users/:id`

Body: `UserRequest` (no password). Checks, in order:

1. Tenant user exists → else `404 "User not found"`.
2. Body.
3. `status = body.status ?? existing.status`.
4. Email unique excluding this user's `User` → `409 {fieldErrors:{email:'validation.emailTaken'}}`.
5. `checkUserRefs` (employee link check excludes this tenant user).
6. `status === 'INACTIVE' && id === ctx.tenantUser.id` → `409 "You can't deactivate your own sign-in" {reason:'SELF_DEACTIVATE'}`.
7. Reactivating (`INACTIVE → ACTIVE`) → `checkLimit('users', activeTenantUsers)`.
8. Build `next`: `roleIds`, `locationIds`, `status`; **`employeeId` set when truthy, otherwise the link is removed** (absent or `null` both unlink — the FE always sends the current value).
9. `requireAnAdmin` on the hypothetical state (all tenant users with `next` substituted, current roles): at least one **ACTIVE** tenant user holding a role whose `permissions` include `settings.manage` → else `409 "At least one active login must keep settings access" {reason:'LAST_ADMIN'}`.
10. Update `TenantUser`; update the global `User.email`, `User.displayName`.

Response `200`: `SettingsUser`.

Errors: as 4.7 plus `CONFLICT {reason:'SELF_DEACTIVATE' | 'LAST_ADMIN'}`.

Side effects: audit `settings.user.update`, before/after `SettingsUser` minus `isYou`. Role and location changes apply on the holder's **next request** (context is resolved per request, P1-01 §5.2) — including what their PIN approves. Deactivation: the user's next request gets `401 UNAUTHENTICATED`; new sign-in gets `403 FORBIDDEN {reason:'ACCOUNT_DISABLED'}` (P1-02). **Decision for backend:** also revoke the user's refresh tokens on deactivation (P1-02).

#### 4.9 `POST /api/v1/settings/users/:id/password`

Body `PasswordResetRequest` (8–64). Checks: user exists (404) → body. Write `User.passwordHash = argon2id(password)`.

Response **`204 No Content`** (empty body).

Errors: 401; `FORBIDDEN`; `NOT_FOUND`; `VALIDATION_FAILED {fieldErrors:{password:'validation.passwordMin8'}}`.

Side effects: audit `settings.user.password`, `entity: 'user'`, `entityLabel: displayName`, **`before: null, after: null`** (test asserts `after: null`; the password is never recorded). Existing sessions are **not** ended by the mock. **Decision for backend:** keep sessions (admin reset ≠ compromise) unless the product decides otherwise.

---

### SET-004 Roles

```ts
export interface Role {
  id: RoleId;
  tenantId: TenantId;
  code: string;
  name: string;
  permissions: Permission[];
  /** Owner/Admin: can't be edited or deleted, so the business can't lock itself out (SET-004). */ locked?: boolean;
}
export interface SettingsRole extends Role {
  userCount: number;
}
export interface RoleRequest {
  name: string;
  permissions: Permission[];
}
```

`userCount` = tenant users (**any status**) holding the role. `locked` is present (`true`) only on the Owner role; omitted otherwise. The permission grid and "module off" hints are client-side (`PERMISSION_GROUPS`, `PERMISSION_FEATURE` in `saas.ts`); permissions for modules the plan lacks may still be saved (A-301).

Validation (`roleSchema`): `name` trimmed 2–40 (`validation.nameMin` / `validation.nameMax`); `permissions` array of valid `Permission` codes (unknown → `validation.invalid`), min 1 (`validation.permissionsRequired`), **deduplicated** (order of first occurrence kept).

#### 4.10 `GET /api/v1/settings/roles`

All tenant roles, creation order, as `SettingsRole[]`.

```json
[
  {
    "id": "rol_T1_OWNER",
    "tenantId": "ten_01PILOT",
    "code": "OWNER",
    "name": "Owner / Admin",
    "permissions": ["dashboard.view", "…", "settings.manage"],
    "locked": true,
    "userCount": 1
  },
  {
    "id": "rol_T1_CASHIER",
    "tenantId": "ten_01PILOT",
    "code": "CASHIER",
    "name": "Cashier",
    "permissions": [
      "dashboard.view",
      "pos.sale.create",
      "pos.drawer.open",
      "delivery.manage",
      "catalog.view",
      "customer.view",
      "customer.manage",
      "inventory.view"
    ],
    "userCount": 1
  }
]
```

#### 4.11 `POST /api/v1/settings/roles`

Checks: body → name unique in tenant case-insensitive → `409 "Role name already used" {fieldErrors:{name:'validation.nameTaken'}}`.

Write: `code = roleCode(name)` — upper-case, every run of non-`[A-Z0-9]` → `_`, trim leading/trailing `_`, empty → `ROLE`; if taken append `_2`, `_3`, … (`'Senior cashier'` → `SENIOR_CASHIER`). `locked` false.

Response `201`: `SettingsRole` (`userCount: 0`).

Errors: 401; `FORBIDDEN`; `VALIDATION_FAILED`; `CONFLICT {fieldErrors:{name:'validation.nameTaken'}}`.

Side effects: audit `settings.role.create`, `entity: 'role'`, `entityLabel: name`, `before: null`, `after: Role`.

#### 4.12 `PUT /api/v1/settings/roles/:id`

Checks, in order: role exists (404 `"Role not found"`) → **`locked` → `409 "<name> can't be changed" {reason:'ROLE_LOCKED'}`** (before body validation) → body → name unique excluding self → `requireAnAdmin` with this role's permissions replaced (`LAST_ADMIN`) → update `name`, `permissions` (`code` unchanged).

Response `200`: `SettingsRole`.

Errors: 401; `FORBIDDEN`; `NOT_FOUND`; `CONFLICT` (`ROLE_LOCKED`, `nameTaken`, `LAST_ADMIN`); `VALIDATION_FAILED`.

Side effects: audit `settings.role.update`, before/after `Role`. Holders get the new permissions on their next request (test: cashier's `/me.permissions` include `pos.refund` after the role gains it).

#### 4.13 `DELETE /api/v1/settings/roles/:id`

Checks: 404 → `ROLE_LOCKED` → `userCount > 0` → `409 "<n> sign-ins still have this role" {reason:'ROLE_IN_USE', count: n}` (counts inactive users too).

Response **`204`**. Errors: 401; `FORBIDDEN`; `NOT_FOUND`; `CONFLICT`.

Side effects: hard delete (roles are config, not history); audit `settings.role.delete`, `before: Role`, `after: null`.

---

### SET-005 Devices

```ts
export type DeviceType = 'POS_TERMINAL' | 'TABLET' | 'KITCHEN_DISPLAY' | 'BACK_OFFICE';
export interface Device {
  id: DeviceId;
  tenantId: TenantId;
  locationId: LocationId;
  name: string;
  type: DeviceType;
  /** Inactive devices are never resolved as the request's device (SET-005). */ isActive: boolean;
  /** Till override of the shop's screen style. Absent/null = follow the shop. */ uiMode?: UiMode | null;
}
export interface SettingsDevice extends Device {
  locationName: string;
  /** 6 digits entered on the device to pair it (simulated). */ activationCode: string;
  paired: boolean;
}
export interface DeviceRequest {
  name: string;
  type: Device['type'];
  locationId: string;
  isActive?: boolean;
  /** null = follow the shop's screen style. */ uiMode?: UiMode | null;
}
```

Validation (`deviceSchema`): `name` trimmed 2–40 (`validation.nameMin` / `validation.nameMax`); `type` enum; `locationId` non-empty (`validation.locationRequired`); `isActive` optional boolean; `uiMode` optional, `'modern' | 'classic' | null`.

`deviceView`: device + `locationName` (`''` if missing) + `activationCode` (`''` if none) + `paired` (`false` if none). `uiMode` serialisation: omitted on devices never given one; `null` once an update ran without a value (mock); either is fine for the FE.

#### 4.14 `GET /api/v1/settings/devices`

All tenant devices (any status, any location), creation order, `SettingsDevice[]`. Activation codes are visible to admins (needed to pair). Seeded devices are `paired: true`.

```json
[
  {
    "id": "dev_01",
    "tenantId": "ten_01PILOT",
    "locationId": "loc_01MAIN",
    "name": "Counter POS 1",
    "type": "POS_TERMINAL",
    "isActive": true,
    "locationName": "Main Restaurant",
    "activationCode": "482913",
    "paired": true
  }
]
```

#### 4.15 `POST /api/v1/settings/devices`

Checks: body → location of tenant (404 `"Location not found"`; inactive locations allowed) → `isActive = body.isActive ?? true`; if active `checkLimit('devices', activeDevices)`.

Write: device (`uiMode` only if a non-null value was sent); `DeviceActivation { code: random 6 digits 100000–999999, paired: false }` (use `crypto.randomInt(100000, 1000000)`).

Response `201`: `SettingsDevice` (`isActive: true, paired: false, activationCode: /^\d{6}$/, locationName`).

Errors: 401; `FORBIDDEN`; `VALIDATION_FAILED`; `NOT_FOUND`; `CONFLICT {reason:'LIMIT_REACHED', limit:'devices', max}`.

Side effects: audit `settings.device.create`, `entity: 'device'`, `entityLabel: name`, `before: null`, `after: SettingsDevice minus activationCode` (code never audited).

#### 4.16 `PUT /api/v1/settings/devices/:id`

Checks, in order: device exists (404 `"Device not found"`) → body → location of tenant (404) → `isActive = body.isActive ?? device.isActive` → if **location changes** or **deactivating**: device has an `OPEN` cash shift (P1-08, `CashShiftsService.hasOpenShift(deviceId)`) → `409 "<name> has an open cash drawer shift" {reason:'DEVICE_SHIFT_OPEN'}` (A-283, A-304) → if reactivating `checkLimit('devices', activeDevices)`.

Write: `name, type, locationId, isActive`; `uiMode = body.uiMode === undefined ? (device.uiMode ?? null) : body.uiMode` (absent = keep, `null` = follow the shop). Activation state unchanged.

> **Phase 1:** the `DEVICE_SHIFT_OPEN` check depends on P1-08 `CashShiftsService.hasOpenShift(deviceId)` (cash shifts are in Phase 1). Call it inside the same transaction as the device update. Cash shifts never block selling (P1-08), but a device with an open shift can't be moved or deactivated.

Response `200`: `SettingsDevice`.

Errors: 401; `FORBIDDEN`; `NOT_FOUND`; `VALIDATION_FAILED`; `CONFLICT` (`DEVICE_SHIFT_OPEN`, `LIMIT_REACHED`).

Side effects: audit `settings.device.update`, `before: Device`, `after: Device` (no activation code). A deactivated device is no longer resolved from `X-Device-Id` (P1-01 §5.2): `/me.device` becomes `null`, it disappears from `GET /devices`, no POS device header, no cash shift, no device Quick Pad (A-304). Renaming with an open shift is allowed (test).

#### 4.17 `POST /api/v1/settings/devices/:id/code` — new activation code

No body. Checks: device exists (404). Write: new random 6-digit code, `paired = false`, `issuedAt = now`.

Response `200`: `SettingsDevice` with the new `activationCode`.

Errors: 401; `FORBIDDEN`; `NOT_FOUND`.

Side effects: audit `settings.device.code`, `before: null`, `after: null` (the code is never recorded).

**Pairing itself is simulated** in the prototype (§8 "QR or activation code"; "Use on this browser" just stores the device id client-side, A-304) — there is **no** endpoint that consumes a code. **Decision for backend:** add later `POST /devices/activate { code }` (public or user-authenticated) that finds `DeviceActivation(code, paired=false)` within the tenant, marks it `paired`, and returns the device; consider a code TTL (e.g. 24 h) and uniqueness of unpaired codes per tenant. Not required by the current FE.

---

### SET-006 Payment methods

```ts
/** SET-006: business-wide; cash is always on. */
export interface PaymentMethodSetting {
  method: PaymentMethod;
  enabled: boolean;
}
export interface PaymentSettingsRequest {
  methods: PaymentMethodSetting[];
}
```

`paymentMethodsFor(tenant)`: always the four methods in order `CASH, CARD, BANK_TRANSFER, CREDIT`; `CASH.enabled = true` always; others = stored value, default `true`.

#### 4.18 `GET /api/v1/settings/payments` → `PaymentMethodSetting[]`

```json
[
  { "method": "CASH", "enabled": true },
  { "method": "CARD", "enabled": true },
  { "method": "BANK_TRANSFER", "enabled": true },
  { "method": "CREDIT", "enabled": true }
]
```

#### 4.19 `PUT /api/v1/settings/payments`

Validation (`paymentSettingsSchema`): `methods` array of `{ method: 'CASH'|'CARD'|'BANK_TRANSFER'|'CREDIT', enabled: boolean }` (unknown method → 400 `validation.invalid`).

Write: for each of the four methods: `CASH → true` (a sent `false` is **silently ignored** — "cash can't be disabled"); others → the body's value if the method is present, else keep current. Upsert all four rows.

Response `200`: `PaymentMethodSetting[]` (after).

Errors: 401; `FORBIDDEN`; `VALIDATION_FAILED`.

Side effects: audit `settings.payments.update`, `entity: 'tenant'`, `entityId: tenantId`, `entityLabel: 'Payment methods'`, before/after lists. Effects (A-305): `GET /payment-methods` (POS) returns the same list; paying an order or a customer account with a disabled method → `400 VALIDATION_FAILED {fieldErrors:{method:'validation.methodOff'}}` (P1-04 / P1-06). Refunds still go back the way the customer paid.

---

### SET-007 Charges (per location)

```ts
/** SET-007: one row per charge code; `offered` = shown on this location's POS. */
export interface ChargeSetting {
  code: ChargeCode;
  offered: boolean;
  name: string;
  mode: AdjustmentMode;
  /** Basis points (PERCENT) or minor units (FIXED); null = staff enter it. */ defaultValue:
    number | null;
  automatic: boolean;
}
export interface ChargeSettings {
  locationId: LocationId;
  charges: ChargeSetting[];
}
export interface ChargeSettingsRequest {
  charges: ChargeSetting[];
}
```

`chargeSettings(locationId)`: for each code in `SERVICE, DELIVERY, PACKAGING, OTHER`: the stored `LocationChargeType` (+ `offered: true`) or the `CHARGE_TEMPLATES` entry (+ `offered: false`). Always 4 entries in that order.

#### 4.20 `GET /api/v1/settings/charges?locationId=`

`locationId` default `ctx.currentLocation?.id ?? ''` → tenant location (404). Response `ChargeSettings`.

```json
{
  "locationId": "loc_01MAIN",
  "charges": [
    {
      "code": "SERVICE",
      "name": "Service charge",
      "mode": "PERCENT",
      "defaultValue": 1000,
      "automatic": true,
      "offered": true
    },
    {
      "code": "DELIVERY",
      "name": "Delivery",
      "mode": "FIXED",
      "defaultValue": 25000,
      "automatic": false,
      "offered": true
    },
    {
      "code": "PACKAGING",
      "name": "Packaging",
      "mode": "FIXED",
      "defaultValue": 5000,
      "automatic": false,
      "offered": true
    },
    {
      "code": "OTHER",
      "name": "Other charge",
      "mode": "FIXED",
      "defaultValue": null,
      "automatic": false,
      "offered": true
    }
  ]
}
```

#### 4.21 `PUT /api/v1/settings/charges/:locationId`

Validation (`chargeSettingsSchema`) — each charge (errors at `charges.<i>.<field>`):

| Rule                                                                | Field          | Key                                         |
| ------------------------------------------------------------------- | -------------- | ------------------------------------------- |
| `code` ∈ SERVICE/DELIVERY/PACKAGING/OTHER                           | `code`         | `validation.invalid`                        |
| `offered` boolean                                                   |                |                                             |
| `name` trimmed 2–40                                                 | `name`         | `validation.nameMin` / `validation.invalid` |
| `mode` PERCENT/FIXED                                                | `mode`         | `validation.invalid`                        |
| `defaultValue` int 0–100000000 or null                              | `defaultValue` | `validation.invalid`                        |
| `automatic` boolean                                                 |                |                                             |
| `SERVICE` must be `PERCENT`                                         | `mode`         | `validation.servicePercent`                 |
| `PERCENT` → `(defaultValue ?? 0) ≤ 10000`                           | `defaultValue` | `validation.percentMax`                     |
| only `SERVICE` may be `automatic`                                   | `automatic`    | `validation.onlyServiceAutomatic`           |
| `OTHER` → `defaultValue === null`                                   | `defaultValue` | `validation.otherNoDefault`                 |
| non-OTHER **offered** → `defaultValue` truthy (null **and 0** fail) | `defaultValue` | `validation.chargeDefaultRequired`          |
| codes unique across the array                                       | `charges`      | `validation.itemTwice`                      |

The cross-field rules apply **even to not-offered entries** (e.g. a not-offered SERVICE with `FIXED` still fails). Example (test): SERVICE `FIXED` + DELIVERY `automatic` → `400 {fieldErrors:{'charges.0.mode':'validation.servicePercent','charges.1.automatic':'validation.onlyServiceAutomatic'}}`.

Checks: location (404) → body.

Write (one transaction):

1. Replace the location's `LocationChargeType` rows with the **offered** entries, in canonical code order (codes missing from the body = not offered). Not-offered entries' values are discarded (the template shows next time).
2. **Single source for the automatic service rate (A-206, A-298):** upsert `LocationPosSettings` (created on first write with `DEFAULT_POS`) and set `serviceChargeBps = (SERVICE offered && automatic) ? (defaultValue ?? 0) : 0`.

Response `200`: `ChargeSettings` (after).

Errors: 401; `FORBIDDEN`; `NOT_FOUND`; `VALIDATION_FAILED`.

Side effects: audit `settings.charges.update`, `entity: 'location'`, `entityId: locationId`, `entityLabel: location.name`, before/after `ChargeSettings`. POS effects: `GET /pos-settings` → new `serviceChargeBps` used by order totals (A-203); `GET /charge-types` lists only offered charges (`ChargeType` = the row without `offered`); charges already on open sales keep their amount (A-298).

---

### SET-008 Printers & kitchen stations

```ts
export interface KitchenStation {
  id: string;
  locationId: LocationId;
  code: string;
  name: string;
  /** Simulated printer name */ printerName: string;
}
export interface SettingsStation extends KitchenStation {
  /** Products at this location routed to the station. */ productCount: number;
}
export interface PrinterSettings {
  locationId: LocationId;
  receiptPrinter: string;
  stations: SettingsStation[];
}
export interface StationRequest {
  locationId: string;
  code: string;
  name: string;
  printerName: string;
}
```

#### 4.22 `GET /api/v1/settings/printers?locationId=`

`locationId` default current → tenant location (404). `receiptPrinter` = `LocationPosSettings.receiptPrinter` or `'Receipt Printer'`; `stations` = the location's stations (creation order) with `productCount`.

```json
{
  "locationId": "loc_01MAIN",
  "receiptPrinter": "Receipt Printer",
  "stations": [
    {
      "id": "st_01KITCHEN",
      "locationId": "loc_01MAIN",
      "code": "KIT",
      "name": "Main Kitchen",
      "printerName": "Kitchen Printer 1",
      "productCount": 14
    },
    {
      "id": "st_01BAR",
      "locationId": "loc_01MAIN",
      "code": "BAR",
      "name": "Beverage Bar",
      "printerName": "Bar Printer",
      "productCount": 6
    }
  ]
}
```

#### 4.23 `PUT /api/v1/settings/printers/:locationId`

Body `{ receiptPrinter: string }` — trimmed 2–40 (`validation.nameMin` / `validation.invalid`). Checks: location (404) → body. Write: upsert `LocationPosSettings.receiptPrinter` (created on first write). Response `200`: `PrinterSettings`. Audit `settings.printer.update`, `entity: 'location'`, `entityLabel: location.name`, `before: { receiptPrinter }`, `after: { receiptPrinter }`. Effect: receipt print/reprint report this printer (`POST /orders/:id/receipt/print` → `{ printer }`, A-222).

#### 4.24 `POST /api/v1/settings/stations`

Validation (`stationSchema`): `locationId` non-empty (`validation.locationRequired`); `code` trimmed 2–6, `^[A-Za-z0-9_-]+$`, upper-cased (`validation.codeRequired` / `validation.codeMax` / `validation.codeFormat`); `name` 2–40; `printerName` 2–40 (`validation.nameMin`).

Checks: body → location (404) → code unique at that location (case-insensitive) → `409 "Station code already used" {fieldErrors:{code:'validation.codeTaken'}}`.

Response `201`: `SettingsStation` (`productCount: 0`; test: `code 'GRL'` from `'grl'`). Audit `settings.station.create`, `entity: 'station'`, `entityLabel: '<name> · <location name>'`, `after: SettingsStation`. The station appears in `GET /kitchen-stations?locationId=` (catalog) for routing products.

#### 4.25 `PUT /api/v1/settings/stations/:id`

Body `StationRequest` (same schema; **`locationId` is required but ignored** — a station belongs to its location and can't be moved; make a new one instead, A-306). Checks: station (404 `"Station not found"`) → body → code unique at the station's location excluding self. Write `code, name, printerName`. Response `200`: `SettingsStation`. Audit `settings.station.update`, before/after `SettingsStation`. **Decision for backend:** keep ignoring a different `locationId` (mock); optionally reject with `400 {fieldErrors:{locationId:'validation.invalid'}}` — FE always sends the original.

#### 4.26 `DELETE /api/v1/settings/stations/:id`

Checks: 404 → `productCount > 0` → `409 "<n> products still print here" {reason:'STATION_IN_USE', count: n}`. Hard delete. Response **`204`**. Audit `settings.station.delete`, `before: SettingsStation`, `after: null`.

---

### SET-009 Languages

```ts
export interface LanguageSettings {
  defaultLanguage: LanguageCode;
  languages: LanguageCode[];
  /** How many active products/categories have a name in each extra language. */
  coverage: {
    language: LanguageCode;
    products: number;
    productsTranslated: number;
    categories: number;
    categoriesTranslated: number;
  }[];
}
export interface LanguageRequest {
  defaultLanguage: LanguageCode;
  languages: LanguageCode[];
}
```

#### 4.27 `GET /api/v1/settings/languages`

`coverage` always has two entries, `ta` then `si` (even if a language is off): `products` = active tenant products (`isActive`; all kinds, incl. stock-only ingredients — **Phase 1:** none exist, so effectively items only), `productsTranslated` = those with a non-blank `nameTranslations[lang]`; same for active categories.

```json
{
  "defaultLanguage": "en",
  "languages": ["en", "ta", "si"],
  "coverage": [
    {
      "language": "ta",
      "products": 48,
      "productsTranslated": 31,
      "categories": 12,
      "categoriesTranslated": 12
    },
    {
      "language": "si",
      "products": 48,
      "productsTranslated": 29,
      "categories": 12,
      "categoriesTranslated": 12
    }
  ]
}
```

#### 4.28 `PUT /api/v1/settings/languages`

Validation (`languageSettingsSchema`): `defaultLanguage ∈ {en, ta, si}`; `languages` array of those. **Transform:** `languages = ['en','ta','si'].filter(l => l === 'en' || body.languages.includes(l))` (English always on, canonical order, duplicates/unknown order ignored). Then `defaultLanguage ∉ languages` → `400 {fieldErrors:{defaultLanguage:'validation.defaultLanguageOff'}}` (test: `{si, [ta]}` fails; `{ta, [ta]}` saves `['en','ta']`).

Write `Tenant.languages`, `Tenant.defaultLanguage`. Response `200`: `LanguageSettings`. Audit `settings.languages.update`, `entity: 'tenant'`, `entityLabel: 'Languages'`, `before: { defaultLanguage, languages }`, `after: { defaultLanguage, languages }` (transformed). Effects: `/me.tenant.languages/defaultLanguage`; the language menu shows only available languages and a user whose language was turned off falls back to the default (client-side, A-307).

---

### SET-010 Features (read-only)

```ts
export interface FeatureSettings {
  status: Tenant['status']; // 'ACTIVE' | 'TRIAL' | 'SUSPENDED'
  features: { code: FeatureCode; enabled: boolean }[]; // every FEATURE_CODES entry, in that order
  limits: { code: LimitCode; used: number; max: number | null }[]; // locations, devices, users — in that order
}
```

#### 4.29 `GET /api/v1/settings/features`

`used`: active locations / active devices / active tenant users of the tenant; `max` = limit or `null` (unlimited). No write endpoint (platform-managed, A-308).

```json
{
  "status": "ACTIVE",
  "features": [
    { "code": "POS_RETAIL", "enabled": true },
    { "code": "KOT", "enabled": true },
    { "code": "ADVANCED_REPORTING", "enabled": false }
  ],
  "limits": [
    { "code": "locations", "used": 4, "max": 10 },
    { "code": "devices", "used": 6, "max": 30 },
    { "code": "users", "used": 7, "max": 50 }
  ]
}
```

(Example abbreviated; the real list has all 14 features.)

> **Phase 1:** for a Phase 1 tenant the `features` array is (all 14, `FEATURE_CODES` order):
>
> | code                 | enabled | Phase 1 effect                                                                                            |
> | -------------------- | ------- | --------------------------------------------------------------------------------------------------------- |
> | `POS_RETAIL`         | true    | P1-03, P1-04                                                                                              |
> | `POS_RESTAURANT`     | true    | P1-05                                                                                                     |
> | `KOT`                | true    | P1-05                                                                                                     |
> | `TABLE_MANAGEMENT`   | true    | P1-05 (incl. shared tables)                                                                               |
> | `DELIVERY`           | true    | P1-05                                                                                                     |
> | `INVENTORY`          | true    | P1-07 subset; `LocationProduct.stock` populated (P1-03)                                                   |
> | `PURCHASING`         | false   | not built                                                                                                 |
> | `RECIPES`            | false   | not built (only the PreparedItem resale queue ships, P1-07)                                               |
> | `BAKERY_PRODUCTION`  | false   | not built                                                                                                 |
> | `WHOLESALE`          | false   | not built                                                                                                 |
> | `FIELD_SALES`        | false   | not built                                                                                                 |
> | `HR`                 | true    | P1-08 subset only (employees, cash shifts, staff meals); keeps the existing `@RequireFeature('HR')` gates |
> | `ATTENDANCE`         | false   | not built                                                                                                 |
> | `ADVANCED_REPORTING` | false   | not built                                                                                                 |
>
> The endpoint itself is unchanged: it reports whatever `TenantFeature` rows say (seeded per P1-12). Endpoints of OFF modules are simply not built (`404`), or return `403 FEATURE_NOT_ENABLED` where a feature gate exists.

---

### 4.30 Related: `PUT /api/v1/me/preferences` (owned by P1-02 — summary for the UI-mode feature)

Working-tree addition. Any signed-in user; no permission; no audit.

```ts
export interface MePreferencesRequest {
  uiMode: UiMode | null;
}
```

- `uiMode` absent → treated as `null`. Not `'modern' | 'classic' | null` → `400 VALIDATION_FAILED "Unknown screen style" {field:'uiMode'}`.
- Stored on the caller's `TenantUser.uiMode` **regardless of** `allowStaffUiChoice` (the flag only decides whether the client honours it).
- Response `200`: the full `MeResponse` (P1-02), re-resolved after the write.

**Screen-style resolution (client-side, `resolveUiMode`)** — the backend only stores and returns the inputs via `/me`: session override (supervisor "switch for now", local only) → `tenantUser.uiMode` **if** `tenant.branding.allowStaffUiChoice` → `device.uiMode` (SET-005 till override) → `tenant.branding.uiMode` (SET-001 shop default) → `'modern'`. The account menu offers the choice when `allowStaffUiChoice` is on **or** the user has `settings.manage`.

---

## 5. Business rules

1. **Admin only:** every settings endpoint requires `settings.manage` (Owner role only in the seed); tenant-wide; no PIN; all writes audited; passwords/PINs/activation codes never in audit (A-297).
2. **Plan limits** (A-299, A-300, A-304): creating or reactivating an **active** location / device / user fails with `LIMIT_REACHED {limit, max}` when the active count is already `≥ max`. Inactive records don't count. No limit row = unlimited.
3. **Location code:** 2–8 chars `[A-Za-z0-9_-]`, stored upper-case, unique per tenant case-insensitively (`codeTaken`, 409 with fieldErrors).
4. **Location POS settings** live in `LocationPosSettings`, **created on first write** (create location, update location, save charges, save printer); reads fall back to `DEFAULT_POS`. SET-002 never writes `serviceChargeBps` or `receiptPrinter`.
5. **Deactivating a location:** not the caller's current location (`CURRENT_LOCATION`), never the last active one (`LAST_LOCATION`). Inactive locations vanish from sign-in/switching but keep history and stay editable here (A-299).
6. **New location** starts with no charges and no products enabled (A-299).
7. **Users:** email unique (global, case-insensitive, stored lower-case); 1+ roles; empty `locationIds` = all locations including future ones; ≤ 1 sign-in per employee (`employeeHasLogin`); linking gives the employee's PIN that sign-in's authority (A-300).
8. **SELF_DEACTIVATE:** you can't set your own sign-in INACTIVE.
9. **LAST_ADMIN:** no user or role change may leave zero ACTIVE users holding a role with `settings.manage` (A-301). Checked on user update and role update (role delete can't reduce it: a role in use can't be deleted).
10. **Passwords:** 8–64 chars; hashed (argon2id, or bcrypt cost ≥ 12); never returned or audited; reset returns 204.
11. **Deactivated sign-ins** end on their next request (401) and can't sign in (403 `ACCOUNT_DISABLED`) (A-300, P1-02).
12. **Roles:** name unique per tenant (case-insensitive, `nameTaken`); ≥ 1 permission; code auto-generated and immutable; the Owner role is `locked` (`ROLE_LOCKED` on update/delete); a role held by any sign-in (even inactive) can't be deleted (`ROLE_IN_USE {count}`). Changes apply on the holders' next request, including PIN approvals (A-301).
13. **Devices:** a device with an OPEN cash shift (P1-08 `CashShiftsService.hasOpenShift`) can't change location or be deactivated (`DEVICE_SHIFT_OPEN`); renaming is fine (A-283, A-304). Inactive devices are never resolved from `X-Device-Id`.
14. **Activation code:** 6 random digits; re-issuing resets `paired=false`; never audited; pairing is simulated (no consume endpoint yet).
15. **Payment methods:** business-wide; Card, Bank transfer, Credit can be turned off; **Cash is always on** (requests to disable it are ignored) (A-305).
16. **Charges:** per location, four codes; Service is PERCENT-only and the only automatic one; Other has no default; offered non-Other charges need a non-zero default; saving sets the location's automatic service rate (`serviceChargeBps`) — the single source used by order totals (A-206, A-213, A-298).
17. **Stations:** code 2–6 upper-case unique per location; can't move location; can't be deleted while products route to it (`STATION_IN_USE {count}`) (A-306).
18. **Receipt printer:** per location, 2–40 chars; used by receipt printing and reprints (A-222, A-306).
19. **Languages:** English always on; canonical order `en, ta, si`; default must be enabled (`defaultLanguageOff`) (A-307).
20. **Features & limits** are read-only for the tenant (A-308).
21. **Business:** logo text stored upper-case; blank phone/tax number/colour clear the field; currency read-only (A-303); `uiMode` default `modern`, `allowStaffUiChoice` default `false`, `palette` default `semantic`, `modernTheme` default `blue`, `sharedTables` default `false`, `customerDisplay` default all on.
22. **Customer display:** only the six on/off options are stored server-side. The promo slides (images) and the static payment QR are kept **per till in browser storage** for now — no backend endpoint or upload in this release (future: an asset endpoint).

---

## 6. State machines

### 6.1 Location active flag

```mermaid
stateDiagram-v2
  [*] --> Active: POST (isActive default true; LIMIT_REACHED check)
  [*] --> Inactive: POST isActive=false (no limit check)
  Active --> Inactive: PUT isActive=false (not CURRENT_LOCATION, not LAST_LOCATION)
  Inactive --> Active: PUT isActive=true (LIMIT_REACHED check)
```

### 6.2 Sign-in (TenantUser) status

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: POST (LIMIT_REACHED check)
  [*] --> INACTIVE: POST status=INACTIVE
  ACTIVE --> INACTIVE: PUT (not SELF_DEACTIVATE, not LAST_ADMIN)
  INACTIVE --> ACTIVE: PUT (LIMIT_REACHED check)
```

### 6.3 Device

```mermaid
stateDiagram-v2
  [*] --> Active_Unpaired: POST (code issued)
  Active_Unpaired --> Active_Paired: (pairing — simulated / future endpoint)
  Active_Paired --> Active_Unpaired: POST /:id/code (new code)
  Active_Paired --> Inactive: PUT isActive=false (DEVICE_SHIFT_OPEN check)
  Active_Unpaired --> Inactive: PUT isActive=false (DEVICE_SHIFT_OPEN check)
  Inactive --> Active_Paired: PUT isActive=true (LIMIT_REACHED check)
```

| Transition                                  | Illegal → error                          |
| ------------------------------------------- | ---------------------------------------- |
| Location deactivate (current / last)        | `409 CURRENT_LOCATION` / `LAST_LOCATION` |
| Location / device / user activate over plan | `409 LIMIT_REACHED {limit, max}`         |
| User self-deactivate                        | `409 SELF_DEACTIVATE`                    |
| Change that removes the last admin          | `409 LAST_ADMIN`                         |
| Device move/deactivate with open shift      | `409 DEVICE_SHIFT_OPEN`                  |
| Owner role edit/delete                      | `409 ROLE_LOCKED`                        |
| Role delete while held                      | `409 ROLE_IN_USE {count}`                |
| Station delete while routed                 | `409 STATION_IN_USE {count}`             |

---

## 7. Sensitive actions used

None. Settings writes are protected by `settings.manage` + audit, not by PIN (A-297).

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/settings.test.ts`)

> **Phase 1:** the expected figures below come from the full-doc seed. Where the Phase 1 seed differs (no Van location, no transfers, no ingredients), **P1-12 §12 is authoritative**.

Seed: owner `owner@pilot.demo` (Owner/Admin, all locations, `tu_01`, employee `emp_01`); manager (no `settings.manage`); pilot has 4 active locations (MAIN, BAKERY, STORE, VAN1), 6 active devices, 7 active sign-ins; limits 10/30/50. Tests sign in at `loc_01MAIN` with no device unless stated.

> **Phase 1:** counts and ids come from the P1-12 seed (same identity seed as the full doc). Tests 16 and 25 need P1-08 cash shifts (`POST /staff/cash-shifts`, `POST /staff/cash-shifts/:id/close`); tests 14 and 18 need P1-04 orders; test 29 needs P1-05 shared tables.

**Access**

1. Given manager, When `GET /settings/charges?locationId=loc_01MAIN`, `GET /settings/locations`, `GET /settings/users`, `GET /settings/roles`, Then each → 403.
2. Given manager, When `GET /settings/business`, `/devices`, `/payments`, `/printers?locationId=loc_01MAIN`, `/languages`, `/features`, Then each → 403.

**SET-007 charges** 3. Given owner, When `GET /settings/charges?locationId=loc_01MAIN`, Then codes/offered = `[SERVICE ✓, DELIVERY ✓, PACKAGING ✓, OTHER ✓]`. When saving with SERVICE `defaultValue: 1200` and PACKAGING `offered: false`, Then `GET /pos-settings` (Main) `serviceChargeBps = 1200`; `GET /charge-types` codes = `['SERVICE','DELIVERY','OTHER']`; newest audit event `{action:'settings.charges.update', entityLabel:'Main Restaurant'}`. When saving again with SERVICE `automatic: false`, Then `serviceChargeBps = 0`. 4. Given owner, When saving with SERVICE `mode:'FIXED'` and DELIVERY `automatic:true`, Then `400` with `fieldErrors {'charges.0.mode':'validation.servicePercent','charges.1.automatic':'validation.onlyServiceAutomatic'}`.

**SET-002 locations** 5. Given owner, When `POST /settings/locations {code:'gal', name:'Galle Road', type:'RETAIL', address:'12 Galle Road, Colombo 3', pos:{taxLabel:'VAT', taxRateBps:1800, maxDiscountBps:2000, returnWindowDays:14, receiptFooter:'Thanks!'}}`, Then `{code:'GAL', isActive:true, userCount:1}`; `/me.locations` contains it; signed in at the new location, `GET /pos-settings` has `taxRateBps 1800, returnWindowDays 14`; `GET /charge-types` = `[]`. 6. Given owner, When creating with `code:'main'`, Then `409 {fieldErrors:{code:'validation.codeTaken'}}`. When creating 6 more (`X0`…`X5`) to reach 10 active, Then the next (`X9`) → `409 {reason:'LIMIT_REACHED', max:10}`. 7. Given owner working at Main, When `PUT /settings/locations/loc_01MAIN` with `isActive:false`, Then `409 {reason:'CURRENT_LOCATION'}`. When deactivating Bakery, Then `/me.locations` no longer contains it, and `GET /settings/locations` still lists it with `isActive:false`.

**SET-003 users** 8. Given owner at Bakery, When verifying PIN 6666 (Priya, no sign-in) for `pos.drawer.open`, Then `EMPLOYEE_NOT_AUTHORIZED`. When `POST /settings/users {email:'Priya@Pilot.demo', displayName:'Priya Nathan', password:'bakery123', roleIds:['rol_T1_CASHIER'], locationIds:['loc_01BAKERY'], employeeId:'emp_06'}`, Then `{email:'priya@pilot.demo', status:'ACTIVE', employee.fullName:'Priya Nathan'}`, and PIN 6666 now verifies for `pos.drawer.open`. When creating another sign-in for `emp_06`, Then `fieldErrors.employeeId = 'validation.employeeHasLogin'`. When creating with `email:'cashier@pilot.demo'`, Then `fieldErrors.email = 'validation.emailTaken'`. When Priya signs in (`bakery123`) at Bakery, Then `/me.locations` ids = `['loc_01BAKERY']`. 9. Given the cashier's token, and owner sets the cashier (`search:'fathima'`) `status:'INACTIVE'`, When the cashier's token calls `/me`, Then 401; When logging in as cashier, Then `403 {reason:'ACCOUNT_DISABLED'}`. 10. Given owner (`isYou`), When updating self with `status:'INACTIVE'`, Then `{reason:'SELF_DEACTIVATE'}`; When updating self with `roleIds:['rol_T1_MANAGER']`, Then `409 {reason:'LAST_ADMIN'}`. 11. Given owner, When `POST /settings/users/<cashier>/password {password:'newpass99'}`, Then login with `newpass99` succeeds; newest audit event `{action:'settings.user.password', after:null}`.

**SET-004 roles** 12. Given owner, When `POST /settings/roles {name:'Senior cashier', permissions:['dashboard.view','pos.sale.create','pos.discount.apply']}`, Then `{code:'SENIOR_CASHIER', userCount:0}`; creating `'senior CASHIER'` → `fieldErrors.name = 'validation.nameTaken'`. When the cashier is moved to that role and the role gains `pos.refund`, Then the cashier's `/me.permissions` include `pos.discount.apply` and `pos.refund`. When deleting the role, Then `{reason:'ROLE_IN_USE', count:1}`. 13. Given owner, When `PUT /settings/roles/rol_T1_OWNER` or `DELETE` it, Then `{reason:'ROLE_LOCKED'}`. When creating `Temp` (`kot.view`) and deleting it, Then 204 and it is gone from the list.

**SET-001 business** 14. Given owner on `dev_01`, When `GET /settings/business`, Then `{name:'Pilot Foods & Bakery', currency:'LKR'}`. When saving with `name:'Pilot Foods', logoText:'pf', primaryColor:'oklch(0.6 0.13 230)', taxRegNo:'VAT-123456789'`, Then `/me.tenant` = `{name:'Pilot Foods', branding:{logoText:'PF', primaryColor:'oklch(0.6 0.13 230)'}}`; a new paid order's receipt `business` = `{name:'Pilot Foods', logoText:'PF', phone:'+94 11 234 5678', taxRegNo:'VAT-123456789'}`.

**SET-005 devices** 15. Given owner on `dev_02`, When `POST /settings/devices {name:'Counter POS 2', type:'POS_TERMINAL', locationId:'loc_01MAIN'}`, Then `{isActive:true, paired:false, locationName:'Main Restaurant'}`, `activationCode` matches `^\d{6}$`; `POST /:id/code` returns another 6-digit code. Given `/me.device.id = 'dev_02'`, When `PUT /settings/devices/dev_02 {…, isActive:false}`, Then `/me.device` is `null` and `GET /devices?locationId=loc_01MAIN` excludes `dev_02`. 16. Given owner on `dev_01` with an OPEN cash shift, When moving `dev_01` to `loc_01BAKERY`, Then `409 {reason:'DEVICE_SHIFT_OPEN'}`; renaming it to `'Front counter'` succeeds. 17. Given owner (6 active devices, max 30), When creating 24 tablets, Then the 25th → `{reason:'LIMIT_REACHED', limit:'devices', max:30}`.

**SET-006 payments** 18. Given owner on `dev_01`, When `PUT /settings/payments` with CASH false, CARD true, BANK_TRANSFER false, CREDIT true, Then `GET /payment-methods` = `[CASH true, CARD true, BANK_TRANSFER false, CREDIT true]`; paying an order by BANK_TRANSFER → `400 {fieldErrors:{method:'validation.methodOff'}}`; paying by CARD → `PAID`.

**SET-008 printers** 19. Given owner on `dev_01`, When `GET /settings/printers?locationId=loc_01MAIN`, Then `receiptPrinter 'Receipt Printer'` and station `st_01KITCHEN` has `productCount > 0`; deleting it → `{reason:'STATION_IN_USE', count: productCount}`. When saving `receiptPrinter:'Front Counter Printer'` and printing a paid order's receipt, Then `{printer:'Front Counter Printer'}`. When creating station `{code:'grl', name:'Grill', printerName:'Grill Printer'}` at Main, Then `{code:'GRL', productCount:0}`; creating `GRL` again → `fieldErrors.code 'validation.codeTaken'`; `GET /kitchen-stations?locationId=loc_01MAIN` names include `Grill`; deleting it → gone from `GET /settings/printers`.

**SET-009 languages** 20. Given owner, When `GET /settings/languages`, Then `languages = ['en','ta','si']`, `ta` coverage `products > 0`, `productsTranslated > 0`. When saving `{defaultLanguage:'si', languages:['ta']}`, Then `fieldErrors.defaultLanguage = 'validation.defaultLanguageOff'`. When saving `{defaultLanguage:'ta', languages:['ta']}`, Then `{defaultLanguage:'ta', languages:['en','ta']}` and `/me.tenant` matches.

**SET-010 features** 21. Given owner, When `GET /settings/features`, Then `status 'ACTIVE'`; features contain `{ADVANCED_REPORTING, false}` and `{KOT, true}`; `limits = [{locations,4,10},{devices,6,30},{users,7,50}]`. > **Phase 1:** additionally, `features` has 14 entries and exactly `POS_RETAIL, POS_RESTAURANT, KOT, TABLE_MANAGEMENT, DELIVERY, INVENTORY, HR` are `enabled: true`; `PURCHASING, RECIPES, BAKERY_PRODUCTION, WHOLESALE, FIELD_SALES, ATTENDANCE, ADVANCED_REPORTING` are `enabled: false`.

**Additional backend tests (UI mode, working tree)** 22. `PUT /settings/business` without `uiMode`/`allowStaffUiChoice` → saved as `modern` / `false`; with `{uiMode:'classic', allowStaffUiChoice:true}` → `/me.tenant.branding` reflects both. 23. `PUT /settings/devices/dev_01 {…, uiMode:'classic'}` → `/me.device.uiMode = 'classic'`; then `PUT` without `uiMode` keeps `classic`; `PUT` with `uiMode:null` → `null`. 24. `PUT /me/preferences {uiMode:'retro'}` → `400 {field:'uiMode'}`; `{uiMode:'classic'}` → `/me.tenantUser.uiMode = 'classic'` even when `allowStaffUiChoice` is false. 25. Deactivating a device whose shift is open → `DEVICE_SHIFT_OPEN`; after closing the shift → succeeds.

**Additional backend tests (2026-10-19 business additions)** 26. `PUT /settings/business` without `palette`/`modernTheme`/`sharedTables`/`customerDisplay` → `GET` returns `semantic` / `blue` / `false` / all six `true`. 27. `PUT` with `{palette:'original', modernTheme:'teal'}` → `/me.tenant.branding` has both; `{modernTheme:'pink'}` → `400 {fieldErrors:{modernTheme:'validation.invalid'}}`. 28. `PUT` with `customerDisplay:{enabled:true, showItems:false}` → `GET` returns `showItems:false` and the other four `true`; `/me.tenant.customerDisplay` matches. 29. `PUT` with `sharedTables:true` → two `POST /orders` DINE_IN on the same table both succeed (P1-05 T-08-02a); with `false` → the second gets `409 TABLE_OCCUPIED`.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/settings/
  settings.module.ts
  business.controller.ts     business.service.ts       # SET-001
  locations.controller.ts    locations.service.ts      # SET-002
  users.controller.ts        users.service.ts          # SET-003
  roles.controller.ts        roles.service.ts          # SET-004
  devices.controller.ts      devices.service.ts        # SET-005
  payments.controller.ts     payments.service.ts       # SET-006 (also used by POS GET /payment-methods)
  charges.controller.ts      charges.service.ts        # SET-007 (also used by POS GET /charge-types)
  printers.controller.ts     printers.service.ts       # SET-008 printers + stations
  languages.controller.ts    languages.service.ts      # SET-009
  features.controller.ts     features.service.ts       # SET-010
  plan-limits.service.ts                               # checkLimit(), counts
  admin-guard.service.ts                               # requireAnAdmin()
  pos-settings.repository.ts                           # posRow(tx, locationId) upsert-on-first-write, read-with-defaults
  dto/*.dto.ts
  settings.e2e-spec.ts
```

Dependencies: `PrismaService`, `RequestContext`, `AuditService`, `PasswordHasher` (P1-02), `CashShiftsService.hasOpenShift(deviceId)` (P1-08 — **Phase 1:** build P1-08 cash shifts before, or together with, `PUT /settings/devices/:id`). Controllers: `@Controller('settings')` + `@RequirePermission('settings.manage')`.

### 9.2 Helpers

```ts
async function checkLimit(tx, tenantId: string, limit: 'locations' | 'devices' | 'users') {
  const row = await tx.tenantLimit.findUnique({
    where: { tenantId_code: { tenantId, code: limit } },
  });
  if (!row) return;
  const inUse =
    limit === 'locations'
      ? await tx.location.count({ where: { tenantId, isActive: true } })
      : limit === 'devices'
        ? await tx.device.count({ where: { tenantId, isActive: true } })
        : await tx.tenantUser.count({ where: { tenantId, status: 'ACTIVE' } });
  if (inUse >= row.max)
    throw new ApiException('CONFLICT', 409, `Your plan allows ${row.max} ${limit}`, {
      reason: 'LIMIT_REACHED',
      limit,
      max: row.max,
    });
}

/** Simulate the change and require ≥1 ACTIVE user with a role granting settings.manage. */
async function requireAnAdmin(
  tx,
  tenantId: string,
  change: {
    user?: { id: string; status: string; roleIds: string[] };
    role?: { id: string; permissions: string[] };
  },
) {
  const roles = await tx.role.findMany({
    where: { tenantId },
    select: { id: true, permissions: true },
  });
  const adminRoles = new Set(
    roles
      .map((r) =>
        change.role && r.id === change.role.id ? { ...r, permissions: change.role.permissions } : r,
      )
      .filter((r) => r.permissions.includes('settings.manage'))
      .map((r) => r.id),
  );
  const users = await tx.tenantUser.findMany({
    where: { tenantId },
    select: { id: true, status: true, roles: { select: { roleId: true } } },
  });
  const admins = users
    .map((u) =>
      change.user && u.id === change.user.id
        ? { id: u.id, status: change.user.status, roleIds: change.user.roleIds }
        : { id: u.id, status: u.status, roleIds: u.roles.map((r) => r.roleId) },
    )
    .filter((u) => u.status === 'ACTIVE' && u.roleIds.some((id) => adminRoles.has(id)));
  if (admins.length === 0)
    throw new ApiException('CONFLICT', 409, 'At least one active login must keep settings access', {
      reason: 'LAST_ADMIN',
    });
}

function roleCode(name: string, used: Set<string>) {
  const base =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'ROLE';
  let code = base;
  for (let n = 2; used.has(code); n++) code = `${base}_${n}`;
  return code;
}

async function posRow(tx, tenantId: string, locationId: string) {
  // created on first write
  return tx.locationPosSettings.upsert({
    where: { locationId },
    update: {},
    create: { locationId, tenantId, ...DEFAULT_POS },
  });
}
```

Run `requireAnAdmin` **inside** the same transaction as the write and lock the tenant's admin set (e.g. `SELECT … FROM "TenantUser" WHERE "tenantId"=$1 FOR UPDATE`) so two concurrent demotions can't both pass.

### 9.3 Charges save

```ts
const CODES = ['SERVICE', 'DELIVERY', 'PACKAGING', 'OTHER'] as const;
await prisma.$transaction(async (tx) => {
  const before = await this.view(tx, location.id);
  await tx.locationChargeType.deleteMany({ where: { locationId: location.id } });
  const offered = CODES.flatMap((code, position) => {
    const c = body.charges.find((x) => x.code === code);
    return c?.offered
      ? [
          {
            tenantId,
            locationId: location.id,
            code,
            position,
            name: c.name,
            mode: c.mode,
            defaultValue: c.defaultValue,
            automatic: c.automatic,
          },
        ]
      : [];
  });
  if (offered.length) await tx.locationChargeType.createMany({ data: offered });
  const service = offered.find((c) => c.code === 'SERVICE');
  await posRow(tx, tenantId, location.id);
  await tx.locationPosSettings.update({
    where: { locationId: location.id },
    data: { serviceChargeBps: service?.automatic ? (service.defaultValue ?? 0) : 0 },
  });
  const after = await this.view(tx, location.id);
  await this.audit.record(tx, ctx, {
    action: 'settings.charges.update',
    entity: 'location',
    entityId: location.id,
    entityLabel: location.name,
    before,
    after,
  });
  return after;
});
```

### 9.4 DTO notes

- `businessSchema` defaults: `@IsOptional()` + service-level `?? 'modern'` / `?? false` for `uiMode`/`allowStaffUiChoice`. `primaryColor` must accept `null` (`@ValidateIf(o => o.primaryColor !== null)`).
- `DeviceRequest.uiMode`: distinguish **absent** (keep) from **null** (clear) — don't let `ValidationPipe`/`class-transformer` collapse them; check `'uiMode' in body` on the raw body or use `@Transform` with `obj`.
- `UserRequest.employeeId`: absent and null both mean "unlink" on update.
- Cross-field `chargeSettingSchema` rules: implement in a custom validator that emits keys at `charges.<i>.<field>`; the uniqueness rule emits `charges`.
- `languageSettingsSchema`: apply the transform (canonical order, English forced) **before** the default-language check.
- Upper-case transforms: location `code`, station `code`, business `logoText`; lower-case + trim: user `email`.

### 9.5 Consumers (other docs) that read these settings

| Setting                                                                                         | Consumer                                                                                                |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `LocationPosSettings` (tax, discount cap, return window, footer, service rate, receipt printer) | `GET /pos-settings` (P1-03 Part B), order totals (P1-04), returns window (P1-04), receipt print (P1-04) |
| `LocationChargeType`                                                                            | `GET /charge-types`, POS adjustments (P1-03 Part B / P1-04)                                             |
| `TenantPaymentMethod`                                                                           | `GET /payment-methods`, `POST /orders/:id/payments`, customer payments (P1-06)                          |
| `KitchenStation`                                                                                | `GET /kitchen-stations`, location products routing (P1-03 Part A), KOT printing (P1-05)                 |
| `Tenant` branding / languages / timezone                                                        | `GET /me` (P1-02), receipts (P1-04), every "today" computation                                          |
| `Device.isActive`, `Device.uiMode`                                                              | request context device resolution (P1-01 §5.2), `GET /devices`, `/me`                                   |
| `Role.permissions`, `TenantUser`                                                                | request context permissions, PIN authority (P1-02)                                                      |

---

## Open questions (Phase 1)

1. **Seed counts in §8.** Tests 6, 17 and 21 rely on the full seed (4 active locations incl. `VAN1`, 6 active devices, 7 active sign-ins). Confirm P1-12 keeps the `VAN1` location (it is only a `LocationType`, field sales stay OFF) or adjust the numbers.
2. **Source cross-reference fixed.** Full-doc 18 cites customer payments as "09" (`(07/09)`, "customer payments (09)"); customers are full-doc 10, so this file points to P1-06. Confirm no delivery (P1-05) behaviour was meant.
