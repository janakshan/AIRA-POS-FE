# 16 — Staff & HR (HR-001…006)

> Module: `staff` · Screens: HR-001 Employees, HR-002 Employee detail, HR-003 Attendance (PIN clock), HR-004 Roster + Cash-drawer shifts, HR-005 Staff meals, HR-006 Food allowance.
> Behaviour reference (source of truth): `fe-reference/mocks/handlers/staff.ts` (+ `staff.test.ts`), types `fe-reference/types/staff.ts`, validation `fe-reference/validation/staff.ts`, seed `fe-reference/mocks/db/staff-seed.ts`.
> Assumptions cited: A-001, A-002, A-243, A-246, A-257, A-281…A-286, A-295, A-300, A-304, A-312.
> Conventions (prefix, headers, error envelope, money, IDs, timezone, transactions, audit) are in `01-architecture-and-conventions.md` and are **not** repeated. PIN verification for sensitive actions (`POST /employee-verifications`) is in `02-auth-and-identity.md`; `SensitiveActionService.consume()` in `03-access-control.md`; `AuditService.record()` in `04-audit-and-reasons.md`; stock ledger `InventoryService.postMovement()` in `11-inventory.md`; recipe/prepared-plate consumption in `13-recipes.md` (or wherever `postSaleStock` is specified). This doc references them, it does not redefine them.

---

## 1. Purpose & scope

The staff module manages the people who work for the tenant (not their logins — logins are `TenantUser`s, see 02 and 18 §SET-003):

| Area                                      | What it does                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Employees** (HR-001/002)                | Tenant staff records: code, name, job title, phone, work locations, active flag, a 4-digit **PIN** (used for clock-in, cash-drawer shifts and every PIN approval in the system) and a monthly **food allowance** (default Rs 5,000). Optional link to a login (`TenantUser.employeeId`) gives the PIN the authority of that login's roles (A-001, A-002, A-300). |
| **Attendance** (HR-003)                   | Clock in / clock out by typing a PIN on a shared device (toggle). Day sheet per location compares clock-ins against the roster: `ON_TIME`, `LATE` (> 10 min grace), `ABSENT`, `UPCOMING`, `UNROSTERED`, `OFF` (A-282).                                                                                                                                           |
| **Roster** (HR-004a)                      | Shift templates (Morning 06:00–14:00, Evening 14:00–22:00) assigned per employee × location × date. Weeks start on **Monday** (A-283).                                                                                                                                                                                                                           |
| **Cash-drawer shifts** (HR-004b, SCN-005) | One open shift per device: open with PIN + float; cash in / cash out events; close with a count and PIN; expected cash and variance are derived from the till's cash payments; handover = next opener uses the last count as float (A-283).                                                                                                                      |
| **Staff meals** (HR-005, §22)             | Food eaten by staff: no payment, but stock leaves exactly like a sale, posted as `STAFF_MEAL` (recipes consume ingredients). Valued at the location's sale price. Manager PIN + reason. Same-day void puts stock back and marks the meal `VOIDED` (A-284, A-312).                                                                                                |
| **Food allowance** (HR-006, §23)          | Per employee per calendar month: allowance, eaten, remaining, excess (for salary deduction). No carry-over (A-285).                                                                                                                                                                                                                                              |

Out of scope (README "future"): breaks, approvals, fingerprint/GPS clock-in, payroll integration, salary/contract data, shift-template CRUD (templates are seeded — see §5 rule 14).

---

## 2. Feature gate & permissions

| Endpoint                             | Feature (`@RequireFeature`) | Permission (`@RequirePermission`)                            | Location header                            | Notes                 |
| ------------------------------------ | --------------------------- | ------------------------------------------------------------ | ------------------------------------------ | --------------------- |
| `GET /staff/employees`               | `HR`                        | `staff.view`                                                 | optional                                   |                       |
| `GET /staff/employees/:id`           | `HR`                        | `staff.view`                                                 | optional                                   |                       |
| `POST /staff/employees`              | `HR`                        | `staff.manage`                                               | optional                                   |                       |
| `PUT /staff/employees/:id`           | `HR`                        | `staff.manage`                                               | optional                                   |                       |
| `GET /staff/attendance`              | `ATTENDANCE`                | `staff.view`                                                 | optional (default for `locationId`)        |                       |
| `GET /staff/attendance/history`      | `ATTENDANCE`                | `staff.view`                                                 | optional                                   |                       |
| `POST /staff/attendance/clock`       | `ATTENDANCE`                | **none** (any signed-in user; the PIN identifies the person) | optional (default for `locationId`)        |                       |
| `GET /staff/roster`                  | `ATTENDANCE`                | `staff.view`                                                 | optional (default for `locationId`)        |                       |
| `PUT /staff/roster`                  | `ATTENDANCE`                | `staff.manage`                                               | optional                                   |                       |
| `GET /staff/cash-shifts`             | **none**                    | `pos.drawer.open`                                            | optional (default for `locationId`)        |                       |
| `GET /staff/cash-shifts/current`     | **none**                    | `pos.drawer.open`                                            | optional; uses `X-Device-Id`               |                       |
| `POST /staff/cash-shifts`            | **none**                    | `pos.drawer.open`                                            | **required** (`@RequireLocation`) + device |                       |
| `POST /staff/cash-shifts/:id/events` | **none**                    | `pos.drawer.open`                                            | optional                                   |                       |
| `POST /staff/cash-shifts/:id/close`  | **none**                    | `pos.drawer.open`                                            | optional                                   |                       |
| `GET /staff/meals`                   | `HR`                        | `staff.view`                                                 | optional                                   |                       |
| `POST /staff/meals`                  | `HR`                        | `staff.manage` **OR** `pos.sale.create` (custom guard)       | **required**                               | PIN `staff.meal`      |
| `POST /staff/meals/:id/void`         | `HR`                        | `staff.view`                                                 | optional                                   | PIN `staff.meal.void` |
| `GET /staff/allowance`               | `HR`                        | `staff.manage`                                               | optional                                   |                       |

Guard evaluation order (matches the mock; FE tests depend on which error wins): **authentication → (location header resolution) → feature → permission → body validation → business checks**. Example: the grocery owner (`ten_02GROCERY`, has every permission, no `HR`) gets `FEATURE_NOT_ENABLED` on `GET /staff/employees`; a pilot cashier (has `HR`, lacks `staff.view`) gets `FORBIDDEN`.

`POST /staff/meals` permission guard: pass if `ctx.permissions.has('staff.manage')`; otherwise require `pos.sale.create` (error: `FORBIDDEN { permission: 'pos.sale.create' }`). Implement as `@RequireAnyPermission('staff.manage','pos.sale.create')` or inline.

Seeded role holdings (`fe-reference/mocks/db/seed.ts`): Owner = all; Manager = all except `settings.manage`; Cashier = `dashboard.view, pos.sale.create, pos.drawer.open, delivery.manage, catalog.view, customer.view, customer.manage, inventory.view`; Waiter, Kitchen, Field Sales Rep, Delivery Rider have no `staff.*` and no `pos.drawer.open`.

### 2.1 Location access helper used throughout this module

