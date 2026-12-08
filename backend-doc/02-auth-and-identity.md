# 02 — Auth & Identity

> Depends on: `01-architecture-and-conventions.md`.
> FE sources: `fe-reference/types/identity.ts`, `fe-reference/validation/auth.ts`, `fe-reference/api-client/endpoints.ts` (`auth`, `identity`, `employees`), `fe-reference/mocks/handlers/{auth,identity,audit}.ts`, `fe-reference/mocks/context.ts`, `apps/web/src/stores/session-store.ts`.
> Assumptions: A-001, A-002, A-005, A-215 (`fe-reference/ASSUMPTIONS.md`).

---

## 1. Purpose & scope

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

## 2. Feature gate & permissions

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

## 3. Data model (Prisma)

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

model Tenant {
  id              String       @id            // ten_<ulid>
  code            String       @unique        // e.g. T001
  name            String
  status          TenantStatus @default(ACTIVE)
  currency        String       @default("LKR") // 'LKR' | 'USD' | 'INR'
  defaultLanguage String       @default("en")  // 'en' | 'ta' | 'si'
  languages       String[]     @default(["en"]) // English always included
  timezone        String       @default("Asia/Colombo")
  phone           String?
  taxRegNo        String?
  branding        Json         // TenantBranding: { primaryColor?, logoText, uiMode?, allowStaffUiChoice?, palette?, modernTheme? }
  sharedTables    Boolean      @default(false) // SET-001: several bills per table (08 R-02a)
  customerDisplay Json?        // SET-001 CustomerDisplayOptions (18 §4.1); null = all on
  createdAt       DateTime     @default(now())
  updatedAt       DateTime     @updatedAt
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
  monthlyFoodAllowance  Int?             // minor units (default 500000 = Rs 5,000) — see 16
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

Roles, features and limits are defined in `03-access-control.md`. `TenantUser.locationIds`/`Employee.locationIds` may alternatively be join tables (`TenantUserLocation`, `EmployeeLocation`); the API shape is the array either way.

---

## 4. Token model (refresh tokens — decided)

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
- **Revocation**: on logout, on TenantUser deactivation (SET-003), on password reset (`POST /settings/users/:id/password`, see 18) → revoke all refresh tokens of that TenantUser.

---

## 5. Endpoints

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

Returns the resolved request context — `MeResponse` (§01 §5.2 algorithm).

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
  customerDisplay?: CustomerDisplayOptions; // 18 §4.1; absent = everything shown
}
```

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
    "PURCHASING",
    "RECIPES",
    "BAKERY_PRODUCTION",
    "WHOLESALE",
    "FIELD_SALES",
    "HR",
    "ATTENDANCE"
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
  action: SensitiveActionCode; // one of the 17 codes in 03-access-control.md §5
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

`employeePermissions(tenantId, employeeId)` = union of permissions of the roles of the **TenantUser whose `employeeId` = employee.id**, if that TenantUser is ACTIVE; otherwise the empty set (A-002).

**PIN uniqueness & hashing.** Because the PIN is matched against all employees at the location, PINs must be **unique per tenant among active employees** (enforce on employee create/update in 16 — `CONFLICT` / `VALIDATION_FAILED pin: 'validation.pinTaken'`). With hashed PINs, matching requires verifying against each candidate's hash; candidate lists are small (employees at one location), so this is acceptable. **Recommended (aligned with 16):** store `pinLookup = HMAC-SHA256(tenantId + ':' + pin, PIN_PEPPER)` (indexed, `@@unique([tenantId, pinLookup])`) for lookup/uniqueness **plus** `pinHash` (argon2id) for verification. Add `PIN_PEPPER` to env.

Errors summary:

| Code                      | HTTP | details                          | When                                                      |
| ------------------------- | ---- | -------------------------------- | --------------------------------------------------------- |
| `VALIDATION_FAILED`       | 400  | `{field}`                        | bad PIN format / unknown action / missing location header |
| `INVALID_PIN`             | 422  | `{attemptsRemaining}`            | no employee at this location with that PIN                |
| `EMPLOYEE_LOCKED`         | 423  | `{lockedUntil, attempts?}`       | ≥5 failures on this device                                |
| `EMPLOYEE_NOT_AUTHORIZED` | 403  | `{employee, permission, action}` | employee lacks permission                                 |
| `LOCATION_NOT_ALLOWED`    | 403  | `{locationId}`                   | bad location header                                       |

Side effects: none audited at verification time (the consuming write is audited with the employee + reason). Recommended: structured log `employee.verified`.

The consumption side (single-use, action match, re-check permission, reason validation) is `SensitiveActionService.consume()` in `03-access-control.md` §5.

### 5.9 `GET /api/v1/employees?locationId=`

Employees for pickers and audit filters. **Never includes PIN data.**

Response: `EmployeeSummary[]` = `{ id, code, fullName, jobTitle }[]` — employees of this tenant having at least one location in the user's allowed locations; filtered by `locationId` if given. (Includes inactive employees — mock does not filter `isActive`; audit filters need historical people.)

---

## 6. Business rules

1. Tenant is always derived from the token; never from client input.
2. `TenantUser.locationIds = []` means all locations of the tenant.
3. A deactivated TenantUser is signed out on its next request (401) and all refresh tokens are revoked (SET-003).
4. Login error for unknown email and wrong password is identical (`INVALID_CREDENTIALS`).
5. Wrong PIN never signs the device out — it is `INVALID_PIN` (422), not 401.
6. PIN verification is per action, single use, valid 2 minutes (A-001, A-215).
7. A correct PIN without the permission is refused immediately with `EMPLOYEE_NOT_AUTHORIZED` and does not count toward lockout (A-215).
8. 5 consecutive wrong PINs on a device lock PIN entry on that device for 5 minutes, refusing even correct PINs.
9. Employees without a linked TenantUser have no PIN authority (A-002). They can still clock in/out (16).
10. Employee PIN lookup is restricted to active employees assigned to the current location.

---

## 7. Acceptance tests (from `identity.test.ts`)

Seed: see `19-seed-data.md` (password `demo1234`).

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

---

## 8. Implementation notes for Claude Code

```
src/modules/auth/
  auth.module.ts  auth.controller.ts (login, refresh, logout)  auth.service.ts
  token.service.ts         # sign/verify JWT, issue/rotate/revoke refresh tokens
  dto/login.dto.ts  dto/refresh.dto.ts
src/modules/identity/
  identity.controller.ts   # /me, /me/preferences, /locations, /devices, /employees
  identity.service.ts
  employee-verification.controller.ts / .service.ts   # PIN verification + lockout
  dto/employee-verification.dto.ts  dto/me-preferences.dto.ts
src/common/context/
  request-context.service.ts  # resolveContext (01 §5.2), exposes ctx via CLS
src/common/guards/jwt-auth.guard.ts  (global; @Public() opt-out)
```

- `JwtAuthGuard` is global; `@Public()` on login/refresh.
- `RequestContextGuard` runs after auth and builds `RequestContext`; `@RequireLocation()` makes `X-Location-Id` mandatory.
- `@Ctx()` param decorator returns the `RequestContext`.
- Map Prisma models → API types in `identity.mapper.ts` (strip `passwordHash`, `pinHash`).
