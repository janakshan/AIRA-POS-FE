# P1-02 — Identity, Access Control & Audit

> Phase 1 subset of ../02-auth-and-identity.md (+ ../03-access-control.md, ../04-audit-and-reasons.md). Full doc wins on any contradiction until Phase 1 is frozen.

| In Phase 1                                                                                                                                                                                       | Out of Phase 1                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Part A — Identity:** all of 02 — login, refresh, logout, `GET /me`, `PUT /me/preferences`, `GET /locations`, `GET /devices`, `POST /employee-verifications` (PIN + lockout), `GET /employees`. | Multi-tenant membership / tenant picker (already out of scope in 02).                                                                                                                                                                                                                         |
| **Part B — Access control:** all of 03 — feature codes, the full 32-permission list, roles, the full 17-code sensitive-action table, `SensitiveActionService`, guards.                           | Nothing is removed (the FE sends the full lists). Features `PURCHASING`, `RECIPES`, `BAKERY_PRODUCTION`, `WHOLESALE`, `FIELD_SALES`, `ATTENDANCE`, `ADVANCED_REPORTING` are **OFF** for Phase 1 tenants; the permissions / sensitive actions that only serve them are valid codes but unused. |
| **Part C — Audit & reasons:** all of 04 — `AuditService.record()`, `GET /audit-events`, `GET /reasons`, reason validation, the full 32-row default reason seed.                                  | Reasons that apply only to out-of-scope actions are seeded but never offered by a Phase 1 screen (harmless rows).                                                                                                                                                                             |

Depends on: P1-01.

> **Phase 1:** `Tenant` uses the **flat columns** from P1-11 (`logoText`, `primaryColor`, `uiMode`, `allowStaffUiChoice`, `palette`, `modernTheme`, `sharedTables`, `customerDisplay`) instead of 02's `branding Json`. The API still returns `tenant.branding` — assembled in the `/me` mapper (Part A §3, §5.4).

---

# Part A — Auth & Identity

> Source: ../02-auth-and-identity.md.
> FE sources: `fe-reference/types/identity.ts`, `fe-reference/validation/auth.ts`, `fe-reference/api-client/endpoints.ts` (`auth`, `identity`, `employees`), `fe-reference/mocks/handlers/{auth,identity,audit}.ts`, `fe-reference/mocks/context.ts`, `apps/web/src/stores/session-store.ts`.
> Assumptions: A-001, A-002, A-005, A-215 (`fe-reference/ASSUMPTIONS.md`).

---

## A1. Purpose & scope

Signs a **device** in with a staff login (email + password), returns the resolved session context (`/me`), lists the locations/devices the login may use, and verifies **employee PINs** for sensitive actions on a shared device.

Key concepts:

| Concept      | Meaning                                                                                                                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `User`       | Global login identity (email, password hash, display name). Not tenant-scoped.                                                                                                                                              |
| `Tenant`     | A business (company). Owns everything else.                                                                                                                                                                                 |
| `TenantUser` | A user's membership in a tenant: roles, allowed locations (`[]` = all), linked employee, status, personal UI mode. **The access token's subject is the TenantUser id.**                                                     |
| `Employee`   | A staff record (HR) with a **4-digit PIN**. Verified by PIN at the POS. An employee's _authority_ (permissions) comes from the `TenantUser` linked to it (`TenantUser.employeeId`). No linked login → no authority (A-002). |
| `Location`   | Shop / branch / bakery / warehouse / VAN.                                                                                                                                                                                   |
| `Device`     | Registered till/tablet/KDS at one location. Selected on the "select location" screen and sent as `X-Device-Id`.                                                                                                             |

The device stays logged in all day with the manager's or cashier's login; the **person performing** a sensitive action identifies themselves with their PIN (ADR-010 / A-001).

---

## A2. Feature gate & permissions