The mock uses `requireLocationAccess(ctx, locationId)`: the id must be one of `ctx.locations` (the caller's **active, allowed** locations). Failure is **not** `LOCATION_NOT_ALLOWED` — it is:

```json
HTTP 403
{ "error": { "code": "FORBIDDEN", "message": "No access to that location", "requestId": "req_…",
  "details": { "reason": "LOCATION_ACCESS", "locationId": "loc_01STORE" } } }
```

FE tests assert `code: 'FORBIDDEN'` for these cases (e.g. a manager editing an employee's Central Store assignment). Use exactly this for every `locationId` taken from a query param or body in this module. (`LOCATION_NOT_ALLOWED` remains only for a bad `X-Location-Id` header, 01 §5.2.)

---

## 3. Data model

> Prisma models below are the staff module's tables. `Employee` may also be declared by 02 (identity); if so, merge these columns into that model — this doc is authoritative for the HR columns (`phone`, `monthlyFoodAllowanceMinor`, `joinedAt`, location order, PIN storage). The consolidated schema lives in `20-prisma-schema.md`.

### 3.1 Enums

```prisma
enum AttendanceMethod { PIN }
enum CashShiftStatus  { OPEN CLOSED }
enum CashShiftEventType { CASH_IN CASH_OUT }
enum StaffMealSource  { HR POS }
enum StaffMealStatus  { RECORDED VOIDED }
```

`AttendanceStatus` (`ON_TIME | LATE | ABSENT | UPCOMING | UNROSTERED | OFF`) is **derived**, never stored.

### 3.2 Employee

```prisma
model Employee {
  id                        String   @id                 // "emp_<ulid>"
  tenantId                  String
  code                      String                       // "E001", "E002"… per tenant
  fullName                  String                       // 2–80
  jobTitle                  String                       // 2–40
  phone                     String?                      // E.164, e.g. "+94771112233"
  isActive                  Boolean  @default(true)
  monthlyFoodAllowanceMinor Int      @default(500000)    // §23, Rs 5,000.00
  joinedAt                  DateTime? @db.Date           // serialised "YYYY-MM-DD"
  pinHash                   String                       // argon2id(pin) — never returned
  pinLookup                 String                       // HMAC-SHA256(PIN_PEPPER, tenantId + ":" + pin), hex — never returned
  createdAt                 DateTime @default(now())
  updatedAt                 DateTime @updatedAt

  tenant        Tenant              @relation(fields: [tenantId], references: [id])
  locations     EmployeeLocation[]
  attendance    AttendanceRecord[]
  roster        RosterAssignment[]
  meals         StaffMeal[]
  tenantUser    TenantUser?         // TenantUser.employeeId @unique (see 02/18)

  @@unique([tenantId, code])
  @@unique([tenantId, pinLookup])            // A-281: PIN unique within the tenant
  @@index([tenantId, isActive])
}

model EmployeeLocation {
  tenantId   String
  employeeId String
  locationId String
  position   Int      // preserves the order of `locationIds` as sent (EmployeeView.locations is "in order")

  employee   Employee @relation(fields: [employeeId], references: [id], onDelete: Cascade)
  location   Location @relation(fields: [locationId], references: [id])

  @@id([employeeId, locationId])
  @@index([tenantId, locationId])
}
```

Field notes:

- `code`: mock generates `E` + `(count of tenant employees + 1)` zero-padded to 3 (`E009` for the 9th pilot employee). **Decision for backend:** generate with `DocumentNumberService.next(tx, { scope: 'EMPLOYEE', key: tenantId })` formatted `E` + 3-digit pad (grows to 4+ digits after 999). The sequence must be seeded to the current max so the next pilot employee is `E009` (test expects it). Count-based numbering can collide after deletions; employees are never deleted, but the sequence is safer.
- `monthlyFoodAllowanceMinor`: request field is required on every create/update (min 0). The type allows it to be absent on legacy rows → treat absent as `500000` (`DEFAULT_ALLOWANCE`).
- `joinedAt`: set to **today (tenant timezone)** on create; not editable via API.
- **PIN storage** (A-281: "unique within the tenant; never shown"). PINs are looked up **by value** (clock-in, cash shifts, `/employee-verifications` type a PIN without saying who). A slow salted hash (argon2/bcrypt) alone cannot be indexed, so:
  - `pinLookup = HMAC-SHA256(key = env PIN_PEPPER, msg = tenantId + ':' + pin)` (hex) — deterministic, indexed, enforces uniqueness, used to find the employee. Without the server-side pepper the 10 000 possible PINs can't be brute-forced from a DB dump.
  - `pinHash = argon2id(pin)` — verified after the lookup (`argon2.verify(pinHash, pin)`) as defence in depth. (If 02 defines a single `PinService`, use it; it must expose `lookupKey(tenantId, pin)` and `hash/verify`.)
  - **Decision for backend:** if the team prefers argon2-only, the lookup becomes "load all active employees of the tenant [at the location] and `verify` each" — acceptable only for small tenants (each verify ≈ 50 ms). The HMAC column is recommended.
  - Uniqueness includes **inactive** employees (mock compares against every employee of the tenant).
  - Never log, audit, or return the PIN. Audit snapshots use `"pin": "••••"` (exactly four U+2022 bullets).

### 3.3 Shift templates & roster

```prisma
model ShiftTemplate {
  id        String @id            // "tpl_<ulid>" (seed uses "tpl_MORNING", "tpl_EVENING")
  tenantId  String
  name      String                // "Morning"
  start     String                // "HH:MM" local (tenant timezone)
  end       String                // "HH:MM" local — informational only (never used in status maths)
  createdAt DateTime @default(now())

  @@unique([tenantId, name])
  @@index([tenantId])
}

model RosterAssignment {
  id         String   @id          // "ros_<ulid>"
  tenantId   String
  locationId String
  employeeId String
  date       DateTime @db.Date     // local calendar date "YYYY-MM-DD"
  templateId String

  employee   Employee      @relation(fields: [employeeId], references: [id])
  template   ShiftTemplate @relation(fields: [templateId], references: [id])
  location   Location      @relation(fields: [locationId], references: [id])

  @@unique([tenantId, employeeId, locationId, date])   // one shift per employee per location per day
  @@index([tenantId, locationId, date])
}
```

Templates are returned ordered by creation (seed order Morning, Evening — test expects `['Morning','Evening']`). Order by `createdAt, id`.

### 3.4 Attendance

```prisma
model AttendanceRecord {
  id         String           @id                 // "att_<ulid>"
  tenantId   String
  employeeId String
  locationId String
  date       DateTime         @db.Date            // local date of the CLOCK-IN (tenant tz); clock-out never changes it
  clockInAt  DateTime         @db.Timestamptz(3)
  clockOutAt DateTime?        @db.Timestamptz(3)  // null = clocked in now
  method     AttendanceMethod @default(PIN)

  @@index([tenantId, locationId, date])
  @@index([tenantId, employeeId, clockInAt])
}
```

Raw-SQL migration (Prisma can't express partial uniques) — **at most one open record per employee** (guards concurrent double clock-in):

```sql
CREATE UNIQUE INDEX "AttendanceRecord_open_per_employee"
  ON "AttendanceRecord" ("tenantId", "employeeId") WHERE "clockOutAt" IS NULL;
```

`minutes`, `employeeName`, `locationName` are derived in responses.

### 3.5 Cash-drawer shifts

```prisma
model CashShift {
  id                 String          @id          // "sft_<ulid>"
  tenantId           String
  number             String                       // "SFT-000001" per tenant
  locationId         String
  deviceId           String
  deviceName         String                       // snapshot at open
  status             CashShiftStatus @default(OPEN)
  openedByEmployeeId String
  openedByName       String                       // employee fullName snapshot
  openedAt           DateTime        @db.Timestamptz(3)
  openingFloatMinor  Int
  closedByEmployeeId String?
  closedByName       String?
  closedAt           DateTime?       @db.Timestamptz(3)
  countedCashMinor   Int?
  note               String?                      // ≤200, close note
  // Snapshot written at close (recommended; the mock derives them on every read):
  cashSalesMinor     Int?
  cashRefundsMinor   Int?
  expectedCashMinor  Int?
  varianceMinor      Int?

  events             CashShiftEvent[]

  @@unique([tenantId, number])
  @@index([tenantId, locationId, openedAt])
  @@index([tenantId, deviceId, status])
  @@index([tenantId, closedByEmployeeId, closedAt])   // REP-007
}

model CashShiftEvent {
  id            String             @id            // "cse_<ulid>"
  tenantId      String
  shiftId       String
  type          CashShiftEventType
  amountMinor   Int                               // > 0
  note          String                            // 3–120
  byTenantUserId String
  byName        String                            // signed-in user's displayName (no PIN)
  at            DateTime           @db.Timestamptz(3)

  shift         CashShift @relation(fields: [shiftId], references: [id])
  @@index([shiftId, at])
}
```

```sql
CREATE UNIQUE INDEX "CashShift_one_open_per_device"
  ON "CashShift" ("tenantId", "deviceId") WHERE "status" = 'OPEN';
```

Dependency on 07 (orders): expected cash reads `Payment` rows (`method`, `kind`, `amountMinor`, `createdAt`) joined to `Order.deviceId`. See §5 rule 22 for the recommended `Payment.deviceId` column.

### 3.6 Staff meals

```prisma
model StaffMeal {
  id                       String          @id    // "sml_<ulid>"
  tenantId                 String
  number                   String                 // "SML-000001" per tenant
  employeeId               String
  employeeName             String                 // snapshot
  locationId               String
  valueMinor               Int                    // Σ lineValue
  source                   StaffMealSource @default(HR)
  approvedByEmployeeId     String
  approvedByName           String
  reasonCode               String
  reasonLabel              String
  reasonComment            String?
  recordedByTenantUserId   String
  recordedByName           String                 // signed-in user's displayName
  at                       DateTime        @db.Timestamptz(3)
  status                   StaffMealStatus @default(RECORDED)
  // Void (A-312) — all null while RECORDED
  voidedAt                 DateTime?       @db.Timestamptz(3)
  voidedByTenantUserId     String?
  voidedByName             String?
  voidApprovedByEmployeeId String?
  voidApprovedByName       String?
  voidReasonCode           String?
  voidReasonLabel          String?
  voidReasonComment        String?

  lines                    StaffMealLine[]

  @@unique([tenantId, number])
  @@index([tenantId, at])
  @@index([tenantId, employeeId, at])
  @@index([tenantId, locationId, at])
}

model StaffMealLine {
  id             String @id
  tenantId       String
  mealId         String
  position       Int
  productId      String
  code           String          // product code snapshot
  name           String          // product name snapshot
  unit           String          // StockUnit: 'pcs' | 'portion' | 'pack' (product.stockUnit ?? 'pcs')
  quantity       Int             // 1–50
  unitPriceMinor Int             // location price at the time (override ?? base)
  lineValueMinor Int             // unitPrice × quantity

  meal StaffMeal @relation(fields: [mealId], references: [id], onDelete: Cascade)
  @@index([mealId])
}
```

Stock movements created by a meal reference it with `reference = { kind: 'STAFF_MEAL', id: meal.id, number: meal.number }`; void returns reference `{ kind: 'VOID', id: meal.id, number: meal.number }` (see 11-inventory for the `StockMovement` model).

---

## 4. Endpoints

All paths are under `/api/v1`. Response money is `{ amount, currency }` with `currency = tenant.currency`. All list endpoints in this module return **plain arrays** (not `Paginated`).

Common response shapes (verbatim from `fe-reference/types/staff.ts` and `identity.ts`):

```ts
/** identity.ts */
export interface Employee {
  id: EmployeeId;
  tenantId: TenantId;
  code: string;
  fullName: string;
  jobTitle: string;
  locationIds: LocationId[];
  isActive: boolean;
  /** E.164 (HR-001). */ phone?: string;
  /** §23 monthly staff food allowance (default Rs 5,000). */ monthlyFoodAllowance?: Money;
  /** YYYY-MM-DD */ joinedAt?: string;
}

/** HR-001 row: the employee plus what's live about them. */
export interface EmployeeView extends Employee {
  phone?: string;
  monthlyFoodAllowance: Money;
  /** Clocked in somewhere right now. */
  clockedIn: { locationId: LocationId; locationName: string; since: IsoDateTime } | null;
  /** Names for `locationIds` (in order), including locations the viewer can't open. */
  locations: { id: LocationId; name: string }[];
  /** This month's staff meals at sale price. */
  mealsThisMonth: Money;
  /** Linked login (User) and its role names. */
  login: { email: string; roles: string[] } | null;
}
```

`EmployeeView` assembly (port of `employeeView()`):

- All `Employee` columns (incl. `tenantId`), **never** `pin`/`pinHash`/`pinLookup`. `phone` omitted (key absent) when null. `joinedAt` omitted when null.
- `monthlyFoodAllowance` = `{ amount: monthlyFoodAllowanceMinor ?? 500000, currency }`.
- `clockedIn`: the employee's open attendance record **at any location** (`clockOutAt IS NULL`) → `{ locationId, locationName, since: clockInAt }`, else `null`.
- `locations`: for each `locationIds` entry in `position` order → `{ id, name }` (name from `Location`, **including inactive and not-accessible locations**; if somehow missing, `name = id`).
- `mealsThisMonth`: Σ `valueMinor` of the employee's meals with `status = RECORDED` whose `at` falls in the **current calendar month in tenant tz**, at **any** location.
- `login`: the `TenantUser` with `employeeId = e.id` (any status, including INACTIVE) → `{ email: user.email, roles: role names of tenantUser.roleIds }` (role order = roles table order; **Decision for backend:** order by role `name`), else `null`.

---

### 4.1 `GET /api/v1/staff/employees` — HR-001 list

- Guards: `@RequireFeature('HR')`, `@RequirePermission('staff.view')`.
- Headers: `Authorization`; `X-Location-Id` optional (not used).

Query params (`EmployeeListParams`):

| Param        | Type                  | Default | Rule                                                                                                                                                    |
| ------------ | --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search`     | string                | —       | Trimmed, lower-cased; matches if `fullName`, `code`, `jobTitle` or `phone` (empty string if null) **contains** it, case-insensitive. Blank → no filter. |
| `locationId` | string                | —       | Only employees whose `locationIds` include it. **Not** access-checked (it can only narrow the already-scoped list).                                     |
| `active`     | `"true"` \| `"false"` | —       | Exact string compare with `String(isActive)`; any other value matches nothing. Absent → both.                                                           |

Scoping: only employees with **at least one** `locationIds` entry in the caller's allowed active locations (`ctx.locations`). Sort: `code` ascending (string compare).

Response `200`: `EmployeeView[]`

```json
[
  {
    "id": "emp_04",
    "tenantId": "ten_01PILOT",
    "code": "E004",
    "fullName": "Kasun Perera",
    "jobTitle": "Waiter",
    "locationIds": ["loc_01MAIN"],
    "isActive": true,
    "phone": "+94770000104",
    "monthlyFoodAllowance": { "amount": 500000, "currency": "LKR" },
    "clockedIn": {
      "locationId": "loc_01MAIN",
      "locationName": "Main Restaurant",
      "since": "2026-10-15T03:00:00.000Z"
    },
    "locations": [{ "id": "loc_01MAIN", "name": "Main Restaurant" }],
    "mealsThisMonth": { "amount": 622000, "currency": "LKR" },
    "login": { "email": "waiter@pilot.demo", "roles": ["Waiter"] }
  }
]
```

Errors:

| Code                  | HTTP | When                                        |
| --------------------- | ---- | ------------------------------------------- |
| `UNAUTHENTICATED`     | 401  | no/invalid token                            |
| `FEATURE_NOT_ENABLED` | 403  | tenant lacks `HR` (`details.feature: 'HR'`) |
| `FORBIDDEN`           | 403  | lacks `staff.view` (`details.permission`)   |

Side effects: none. Implementation: one query with `include: { locations: true }`, plus three batched lookups (open attendance by employeeIds, meal sums grouped by employeeId for the month, tenantUsers by employeeIds) — no N+1.

---

### 4.2 `GET /api/v1/staff/employees/:id` — HR-002

- Guards: `HR`, `staff.view`.
- **No location scoping** in the mock: any employee of the tenant is returned (test: the manager — Main+Bakery — reads `emp_01` and sees all three location names incl. Central Store). Keep this.

Response `200`: `EmployeeView` (example: `emp_01` → `locations: [{Main Restaurant},{Bakery Outlet},{Central Store}]`).

Errors: 401; `FEATURE_NOT_ENABLED`; `FORBIDDEN`; `NOT_FOUND` 404 `"Employee not found"` (unknown id or other tenant).

---

### 4.3 `POST /api/v1/staff/employees` — create

- Guards: `HR`, `staff.manage`.

Request body (verbatim TS):

```ts
export interface EmployeeRequest {
  fullName: string;
  jobTitle: string;
  phone?: string;
  locationIds: string[];
  /** 4 digits; required for new employees, omitted = keep. */
  pin?: string;
  /** Minor units. */
  monthlyFoodAllowance: number;
  isActive?: boolean;
}
```

Validation (`employeeSchema`) — error values are the i18n keys:

| Field                  | Rule                                                                                                                                        | Key                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `fullName`             | string, trimmed, length 2–80                                                                                                                | `<2` → `validation.nameMin`; `>80` → `validation.nameMax`                                  |
| `jobTitle`             | string, trimmed, length 2–40                                                                                                                | `<2` → `validation.required`; `>40` → `validation.invalid` (zod default; no key)           |
| `phone`                | optional; trimmed; empty → treated as absent; otherwise normalised to E.164 by `normalizePhone` (Sri Lankan `077…`, `77…`, `+94…` accepted) | unparseable → `validation.phoneInvalid`                                                    |
| `locationIds`          | array of non-empty strings, **min 1**                                                                                                       | `validation.locationsRequired`                                                             |
| `pin`                  | optional; regex `^\d{4}$`                                                                                                                   | `validation.pinFormat`                                                                     |
| `monthlyFoodAllowance` | number, integer, `0 ≤ x ≤ 100000000`                                                                                                        | missing/not number → `validation.amountRequired`; `< 0` → `validation.quantityNotNegative` |
| `isActive`             | optional boolean                                                                                                                            | —                                                                                          |

Server-side phone normalisation: 01 says the server validates E.164; the FE sends the raw input (`"0771112233"`) and the mock stores `"+94771112233"` (test asserts `phone: '+94771112233'`). **Port `normalizePhone` from `fe-reference/utils`** (see 09-customers) and apply it here.

Business checks, in order:

1. Every `locationIds[i]` → location access (§2.1) → `FORBIDDEN {reason:'LOCATION_ACCESS', locationId}`.
2. `pin` absent → `400 VALIDATION_FAILED`, message `"PIN required"`, `details.fieldErrors = { pin: 'validation.pinFormat' }`.
3. PIN already used by **any** employee of the tenant (active or not) → `400 VALIDATION_FAILED`, message `"PIN in use"`, `details.fieldErrors = { pin: 'validation.pinTaken' }`. (Check via `pinLookup`; also catch the `P2002` on `@@unique([tenantId, pinLookup])` and map to the same error.)
4. Insert: `code` (§3.2), `joinedAt = today (tenant tz)`, `isActive = body.isActive ?? true`, `monthlyFoodAllowanceMinor = body.monthlyFoodAllowance`, `phone` only if given, `EmployeeLocation` rows with `position = index`.

Response `201`: `EmployeeView` (new employee: `clockedIn: null`, `mealsThisMonth: 0`, `login: null`).

```json
{
  "id": "emp_01JABCD…",
  "tenantId": "ten_01PILOT",
  "code": "E009",
  "fullName": "Nadeesha Perera",
  "jobTitle": "Cashier",
  "phone": "+94771112233",
  "locationIds": ["loc_01MAIN"],
  "isActive": true,
  "joinedAt": "2026-10-15",
  "monthlyFoodAllowance": { "amount": 400000, "currency": "LKR" },
  "clockedIn": null,
  "locations": [{ "id": "loc_01MAIN", "name": "Main Restaurant" }],
  "mealsThisMonth": { "amount": 0, "currency": "LKR" },
  "login": null
}
```

Errors:

| Code                  | HTTP | details                                  | When                           |
| --------------------- | ---- | ---------------------------------------- | ------------------------------ |
| `UNAUTHENTICATED`     | 401  |                                          |                                |
| `FEATURE_NOT_ENABLED` | 403  | `{feature:'HR'}`                         |                                |
| `FORBIDDEN`           | 403  | `{permission:'staff.manage'}`            |                                |
| `VALIDATION_FAILED`   | 400  | `{fieldErrors}`                          | schema; PIN missing; PIN taken |
| `FORBIDDEN`           | 403  | `{reason:'LOCATION_ACCESS', locationId}` | location not accessible        |

Side effects: audit `AuditService.record(tx, ctx, { action: 'staff.employee.create', entity: 'employee', entityId: id, entityLabel: '<code> <fullName> · <jobTitle>', before: null, after: { ...employeeRecord, pin: '••••' } })` — `after` is the stored employee shape (Employee fields + `monthlyFoodAllowance` Money) with `pin` masked; never `pinHash`/`pinLookup`.

Transaction: one `$transaction` — number, insert, locations, audit.

---

### 4.4 `PUT /api/v1/staff/employees/:id` — update (and set/reset PIN)

- Guards: `HR`, `staff.manage`. Body: `EmployeeRequest` (same schema as 4.3).
- **Full replace semantics** of the editable fields:
  - `fullName`, `jobTitle`, `locationIds` (order kept), `monthlyFoodAllowance` — replaced.
  - `phone` — **omitted or blank clears it** (mock rebuilds the record without the old phone). The FE always sends the current phone.
  - `isActive` — omitted = keep.
  - `pin` — omitted = keep; present = new PIN.
- Location access applies **only to locations being added or removed** (symmetric difference of old vs new `locationIds`); unchanged locations the caller can't see are kept (A-281 + test "edit someone who also works where the manager can't go").

Business checks, in order:

1. Employee exists in tenant → else `404 NOT_FOUND "Employee not found"`.
2. Body validation (400).
3. For each id in `added ∪ removed` → §2.1 `FORBIDDEN LOCATION_ACCESS`.
4. If `pin` present and used by **another** employee of the tenant → `400 VALIDATION_FAILED {fieldErrors:{pin:'validation.pinTaken'}}`.
5. Update; recompute `pinHash`/`pinLookup` when `pin` present.

Response `200`: `EmployeeView`.

Errors: as 4.3 plus `NOT_FOUND` 404.

Side effects: audit `action = body.pin ? 'staff.employee.pin' : 'staff.employee.update'`, `entity: 'employee'`, `entityLabel: '<code> <fullName>' + (pin ? ' · PIN changed' : '')`, `before: { ...old, pin: '••••' }`, `after: { ...new, pin: '••••' }`.

Notes / not enforced by the mock (keep as-is unless stated):

- Deactivating an employee who is clocked in, has an open cash shift or a linked login is **allowed**; nothing else changes. **Decision for backend:** keep allowing. An inactive employee's PIN no longer resolves anywhere (§5 rule 5), and their open attendance record stays open until someone fixes it (no endpoint for that yet).

---

### 4.5 `GET /api/v1/staff/attendance` — HR-003 day sheet

- Guards: `@RequireFeature('ATTENDANCE')`, `@RequirePermission('staff.view')`.

Query params (`AttendanceParams`):

| Param        | Type         | Default                  | Rule                                                                                                                                                                           |
| ------------ | ------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `date`       | `YYYY-MM-DD` | today (tenant tz)        | Not format-validated by the mock. **Decision for backend:** if present and not `^\d{4}-\d{2}-\d{2}$` → `400 VALIDATION_FAILED {fieldErrors:{date:'validation.dateRequired'}}`. |
| `locationId` | string       | `ctx.currentLocation.id` | Neither → `400 VALIDATION_FAILED` message `"Choose a location"` (no details). Must pass §2.1.                                                                                  |
| `employeeId` | string       | —                        | **Declared in the type but ignored by the mock.** **Decision for backend:** if present, filter rows to that employee.                                                          |

Rows: one per **active** employee whose `locationIds` contain the location; computed with the attendance algorithm (§9.2) for (`employee`, `locationId`, `date`). Sort: `shift.start` ascending (no shift sorts as `"99"`, i.e. last), then `employeeName` ascending.

Response `200`: `AttendanceRow[]`

```ts
export interface ShiftTemplate {
  id: string;
  name: string;
  /** HH:MM local. */ start: string;
  end: string;
}

export type AttendanceStatus = 'ON_TIME' | 'LATE' | 'ABSENT' | 'UPCOMING' | 'UNROSTERED' | 'OFF';

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  locationId: LocationId;
  locationName: string;
  /** YYYY-MM-DD (local) */ date: string;
  clockInAt: IsoDateTime;
  clockOutAt: IsoDateTime | null;
  /** Worked so far (to now while clocked in). */ minutes: number;
  method: 'PIN';
}

export interface AttendanceRow {
  employeeId: string;
  employeeName: string;
  jobTitle: string;
  shift: ShiftTemplate | null;
  records: AttendanceRecord[];
  /** Clocked in now. */ inNow: boolean;
  minutes: number;
  status: AttendanceStatus;
  /** Minutes after the shift start (LATE). */ lateBy: number;
}
```

```json
[
  {
    "employeeId": "emp_03",
    "employeeName": "Fathima Rizvi",
    "jobTitle": "Cashier",
    "shift": { "id": "tpl_MORNING", "name": "Morning", "start": "06:00", "end": "14:00" },
    "records": [
      {
        "id": "att_…",
        "employeeId": "emp_03",
        "employeeName": "Fathima Rizvi",
        "locationId": "loc_01MAIN",
        "locationName": "Main Restaurant",
        "date": "2026-10-13",
        "clockInAt": "2026-10-13T00:55:00.000Z",
        "clockOutAt": "2026-10-13T08:35:00.000Z",
        "minutes": 460,
        "method": "PIN"
      }
    ],
    "inNow": false,
    "minutes": 460,
    "status": "LATE",
    "lateBy": 25
  },
  {
    "employeeId": "emp_04",
    "employeeName": "Kasun Perera",
    "jobTitle": "Waiter",
    "shift": { "id": "tpl_EVENING", "name": "Evening", "start": "14:00", "end": "22:00" },
    "records": [],
    "inNow": false,
    "minutes": 0,
    "status": "UPCOMING",
    "lateBy": 0
  }
]
```

(`records` sorted by `clockInAt` ascending; `minutes` per record = `floor((clockOutAt ?? now) − clockInAt) / 60000`, never negative; row `minutes` = Σ.)

Errors: 401; `FEATURE_NOT_ENABLED {feature:'ATTENDANCE'}`; `FORBIDDEN {permission:'staff.view'}`; `VALIDATION_FAILED` (no location); `FORBIDDEN {reason:'LOCATION_ACCESS'}`.

Side effects: none.

---

### 4.6 `GET /api/v1/staff/attendance/history?employeeId=…`

- Guards: `ATTENDANCE`, `staff.view`.
- Query: `employeeId` (required in practice; missing → treated as `''` → `404 NOT_FOUND "Employee not found"`).
- Returns **all** of that employee's records at **all** locations (no location scoping, no date limit), newest first (`clockInAt` desc), as `AttendanceRecord[]`.
- **Decision for backend:** the list is unbounded; acceptable for the prototype (≈ 1 row/day). If needed later add `?limit` — do not change the response type.

Errors: 401, `FEATURE_NOT_ENABLED`, `FORBIDDEN`, `NOT_FOUND`.

---

### 4.7 `POST /api/v1/staff/attendance/clock` — PIN clock in/out (toggle)

- Guards: `@RequireFeature('ATTENDANCE')` only. **No permission**: any signed-in user holding the shared device may submit; the PIN decides who (A-282, §5, §24).

Request (verbatim):

```ts
export interface ClockRequest {
  pin: string;
  /** Default: the current location. */
  locationId?: string;
}
```

Validation (`clockSchema`): `pin` regex `^\d{4}$` → `validation.pinFormat`; `locationId` optional non-empty string.

Algorithm (port of the handler; run in one transaction):

1. `locationId = body.locationId ?? ctx.currentLocation?.id`; none → `400 VALIDATION_FAILED "Choose a location"`.
2. §2.1 access check on `locationId`.
3. **Resolve the employee by PIN** among **active** employees of the tenant (`pinLookup` + `argon2.verify`).
   - No match → `INVALID_PIN` (**Decision for backend: HTTP 422** per 01 §7.1; the mock returns 400 here; FE only reads `code`). Message `"Incorrect PIN"`.
   - Match but `locationId ∉ employee.locationIds` → `403 EMPLOYEE_WRONG_LOCATION`, message `"<fullName> doesn't work at <locationName>"`, `details = { employeeName: fullName, locationId, location: locationName }`. **The FE shows `details.employeeName` and `details.location`** — keep these keys.
   - **Lockout:** the mock does **not** count wrong PINs here. **Decision for backend:** share the per-device failure counter of `/employee-verifications` (02: `PIN_MAX_ATTEMPTS`, `PIN_LOCK_MINUTES`) and return `423 EMPLOYEE_LOCKED {lockedUntil}` when locked — recommended because this endpoint is otherwise a PIN oracle. When implementing, include `details.attemptsRemaining` on `INVALID_PIN` like 02.
4. Find the employee's open record (`clockOutAt IS NULL`, any location):
   - Exists and `open.locationId !== locationId` → `409 CONFLICT`, message `"Clocked in at <name of open.locationId>"`, `details = { reason: 'CLOCKED_IN_ELSEWHERE', locationId: open.locationId }`.
   - Exists at this location → set `clockOutAt = now` → `action = 'OUT'`.
   - None → insert `{ employeeId, locationId, date: today (tenant tz), clockInAt: now, clockOutAt: null, method: 'PIN' }` → `action = 'IN'`. (Concurrent duplicate insert hits the partial unique index → retry the toggle once or return `409 CONFLICT {reason:'INVALID_STATE'}`.)
5. Compute `row = attendanceRow(employee, locationId, record.date)` (§9.2) after the write.
6. Audit (below). Return.

Response `200` (verbatim):

```ts
export interface ClockResponse {
  action: 'IN' | 'OUT';
  employee: { id: string; fullName: string };
  record: AttendanceRecord;
  shift: ShiftTemplate | null; // row.shift for record.date at this location
  lateBy: number; // row.lateBy (non-zero only when row.status === 'LATE')
}
```

```json
{
  "action": "IN",
  "employee": { "id": "emp_04", "fullName": "Kasun Perera" },
  "record": {
    "id": "att_01J…",
    "employeeId": "emp_04",
    "employeeName": "Kasun Perera",
    "locationId": "loc_01MAIN",
    "locationName": "Main Restaurant",
    "date": "2026-10-15",
    "clockInAt": "2026-10-15T08:42:10.123Z",
    "clockOutAt": null,
    "minutes": 0,
    "method": "PIN"
  },
  "shift": { "id": "tpl_EVENING", "name": "Evening", "start": "14:00", "end": "22:00" },
  "lateBy": 0
}
```

Note: `lateBy` reflects the **first** record of the day, so a second clock-in on a late day still returns the original `lateBy`. FE shows "late" when `action==='IN' && lateBy > 10`.

Errors:

| Code                      | HTTP           | details                                             | When                             |
| ------------------------- | -------------- | --------------------------------------------------- | -------------------------------- |
| `UNAUTHENTICATED`         | 401            |                                                     |                                  |
| `FEATURE_NOT_ENABLED`     | 403            | `{feature:'ATTENDANCE'}`                            |                                  |
| `VALIDATION_FAILED`       | 400            | `{fieldErrors:{pin:'validation.pinFormat'}}` / none | bad body / no location           |
| `FORBIDDEN`               | 403            | `{reason:'LOCATION_ACCESS', locationId}`            |                                  |
| `INVALID_PIN`             | 422 (mock 400) | `{attemptsRemaining?}`                              | no active employee with that PIN |
| `EMPLOYEE_LOCKED`         | 423            | `{lockedUntil}`                                     | (backend decision, see step 3)   |
| `EMPLOYEE_WRONG_LOCATION` | 403            | `{employeeName, locationId, location}`              |                                  |
| `CONFLICT`                | 409            | `{reason:'CLOCKED_IN_ELSEWHERE', locationId}`       | open record at another location  |

Side effects: audit `action: 'staff.clock.in' | 'staff.clock.out'`, `entity: 'employee'`, `entityId: employee.id`, `entityLabel: '<fullName> clocked in|out · <locationName>' + (action==='IN' && row.status==='LATE' ? ' · <lateBy> min late' : '')`, `before: null`, `after: { action }`. The audit `employee` field is **null** in the mock (no `verified`). **Decision for backend:** keep null (the actor is in `entityId`).

Transaction: steps 3–6 in one transaction; lock the employee's open record `FOR UPDATE`.

---

### 4.8 `GET /api/v1/staff/roster?locationId=…&weekStart=YYYY-MM-DD` — HR-004 roster

- Guards: `ATTENDANCE`, `staff.view`.

| Param        | Default                         | Rule                                                               |
| ------------ | ------------------------------- | ------------------------------------------------------------------ |
| `locationId` | `ctx.currentLocation?.id ?? ''` | §2.1 (empty → `FORBIDDEN LOCATION_ACCESS` with `locationId: ''`).  |
| `weekStart`  | today (tenant tz)               | **Any** date; normalised to the **Monday** of its ISO week (§9.3). |

Response `200` (verbatim):

```ts
export interface RosterWeek {
  locationId: LocationId;
  /** Monday, YYYY-MM-DD. */
  weekStart: string;
  days: string[]; // 7 dates Mon..Sun
  templates: ShiftTemplate[]; // all tenant templates (creation order)
  employees: { id: string; code: string; fullName: string; jobTitle: string }[]; // ACTIVE employees assigned to the location (order: code asc — mock uses insertion order; Decision: code asc)
  assignments: { employeeId: string; date: string; templateId: string }[]; // this location, dates within `days`
}
```

```json
{
  "locationId": "loc_01MAIN",
  "weekStart": "2026-10-12",
  "days": [
    "2026-10-12",
    "2026-10-13",
    "2026-10-14",
    "2026-10-15",
    "2026-10-16",
    "2026-10-17",
    "2026-10-18"
  ],
  "templates": [
    { "id": "tpl_MORNING", "name": "Morning", "start": "06:00", "end": "14:00" },
    { "id": "tpl_EVENING", "name": "Evening", "start": "14:00", "end": "22:00" }
  ],
  "employees": [
    { "id": "emp_02", "code": "E002", "fullName": "Suresh Kumar", "jobTitle": "Manager" }
  ],
  "assignments": [{ "employeeId": "emp_03", "date": "2026-10-12", "templateId": "tpl_MORNING" }]
}
```

Errors: 401, `FEATURE_NOT_ENABLED`, `FORBIDDEN` (permission / LOCATION_ACCESS).

---

### 4.9 `PUT /api/v1/staff/roster` — assign / clear one cell

- Guards: `ATTENDANCE`, `staff.manage`.

Request (verbatim):

```ts
export interface RosterAssignRequest {
  locationId: string;
  employeeId: string;
  date: string;
  /** null = off. */
  templateId: string | null;
}
```

Validation (`rosterAssignSchema`): `locationId` non-empty; `employeeId` non-empty; `date` regex `^\d{4}-\d{2}-\d{2}$` → `validation.dateRequired`; `templateId` non-empty string **or** `null`.

Checks, in order: body → §2.1 on `locationId` → employee exists (`404 "Employee not found"`) → employee works at `locationId` else `400 VALIDATION_FAILED "Doesn't work at this location" {fieldErrors:{employeeId:'validation.required'}}` → if `templateId` non-null, template exists in tenant else `400 VALIDATION_FAILED "Unknown shift" {fieldErrors:{templateId:'validation.required'}}`.

Not checked by the mock (keep): employee `isActive`, past dates, existing clock-ins.

Write: delete the existing (tenant, employee, location, date) assignment; if `templateId` non-null insert the new one (i.e. upsert or delete).

Response `200`: `RosterWeek` for (`locationId`, week containing `date`).

Errors: 401; `FEATURE_NOT_ENABLED`; `FORBIDDEN` (`staff.manage` — e.g. cashier, test); `FORBIDDEN LOCATION_ACCESS`; `NOT_FOUND`; `VALIDATION_FAILED`.

Side effects: audit `action: 'staff.roster.assign'`, `entity: 'employee'`, `entityId: employeeId`, `entityLabel: '<fullName> · <date> · <template.name ?? "off">'`, `before: null`, `after: { templateId }`.

---

### 4.10 `GET /api/v1/staff/cash-shifts?locationId=…` — shift history

- Guards: `@RequirePermission('pos.drawer.open')` only (no feature gate).
- `locationId`: default `ctx.currentLocation?.id ?? ''`; §2.1.
- Returns **every** shift at the location (open and closed), newest first (`openedAt` desc), as `CashShift[]` (plain array, unbounded — **Decision for backend:** keep; consider a later `?limit`).

Response type (verbatim):

```ts
export type CashShiftStatus = 'OPEN' | 'CLOSED';

export interface CashShiftEvent {
  id: string;
  type: 'CASH_IN' | 'CASH_OUT';
  amount: Money;
  note: string;
  by: string;
  at: IsoDateTime;
}

/** HR-004 cash-drawer shift on one device (SCN-005 handover = close, then the next opens). */
export interface CashShift {
  id: string;
  /** SFT-000001 */ number: string;
  locationId: LocationId;
  deviceId: string;
  deviceName: string;
  status: CashShiftStatus;
  openedBy: { employeeId: string; name: string };
  openedAt: IsoDateTime;
  openingFloat: Money;
  events: CashShiftEvent[];
  /** Derived: cash taken at the till during the shift. */ cashSales: Money;
  cashRefunds: Money;
  /** float + cash sales − cash refunds + cash in − cash out. */ expectedCash: Money;
  closedBy?: { employeeId: string; name: string };
  closedAt?: IsoDateTime;
  countedCash?: Money;
  /** counted − expected (negative = short). */ variance?: Money;
  note?: string;
}
```

Optional keys (`closedBy`, `closedAt`, `countedCash`, `variance`, `note`) are **omitted** (not null) on open shifts / when absent. `events` ordered by `at` asc.

```json
[
  {
    "id": "sft_…",
    "number": "SFT-000027",
    "locationId": "loc_01MAIN",
    "deviceId": "dev_01",
    "deviceName": "Counter POS 1",
    "status": "OPEN",
    "openedBy": { "employeeId": "emp_03", "name": "Fathima Rizvi" },
    "openedAt": "2026-10-15T00:30:00.000Z",
    "openingFloat": { "amount": 330000, "currency": "LKR" },
    "events": [],
    "cashSales": { "amount": 0, "currency": "LKR" },
    "cashRefunds": { "amount": 0, "currency": "LKR" },
    "expectedCash": { "amount": 330000, "currency": "LKR" }
  },
  {
    "id": "sft_…",
    "number": "SFT-000026",
    "locationId": "loc_01MAIN",
    "deviceId": "dev_01",
    "deviceName": "Counter POS 1",
    "status": "CLOSED",
    "openedBy": { "employeeId": "emp_02", "name": "Suresh Kumar" },
    "openedAt": "2026-10-14T00:30:00.000Z",
    "openingFloat": { "amount": 350000, "currency": "LKR" },
    "events": [
      {
        "id": "cse_…",
        "type": "CASH_OUT",
        "amount": { "amount": 20000, "currency": "LKR" },
        "note": "Milk delivery",
        "by": "Suresh Kumar",
        "at": "2026-10-14T05:10:00.000Z"
      }
    ],
    "cashSales": { "amount": 0, "currency": "LKR" },
    "cashRefunds": { "amount": 0, "currency": "LKR" },
    "expectedCash": { "amount": 330000, "currency": "LKR" },
    "closedBy": { "employeeId": "emp_02", "name": "Suresh Kumar" },
    "closedAt": "2026-10-14T16:30:00.000Z",
    "countedCash": { "amount": 310000, "currency": "LKR" },
    "variance": { "amount": -20000, "currency": "LKR" }
  }
]
```

Errors: 401; `FORBIDDEN {permission:'pos.drawer.open'}`; `FORBIDDEN LOCATION_ACCESS`.

---

### 4.11 `GET /api/v1/staff/cash-shifts/current`

- Guards: `pos.drawer.open`.
- Uses `ctx.device` (resolved from `X-Device-Id`, see 01 §5.2). Returns the device's `OPEN` shift as `CashShift`, or the JSON literal **`null`** (HTTP 200, body `null`) when there is no device or no open shift.

Errors: 401; `FORBIDDEN`.

---

### 4.12 `POST /api/v1/staff/cash-shifts` — open a drawer shift

- Guards: `@RequireLocation()` (missing header → `400 VALIDATION_FAILED "X-Location-Id header is required"`), `@RequirePermission('pos.drawer.open')`.

Request (verbatim):

```ts
export interface OpenCashShiftRequest {
  pin: string;
  /** Minor units. */
  openingFloat: number;
}
```

Validation (`openCashShiftSchema`): `pin` `^\d{4}$` → `validation.pinFormat`; `openingFloat` integer `0…100000000` (missing → `validation.amountRequired`; negative → `validation.quantityNotNegative`).

Checks, in order (mock order):

1. `ctx.device` null → `400 VALIDATION_FAILED "Cash shifts run on a device"`, `details = { reason: 'DEVICE_REQUIRED' }` (checked **before** body validation).
2. Body validation.
3. Resolve employee by PIN at `ctx.currentLocation.id` (same as 4.7 step 3: `INVALID_PIN` / `EMPLOYEE_WRONG_LOCATION`).
4. **Till rights:** the employee's linked **ACTIVE** `TenantUser` must hold `pos.drawer.open` through its roles (A-002: no linked login → no rights) → else `403 EMPLOYEE_NOT_AUTHORIZED`, message `"<fullName> can't run the till"`, `details = { permission: 'pos.drawer.open' }`.
5. Device already has an `OPEN` shift → `409 CONFLICT "A shift is already open on this device"`, `details = { reason: 'SHIFT_OPEN' }`. (Also the partial unique index.)
6. Insert: `number = DocumentNumberService.next(tx, {scope:'SFT', key: tenantId})` → `SFT-` + 6-digit pad; `locationId = ctx.currentLocation.id`; `deviceId/deviceName = ctx.device`; `openedBy = employee`; `openedAt = now`; `openingFloat`; `events = []`.

The float is free-form: the FE pre-fills the previous shift's `countedCash` (handover, A-283) but the server does **not** enforce equality.

Response `201`: `CashShift` (derived totals all zero except `expectedCash = openingFloat`).

Errors:

| Code                      | HTTP           | details                                                                |
| ------------------------- | -------------- | ---------------------------------------------------------------------- |
| `UNAUTHENTICATED`         | 401            |                                                                        |
| `VALIDATION_FAILED`       | 400            | missing location header; `{reason:'DEVICE_REQUIRED'}`; `{fieldErrors}` |
| `FORBIDDEN`               | 403            | `{permission:'pos.drawer.open'}`                                       |
| `INVALID_PIN`             | 422 (mock 400) |                                                                        |
| `EMPLOYEE_LOCKED`         | 423            | (backend decision)                                                     |
| `EMPLOYEE_WRONG_LOCATION` | 403            | `{employeeName, locationId, location}`                                 |
| `EMPLOYEE_NOT_AUTHORIZED` | 403            | `{permission:'pos.drawer.open'}`                                       |
| `CONFLICT`                | 409            | `{reason:'SHIFT_OPEN'}`                                                |

Side effects: audit `action: 'staff.shift.open'`, `entity: 'cash-shift'`, `entityId`, `entityLabel: '<number> · <deviceName> · <employee.fullName> · float <openingFloat/100>'`, `before: null`, `after: { openingFloat: Money }`.

Transaction: number + insert + audit.

---

### 4.13 `POST /api/v1/staff/cash-shifts/:id/events` — cash in / cash out

- Guards: `pos.drawer.open`. No PIN; `by` = signed-in user's `displayName`.

Request (verbatim):

```ts
export interface CashShiftEventRequest {
  type: 'CASH_IN' | 'CASH_OUT';
  amount: number;
  note: string;
}
```

Validation (`cashShiftEventSchema`): `type` enum; `amount` integer `1…100000000` (missing → `validation.amountRequired`; `< 1` → `validation.quantityNotNegative`); `note` trimmed length 3–120 (`< 3` → `validation.noteRequired`).

Checks, in order:

1. Shift exists in tenant → else `404 NOT_FOUND "Shift not found"`.
2. `status !== 'OPEN'` → `409 CONFLICT "Shift is closed"`, `details = { status: 'CLOSED' }` (mock sends **no** `reason`). **Decision for backend:** add `reason: 'INVALID_STATE'` alongside `status` (harmless to the FE).
3. Body validation.
4. `type === 'CASH_OUT' && amount > expectedCash` (current derived expected, §9.4) → **`400 VALIDATION_FAILED`** (not 409), message `"More than is in the drawer"`, `details = { reason: 'CASH_OUT_EXCEEDS_DRAWER', expectedCash: <number, minor units>, fieldErrors: { amount: 'validation.moreThanInDrawer' } }`. Taking out **exactly** the expected amount is allowed.
5. Append event `{ id, type, amount, note, by: user.displayName, at: now }`.

Not checked by the mock: the caller's access to the shift's location or that the request comes from the shift's device. **Decision for backend:** add §2.1 access to `shift.locationId` (no FE impact).

Response `200`: updated `CashShift`.

Errors: 401; `FORBIDDEN`; `NOT_FOUND`; `CONFLICT {status}`; `VALIDATION_FAILED` (`fieldErrors` / `CASH_OUT_EXCEEDS_DRAWER`).

Side effects: audit `action: 'staff.shift.cash'`, `entity: 'cash-shift'`, `entityId: shift.id`, `entityLabel: '<number> · cash in|cash out <amount/100> · <note>'`, `before: null`, `after: { type, amount }` (amount as number).

Transaction: lock the shift row `FOR UPDATE`, compute expected, insert event, audit — so two concurrent cash-outs can't both pass the check.

---

### 4.14 `POST /api/v1/staff/cash-shifts/:id/close` — count and close

- Guards: `pos.drawer.open`.

Request (verbatim):

```ts
export interface CloseCashShiftRequest {
  pin: string;
  countedCash: number;
  note?: string;
}
```

Validation (`closeCashShiftSchema`): `pin` `^\d{4}$`; `countedCash` integer `0…100000000`; `note` optional trimmed ≤ 200 (`validation.invalid`).

Checks, in order: shift exists (404) → `OPEN` else `409 CONFLICT {status}` → body → employee by PIN **at `shift.locationId`** (`INVALID_PIN` / `EMPLOYEE_WRONG_LOCATION`) → till rights (`EMPLOYEE_NOT_AUTHORIZED {permission:'pos.drawer.open'}`, e.g. waiter PIN 4444 — test).

Not required (mock): same device, same person who opened, location access. **Decision for backend:** add §2.1 on `shift.locationId`.

Write: `status = CLOSED`, `closedBy = employee`, `closedAt = now`, `countedCash`, `note` (only if non-empty). Recommended: also persist `cashSalesMinor`, `cashRefundsMinor`, `expectedCashMinor`, `varianceMinor = counted − expected` computed at `closedAt` (§9.4).

Response `200`: closed `CashShift` with `variance = countedCash − expectedCash` (negative = short).

Errors: 401; `FORBIDDEN`; `NOT_FOUND`; `CONFLICT {status}`; `VALIDATION_FAILED`; `INVALID_PIN`; `EMPLOYEE_WRONG_LOCATION`; `EMPLOYEE_NOT_AUTHORIZED`.

Side effects: audit `action: 'staff.shift.close'`, `entity: 'cash-shift'`, `entityLabel: '<number> closed by <fullName> · counted <counted/100>, expected <expected/100>'`, `before: { status: 'OPEN' }`, `after: { status: 'CLOSED', variance: Money }`.

Handover (SCN-005): the next person calls 4.12 with `openingFloat = closed.countedCash.amount`.

---

### 4.15 `GET /api/v1/staff/meals` — HR-005 list

- Guards: `HR`, `staff.view`.

| Param        | Default                             | Rule                                                                                                                                                                                              |
| ------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `month`      | current month (tenant tz) `YYYY-MM` | Meals whose `at` (converted to tenant-local date) starts with the month. **Decision for backend:** validate `^\d{4}-\d{2}$` → `400 VALIDATION_FAILED {fieldErrors:{month:'validation.invalid'}}`. |
| `employeeId` | —                                   | exact filter                                                                                                                                                                                      |
| `locationId` | —                                   | If given: exact filter **without access check** (mock). Else: meals at any of `ctx.locations`. **Decision for backend:** apply §2.1 when given.                                                   |

Includes `VOIDED` meals. Sort `at` desc.

Response `200`: `StaffMeal[]` (verbatim):

```ts
export interface StaffMealLine {
  productId: string;
  code: string;
  name: string;
  unit: StockUnit;
  quantity: number;
  /** Sale price at the location (§22 "1 Chicken Rice = Rs. 800"). */ unitPrice: Money;
  lineValue: Money;
}

export interface StaffMeal {
  id: string;
  /** SML-000001 */ number: string;
  employeeId: string;
  employeeName: string;
  locationId: LocationId;
  lines: StaffMealLine[];
  value: Money;
  source: 'HR' | 'POS';
  approvedBy: string; // approving employee's fullName
  reason: { code: string; label: string; comment?: string };
  recordedBy: string; // signed-in user's displayName
  at: IsoDateTime;
  /** VOIDED meals stay listed, but their stock came back and they no longer count (A-312). */
  status: 'RECORDED' | 'VOIDED';
  voided?: StaffMealVoid; // omitted while RECORDED
}

export interface StaffMealVoid {
  at: IsoDateTime;
  by: string;
  approvedBy: string;
  reason: { code: string; label: string; comment?: string };
}
```

```json
[
  {
    "id": "sml_…",
    "number": "SML-000014",
    "employeeId": "emp_05",
    "employeeName": "Arun Selvam",
    "locationId": "loc_01MAIN",
    "lines": [
      {
        "productId": "prd_01R02",
        "code": "R02",
        "name": "Vegetable Rice & Curry",
        "unit": "portion",
        "quantity": 1,
        "unitPrice": { "amount": 55000, "currency": "LKR" },
        "lineValue": { "amount": 55000, "currency": "LKR" }
      },
      {
        "productId": "prd_01D02",
        "code": "D02",
        "name": "Milk Tea",
        "unit": "pcs",
        "quantity": 2,
        "unitPrice": { "amount": 12000, "currency": "LKR" },
        "lineValue": { "amount": 24000, "currency": "LKR" }
      }
    ],
    "value": { "amount": 79000, "currency": "LKR" },
    "source": "HR",
    "approvedBy": "Suresh Kumar",
    "reason": { "code": "MEAL_BREAK", "label": "Meal on shift" },
    "recordedBy": "Suresh Kumar",
    "at": "2026-10-15T06:31:00.000Z",
    "status": "RECORDED"
  }
]
```

(`reason.comment` omitted when absent. Prices illustrative.)

Errors: 401, `FEATURE_NOT_ENABLED`, `FORBIDDEN`.

---

### 4.16 `POST /api/v1/staff/meals` — record a staff meal (§22)

- Guards: `@RequireLocation()` (header **required** even if `locationId` is in the body), `@RequireFeature('HR')`, permission: `staff.manage` **or** `pos.sale.create` (§2). Sensitive action **`staff.meal`** (permission `staff.manage`, PIN + reason).

Request (verbatim):

```ts
export interface StaffMealRequest {
  employeeId: string;
  /** Default: the current location. */
  locationId?: string;
  lines: { productId: string; quantity: number }[];
  source?: 'HR' | 'POS';
  verification: SensitiveActionContext; // { verificationId, reasonCode, reasonComment? }
}
```

Validation (`staffMealSchema`):

| Field                           | Rule                                                                                           | Key                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `employeeId`                    | non-empty                                                                                      | `validation.employeeRequired`                                        |
| `locationId`                    | optional non-empty                                                                             | `validation.invalid`                                                 |
| `lines`                         | array, min 1                                                                                   | `validation.mealEmpty`                                               |
| `lines[i].productId`            | non-empty                                                                                      | `validation.invalid`                                                 |
| `lines[i].quantity`             | integer `1…50`                                                                                 | `< 1` → `validation.quantityPositive`; `> 50` → `validation.invalid` |
| `lines[i].productId` duplicates | each product once; the **second and later** occurrence gets the error at `lines.<i>.productId` | `validation.lineTwice`                                               |
| `source`                        | optional `'HR' \| 'POS'`                                                                       |                                                                      |
| `verification.verificationId`   | non-empty                                                                                      | `validation.invalid`                                                 |
| `verification.reasonCode`       | non-empty                                                                                      | `validation.reasonRequired`                                          |
| `verification.reasonComment`    | optional trimmed ≤ 500                                                                         | `validation.commentMax`                                              |

A missing `verification` object fails body validation (400) — it is required by the schema, so `VERIFICATION_REQUIRED` is only reachable for an invalid/expired/used/mismatched verification.

Algorithm (one transaction; order matters — stock is checked **before** the verification is consumed, so an out-of-stock attempt does not burn the PIN):

1. Body validation.
2. `locationId = body.locationId ?? ctx.currentLocation.id`; §2.1.
3. Employee exists in tenant (`404 "Employee not found"`); must be **active** and work at `locationId` → else `400 VALIDATION_FAILED "Doesn't work at this location" {fieldErrors:{employeeId:'validation.employeeRequired'}}` (test: Priya at Main).
4. For each line `i`: product of tenant **and** a `LocationProduct` row at `locationId` with `enabled = true` → else `400 VALIDATION_FAILED "Not sold here" {fieldErrors:{'lines.<i>.productId':'validation.itemRequired'}}`. `unitPrice = locationProduct.priceOverride ?? product.basePrice` (A-104), `lineValue = unitPrice × quantity`, `unit = product.stockUnit ?? 'pcs'`, snapshot `code`, `name`. (Product `isAvailable`/`isActive` flags are **not** checked by the mock — Decision: also reject inactive products with the same error.)
5. **Stock check** exactly as a sale (`assertCanSell` — see 13-recipes / 11-inventory): recipe dishes need `(qty − prepared plates available)` × each ingredient; others need on hand ≥ qty; summed across lines. Short → `409 CONFLICT {reason:'OUT_OF_STOCK', items:[…]}` (test: Vegetable Roti `prd_01S02` out of stock at Main).
6. `SensitiveActionService.consume(tx, ctx, body.verification, 'staff.meal')` → returns `{ employee (approver), reason, permission }`. Errors per 03: `VERIFICATION_REQUIRED 428`, `EMPLOYEE_NOT_AUTHORIZED 403`, `VALIDATION_FAILED {fieldErrors:{reasonCode|reasonComment}}`. Reasons offered for `staff.meal` in the seed: `STAFF_MEAL` ("Staff meal"), `MEAL_BREAK` ("Meal on shift"), plus the global `MANAGER_INSTRUCTION`, `OTHER` (comment ≥ 3). **FE behaviour (2026-10-19):** when `GET /reasons?action=staff.meal` contains `STAFF_MEAL`, the counter dialog skips the reason step and sends `reasonCode: 'STAFF_MEAL'` straight after the PIN — so keep `STAFF_MEAL` seeded and offered for `staff.meal`, and validate it like any other reason (no special case on the backend).
7. `number = DocumentNumberService.next(tx, {scope:'SML', key: tenantId})` → `SML-` + 6 digits.
8. **Post stock** exactly like a paid sale but typed `STAFF_MEAL` (port of `postSaleStock(…, { type: 'STAFF_MEAL', kind: 'STAFF_MEAL' })`, A-257): for each line with qty > 0: take up to qty from the prepared-plate queue (oldest first); for a dish with an active recipe consume ingredients for the rest as `STAFF_MEAL` movements; otherwise post one `STAFF_MEAL` movement of `−qty` for the product. All with `reference = { kind:'STAFF_MEAL', id: meal.id, number }`. Use `InventoryService.postMovement(tx, …)` — never write `StockMovement` directly.
9. Insert meal: `value = Σ lineValue`, `source = body.source ?? 'HR'`, `approvedBy = approver.fullName`, `reason = verified.reason`, `recordedBy = ctx.user.displayName`, `at = now`, `status = RECORDED`.
10. Audit (below). No order, no payment is created (test asserts order count unchanged).

Response `201`: `StaffMeal` (example as 4.15; `approvedBy: "Suresh Kumar"` when PIN 2222 approved).

Errors:

| Code                      | HTTP | details                                                                       |
| ------------------------- | ---- | ----------------------------------------------------------------------------- |
| `UNAUTHENTICATED`         | 401  |                                                                               |
| `VALIDATION_FAILED`       | 400  | missing `X-Location-Id`; `fieldErrors` (schema / employee / line / reason)    |
| `FEATURE_NOT_ENABLED`     | 403  | `{feature:'HR'}`                                                              |
| `FORBIDDEN`               | 403  | `{permission:'pos.sale.create'}`; `{reason:'LOCATION_ACCESS'}`                |
| `NOT_FOUND`               | 404  | employee                                                                      |
| `CONFLICT`                | 409  | `{reason:'OUT_OF_STOCK', items}`                                              |
| `VERIFICATION_REQUIRED`   | 428  | `{action:'staff.meal', permission:'staff.manage', reason?:'ACTION_MISMATCH'}` |
| `EMPLOYEE_NOT_AUTHORIZED` | 403  | `{permission:'staff.manage', employee}`                                       |

Side effects: stock movements; prepared-plate usage; verification consumed; audit `action: 'staff.meal.create'`, `entity: 'employee'`, `entityId: employee.id`, `entityLabel: '<number> · <employeeName> · <name ×qty, …> · <value/100> (<monthTotal/100> this month)'` where monthTotal = employee's non-voided meals value for the meal's month **after** insert; `before: null`, `after: <full StaffMeal>`, `verified` (employee/permission/reason recorded on the audit event, A-001).

---

### 4.17 `POST /api/v1/staff/meals/:id/void` — same-day void (A-312)

- Guards: `HR`, **`staff.view`** (the endpoint permission; approval comes from the PIN). Sensitive action **`staff.meal.void`** (permission `staff.manage`).

Request (verbatim):

```ts
/** Same day only; puts back every stock movement the meal made (A-312). */
export interface StaffMealVoidRequest {
  verification: SensitiveActionContext;
}
```

Validation (`staffMealVoidSchema`): `verification` as in 4.16.

Checks, in order (mock order — note the state checks run **before** body validation and before the PIN is consumed):

1. Meal exists in tenant → else `404 "Staff meal not found"`.
2. §2.1 access to `meal.locationId`.
3. `status === 'VOIDED'` → `409 CONFLICT "This meal is already voided" {reason:'ALREADY_VOIDED'}`.
4. Local date (tenant tz) of `meal.at` ≠ today (tenant tz) → `409 CONFLICT "Only today's staff meals can be voided" {reason:'NOT_TODAY'}`.
5. Body validation.
6. `SensitiveActionService.consume(tx, ctx, verification, 'staff.meal.void')`. Seed reasons for this action: `WRONG_EMPLOYEE` ("Recorded for the wrong employee"), `WRONG_ITEM` ("Wrong item entered"), `DUPLICATE` ("Duplicate entry"), `MANAGER_INSTRUCTION`, `OTHER`.
7. **Reverse stock** (port of `reverseMealStock`): sum, per (product, location), the quantities of every `StockMovement` with `type = 'STAFF_MEAL'` and `reference.kind = 'STAFF_MEAL'` and `reference.id = meal.id` (these are negative), negate; for each total > 0 post `RETURN` of that quantity with `reference = { kind:'VOID', id: meal.id, number: meal.number }`, `reason = verified.reason`, `approvedBy = approver.fullName`, `note = 'Staff meal voided'`. Ingredient movements come back the same way. Prepared plates used are **not** re-queued (test: `availability.prepared` stays 0).
8. Update: `status = VOIDED`, `voided = { at: now, by: ctx.user.displayName, approvedBy: approver.fullName, reason }`.

Response `200`: the updated `StaffMeal` (`status: 'VOIDED'`, `voided` set).

```json
{
  "id": "sml_…",
  "number": "SML-000015",
  "status": "VOIDED",
  "...": "…",
  "voided": {
    "at": "2026-10-15T06:40:00.000Z",
    "by": "Suresh Kumar",
    "approvedBy": "Suresh Kumar",
    "reason": { "code": "WRONG_EMPLOYEE", "label": "Recorded for the wrong employee" }
  }
}
```

Errors:

| Code                      | HTTP | details                                                   |
| ------------------------- | ---- | --------------------------------------------------------- |
| `UNAUTHENTICATED`         | 401  |                                                           |
| `FEATURE_NOT_ENABLED`     | 403  | `{feature:'HR'}`                                          |
| `FORBIDDEN`               | 403  | `{permission:'staff.view'}`; `{reason:'LOCATION_ACCESS'}` |
| `NOT_FOUND`               | 404  |                                                           |
| `CONFLICT`                | 409  | `{reason:'ALREADY_VOIDED'}` / `{reason:'NOT_TODAY'}`      |
| `VALIDATION_FAILED`       | 400  | `fieldErrors`                                             |
| `VERIFICATION_REQUIRED`   | 428  | `{action:'staff.meal.void', permission:'staff.manage'}`   |
| `EMPLOYEE_NOT_AUTHORIZED` | 403  | `{permission:'staff.manage'}`                             |

Side effects: RETURN movements; verification consumed; audit `action: 'staff.meal.void'`, `entity: 'employee'`, `entityId: meal.employeeId` (test asserts `entityId: ARUN`), `entityLabel: '<number> voided · <employeeName> · <value/100> back (<monthTotal/100> this month)'` (monthTotal after the void), `before: { status: 'RECORDED', value: Money }`, `after: { status: 'VOIDED' }`, `verified` (audit `employee` = approver, test asserts `employee.fullName: 'Suresh Kumar'`).

Transaction: lock the meal row `FOR UPDATE` (prevents double void), steps 3–8 + audit.

---

### 4.18 `GET /api/v1/staff/allowance?month=YYYY-MM` — HR-006 (§23)

- Guards: `HR`, **`staff.manage`** (cashier → `FORBIDDEN`, test).
- `month`: default current month (tenant tz). (Decision: validate format as in 4.15.)

Rows: **active** employees with ≥ 1 location in `ctx.locations`. For each:

- `allowance = monthlyFoodAllowanceMinor ?? 500000`
- `consumed = Σ value` of the employee's `RECORDED` meals in the month (tenant-local month of `at`), **at any location** (not only accessible ones).
- `remaining = max(0, allowance − consumed)`; `excess = max(0, consumed − allowance)`; `meals = count` of those meals.

Sort: `excess` desc, then `consumed` desc. Totals: Σ allowance, Σ consumed, Σ excess over the rows.

Response `200` (verbatim):

```ts
export interface FoodAllowanceRow {
  employeeId: string;
  code: string;
  employeeName: string;
  jobTitle: string;
  allowance: Money;
  consumed: Money;
  remaining: Money;
  /** Over the allowance: for salary deduction / payroll. */ excess: Money;
  meals: number;
}
export interface FoodAllowanceResponse {
  /** YYYY-MM */ month: string;
  rows: FoodAllowanceRow[];
  totals: { allowance: Money; consumed: Money; excess: Money };
}
```

```json
{
  "month": "2026-10",
  "rows": [
    {
      "employeeId": "emp_04",
      "code": "E004",
      "employeeName": "Kasun Perera",
      "jobTitle": "Waiter",
      "allowance": { "amount": 500000, "currency": "LKR" },
      "consumed": { "amount": 622000, "currency": "LKR" },
      "remaining": { "amount": 0, "currency": "LKR" },
      "excess": { "amount": 122000, "currency": "LKR" },
      "meals": 7
    },
    {
      "employeeId": "emp_05",
      "code": "E005",
      "employeeName": "Arun Selvam",
      "jobTitle": "Head Chef",
      "allowance": { "amount": 500000, "currency": "LKR" },
      "consumed": { "amount": 470000, "currency": "LKR" },
      "remaining": { "amount": 30000, "currency": "LKR" },
      "excess": { "amount": 0, "currency": "LKR" },
      "meals": 6
    }
  ],
  "totals": {
    "allowance": { "amount": 4000000, "currency": "LKR" },
    "consumed": { "amount": 1300000, "currency": "LKR" },
    "excess": { "amount": 122000, "currency": "LKR" }
  }
}
```

Errors: 401, `FEATURE_NOT_ENABLED`, `FORBIDDEN`. Side effects: none.

---

## 5. Business rules

1. **Employee ≠ login.** Employees are tenant staff records; a login (`TenantUser`) is optional and linked by `TenantUser.employeeId` (unique — one login per employee, enforced in 18 SET-003). The PIN carries the **roles of the linked ACTIVE login**; an unlinked employee's PIN can clock in and be recorded for meals but approves nothing and can't open/close a till (A-001, A-002, A-281, A-300).
2. **PIN format:** exactly 4 digits. Required on create, optional on update (omitted = keep).
3. **PIN uniqueness:** unique within the tenant across **all** employees (active and inactive). Different tenants may reuse PINs (seed: `1111` in both). Violations → `VALIDATION_FAILED {fieldErrors:{pin:'validation.pinTaken'}}` (A-281).
4. **PIN secrecy:** never returned, logged or audited; audit snapshots mask it as `"••••"`.
5. **PIN resolution** (clock, cash shifts): only **active** employees of the tenant; then the employee must work at the target location (`EMPLOYEE_WRONG_LOCATION`). Note `/employee-verifications` (02) filters candidates by location first; this module resolves tenant-wide first so it can name the employee in the wrong-location error.
6. **Employee list scope:** an employee is visible in lists/allowance if they share at least one location with the viewer; a single employee (`GET /:id`) is visible tenant-wide.
7. **Location edits:** only added/removed locations need the editor's access; unseen locations are preserved (A-281 test).
8. **Clock toggle** (A-282): PIN at a location toggles: no open record → IN; open record here → OUT; open record elsewhere → `CLOCKED_IN_ELSEWHERE`. One open record per employee tenant-wide.
9. **Attendance date** = tenant-local date of the clock-in; a record that crosses midnight stays on its clock-in date.
10. **Grace period** = **10 minutes** (`GRACE_MINUTES`). `lateBy = max(0, floor((firstClockIn − shiftStart)/60000))`; `LATE` iff `lateBy > 10` (exactly 10 → `ON_TIME`). Early clock-ins are `ON_TIME`.
11. **Status per (employee, location, day)** (A-282): rostered & has records → `ON_TIME`/`LATE` (by the **first** record); rostered & no records → `ABSENT` if `now > shiftStart + 10 min`, else `UPCOMING`; not rostered & has records → `UNROSTERED`; else `OFF`. `lateBy` in the response is 0 unless `LATE`. Shift `end` is never used (no early-leave / overtime logic).
12. **Shift start instant** = `date` + `start` interpreted in the **tenant timezone** (mock uses the browser's local time).
13. **Roster weeks start Monday**; `weekStart` is normalised to Monday; `days` = Mon…Sun.
14. **Shift templates** are tenant data with **no CRUD API** in the prototype. **Decision for backend:** seed every new tenant with `Morning 06:00–14:00` and `Evening 14:00–22:00` (A-283) and expose management later.
15. **Roster cell:** one template per (employee, location, date); `templateId: null` removes it ("off"). The employee must work at the location.
16. **One open cash shift per device** (`SHIFT_OPEN`); shifts don't block selling (A-283).
17. **Who may open/close:** the PIN's employee needs `pos.drawer.open` via its linked active login (`EMPLOYEE_NOT_AUTHORIZED`). The HTTP caller also needs `pos.drawer.open`. Cash in/out needs only the caller's permission.
18. **Opening requires a device** (`DEVICE_REQUIRED`) and an `X-Location-Id`; the shift belongs to that device and location.
19. **Expected cash** = `openingFloat + cashSales − cashRefunds + Σ CASH_IN − Σ CASH_OUT` (A-283), where `cashSales` / `cashRefunds` = Σ `CASH` payments of kind `SALE` / `REFUND` with `createdAt ∈ [openedAt, closedAt ?? +∞]` on orders whose `deviceId` = shift device. Inclusive bounds.
20. **Cash out cap:** a `CASH_OUT` amount may not exceed the current expected cash (`CASH_OUT_EXCEEDS_DRAWER`, 400 `VALIDATION_FAILED`); equal is allowed.
21. **Close:** counted cash ≥ 0; `variance = counted − expected` (negative = short); the shift is then immutable. Handover: next float = last count (FE convention, not enforced).
22. **Refund attribution (Decision for backend):** the mock attributes a refund to the drawer of the device where the **order** was taken (`order.deviceId`), even if the refund was handed out at another till. Recommended: add `Payment.deviceId` (the device that took/handed the money; see 07) and attribute by it. Customer account payments (09 `CustomerPayment`, cash) and wholesale cash are **not** included in expected cash in the mock — keep excluded (A-280: rider/phone-order cash doesn't count in the counter drawer).
23. **Devices with an open shift** can't be moved or deactivated (`DEVICE_SHIFT_OPEN`, enforced in 18 SET-005, A-304).
24. **Staff meal** (§22, A-284): no payment, no order; stock leaves like a sale but as `STAFF_MEAL` (prepared plates first, recipe ingredients, else the product). Valued at the location sale price (override ?? base) at the time. Each product once per meal; qty 1–50. Approver PIN with `staff.manage` + reason. A cashier may ring it up (`pos.sale.create`) but can't approve.
25. **Staff meal employee** must be active and work at the meal's location.
26. **Meal void** (A-312): same tenant-local day only (`NOT_TODAY`), once (`ALREADY_VOIDED`), manager PIN (`staff.meal.void` → `staff.manage`) + reason; stock reversed as RETURN against a `VOID` reference; prepared plates not re-queued; meal kept with `status: VOIDED`.
27. **Voided meals don't count** in: allowance consumed/meals (HR-006), `EmployeeView.mealsThisMonth`, REP-007, REP-001 staff-meal channel. They still appear in `GET /staff/meals` and on the stock report (ledger).
28. **Food allowance** (A-285): per calendar month (tenant tz), no carry-over; default Rs 5,000 (`500000`); excess = over the allowance (for payroll); meals at any location count.
29. **Numbers:** `SFT-000001`, `SML-000001` per tenant (6-digit pad), gap-free (01 §11). Employee codes `E001`… per tenant.
30. **Audit:** every write in this module is audited (A-004 style); only meal create/void carry `verified` (employee + reason).

---

## 6. State machines

### 6.1 Attendance record

```mermaid
stateDiagram-v2
  [*] --> ClockedIn: POST /clock (no open record)
  ClockedIn --> ClockedOut: POST /clock (same location)
  ClockedIn --> ClockedIn: POST /clock (other location) → 409 CLOCKED_IN_ELSEWHERE
  ClockedOut --> [*]
```

| From               | Event          | To                      | Illegal → error                                              |
| ------------------ | -------------- | ----------------------- | ------------------------------------------------------------ |
| — (no open record) | clock at L     | open record at L (`IN`) | —                                                            |
| open at L          | clock at L     | closed (`OUT`)          | —                                                            |
| open at L          | clock at M ≠ L | (unchanged)             | `409 CONFLICT {reason:'CLOCKED_IN_ELSEWHERE', locationId:L}` |

### 6.2 Cash shift

```mermaid
stateDiagram-v2
  [*] --> OPEN: POST /cash-shifts (PIN + float)
  OPEN --> OPEN: POST /:id/events (CASH_IN / CASH_OUT)
  OPEN --> CLOSED: POST /:id/close (PIN + count)
  CLOSED --> [*]
```

| From              | Action        | To     | Illegal → error                                                           |
| ----------------- | ------------- | ------ | ------------------------------------------------------------------------- |
| (device has OPEN) | open          | —      | `409 CONFLICT {reason:'SHIFT_OPEN'}`                                      |
| OPEN              | event         | OPEN   | —                                                                         |
| OPEN              | close         | CLOSED | —                                                                         |
| CLOSED            | event / close | —      | `409 CONFLICT {status:'CLOSED'}` (+ `reason:'INVALID_STATE'` recommended) |

### 6.3 Staff meal

```mermaid
stateDiagram-v2
  [*] --> RECORDED: POST /staff/meals (PIN staff.meal)
  RECORDED --> VOIDED: POST /:id/void (same day, PIN staff.meal.void)
  VOIDED --> [*]
```

| From                   | Action | To     | Illegal → error                 |
| ---------------------- | ------ | ------ | ------------------------------- |
| RECORDED (today)       | void   | VOIDED | —                               |
| RECORDED (earlier day) | void   | —      | `409 {reason:'NOT_TODAY'}`      |
| VOIDED                 | void   | —      | `409 {reason:'ALREADY_VOIDED'}` |

---

## 7. Sensitive actions used

| Action code       | Permission     | PIN | Reason | Endpoint                     | Seed reasons offered                                                        |
| ----------------- | -------------- | --- | ------ | ---------------------------- | --------------------------------------------------------------------------- |
| `staff.meal`      | `staff.manage` | yes | yes    | `POST /staff/meals`          | `STAFF_MEAL`, `MEAL_BREAK`, `MANAGER_INSTRUCTION`, `OTHER`                  |
| `staff.meal.void` | `staff.manage` | yes | yes    | `POST /staff/meals/:id/void` | `WRONG_EMPLOYEE`, `WRONG_ITEM`, `DUPLICATE`, `MANAGER_INSTRUCTION`, `OTHER` |

Consumed via `SensitiveActionService.consume(tx, ctx, verification, actionCode)` (03). The FE obtains the `verificationId` from `POST /employee-verifications { pin, action }` first (02); a cashier PIN (`3333`) is refused there with `EMPLOYEE_NOT_AUTHORIZED`.

**Not** sensitive actions (direct PIN in the body, no verification object, no reason): clock in/out, cash-shift open, cash-shift close. These use the module's own PIN resolution (§4.7 step 3).

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/staff.test.ts`)

Seed context: tenant `ten_01PILOT`; `loc_01MAIN` (Main Restaurant), `loc_01BAKERY`, `loc_01STORE` (Central Store), `loc_01VAN1`; device `dev_01` Counter POS 1 at Main; logins/PINs: owner Nirmala `emp_01`/1111 (all locations), manager Suresh `emp_02`/2222 (Main+Bakery), cashier Fathima `emp_03`/3333 (Main), waiter Kasun `emp_04`/4444 (Main, clocked in now), kitchen Arun `emp_05`/5555 (Main), Priya `emp_06`/6666 (Bakery, **no login**); allowance Rs 5,000 for all; Arun just under, Kasun Rs 1,220 over this month; cash shifts on `dev_01`: newest is OPEN with float 330000, the previous one closed Rs 200 short. Every test signs in at Main with `X-Device-Id: dev_01` unless stated.

### HR-005/006 staff meals and allowance

1. **Seeded allowance.** Given manager signed in, When `GET /staff/allowance`, Then Arun's row has `allowance.amount = 500000`, `excess.amount = 0`, `consumed.amount < 500000`; Kasun's `excess.amount = consumed.amount − 500000 > 0`.
2. **Meal moves stock with no payment.** Given manager; ingredient `ing_01VEG` on hand V and `prd_01D02` (Milk Tea) on hand T at Main; Arun's consumed C; order total count N. When `POST /employee-verifications {pin:'2222', action:'staff.meal'}` then `POST /staff/meals {employeeId:'emp_05', lines:[{prd_01R02,1},{prd_01D02,2}], verification:{verificationId, reasonCode:'MEAL_BREAK'}}`, Then 201 with `employeeName:'Arun Selvam'`, `approvedBy:'Suresh Kumar'`; `ing_01VEG` = V − 2 (recipe of Vegetable Rice & Curry uses 2 veg); Milk Tea = T − 2; the newest Milk Tea movement at Main is `{type:'STAFF_MEAL', quantity:-2, reference:{kind:'STAFF_MEAL', number: meal.number}}`; `GET /orders` total still N; Arun's consumed = C + meal.value; excess = max(0, consumed − 500000).
3. **Approver, stock, and location rules.** Given cashier signed in. When verifying PIN 3333 for `staff.meal`, Then `EMPLOYEE_NOT_AUTHORIZED`. When `POST /staff/meals` for Kasun with `prd_01S02` ×1 (Vegetable Roti, out of stock) and a valid manager verification, Then `409` (OUT_OF_STOCK). When `POST /staff/meals` for `emp_06` (Priya, Bakery) with Milk Tea ×1, Then `VALIDATION_FAILED`.
4. **Same-day void restores stock and stops counting (A-312).** Given manager; Chicken Rice & Curry (`prd_01R01`) recipe uses `chickenPerPlate` of `ing_01CHICKEN`; one prepared plate is available. When a meal for Arun with `prd_01R01` ×2 and `prd_01D02` ×2 is recorded, Then status `RECORDED`, chicken = before − chickenPerPlate (one plate from the prepared queue, one cooked), Milk Tea = before − 2. When verifying PIN 3333 for `staff.meal.void`, Then `EMPLOYEE_NOT_AUTHORIZED`. When verifying PIN 2222 and `POST /staff/meals/:id/void {verification:{verificationId, reasonCode:'WRONG_EMPLOYEE'}}`, Then 200 with `status:'VOIDED'`, `voided.approvedBy:'Suresh Kumar'`, `voided.reason.code:'WRONG_EMPLOYEE'`; chicken and Milk Tea back to their before values; newest Milk Tea movement = `{type:'RETURN', quantity:2, reference:{kind:'VOID', number: meal.number}, approvedBy:'Suresh Kumar'}`; recipe `prd_01R01` `availability.prepared` = 0 (plate not re-queued); `GET /staff/meals?employeeId=emp_05` lists the meal as `VOIDED`; allowance consumed and `meals` count unchanged from before the meal; `GET /staff/employees/emp_05` `.mealsThisMonth.amount` = before consumed; newest audit event with action `staff.meal.void` has `entityId:'emp_05'`, `employee.fullName:'Suresh Kumar'`. When voiding again with a fresh verification (`DUPLICATE`), Then `409 {reason:'ALREADY_VOIDED'}`.
5. **No void for an earlier day.** Given manager and a seeded meal from the previous month (`GET /staff/meals?month=<previous YYYY-MM>` returns ≥ 1). When voiding it with a valid verification (`DUPLICATE`), Then `409 {reason:'NOT_TODAY'}`.

### HR-003 attendance

6. **Clock toggle, invalid PIN, wrong location; late & absent.** Given cashier signed in at Main (Kasun is clocked in). When `POST /staff/attendance/clock {pin:'4444'}`, Then `{action:'OUT', employee.fullName:'Kasun Perera'}`. When again, Then `action:'IN'`. When `{pin:'9999'}`, Then `code: INVALID_PIN`. When `{pin:'6666'}` (Priya, Bakery), Then `403 EMPLOYEE_WRONG_LOCATION` with `details.employeeName:'Priya Nathan'`, `details.location:'Main Restaurant'`. Given manager, When `GET /staff/attendance?date=<2 days ago>&locationId=loc_01MAIN`, Then Fathima's row (if she has a shift that day — Sundays are off) is `{status:'LATE', lateBy:25}`; `?date=<3 days ago>` Arun's row (if rostered) is `ABSENT`; `GET /staff/attendance?locationId=loc_01MAIN` (today) shows Kasun `inNow: true`.
7. **Roster.** Given manager, When `GET /staff/roster?locationId=loc_01MAIN&weekStart=<today UTC date>`, Then `templates.map(name) = ['Morning','Evening']`. When `PUT /staff/roster {locationId:'loc_01MAIN', employeeId:'emp_03', date: days[6], templateId:'tpl_EVENING'}`, Then response `assignments` contains `{employeeId:'emp_03', date: days[6], templateId:'tpl_EVENING'}`. Given cashier, When `PUT` the same cell with `templateId:null`, Then `FORBIDDEN`.

### HR-004 cash drawer (SCN-005)

8. **Expected cash, cap, variance, handover.** Given cashier at Main on `dev_01`. When `GET /staff/cash-shifts?locationId=loc_01MAIN`, Then item[1] (yesterday's) has `variance.amount = -20000`. When `GET /staff/cash-shifts/current`, Then `{status:'OPEN', openingFloat.amount:330000}`. When a Milk Tea order is created and paid CASH on `dev_01` and then `POST /:id/events {type:'CASH_OUT', amount:50000, note:'Bought gas cylinder'}`, Then `expectedCash.amount = 330000 + order.total − 50000`. When `CASH_OUT` of `expectedCash + 1` (`note:'Too much'`), Then `VALIDATION_FAILED` with `details.reason:'CASH_OUT_EXCEEDS_DRAWER'`, `details.fieldErrors.amount:'validation.moreThanInDrawer'`, and `current.expectedCash` is unchanged. When `POST /staff/cash-shifts {pin:'3333', openingFloat:0}`, Then `CONFLICT` (SHIFT_OPEN). When `POST /:id/close {pin:'3333', countedCash: expected − 10000}`, Then `{status:'CLOSED', variance.amount:-10000}`. When `POST /staff/cash-shifts {pin:'2222', openingFloat: closed.countedCash.amount}`, Then `{status:'OPEN', openedBy.name:'Suresh Kumar'}`. When closing it with `{pin:'4444', countedCash:0}` (waiter), Then `EMPLOYEE_NOT_AUTHORIZED`.

### Access

9. **Gates and views.** Given grocery owner (`owner@grocery.demo`, `loc_02TOWN`, `dev_06`), When `GET /staff/employees`, Then `FEATURE_NOT_ENABLED`. Given cashier, When `GET /staff/employees`, Then `FORBIDDEN`; `GET /staff/allowance` → `FORBIDDEN`. Given manager, When `GET /staff/employees`, Then Kasun's row has `clockedIn:{locationId:'loc_01MAIN', locationName:'Main Restaurant'}` and `login.email:'waiter@pilot.demo'`; `GET /staff/employees/emp_01` `.locations[].name = ['Main Restaurant','Bakery Outlet','Central Store']`; no row has a `pin` key. When `POST /staff/employees {fullName:'Nadeesha Perera', jobTitle:'Cashier', phone:'0771112233', locationIds:['loc_01MAIN'], pin:'4321', monthlyFoodAllowance:400000}`, Then `{code:'E009', phone:'+94771112233', login:null}`. When creating another with `pin:'4321'`, Then `VALIDATION_FAILED`.
10. **Editing someone who also works where the manager can't go.** Given manager (Main+Bakery) and `emp_01` with `locationIds [MAIN, BAKERY, STORE]`. When `PUT /staff/employees/emp_01` with the same `locationIds`, `jobTitle:'Owner & Director'`, Then 200 with `jobTitle:'Owner & Director'` and `locationIds` still containing `loc_01STORE`. When `PUT` dropping `loc_01BAKERY`, Then `locationIds = ['loc_01MAIN','loc_01STORE']`. When `PUT` with `locationIds:['loc_01MAIN']` (removes Central Store), Then `FORBIDDEN`. When `PUT /staff/employees/emp_04` with `locationIds:[MAIN, STORE]` (adds Central Store), Then `FORBIDDEN`.

### Additional backend tests (derived from rules, not in the mock suite)

11. Clock in at Main then at Bakery (employee works at both) → `409 {reason:'CLOCKED_IN_ELSEWHERE', locationId:'loc_01MAIN'}`.
12. Clock in 10 min after shift start → `ON_TIME`; 11 min → `LATE, lateBy 11`.
13. Two concurrent clock-ins for the same employee → exactly one open record.
14. `POST /staff/cash-shifts` without `X-Device-Id` → `400 {reason:'DEVICE_REQUIRED'}`.
15. Event on a closed shift → `409` with `details.status:'CLOSED'`.
16. Meal with a product twice → `400 {fieldErrors:{'lines.1.productId':'validation.lineTwice'}}`.
17. Employee PIN update to another employee's PIN → `400 {fieldErrors:{pin:'validation.pinTaken'}}`; audit action `staff.employee.pin` on a successful PIN change; audit `after.pin === '••••'`.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/staff/
  staff.module.ts
  employees.controller.ts        # /staff/employees
  employees.service.ts
  attendance.controller.ts       # /staff/attendance, /staff/attendance/history, /staff/attendance/clock
  attendance.service.ts          # attendanceRow(), clock()
  roster.controller.ts           # /staff/roster
  roster.service.ts
  cash-shifts.controller.ts      # /staff/cash-shifts…
  cash-shifts.service.ts         # cashShiftView(), expectedCash()
  staff-meals.controller.ts      # /staff/meals…
  staff-meals.service.ts
  allowance.controller.ts        # /staff/allowance
  allowance.service.ts
  employee-pin.service.ts        # lookupKey(), hash(), verify(), resolveByPin()  (or reuse 02's PinService)
  tenant-clock.ts                # tz helpers (or common/time)
  dto/
    employee.dto.ts  clock.dto.ts  roster-assign.dto.ts  open-cash-shift.dto.ts
    cash-shift-event.dto.ts  close-cash-shift.dto.ts  staff-meal.dto.ts  staff-meal-void.dto.ts
    employee-list.query.ts  attendance.query.ts  meals.query.ts
  staff.e2e-spec.ts
```

Dependencies: `PrismaService`, `RequestContext`, `AuditService` (04), `SensitiveActionService` (03), `InventoryService` + recipe/prepared consumption (`SaleStockService.post(tx, doc, {type:'STAFF_MEAL', kind:'STAFF_MEAL'})`, 11/13), `DocumentNumberService` (01 §11), `PhoneNormalizer` (09), `TenantClock`. Export `AttendanceService.attendanceRow` and `CashShiftsService.view` for REP-007 (17).

### 9.2 Attendance status (port of `attendanceRow`)

```ts
const GRACE_MINUTES = 10;

const minutesBetween = (a: Date, b: Date) =>
  Math.max(0, Math.floor((b.getTime() - a.getTime()) / 60_000));

async function attendanceRow(
  tx,
  tenant,
  employee,
  locationId: string,
  date: string,
  now = new Date(),
): Promise<AttendanceRow> {
  const recs = await tx.attendanceRecord.findMany({
    where: { tenantId: tenant.id, employeeId: employee.id, locationId, date: toDbDate(date) },
    orderBy: { clockInAt: 'asc' },
  });
  const records = recs.map((r) => recordView(r, employee.fullName, locationName, now)); // minutes to `now` while open
  const assignment = await tx.rosterAssignment.findUnique({
    where: {
      tenantId_employeeId_locationId_date: {
        tenantId: tenant.id,
        employeeId: employee.id,
        locationId,
        date: toDbDate(date),
      },
    },
    include: { template: true },
  });
  const shift = assignment ? pickTemplate(assignment.template) : null;
  let status: AttendanceStatus = 'OFF';
  let lateBy = 0;
  if (shift) {
    const start = zonedInstant(date, shift.start, tenant.timezone); // local HH:MM → UTC instant
    if (records.length) {
      lateBy = minutesBetween(start, new Date(records[0].clockInAt));
      status = lateBy > GRACE_MINUTES ? 'LATE' : 'ON_TIME';
    } else {
      status = now.getTime() > start.getTime() + GRACE_MINUTES * 60_000 ? 'ABSENT' : 'UPCOMING';
    }
  } else if (records.length) {
    status = 'UNROSTERED';
  }
  return {
    employeeId: employee.id,
    employeeName: employee.fullName,
    jobTitle: employee.jobTitle,
    shift,
    records,
    inNow: records.some((r) => !r.clockOutAt),
    minutes: records.reduce((s, r) => s + r.minutes, 0),
    status,
    lateBy: status === 'LATE' ? lateBy : 0,
  };
}
```

For day sheets and REP-007 batch-load records and assignments for all employees × dates in one query each, then run the pure function in memory (avoid N×D queries).

### 9.3 Timezone helpers

```ts
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

/** "YYYY-MM-DD" of an instant in the tenant timezone. */
export const localDate = (at: Date, tz: string) => formatInTimeZone(at, tz, 'yyyy-MM-dd');
export const localMonth = (at: Date, tz: string) => formatInTimeZone(at, tz, 'yyyy-MM');
/** Local "YYYY-MM-DD" + "HH:MM" in tz → UTC instant. */
export const zonedInstant = (date: string, hhmm: string, tz: string) =>
  fromZonedTime(`${date}T${hhmm}:00`, tz);
/** [start, end] UTC instants of a local month "YYYY-MM". */
export function monthBounds(month: string, tz: string) {
  const [y, m] = month.split('-').map(Number);
  const start = fromZonedTime(`${month}-01T00:00:00`, tz);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { start, endExclusive: fromZonedTime(`${next}-01T00:00:00`, tz) };
}
/** Monday (ISO) of the week containing a local date. */
export function mondayOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`); // noon UTC: no DST edge
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
export const weekDays = (monday: string) =>
  Array.from({ length: 7 }, (_, i) => {
    const d = new Date(`${monday}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().slice(0, 10);
  });