| Endpoint                       | Auth                       | Feature | Permission                        | Location header |
| ------------------------------ | -------------------------- | ------- | --------------------------------- | --------------- |
| `POST /auth/login`             | public                     | —       | —                                 | —               |
| `POST /auth/refresh`           | refresh token              | —       | —                                 | —               |
| `POST /auth/logout`            | bearer (or refresh cookie) | —       | —                                 | —               |
| `GET /me`                      | bearer                     | —       | —                                 | optional        |
| `PUT /me/preferences`          | bearer                     | —       | —                                 | optional        |
| `GET /locations`               | bearer                     | —       | —                                 | optional        |
| `GET /devices`                 | bearer                     | —       | —                                 | optional        |
| `POST /employee-verifications` | bearer                     | —       | — (employee's permission checked) | **required**    |
| `GET /employees`               | bearer                     | —       | —                                 | optional        |

---

## A3. Data model (Prisma)

> **Phase 1:** P1-11 (`11-prisma-schema.md`) is authoritative for columns, relations and indexes. Differences from the sketch below, all already decided in 20: `Tenant` uses flat branding columns (shown below in its P1-11 form); `TenantUser.locationIds` / `Employee.locationIds` are stored in the `TenantUserLocation` / `EmployeeLocation` join tables (the API shape is still the array); `Employee` also has `pinLookup` (see §5.8), `monthlyFoodAllowanceMinor Int @default(500000)` and `joinedAt DateTime? @db.Date`; `RefreshToken` also has `tenantId`; timestamps are `@db.Timestamptz(3)`.

```prisma
model User {
  id           String   @id                   // usr_<ulid>
  email        String   @unique               // stored lower-cased
  displayName  String
  passwordHash String
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  memberships  TenantUser[]
}

enum TenantStatus { ACTIVE TRIAL SUSPENDED }
enum UiMode { modern classic }
enum ColourPalette { original semantic }                       // SET-001 classic screen colours
enum ModernTheme { blue green teal purple orange slate }       // SET-001 modern colour theme

model Tenant {
  id                 String        @id            // ten_<ulid>
  code               String        @unique        // e.g. T001
  name               String
  status             TenantStatus  @default(ACTIVE)
  currency           String        @default("LKR") @db.Char(3) // 'LKR' | 'USD' | 'INR'
  timezone           String        @default("Asia/Colombo")
  defaultLanguage    String        @default("en")  // 'en' | 'ta' | 'si'
  languages          String[]      @default(["en"]) // English always included
  logoText           String
  primaryColor       String?
  uiMode             UiMode        @default(modern)
  allowStaffUiChoice Boolean       @default(false)
  palette            ColourPalette @default(semantic)
  modernTheme        ModernTheme   @default(blue)
  sharedTables       Boolean       @default(false) // SET-001: several bills per table (P1-05 R-02a)
  customerDisplay    Json?                         // SET-001 CustomerDisplayOptions (P1-10 §4.1); null = all on
  phone              String?
  taxRegNo           String?
  createdAt          DateTime      @default(now())
  updatedAt          DateTime      @updatedAt
}

enum LocationType { RESTAURANT RETAIL BAKERY WAREHOUSE MIXED VAN }

model Location {
  id        String       @id                // loc_<ulid>
  tenantId  String
  code      String                          // used in document numbers: MAIN-000001
  name      String
  type      LocationType
  address   String       @default("")
  isActive  Boolean      @default(true)
  createdAt DateTime     @default(now())
  updatedAt DateTime     @updatedAt
  @@unique([tenantId, code])
  @@index([tenantId, isActive])
}

enum UserStatus { ACTIVE INACTIVE }

model TenantUser {
  id          String     @id               // tu_<ulid>  (JWT subject)
  tenantId    String
  userId      String
  employeeId  String?    @unique           // PIN authority link (A-002)
  status      UserStatus @default(ACTIVE)
  uiMode      UiMode?                       // personal preference
  locationIds String[]   @default([])      // [] = all locations
  roles       TenantUserRole[]
  @@unique([tenantId, userId])
  @@index([tenantId])
}

model TenantUserRole {
  tenantUserId String
  roleId       String
  @@id([tenantUserId, roleId])
}

model Employee {
  id                    String   @id     // emp_<ulid>
  tenantId              String
  code                  String           // E001
  fullName              String
  jobTitle              String
  pinHash               String           // argon2id of 4-digit PIN — NEVER returned
  locationIds           String[]
  isActive              Boolean  @default(true)
  phone                 String?          // E.164
  monthlyFoodAllowance  Int?             // minor units (default 500000 = Rs 5,000) — see P1-08
  joinedAt              String?          // YYYY-MM-DD
  @@unique([tenantId, code])
  @@index([tenantId, isActive])
}

enum DeviceType { POS_TERMINAL TABLET KITCHEN_DISPLAY BACK_OFFICE }

model Device {
  id         String     @id      // dev_<ulid>
  tenantId   String
  locationId String
  name       String
  type       DeviceType
  isActive   Boolean    @default(true)
  uiMode     UiMode?            // till override
  @@index([tenantId, locationId, isActive])
}

model RefreshToken {
  id           String    @id            // rt_<ulid>
  tenantUserId String
  familyId     String                   // rotation family (reuse detection)
  tokenHash    String    @unique        // sha256 of the opaque token
  deviceId     String?                  // X-Device-Id at issue time (informational)
  userAgent    String?
  ip           String?
  expiresAt    DateTime
  rotatedAt    DateTime?                // set when exchanged for a new token
  revokedAt    DateTime?
  createdAt    DateTime  @default(now())
  @@index([tenantUserId])
  @@index([familyId])
}

model EmployeeVerification {
  id         String    @id          // ver_<ulid>
  tenantId   String
  employeeId String
  locationId String
  deviceId   String?
  action     String                 // SensitiveActionCode
  verifiedAt DateTime  @default(now())
  expiresAt  DateTime               // verifiedAt + 2 min
  usedAt     DateTime?              // single use
  @@index([tenantId, expiresAt])
}

model PinLock {
  tenantId    String
  deviceKey   String                // deviceId or 'no-device'
  failures    Int       @default(0)
  lockedUntil DateTime?
  @@id([tenantId, deviceKey])
}
```

> **Phase 1:** the `Tenant` model above replaces 02's `branding Json` (`TenantBranding: { primaryColor?, logoText, uiMode?, allowStaffUiChoice?, palette?, modernTheme? }`) with the P1-11 flat columns (20 R2 decision). **API mapping** (in `identity.mapper.ts`, used by `/me` and anything else returning `Tenant`):
>
> ```ts
> tenant.branding = {
>   logoText,
>   ...(primaryColor != null ? { primaryColor } : {}), // omit when null
>   uiMode,
>   allowStaffUiChoice,
>   palette,
>   modernTheme,
> };
> tenant.sharedTables = sharedTables;
> tenant.customerDisplay = { ...DEFAULT_CUSTOMER_DISPLAY, ...(customerDisplay ?? {}) }; // P1-10 §4.1
> ```
>
> The mock omits these until the business is first saved; returning them always is fine (FE treats absent as `modern` / `false` / `semantic` / `blue` / `false` / all on). Settings (`PUT /settings/business`, P1-10) writes the columns individually.

Roles, features and limits are defined in Part B. `TenantUser.locationIds`/`Employee.locationIds` may alternatively be join tables (`TenantUserLocation`, `EmployeeLocation`); the API shape is the array either way.

> **Phase 1:** `Employee.monthlyFoodAllowance` stays in the schema (column `monthlyFoodAllowanceMinor` in P1-11, part of the employee API shape in P1-08), but the food-allowance report (`GET /staff/allowance`) is not built in Phase 1.

---

## A4. Token model (refresh tokens — decided)

> **FE status (2026-10-19): done.** The FE client now refreshes: on `UNAUTHENTICATED` from a non-auth route it calls `POST /api/v1/auth/refresh` once (one refresh shared by every waiting request), retries the request once, and signs out only if the refresh fails. It sends `credentials: 'include'` on every request and reads only `accessToken` from the refresh response (`accessTokenExpiresAt` optional). Backend: set the `rbp_rt` cookie on login and refresh; if the FE and API are on different sites, the cookie needs `SameSite=None; Secure` and CORS must allow credentials from the exact FE origin.

| Token         | Format                                                        | TTL                                        | Where the FE keeps it                                                      | Sent as                                                                                                             |
| ------------- | ------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Access token  | JWT HS256 (`JWT_ACCESS_SECRET`)                               | 15 min (`JWT_ACCESS_TTL`)                  | memory / `rbp.session` store                                               | `Authorization: Bearer`                                                                                             |
| Refresh token | Opaque 256-bit random (base64url), stored **hashed** (sha256) | 30 days sliding (`REFRESH_TOKEN_TTL_DAYS`) | **httpOnly, Secure, SameSite=Strict cookie** `rbp_rt`, `Path=/api/v1/auth` | cookie (automatic). Fallback for non-browser clients: also returned in body as `refreshToken` and accepted in body. |

Access JWT claims:

```json
{
  "sub": "tu_01",
  "tid": "ten_01PILOT",
  "uid": "usr_01",
  "typ": "access",
  "iat": 1760000000,
  "exp": 1760000900,
  "jti": "…"
}
```

- The server must still re-load the TenantUser on each request (status may have changed, SET-003). Claims are a cache, not authority.
- **Rotation**: every `/auth/refresh` marks the presented token `rotatedAt`, issues a new one in the same `familyId`.
- **Reuse detection**: presenting a token that is already rotated/revoked → revoke the whole family, return 401 `UNAUTHENTICATED`.
- **Revocation**: on logout, on TenantUser deactivation (SET-003), on password reset (`POST /settings/users/:id/password`, see P1-10) → revoke all refresh tokens of that TenantUser.

---

## A5. Endpoints

### 5.1 `POST /api/v1/auth/login`

Public. Rate-limited (10/min/IP and 5/min/email).

**Request** — `LoginRequest`

```ts
interface LoginRequest {
  email: string;
  password: string;
}
```

| Field      | Rules                               | i18n key                 |
| ---------- | ----------------------------------- | ------------------------ |
| `email`    | valid email, case-insensitive match | `validation.email`       |
| `password` | string, min 6                       | `validation.passwordMin` |

**Response 200** — `LoginResponse` (+ additive fields)

```ts
interface LoginResponse {
  accessToken: string;
  user: User;
}
// Backend adds (FE ignores until updated): accessTokenExpiresAt: IsoDateTime; refreshToken?: string
```

```json
{
  "accessToken": "eyJhbGciOi...",
  "accessTokenExpiresAt": "2026-10-15T08:45:00.000Z",
  "user": { "id": "usr_01", "email": "owner@pilot.demo", "displayName": "Nirmala Rajan" }
}
```

- `Set-Cookie: rbp_rt=<opaque>; HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth; Max-Age=2592000`

**Logic**

1. Find `User` by lower-cased email. Missing or password mismatch → **401 `INVALID_CREDENTIALS`** "Email or password is incorrect" (same message for both — no user enumeration).
2. Find the user's `TenantUser`. Prototype: one membership per user. None → **403 `FORBIDDEN`** "User has no tenant membership".
   - _Decision for backend_: multi-tenant membership would need a tenant picker; out of scope.
3. Membership `INACTIVE` → **403 `FORBIDDEN`** with `details: { reason: 'ACCOUNT_DISABLED' }`.
4. Issue access JWT (`sub = tenantUser.id`) + refresh token (new family).
5. Audit (optional, recommended): `auth.login` on entity `TenantUser`.

| Error                 | HTTP | details                           | When                     |
| --------------------- | ---- | --------------------------------- | ------------------------ |
| `VALIDATION_FAILED`   | 400  | fieldErrors                       | bad body                 |
| `INVALID_CREDENTIALS` | 401  | —                                 | wrong email/password     |
| `FORBIDDEN`           | 403  | — / `{reason:'ACCOUNT_DISABLED'}` | no membership / inactive |

### 5.2 `POST /api/v1/auth/refresh` _(new)_

Public route (no bearer). Reads the refresh token from cookie `rbp_rt` (or body `{ refreshToken }`).

**Response 200**: same shape as login (`accessToken`, `accessTokenExpiresAt`, `user`) + new `Set-Cookie`.

**Logic**: hash → find `RefreshToken`. Not found / expired / revoked → 401 `UNAUTHENTICATED`. Already `rotatedAt` → **reuse**: revoke family, 401. TenantUser inactive → revoke family, 401. Else rotate.

FE contract (to implement): on any 401 `UNAUTHENTICATED` from a non-auth route, call `/auth/refresh` once (single-flight), retry the original request once; if refresh fails → sign out.

### 5.3 `POST /api/v1/auth/logout`

Bearer optional. Revokes the presented refresh token's family (cookie or body) and clears the cookie (`Max-Age=0`).

**Response**: **204** empty body. Always succeeds (FE ignores errors). The FE then clears its session (token, location) and the TanStack cache.

### 5.4 `GET /api/v1/me`

Returns the resolved request context — `MeResponse` (P1-01 §5.2 algorithm).

```ts
interface MeResponse {
  user: User; // { id, email, displayName }
  tenant: Tenant;
  tenantUser: TenantUser; // { id, tenantId, userId, roleIds, locationIds, employeeId?, status, uiMode? }
  roles: Role[]; // { id, tenantId, code, name, permissions, locked? }
  permissions: Permission[]; // de-duplicated union of role permissions
  features: FeatureCode[]; // tenant's enabled features
  limits: Partial<Record<'locations' | 'devices' | 'users', number>>;
  locations: Location[]; // allowed + active
  currentLocation: Location | null; // from X-Location-Id (validated)
  device: Device | null; // from X-Device-Id (validated; null if unknown)
}
interface Tenant {
  id: string;
  code: string;
  name: string;
  status: 'ACTIVE' | 'TRIAL' | 'SUSPENDED';
  currency: 'LKR' | 'USD' | 'INR';
  defaultLanguage: 'en' | 'ta' | 'si';
  timezone: string;
  branding: {
    primaryColor?: string;
    logoText: string;
    uiMode?: 'modern' | 'classic';
    allowStaffUiChoice?: boolean;
    palette?: 'original' | 'semantic';
    modernTheme?: 'blue' | 'green' | 'teal' | 'purple' | 'orange' | 'slate';
  };
  phone?: string;
  taxRegNo?: string;
  languages: ('en' | 'ta' | 'si')[];
  sharedTables?: boolean; // absent = false
  customerDisplay?: CustomerDisplayOptions; // P1-10 §4.1; absent = everything shown
}
```

> **Phase 1:** `tenant.branding`, `tenant.sharedTables` and `tenant.customerDisplay` are built from the flat `Tenant` columns by the mapper in §3. The example below now shows the Phase 1 feature set (the full doc's example lists all 13 features incl. `PURCHASING`, `RECIPES`, `BAKERY_PRODUCTION`, `WHOLESALE`, `FIELD_SALES`, `ATTENDANCE`).

```json
{
  "user": { "id": "usr_03", "email": "cashier@pilot.demo", "displayName": "Fathima Rizvi" },
  "tenant": {
    "id": "ten_01PILOT",
    "code": "T001",
    "name": "Pilot Foods & Bakery",
    "status": "ACTIVE",
    "currency": "LKR",
    "defaultLanguage": "en",
    "timezone": "Asia/Colombo",
    "branding": { "logoText": "PF" },
    "phone": "+94 11 234 5678",
    "languages": ["en", "ta", "si"]
  },
  "tenantUser": {
    "id": "tu_03",
    "tenantId": "ten_01PILOT",
    "userId": "usr_03",
    "roleIds": ["rol_T1_CASHIER"],
    "locationIds": ["loc_01MAIN"],
    "employeeId": "emp_03",
    "status": "ACTIVE",
    "uiMode": null
  },
  "roles": [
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
      ]
    }
  ],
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
  "features": [
    "POS_RETAIL",
    "POS_RESTAURANT",
    "KOT",
    "TABLE_MANAGEMENT",
    "DELIVERY",
    "INVENTORY",
    "HR"
  ],
  "limits": { "locations": 10, "devices": 30, "users": 50 },
  "locations": [
    {
      "id": "loc_01MAIN",
      "tenantId": "ten_01PILOT",
      "code": "MAIN",
      "name": "Main Restaurant",
      "type": "RESTAURANT",
      "address": "42 Hospital Road",
      "isActive": true
    }
  ],
  "currentLocation": { "id": "loc_01MAIN", "...": "..." },
  "device": {
    "id": "dev_01",
    "tenantId": "ten_01PILOT",
    "locationId": "loc_01MAIN",
    "name": "Counter POS 1",
    "type": "POS_TERMINAL",
    "isActive": true,
    "uiMode": null
  }
}
```

Errors: 401 `UNAUTHENTICATED`; 403 `LOCATION_NOT_ALLOWED` (`details.locationId`).

FE caching: query key `['me', token, locationId]`, staleTime 5 min. Many settings writes invalidate it.

### 5.5 `PUT /api/v1/me/preferences`

Personal screen style; only honoured by the FE while `tenant.branding.allowStaffUiChoice` is true (the server stores it regardless).

```ts
interface MePreferencesRequest {
  uiMode: 'modern' | 'classic' | null;
} // null = follow till/shop
```

- `uiMode` not in `['modern','classic', null]` → 400 `VALIDATION_FAILED` `details: { field: 'uiMode' }` (also send `fieldErrors: { uiMode: 'validation.invalid' }`).
- Saves `TenantUser.uiMode`. **Response 200**: the full fresh `MeResponse`.
- Audit: not required (personal preference). _Decision for backend_: may audit as `me.preferences.update`.

UI-mode resolution on the client (for reference): session override → staff choice (if allowed) → `device.uiMode` → `tenant.branding.uiMode` → `modern`.

### 5.6 `GET /api/v1/locations`

Response: `Location[]` = `ctx.locations` (allowed, active, this tenant). Order: by `name` (_Decision for backend_; mock returns seed order).

Test: manager (MAIN, BAK) → `['BAK','MAIN']` sorted by code; grocery owner → `['TWN']`.

### 5.7 `GET /api/v1/devices?locationId=`

| Query        | Type             | Notes                  |
| ------------ | ---------------- | ---------------------- |
| `locationId` | string, optional | filter to one location |

Response: `Device[]` — active devices of this tenant at the user's allowed locations (optionally filtered). Used by the select-location screen (pick a till) and by the Quick Pad per-device designer.

### 5.8 `POST /api/v1/employee-verifications` — PIN verification (AUTH-004 / POS-006)

Requires `X-Location-Id` (400 `VALIDATION_FAILED` "X-Location-Id header is required" if missing). `X-Device-Id` is used for the lockout key.

**Request** — `EmployeeVerificationRequest`

```ts
interface EmployeeVerificationRequest {
  pin: string; // exactly 4 digits
  action: SensitiveActionCode; // one of the 17 codes in Part B §5
}
```

**Response 200** — `EmployeeVerification`

```ts
interface EmployeeVerification {
  verificationId: string;
  employee: { id: string; code: string; fullName: string; jobTitle: string };
  verifiedAt: IsoDateTime;
  expiresAt: IsoDateTime; // verifiedAt + 2 minutes
  action: SensitiveActionCode;
}
```

```json
{
  "verificationId": "ver_01JA…",
  "employee": { "id": "emp_02", "code": "E002", "fullName": "Suresh Kumar", "jobTitle": "Manager" },
  "verifiedAt": "2026-10-15T08:30:00.000Z",
  "expiresAt": "2026-10-15T08:32:00.000Z",
  "action": "pos.discount.apply"
}
```

**Algorithm** (exact order — port of `mocks/handlers/identity.ts`):

```ts
const MAX_PIN_ATTEMPTS = 5, PIN_LOCK_MINUTES = 5, VERIFICATION_TTL_MIN = 2;

1. if (!/^\d{4}$/.test(pin))           -> 400 VALIDATION_FAILED { field: 'pin', fieldErrors: { pin: 'validation.pinLength' } }
2. if (!isSensitiveAction(action))      -> 400 VALIDATION_FAILED { field: 'action' }
3. key = `${tenantId}:${device?.id ?? 'no-device'}`
   lock = PinLock[key]; if (lock.lockedUntil > now) -> 423 EMPLOYEE_LOCKED { lockedUntil }
   // While locked even a CORRECT PIN is refused (anti brute-force).
4. candidates = active employees of tenant whose locationIds include currentLocation.id
   employee = candidates.find(e => argon2.verify(e.pinHash, pin))
5. if (!employee):
     failures = ++PinLock[key].failures
     if (failures >= 5): lockedUntil = now + 5 min; failures = 0
                         -> 423 EMPLOYEE_LOCKED { attempts: failures, lockedUntil }
     -> 422 INVALID_PIN { attemptsRemaining: 5 - failures }
6. permission = SENSITIVE_ACTIONS[action].permission
   if (!employeePermissions(tenantId, employee.id).has(permission))
     -> 403 EMPLOYEE_NOT_AUTHORIZED { employee: fullName, permission, action }
     // Right person, wrong role. NOT counted as a failed attempt.
7. reset failures for this tenant (mock resets all device counters of the tenant; resetting just `key` is acceptable)
8. insert EmployeeVerification { employeeId, action, locationId, deviceId, verifiedAt: now, expiresAt: now+2min, usedAt: null }
9. return EmployeeVerification
```

> **Phase 1:** `isSensitiveAction(action)` checks the **full** 17-code list (Part B §5.1), including the codes whose features are OFF (`production.wastage`, `wholesale.return`, `wholesale.void`). A verification for those codes can be issued but nothing consumes it in Phase 1.

`employeePermissions(tenantId, employeeId)` = union of permissions of the roles of the **TenantUser whose `employeeId` = employee.id**, if that TenantUser is ACTIVE; otherwise the empty set (A-002).

**PIN uniqueness & hashing.** Because the PIN is matched against all employees at the location, PINs must be **unique per tenant among active employees** (enforce on employee create/update in P1-08 — `CONFLICT` / `VALIDATION_FAILED pin: 'validation.pinTaken'`). With hashed PINs, matching requires verifying against each candidate's hash; candidate lists are small (employees at one location), so this is acceptable. **Recommended (aligned with P1-08):** store `pinLookup = HMAC-SHA256(tenantId + ':' + pin, PIN_PEPPER)` (indexed, `@@unique([tenantId, pinLookup])`) for lookup/uniqueness **plus** `pinHash` (argon2id) for verification. Add `PIN_PEPPER` to env.

Errors summary:

| Code                      | HTTP | details                          | When                                                      |
| ------------------------- | ---- | -------------------------------- | --------------------------------------------------------- |
| `VALIDATION_FAILED`       | 400  | `{field}`                        | bad PIN format / unknown action / missing location header |
| `INVALID_PIN`             | 422  | `{attemptsRemaining}`            | no employee at this location with that PIN                |
| `EMPLOYEE_LOCKED`         | 423  | `{lockedUntil, attempts?}`       | ≥5 failures on this device                                |
| `EMPLOYEE_NOT_AUTHORIZED` | 403  | `{employee, permission, action}` | employee lacks permission                                 |
| `LOCATION_NOT_ALLOWED`    | 403  | `{locationId}`                   | bad location header                                       |

Side effects: none audited at verification time (the consuming write is audited with the employee + reason). Recommended: structured log `employee.verified`.

The consumption side (single-use, action match, re-check permission, reason validation) is `SensitiveActionService.consume()` in Part B §5.

### 5.9 `GET /api/v1/employees?locationId=`

Employees for pickers and audit filters. **Never includes PIN data.**

Response: `EmployeeSummary[]` = `{ id, code, fullName, jobTitle }[]` — employees of this tenant having at least one location in the user's allowed locations; filtered by `locationId` if given. (Includes inactive employees — mock does not filter `isActive`; audit filters need historical people.)

---

## A6. Business rules

1. Tenant is always derived from the token; never from client input.
2. `TenantUser.locationIds = []` means all locations of the tenant.
3. A deactivated TenantUser is signed out on its next request (401) and all refresh tokens are revoked (SET-003).
4. Login error for unknown email and wrong password is identical (`INVALID_CREDENTIALS`).
5. Wrong PIN never signs the device out — it is `INVALID_PIN` (422), not 401.
6. PIN verification is per action, single use, valid 2 minutes (A-001, A-215).
7. A correct PIN without the permission is refused immediately with `EMPLOYEE_NOT_AUTHORIZED` and does not count toward lockout (A-215).
8. 5 consecutive wrong PINs on a device lock PIN entry on that device for 5 minutes, refusing even correct PINs.
9. Employees without a linked TenantUser have no PIN authority (A-002).
10. Employee PIN lookup is restricted to active employees assigned to the current location.

> **Phase 1:** rule 9's second sentence ("They can still clock in/out (16)") is dropped — attendance is out of scope.

---

## A7. Acceptance tests (from `identity.test.ts`)

Seed: see P1-12 (password `demo1234`).

1. **Bad credentials** — Given owner@pilot.demo, When login with `wrong`, Then 401 `INVALID_CREDENTIALS`.
2. **Context from token** — Given cashier@pilot.demo logged in, When `GET /me`, Then `tenant.code = 'T001'`, permissions include `pos.sale.create`, exclude `settings.manage`, locations codes = `['MAIN']`.
3. **Cross-tenant location** — Given owner@grocery.demo, When `GET /me` with `X-Location-Id: loc_01MAIN` (tenant T001's), Then 403 `LOCATION_NOT_ALLOWED`.
4. **Allowed locations** — manager@pilot.demo → `GET /locations` codes sorted = `['BAK','MAIN']`; owner@grocery.demo → `['TWN']`.
5. **Same-tenant unassigned location** — cashier@pilot.demo with `X-Location-Id: loc_01BAKERY` → 403 `LOCATION_NOT_ALLOWED`.
6. **currentLocation** — manager without header → `currentLocation: null`; with `loc_01BAKERY` → `currentLocation.code = 'BAK'`.
7. **PIN scoped to location** — manager at MAIN: PIN `3333` for `pos.drawer.open` → employee `Fathima Rizvi`; PIN `6666` (Priya, bakery only) → 422 `INVALID_PIN`.
8. **Lockout** — manager at MAIN: 5× PIN `9999` → 5th returns `EMPLOYEE_LOCKED`; then correct PIN `2222` → still `EMPLOYEE_LOCKED`.
9. _(Additional)_ PIN `3333` (cashier, lacks `pos.discount.apply`) for `pos.discount.apply` → 403 `EMPLOYEE_NOT_AUTHORIZED`, and failure counter unchanged.
10. _(Refresh)_ login → refresh → old refresh token reused → 401 and the new token is also revoked.
11. _(Deactivation)_ deactivate tu_03 → next `GET /me` with its access token → 401 `UNAUTHENTICATED`; refresh → 401.
12. _(Phase 1 — branding mapping)_ Given tenant T001 with `primaryColor = null`, When `GET /me`, Then `tenant.branding` has `logoText`, `uiMode`, `allowStaffUiChoice`, `palette`, `modernTheme` and **no** `primaryColor` key; `tenant.features` equals the seven Phase 1 features.

> **Phase 1:** test 12 added to cover the flat-column → `branding` mapping and the Phase 1 feature set.

---

## A8. Implementation notes for Claude Code

```
src/modules/auth/
  auth.module.ts  auth.controller.ts (login, refresh, logout)  auth.service.ts
  token.service.ts         # sign/verify JWT, issue/rotate/revoke refresh tokens
  dto/login.dto.ts  dto/refresh.dto.ts
src/modules/identity/
  identity.controller.ts   # /me, /me/preferences, /locations, /devices, /employees
  identity.service.ts
  identity.mapper.ts       # Prisma -> API; assembles tenant.branding from flat columns
  employee-verification.controller.ts / .service.ts   # PIN verification + lockout
  dto/employee-verification.dto.ts  dto/me-preferences.dto.ts
src/common/context/
  request-context.service.ts  # resolveContext (P1-01 §5.2), exposes ctx via CLS
src/common/guards/jwt-auth.guard.ts  (global; @Public() opt-out)
```

- `JwtAuthGuard` is global; `@Public()` on login/refresh.
- `RequestContextGuard` runs after auth and builds `RequestContext`; `@RequireLocation()` makes `X-Location-Id` mandatory.
- `@Ctx()` param decorator returns the `RequestContext`.
- Map Prisma models → API types in `identity.mapper.ts` (strip `passwordHash`, `pinHash`, `pinLookup`; build `tenant.branding` from the flat columns as in §3).

---

# Part B — Access Control: Features, Permissions, Roles, Sensitive Actions

> Source: ../03-access-control.md.
> FE sources: `fe-reference/types/saas.ts`, `fe-reference/types/sensitive-actions.ts`, `fe-reference/mocks/context.ts`, `fe-reference/mocks/audit.ts` (`requireVerifiedAction`, `employeePermissions`), `apps/web/src/features/auth/access.ts`, `apps/web/src/app/router.tsx`, `fe-reference/mocks/db/seed.ts` (roles).
> Assumptions: A-001, A-002, A-005, A-212, A-213, A-215, A-216, A-219.

---

## B1. Model

**Access = tenant feature AND user permission.**

- **Features** (`FeatureCode`) — what the _tenant_ has bought/enabled. Checked per endpoint → `403 FEATURE_NOT_ENABLED { feature }`.
- **Permissions** (`Permission`) — what the _signed-in login_ (TenantUser) may do, via roles. Checked per endpoint → `403 FORBIDDEN { permission }`.
- **Sensitive actions** — specific writes that additionally require a **fresh employee PIN verification** for that action + a **reason**. The PIN-holder's permission is what counts (not the logged-in user's) — A-001.
- **Limits** — plan limits (`locations`, `devices`, `users`) enforced on create in settings (`409 CONFLICT { reason: 'LIMIT_REACHED' }`).

Order of checks in a request: authenticate (401) → resolve location (403 LOCATION_NOT_ALLOWED) → feature (403) → permission (403) → DTO validation (400) → load entity (404) → business rules (409) → sensitive action consume (428/403/400) → write.

> _Decision for backend:_ the mock sometimes validates the body before checking a permission. The FE does not depend on the order; use the order above.

---

## B2. Feature codes

```ts
export const FEATURE_CODES = [
  'POS_RETAIL',
  'POS_RESTAURANT',
  'KOT',
  'TABLE_MANAGEMENT',
  'DELIVERY',
  'INVENTORY',
  'PURCHASING',
  'RECIPES',
  'BAKERY_PRODUCTION',
  'WHOLESALE',
  'FIELD_SALES',
  'HR',
  'ATTENDANCE',
  'ADVANCED_REPORTING',
] as const;
export type LimitCode = 'locations' | 'devices' | 'users';
```

| Feature              | Unlocks (module docs)                                             | Phase 1                                           |
| -------------------- | ----------------------------------------------------------------- | ------------------------------------------------- |
| `POS_RETAIL`         | POS sale screen (P1-03, P1-04)                                    | **ON**                                            |
| `POS_RESTAURANT`     | Restaurant order types (dine-in/takeaway/delivery) (P1-04, P1-05) | **ON**                                            |
| `KOT`                | Kitchen tickets & board (P1-05)                                   | **ON**                                            |
| `TABLE_MANAGEMENT`   | Tables, transfer (P1-05)                                          | **ON**                                            |
| `DELIVERY`           | Delivery board, riders (P1-05)                                    | **ON**                                            |
| `INVENTORY`          | Stock ledger, adjustments, transfers (P1-07)                      | **ON** (no transfers)                             |
| `PURCHASING`         | Suppliers, POs, GRNs (12)                                         | OFF                                               |
| `RECIPES`            | Ingredients, recipes, prepared items (13)                         | OFF                                               |
| `BAKERY_PRODUCTION`  | Production plans/batches (14)                                     | OFF                                               |
| `WHOLESALE`          | Shops, invoices, collections, prices (15)                         | OFF                                               |
| `FIELD_SALES`        | Van selling screen (15)                                           | OFF                                               |
| `HR`                 | Employees, roster, cash shifts, staff meals, allowance (P1-08)    | **ON** (employees, cash shifts, staff meals only) |
| `ATTENDANCE`         | Clock in/out (16)                                                 | OFF                                               |
| `ADVANCED_REPORTING` | Reserved (17)                                                     | OFF                                               |

> **Phase 1:** "Phase 1" column added. Phase 1 tenants get exactly `POS_RETAIL`, `POS_RESTAURANT`, `KOT`, `TABLE_MANAGEMENT`, `DELIVERY`, `INVENTORY`, `HR` (seed: P1-12). `FEATURE_CODES` keeps all 14 values (the FE type and `GET /settings/features` use the full list). HR stays ON so employee and staff-meal endpoints keep their `@RequireFeature('HR')` gate; roster and allowance endpoints are not built. Endpoints of OFF modules are not built (404); `INVENTORY` is on but `/stock-transfers` is not built.

Storage:

```prisma
model TenantFeature {
  tenantId String
  feature  String      // FeatureCode
  enabled  Boolean @default(true)
  @@id([tenantId, feature])
}
model TenantLimit {
  tenantId String
  code     String      // 'locations' | 'devices' | 'users'
  max      Int
  @@id([tenantId, code])
}
```

> **Phase 1:** in P1-11 `feature` is the `FeatureCode` enum and `code` is the `LimitCode` enum; an absent `TenantLimit` row = unlimited.

Features and limits are **read-only** from the tenant's side (`GET /settings/features`, see P1-10) — managed by the platform operator (seed / admin script).

---

## B3. Permissions

```ts
export const PERMISSIONS = [
  'dashboard.view',
  'pos.sale.create',
  'pos.discount.apply',
  'pos.charge.manage',
  'pos.price.override',
  'pos.item.cancel',
  'pos.order.void',
  'pos.refund',
  'pos.drawer.open',
  'restaurant.table.manage',
  'restaurant.table.transfer',
  'kot.view',
  'kot.manage',
  'catalog.view',
  'catalog.manage',
  'customer.view',
  'customer.manage',
  'inventory.view',
  'inventory.adjust',
  'inventory.transfer',
  'purchasing.manage',
  'production.manage',
  'wholesale.manage',
  'wholesale.prices',
  'wholesale.void',
  'delivery.manage',
  'delivery.deliver',
  'staff.view',
  'staff.manage',
  'report.sales.view',
  'report.audit.view',
  'settings.manage',
] as const; // 32 permissions
```

> **Phase 1:** keep all 32 permissions — the role editor (`GET/POST/PUT /settings/roles`, P1-10) sends and validates against the full list. Permissions with no Phase 1 endpoint: `inventory.transfer` (stock transfers out), `purchasing.manage`, `production.manage`, `wholesale.manage`, `wholesale.prices`, `wholesale.void`. They can be assigned to roles but grant nothing in Phase 1.

Permission groups (used by the role editor, `GET/POST/PUT /settings/roles`):

| Group key  | Permissions                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| dashboard  | `dashboard.view`                                                                                                                                         |
| pos        | `pos.sale.create`, `pos.discount.apply`, `pos.charge.manage`, `pos.price.override`, `pos.item.cancel`, `pos.order.void`, `pos.refund`, `pos.drawer.open` |
| restaurant | `restaurant.table.manage`, `restaurant.table.transfer`, `kot.view`, `kot.manage`                                                                         |
| catalog    | `catalog.view`, `catalog.manage`                                                                                                                         |
| customers  | `customer.view`, `customer.manage`                                                                                                                       |
| inventory  | `inventory.view`, `inventory.adjust`, `inventory.transfer`                                                                                               |
| operations | `purchasing.manage`, `production.manage`, `wholesale.manage`, `wholesale.prices`, `wholesale.void`                                                       |
| delivery   | `delivery.manage`, `delivery.deliver`                                                                                                                    |
| staff      | `staff.view`, `staff.manage`                                                                                                                             |
| reports    | `report.sales.view`, `report.audit.view`                                                                                                                 |
| settings   | `settings.manage`                                                                                                                                        |

`PERMISSION_FEATURE` (permission → module it belongs to; used for "module off" hints and as the default feature gate):

| Permission                                                 | Feature             | Phase 1 feature state            |
| ---------------------------------------------------------- | ------------------- | -------------------------------- |
| `restaurant.table.manage`, `restaurant.table.transfer`     | `TABLE_MANAGEMENT`  | ON                               |
| `kot.view`, `kot.manage`                                   | `KOT`               | ON                               |
| `inventory.view`, `inventory.adjust`, `inventory.transfer` | `INVENTORY`         | ON (`inventory.transfer` unused) |
| `purchasing.manage`                                        | `PURCHASING`        | OFF                              |
| `production.manage`                                        | `BAKERY_PRODUCTION` | OFF                              |
| `wholesale.manage`, `wholesale.prices`, `wholesale.void`   | `WHOLESALE`         | OFF                              |
| `delivery.manage`, `delivery.deliver`                      | `DELIVERY`          | ON                               |
| `staff.view`, `staff.manage`                               | `HR`                | ON                               |

> **Phase 1:** "Phase 1 feature state" column added.

Validation on role save: every permission string must be in `PERMISSIONS` (unknown → 400 `VALIDATION_FAILED`).

### 3.1 FE route gates (for reference — the API must enforce the same)

| Area                   | Feature / permission                                                                       | Phase 1                                            |
| ---------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Dashboard `/`          | `dashboard.view`; `/dashboard/locations` → `report.sales.view`                             | ON                                                 |
| POS `/pos`             | `POS_RETAIL` + `pos.sale.create`                                                           | ON                                                 |
| Orders `/sales/orders` | `pos.sale.create`                                                                          | ON                                                 |
| Tables                 | `TABLE_MANAGEMENT` + `restaurant.table.manage`                                             | ON                                                 |
| Kitchen                | `KOT` + `kot.view` (actions `kot.manage`)                                                  | ON                                                 |
| Deliveries             | `DELIVERY` + (`delivery.manage` OR `delivery.deliver`)                                     | ON                                                 |
| Catalog                | products/categories `catalog.view`; location products, pricing, quick pad `catalog.manage` | ON                                                 |
| Customers              | `customer.view`; external shops `WHOLESALE` + `wholesale.manage`                           | ON (external shops OFF)                            |
| Inventory              | `INVENTORY` + `inventory.view` / `.transfer` / `.adjust`                                   | ON (transfers not built)                           |
| Purchasing             | `PURCHASING` + `purchasing.manage`                                                         | OFF                                                |
| Recipes                | `RECIPES` + `production.manage` (prepared queue: `kot.manage`)                             | OFF (see P1-07 for the prepared-item resale queue) |
| Bakery                 | `BAKERY_PRODUCTION` + `production.manage`                                                  | OFF                                                |
| Wholesale              | `WHOLESALE` (field sales: `FIELD_SALES`) + `wholesale.manage`; prices `wholesale.prices`   | OFF                                                |
| Staff                  | (`HR` or `ATTENDANCE`) + (`staff.view` or `staff.manage`)                                  | ON via `HR` (employees, cash shifts, staff meals)  |
| Reports                | `report.sales.view`; audit `report.audit.view`; staff report `HR` + `staff.view`           | ON (staff report not built)                        |
| Settings               | `settings.manage`                                                                          | ON                                                 |

> **Phase 1:** "Phase 1" column added.

Each module doc gives the exact feature/permission per endpoint (some endpoints accept "any of" several permissions — implement `@RequirePermission('a', 'b', { any: true })`).

---

## B4. Roles

```prisma
model Role {
  id          String   @id            // rol_<ulid>
  tenantId    String
  code        String                  // OWNER, MANAGER, ...
  name        String
  permissions String[]                // Permission[]
  locked      Boolean  @default(false) // OWNER: can't be edited/deleted (SET-004)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@unique([tenantId, code])
}
```

> **Phase 1:** P1-11 also has `nameLower String` with `@@unique([tenantId, nameLower])` (case-insensitive role-name uniqueness, used by settings roles in P1-10).

API shape: `Role { id, tenantId, code, name, permissions: Permission[], locked?: boolean }` (omit `locked` when false).

### 4.1 Seeded roles (per tenant)

| Code             | Name            | Permissions                                                                                                                                     |
| ---------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `OWNER`          | Owner / Admin   | **all** 32 · `locked: true`                                                                                                                     |
| `MANAGER`        | Manager         | all except `settings.manage`                                                                                                                    |
| `CASHIER`        | Cashier         | `dashboard.view`, `pos.sale.create`, `pos.drawer.open`, `delivery.manage`, `catalog.view`, `customer.view`, `customer.manage`, `inventory.view` |
| `WAITER`         | Waiter          | `dashboard.view`, `pos.sale.create`, `restaurant.table.manage`, `kot.view`, `catalog.view`, `customer.view`                                     |
| `KITCHEN`        | Kitchen         | `kot.view`, `kot.manage`, `inventory.view`                                                                                                      |
| `FIELD_SALES`    | Field Sales Rep | `dashboard.view`, `wholesale.manage`, `inventory.view`, `inventory.transfer`                                                                    |
| `DELIVERY_RIDER` | Delivery Rider  | `dashboard.view`, `delivery.deliver`                                                                                                            |

> **Phase 1:** all seven roles are still seeded (the FE and role editor expect them). `FIELD_SALES` grants only `dashboard.view` and `inventory.view` in practice, since `WHOLESALE` / `FIELD_SALES` are OFF and stock transfers are not built. Whether P1-12 seeds any login with that role is decided there.

Role rules (enforced in P1-10): owner role locked (`ROLE_LOCKED`), role in use can't be deleted (`ROLE_IN_USE`), at least one active login must keep `settings.manage` (`LAST_ADMIN`).

---

## B5. Sensitive actions

### 5.1 Policy table (`SENSITIVE_ACTIONS`)

All 17 actions currently require **PIN = true** and **reason = true**. Copy this table into the backend as a constant (`src/modules/access/sensitive-actions.ts`).

| Action code                  | Required permission (of PIN employee) | Label                  | Stage       | Used by                                          | Phase 1                    |
| ---------------------------- | ------------------------------------- | ---------------------- | ----------- | ------------------------------------------------ | -------------------------- |
| `pos.item.quantity.decrease` | `pos.item.cancel`                     | Reduce item quantity   | saved-order | P1-04 cancel item                                | used                       |
| `pos.item.remove`            | `pos.item.cancel`                     | Remove item            | saved-order | P1-04 cancel item                                | used                       |
| `pos.order.cancel`           | `pos.order.void`                      | Cancel order           | saved-order | P1-04 cancel                                     | used                       |
| `pos.discount.apply`         | `pos.discount.apply`                  | Apply discount         | always      | P1-03 adjustments                                | used                       |
| `pos.price.override`         | `pos.price.override`                  | Change price           | always      | P1-03 adjustments, P1-03 price matrix (lowering) | used                       |
| `pos.charge.manage`          | `pos.charge.manage`                   | Change charges         | always      | P1-03 adjustments                                | used                       |
| `pos.drawer.open`            | `pos.drawer.open`                     | Open cash drawer       | always      | P1-03 drawer events, P1-08 cash shift open       | used                       |
| `pos.invoice.void`           | `pos.order.void`                      | Void invoice           | paid-order  | P1-04 void                                       | used                       |
| `pos.return`                 | `pos.refund`                          | Process return         | paid-order  | P1-04 returns                                    | used                       |
| `pos.refund`                 | `pos.refund`                          | Refund payment         | paid-order  | P1-04                                            | used                       |
| `restaurant.table.transfer`  | `restaurant.table.transfer`           | Transfer table         | saved-order | P1-05                                            | used                       |
| `inventory.adjust`           | `inventory.adjust`                    | Adjust stock           | always      | P1-07                                            | used                       |
| `production.wastage`         | `production.manage`                   | Write off bakery goods | always      | 14                                               | **not used** (feature OFF) |
| `wholesale.return`           | `wholesale.manage`                    | Accept shop return     | always      | 15                                               | **not used** (feature OFF) |
| `wholesale.void`             | `wholesale.void`                      | Void wholesale invoice | always      | 15                                               | **not used** (feature OFF) |
| `staff.meal`                 | `staff.manage`                        | Approve staff meal     | always      | P1-08                                            | used                       |
| `staff.meal.void`            | `staff.manage`                        | Void staff meal        | always      | P1-08                                            | used                       |

> **Phase 1:** keep all 17 codes in the constant (the FE type and `isSensitiveAction` use the full list); "Phase 1" column added. The three codes of OFF modules are valid for `POST /employee-verifications` but no Phase 1 endpoint consumes them.

### 5.2 Flow

```mermaid
sequenceDiagram
  participant POS
  participant API
  POS->>API: GET /reasons?action=pos.discount.apply
  POS->>API: POST /employee-verifications {pin, action}
  API-->>POS: {verificationId, employee, expiresAt}
  POS->>API: POST /pos/adjustments {..., verification:{verificationId, reasonCode, reasonComment?}}
  API->>API: SensitiveActionService.consume(...)  (single use)
  API->>API: write + AuditService.record(verified)
  API-->>POS: 200 resource
```

Request bodies carry `SensitiveActionContext`:

```ts
interface SensitiveActionContext {
  verificationId: string;
  reasonCode: string;
  reasonComment?: string;
}
```

DTO rules: `verificationId` non-empty string; `reasonCode` non-empty (`validation.reasonRequired`); `reasonComment` optional, trimmed, max 500 (`validation.commentMax`).

### 5.3 `SensitiveActionService.consume(tx, ctx, input, action)` — exact algorithm

Port of `requireVerifiedAction` in `fe-reference/mocks/audit.ts`. Runs **inside the write transaction** so a failed write leaves the verification unused.

```ts
async consume(tx, ctx, input: SensitiveActionContext | undefined, action: SensitiveActionCode): Promise<VerifiedAction> {
  const { permission } = SENSITIVE_ACTIONS[action];
  if (!input)
    throw new ApiException('VERIFICATION_REQUIRED', 428, 'Employee verification required', { action, permission });

  // lock the row to make single-use race-safe
  const v = await tx.$queryRaw`SELECT * FROM "EmployeeVerification" WHERE id = ${input.verificationId} AND "tenantId" = ${ctx.tenant.id} FOR UPDATE`;
  if (!v || v.usedAt || v.expiresAt < now())
    throw new ApiException('VERIFICATION_REQUIRED', 428, 'Verification expired or already used', { action, permission });
  if (v.action !== action)
    throw new ApiException('VERIFICATION_REQUIRED', 428, 'Verification was for another action',
                           { action, permission, reason: 'ACTION_MISMATCH' });

  const employee = await tx.employee.findUnique({ where: { id: v.employeeId } });
  // Re-check: roles can change between verification and use.
  if (!(await employeePermissions(tx, ctx.tenant.id, employee.id)).has(permission))
    throw new ApiException('EMPLOYEE_NOT_AUTHORIZED', 403, `${employee.fullName} cannot ${permission}`,
                           { permission, employee: employee.fullName });

  const reason = (await reasonsOf(tx, ctx.tenant.id)).find(r =>
      r.code === input.reasonCode && (!r.appliesTo?.length || r.appliesTo.includes(action)));
  if (!reason)
    throw new ApiException('VALIDATION_FAILED', 400, 'Reason not valid for this action',
                           { fieldErrors: { reasonCode: 'validation.reasonRequired' } });
  if (reason.requiresComment && (input.reasonComment ?? '').trim().length < 3)
    throw new ApiException('VALIDATION_FAILED', 400, 'Comment required',
                           { fieldErrors: { reasonComment: 'validation.commentRequired' } });

  await tx.employeeVerification.update({ where: { id: v.id }, data: { usedAt: now() } });
  return {
    employee: { id: employee.id, code: employee.code, fullName: employee.fullName },
    permission,
    reason: { code: reason.code, label: reason.label, ...(input.reasonComment ? { comment: input.reasonComment } : {}) },
  };
}
```

`VerifiedAction` is passed to `AuditService.record(..., { verified })`, which stores `employee`, `permission`, `reason` on the audit event (see Part C).

`employeePermissions(tenantId, employeeId)`: find the TenantUser with `employeeId`; if none or INACTIVE → empty set; else union of its roles' permissions.

### 5.4 Conditional sensitivity

Some endpoints only require a verification on certain branches (e.g. discount always; charge only when custom/waived/removed; price only when lowered; adjustment void only when it lowers what the customer pays; order line reduction only for saved quantities). Each module doc states the exact condition. When the branch is not sensitive, `verification` may be absent and must be ignored if present (do **not** consume it).

### 5.5 System actions

Some voids are triggered by the system rather than a person (e.g. clearing a sale voids its adjustments): the body carries `system: 'SALE_CLEARED'` instead of a verification — see P1-03.

---

## B6. NestJS implementation

```ts
// decorators
export const RequireFeature = (...features: FeatureCode[]) => SetMetadata('features', features);           // all required
export const RequirePermission = (...perms: Permission[]) => SetMetadata('permissions', { perms, any: false });
export const RequireAnyPermission = (...perms: Permission[]) => SetMetadata('permissions', { perms, any: true });
export const RequireLocation = () => SetMetadata('requireLocation', true);
export const Public = () => SetMetadata('public', true);

// guards (global, in this order)
JwtAuthGuard            -> 401 UNAUTHENTICATED
RequestContextGuard     -> builds ctx; 403 LOCATION_NOT_ALLOWED; 400 when @RequireLocation and header missing
FeatureGuard            -> 403 FEATURE_NOT_ENABLED { feature }   (first missing feature)
PermissionGuard         -> 403 FORBIDDEN { permission }          (first missing permission)
```

Some permission checks depend on the body or the resource (e.g. customer payment "pos.drawer.open OR customer.manage", rider vs dispatcher). Do those in the service with `ctx.permissions.has()` and throw the same `FORBIDDEN { permission }`.

> **Phase 1:** the full doc's first example ("wholesale price change") is dropped — wholesale is out of scope.

Files:

```
src/modules/access/
  access.module.ts
  permissions.ts            # PERMISSIONS, PERMISSION_GROUPS, PERMISSION_FEATURE
  features.ts               # FEATURE_CODES
  sensitive-actions.ts      # SENSITIVE_ACTIONS table
  sensitive-action.service.ts
  employee-permissions.service.ts
src/common/guards/{jwt-auth,request-context,feature,permission}.guard.ts
src/common/decorators/{public,require-feature,require-permission,require-location,ctx}.decorator.ts
```

## B7. Acceptance tests

1. User without `catalog.manage` → `PUT /location-products/:id` → 403 `FORBIDDEN { permission: 'catalog.manage' }`.
2. Tenant T002 (features `POS_RETAIL`, `INVENTORY`) → `GET /kots` → 403 `FEATURE_NOT_ENABLED { feature: 'KOT' }`.
3. Discount without `verification` → 428 `VERIFICATION_REQUIRED { action: 'pos.discount.apply', permission: 'pos.discount.apply' }`.
4. Verification issued for `pos.drawer.open` used for a discount → 428 with `reason: 'ACTION_MISMATCH'`.
5. Same verification used twice → second call 428.
6. Verification older than 2 min → 428.
7. Reason `STOCK_COUNT` (applies to `inventory.adjust` only) used for a discount → 400 `fieldErrors.reasonCode = 'validation.reasonRequired'`.
8. Reason `OTHER` with comment `"ok"` → 400 `fieldErrors.reasonComment = 'validation.commentRequired'`; with `"okay"` → success.
9. Employee's role loses the permission between verification and use → 403 `EMPLOYEE_NOT_AUTHORIZED`.
10. A write that fails a business rule after `consume` → verification remains unused (transaction rolled back).

---

# Part C — Audit Log & Reasons

> Source: ../04-audit-and-reasons.md.
> FE sources: `fe-reference/types/audit.ts`, `fe-reference/validation/reason.ts`, `fe-reference/mocks/audit.ts` (`recordAudit`), `fe-reference/mocks/handlers/audit.ts`, seed reasons in `fe-reference/mocks/db/seed.ts`.
> Assumptions: A-003, A-004, A-216, A-219. Screens: REP-006 (audit report), every PIN/reason dialog.

---

## C1. Purpose & scope

- **Audit log**: an append-only, tenant-wide history of every write (who, which device/location, before/after, and for sensitive actions the approving employee + reason). Never edited or deleted. Read on the audit report and on entity history panels.
- **Reasons**: tenant-configured reason list offered in the reason dialog for sensitive actions, filtered per action (`appliesTo`).

## C2. Feature gate & permissions

| Endpoint            | Feature | Permission          |
| ------------------- | ------- | ------------------- |
| `GET /reasons`      | —       | any signed-in user  |
| `GET /audit-events` | —       | `report.audit.view` |

(`GET /employees`, used for audit filters, is in Part A §5.9.)

## C3. Data model

```prisma
model Reason {
  id              String   @id
  tenantId        String
  code            String              // e.g. CUSTOMER_CHANGED, OTHER
  label           String              // English label (FE shows as-is)
  requiresComment Boolean  @default(false)
  appliesTo       String[] @default([]) // SensitiveActionCode[]; [] = every action
  sortOrder       Int      @default(0)
  isActive        Boolean  @default(true)
  @@unique([tenantId, code])
}

model AuditEvent {
  id           String   @id                 // aud_<ulid>
  tenantId     String
  locationId   String?
  locationName String?                      // captured at the time
  deviceId     String?
  deviceName   String?                      // captured at the time
  userId       String                       // User.id of the signed-in login
  userName     String                       // User.displayName at the time
  employee     Json?                        // { id, code, fullName } of PIN approver
  employeeId   String?                      // denormalised for filtering
  permission   String?                      // permission the PIN authorised
  action       String                       // e.g. 'catalog.price.change', 'pos.order.void'
  entity       String                       // e.g. 'Product', 'Order'
  entityId     String
  entityLabel  String?                      // e.g. product name / order number at the time
  before       Json?
  after        Json?
  reason       Json?                        // { code, label, comment? }
  at           DateTime @default(now())
  @@index([tenantId, at(sort: Desc)])
  @@index([tenantId, entity, entityId])
  @@index([tenantId, action])
  @@index([tenantId, employeeId])
  @@index([tenantId, locationId, at])
}
```

> **Phase 1:** P1-11 is authoritative: `AuditEvent` has snapshot columns only (no FKs) and the action index is `@@index([tenantId, action, at])`.

Append-only enforcement: no update/delete endpoints; recommended DB-level `REVOKE UPDATE, DELETE` on the table for the app role, or a trigger that raises.

API type:

```ts
interface AuditEvent {
  id: string;
  tenantId: string;
  locationId: string | null;
  deviceId: string | null;
  userId: string;
  userName: string;
  employee: { id: string; code: string; fullName: string } | null;
  permission: string | null;
  action: string;
  entity: string;
  entityId: string;
  entityLabel?: string;
  before: unknown;
  after: unknown;
  reason: { code: string; label: string; comment?: string } | null;
  locationName: string | null;
  deviceName: string | null;
  at: IsoDateTime;
}
```

## C4. `AuditService.record(tx, ctx, event)`

Port of `recordAudit` (`fe-reference/mocks/audit.ts`):

```ts
record(tx, ctx, e: { action: string; entity: string; entityId: string; entityLabel?: string;
                     before: unknown; after: unknown; verified?: VerifiedAction }) {
  return tx.auditEvent.create({ data: {
    id: newId('aud'), tenantId: ctx.tenant.id,
    locationId: ctx.currentLocation?.id ?? null, locationName: ctx.currentLocation?.name ?? null,
    deviceId: ctx.device?.id ?? null, deviceName: ctx.device?.name ?? null,
    userId: ctx.user.id, userName: ctx.user.displayName,
    employee: e.verified?.employee ?? null, employeeId: e.verified?.employee.id ?? null,
    permission: e.verified?.permission ?? null, reason: e.verified?.reason ?? null,
    action: e.action, entity: e.entity, entityId: e.entityId, entityLabel: e.entityLabel,
    before: e.before ?? null, after: e.after ?? null, at: new Date(),
  }});
}
```

Rules:

1. Called in the same transaction as the write (A-004, A-219).
2. `before`/`after` contain the changed resource (or a relevant subset). **Never** include passwords, password hashes, PINs, PIN hashes, tokens.
3. Only PIN-protected writes carry `employee`/`permission`/`reason`.
4. Names (location, device, user, entity label) are captured at the time so history reads right after renames.
5. Action strings are defined per endpoint in the module docs (format `<module>.<entity>.<verb>`, often equal to the sensitive action code).

## C5. Endpoints

### 5.1 `GET /api/v1/reasons?action=`

| Query    | Type             | Notes                                                                                         |
| -------- | ---------------- | --------------------------------------------------------------------------------------------- |
| `action` | string, optional | sensitive action code; when set, return reasons where `appliesTo` is empty **or** contains it |

Response: `Reason[]` (only active, ordered by `sortOrder`):

```ts
interface Reason {
  code: string;
  label: string;
  requiresComment: boolean;
  appliesTo?: string[];
} // omit appliesTo when empty
```

```json
[
  {
    "code": "CHANGE_FOR_CUSTOMER",
    "label": "Change for customer",
    "requiresComment": false,
    "appliesTo": ["pos.drawer.open"]
  },
  { "code": "MANAGER_INSTRUCTION", "label": "Manager instruction", "requiresComment": false },
  { "code": "OTHER", "label": "Other", "requiresComment": true }
]
```

Reason management UI does not exist yet; reasons are seeded per tenant (see §7). _Decision for backend:_ an admin CRUD can be added later under `/settings/reasons`.

### 5.2 `GET /api/v1/audit-events`

Permission `report.audit.view`. Tenant-wide. Newest first (`at DESC`). Response `Paginated<AuditEvent>`.

| Query              | Type          | Behaviour                                                                                                                  |
| ------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `page`, `pageSize` | int           | see P1-01 §9                                                                                                               |
| `entity`           | string        | exact match                                                                                                                |
| `entityId`         | string        | exact match                                                                                                                |
| `action`           | string        | exact match                                                                                                                |
| `actionPrefix`     | string        | `action LIKE prefix%` (e.g. `pos.`, `catalog.`)                                                                            |
| `employeeId`       | string        | events approved by that employee                                                                                           |
| `userId`           | string        | events by that login                                                                                                       |
| `from`, `to`       | ISO timestamp | inclusive range on `at`                                                                                                    |
| `search`           | string        | case-insensitive substring over `entityLabel`, `action`, `userName`, `employee.fullName`, `reason.label`, `reason.comment` |
| `sensitive`        | `"true"`      | only events with an employee (PIN-approved)                                                                                |
| `locationId`       | string        | events at that location                                                                                                    |

Errors: 403 `FORBIDDEN { permission: 'report.audit.view' }`.

Note: entity history panels on detail pages call this with `entity` + `entityId`.

## C6. Reason validation (used by `SensitiveActionService`, Part B §5.3)

- `reasonCode` must exist for the tenant and apply to the action (empty `appliesTo` = all) → else 400 `fieldErrors.reasonCode = 'validation.reasonRequired'`.
- If `requiresComment` (code `OTHER`), `reasonComment.trim().length >= 3` → else 400 `fieldErrors.reasonComment = 'validation.commentRequired'`.
- `reasonComment` max 500 chars (`validation.commentMax`).

## C7. Default reasons (seed for every tenant)

Groups: ITEM = `pos.item.quantity.decrease, pos.item.remove, pos.order.cancel`; RETURN = `pos.return, pos.refund`; VOID = `pos.invoice.void, wholesale.void`; BAKE = `production.wastage`; WHO = `wholesale.return`; MEAL_VOID = `staff.meal.void`.

| Code                | Label                           | appliesTo                                                 | Used in Phase 1                                    |
| ------------------- | ------------------------------- | --------------------------------------------------------- | -------------------------------------------------- |
| CUSTOMER_CHANGED    | Customer changed order          | ITEM, RETURN, VOID                                        | yes                                                |
| CUSTOMER_RETURNED   | Customer returned item          | RETURN                                                    | yes                                                |
| WRONG_ITEM_SOLD     | Wrong item sold                 | RETURN, VOID                                              | yes                                                |
| PAYMENT_ERROR       | Payment error                   | VOID, pos.refund                                          | yes                                                |
| DUPLICATE_SALE      | Duplicate sale                  | VOID, pos.order.cancel                                    | yes                                                |
| CUSTOMER_REQUEST    | Customer request                | restaurant.table.transfer                                 | yes                                                |
| CUSTOMER_CANCELLED  | Customer cancelled item         | ITEM                                                      | yes                                                |
| WRONG_ITEM          | Wrong item entered              | ITEM, RETURN, MEAL_VOID                                   | yes                                                |
| WRONG_QTY           | Wrong quantity entered          | ITEM                                                      | yes                                                |
| KITCHEN_MISTAKE     | Kitchen mistake                 | ITEM, pos.discount.apply                                  | yes                                                |
| UNAVAILABLE         | Product unavailable             | ITEM                                                      | yes                                                |
| DAMAGED             | Damaged item                    | RETURN, inventory.adjust, pos.discount.apply, BAKE, WHO   | yes (RETURN, inventory.adjust, pos.discount.apply) |
| STOCK_COUNT         | Stock count difference          | inventory.adjust                                          | yes                                                |
| EXPIRED             | Expired                         | inventory.adjust, BAKE, WHO                               | yes (inventory.adjust)                             |
| SPOILED             | Spoiled / not fit to sell       | inventory.adjust, BAKE, WHO                               | yes (inventory.adjust)                             |
| UNSOLD              | Unsold, taken back              | WHO                                                       | **no**                                             |
| BURNT               | Burnt / over-baked              | BAKE                                                      | **no**                                             |
| UNDERBAKED          | Under-baked                     | BAKE                                                      | **no**                                             |
| MISSHAPEN           | Misshapen / not fit to sell     | BAKE                                                      | **no**                                             |
| FOUND               | Found in store / miscount       | inventory.adjust                                          | yes                                                |
| STAFF_MEAL          | Staff meal                      | inventory.adjust, staff.meal                              | yes                                                |
| MEAL_BREAK          | Meal on shift                   | staff.meal                                                | yes                                                |
| COMPLAINT           | Customer complaint              | pos.discount.apply, pos.charge.manage, RETURN             | yes                                                |
| LOYAL_CUSTOMER      | Loyal customer                  | pos.discount.apply                                        | yes                                                |
| PRICE_CORRECTION    | Price correction                | pos.price.override, pos.charge.manage, pos.discount.apply | yes                                                |
| DUPLICATE           | Duplicate entry                 | ITEM, pos.charge.manage, MEAL_VOID                        | yes                                                |
| WRONG_EMPLOYEE      | Recorded for the wrong employee | MEAL_VOID                                                 | yes                                                |
| CHANGE_FOR_CUSTOMER | Change for customer             | pos.drawer.open                                           | yes                                                |
| CASH_PICKUP         | Cash pickup                     | pos.drawer.open                                           | yes                                                |
| SHIFT_COUNT         | Shift count                     | pos.drawer.open                                           | yes                                                |
| MANAGER_INSTRUCTION | Manager instruction             | _(all)_                                                   | yes                                                |
| OTHER               | Other (`requiresComment: true`) | _(all)_                                                   | yes                                                |

> **Phase 1:** seed all 32 reasons unchanged, including the `appliesTo` entries for `wholesale.void` (VOID group), `production.wastage` (BAKE) and `wholesale.return` (WHO) — they are harmless because no Phase 1 endpoint consumes those actions. "Used in Phase 1" column added; `UNSOLD`, `BURNT`, `UNDERBAKED`, `MISSHAPEN` apply only to out-of-scope actions and are never offered by a Phase 1 screen.

## C8. Acceptance tests

1. `GET /reasons?action=pos.drawer.open` → contains CHANGE_FOR_CUSTOMER, CASH_PICKUP, SHIFT_COUNT, MANAGER_INSTRUCTION, OTHER; does not contain STOCK_COUNT.
2. `GET /reasons` (no action) → all 32.
3. Cashier (no `report.audit.view`) → `GET /audit-events` → 403.
4. After a PIN-approved discount, `GET /audit-events?sensitive=true` newest item has `employee`, `permission: 'pos.discount.apply'`, `reason.code`.
5. `actionPrefix=catalog.` returns only catalog events; `search` matches a product name in `entityLabel`.
6. Events from tenant T002 never appear for T001.
7. Renaming a location does not change `locationName` on old events.

## C9. Implementation notes

```
src/modules/audit/
  audit.module.ts (global)  audit.service.ts  audit.controller.ts (GET /audit-events)
  reasons.controller.ts (GET /reasons)  reasons.service.ts
  dto/audit-list-query.dto.ts
```

`AuditService` is exported globally and injected by every module. Keep `record()` free of business logic.

---

## Open questions

1. Seed role `FIELD_SALES` (Part B §4.1): it is still seeded, but in Phase 1 it grants only `dashboard.view` + `inventory.view`. Confirm with the product owner whether P1-12 should assign it to any demo login.
2. `GET /employees` (Part A §5.9) has no feature gate while `/staff/employees` uses `HR`. No change for Phase 1 (HR is ON); noted only in case HR is ever turned off for a tenant.