```

Month filters for meals/allowance must use `at >= start AND at < endExclusive` (indexable), not string prefix matching.

### 9.4 Cash shift view

```ts
async function cashShiftView(tx, tenant, s: CashShiftWithEvents): Promise<CashShift> {
  const cur = tenant.currency;
  let sales = s.cashSalesMinor,
    refunds = s.cashRefundsMinor;
  if (s.status === 'OPEN' || sales == null) {
    const [row] = await tx.$queryRaw<{ sales: bigint; refunds: bigint }[]>`
      SELECT COALESCE(SUM(p."amountMinor") FILTER (WHERE p.kind = 'SALE'), 0)   AS sales,
             COALESCE(SUM(p."amountMinor") FILTER (WHERE p.kind = 'REFUND'), 0) AS refunds
      FROM "Payment" p JOIN "Order" o ON o.id = p."orderId"
      WHERE o."tenantId" = ${s.tenantId} AND o."deviceId" = ${s.deviceId}   -- Decision: p."deviceId" (rule 22)
        AND p.method = 'CASH'
        AND p."createdAt" >= ${s.openedAt}
        AND (${s.closedAt}::timestamptz IS NULL OR p."createdAt" <= ${s.closedAt})`;
    sales = Number(row.sales);
    refunds = Number(row.refunds);
  }
  const events = s.events.reduce(
    (n, e) => n + (e.type === 'CASH_IN' ? e.amountMinor : -e.amountMinor),
    0,
  );
  const expected = s.openingFloatMinor + sales - refunds + events;
  return {
    id: s.id,
    number: s.number,
    locationId: s.locationId,
    deviceId: s.deviceId,
    deviceName: s.deviceName,
    status: s.status,
    openedBy: { employeeId: s.openedByEmployeeId, name: s.openedByName },
    openedAt: iso(s.openedAt),
    openingFloat: { amount: s.openingFloatMinor, currency: cur },
    events: s.events.map((e) => ({
      id: e.id,
      type: e.type,
      amount: { amount: e.amountMinor, currency: cur },
      note: e.note,
      by: e.byName,
      at: iso(e.at),
    })),
    cashSales: { amount: sales, currency: cur },
    cashRefunds: { amount: refunds, currency: cur },
    expectedCash: { amount: expected, currency: cur },
    ...(s.closedByEmployeeId
      ? { closedBy: { employeeId: s.closedByEmployeeId, name: s.closedByName! } }
      : {}),
    ...(s.closedAt ? { closedAt: iso(s.closedAt) } : {}),
    ...(s.countedCashMinor != null
      ? {
          countedCash: { amount: s.countedCashMinor, currency: cur },
          variance: { amount: s.countedCashMinor - expected, currency: cur },
        }
      : {}),
    ...(s.note ? { note: s.note } : {}),
  };
}
```

Index for the payment scan: `Payment(orderId)`, `Order(tenantId, deviceId)`, and `Payment(method, createdAt)` (or `Payment(deviceId, method, createdAt)` once rule 22 is adopted). For the list endpoint, batch: one aggregate grouped by shift using a `LATERAL` join, or compute in memory from one payment query over the location's devices and the min/max window.

### 9.5 PIN resolution

```ts
async resolveByPin(tx, ctx, pin: string, locationId: string) {
  const emp = await tx.employee.findUnique({
    where: { tenantId_pinLookup: { tenantId: ctx.tenant.id, pinLookup: this.pins.lookupKey(ctx.tenant.id, pin) } },
    include: { locations: true },
  });
  if (!emp || !emp.isActive || !(await this.pins.verify(emp.pinHash, pin)))
    throw new ApiException('INVALID_PIN', 422, 'Incorrect PIN');      // + lockout bookkeeping (decision)
  if (!emp.locations.some(l => l.locationId === locationId)) {
    const name = await this.locationName(tx, locationId);
    throw new ApiException('EMPLOYEE_WRONG_LOCATION', 403, `${emp.fullName} doesn't work at ${name}`,
      { employeeName: emp.fullName, locationId, location: name });
  }
  return emp;
}

async requireTillRights(tx, ctx, emp) {
  const tu = await tx.tenantUser.findFirst({ where: { tenantId: ctx.tenant.id, employeeId: emp.id, status: 'ACTIVE' }, include: { roles: { include: { role: true } } } });
  const perms = new Set(tu?.roles.flatMap(r => r.role.permissions) ?? []);
  if (!perms.has('pos.drawer.open'))
    throw new ApiException('EMPLOYEE_NOT_AUTHORIZED', 403, `${emp.fullName} can't run the till`, { permission: 'pos.drawer.open' });
}
```

### 9.6 Validation DTO notes

- Mirror every zod rule in §4 with `class-validator`; set each decorator's `message` to the i18n key listed. Use `@Transform(({value}) => typeof value === 'string' ? value.trim() : value)` for trimmed fields.
- `staffMeal` duplicate-product rule is cross-field: implement in the service (or a custom class-level validator) and emit the key at `lines.<i>.productId` for each repeated index ≥ second occurrence.
- `templateId` must accept `null` explicitly (`@ValidateIf(o => o.templateId !== null)`).

### 9.7 Transactions summary

| Endpoint               | Transaction contents                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| employee create/update | employee + locations + number + audit                                                                  |
| clock                  | lock open record, insert/update record, audit                                                          |
| roster PUT             | delete+insert assignment, audit                                                                        |
| cash shift open        | number, insert (partial unique), audit                                                                 |
| cash event             | `SELECT … FOR UPDATE` shift, expected calc, insert event, audit                                        |
| cash close             | lock shift, compute + persist snapshot, audit                                                          |
| meal create            | stock check, consume verification, number, stock movements (lock balances per 11), meal + lines, audit |
| meal void              | lock meal, state checks, consume verification, RETURN movements, update, audit                         |
