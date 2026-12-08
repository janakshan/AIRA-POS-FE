# P1-01 — Foundation: Architecture & Global Conventions

> Phase 1 subset of ../01-architecture-and-conventions.md. Full doc wins on any contradiction until Phase 1 is frozen.

> **Read this first.** Every Phase 1 module doc (P1-02 … P1-10) assumes the conventions defined here and does not repeat them.
> Source of truth in the FE repo: `fe-reference/api-client/client.ts`, `fe-reference/types/{common,errors}.ts`, `fe-reference/mocks/{http,context,audit}.ts`.

| In Phase 1                                                                                                                                                                                                                              | Out of Phase 1                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Everything in this doc: tech stack, layout, HTTP basics, request context, tenancy, error envelope, validation, pagination, data conventions, numbering, transactions, sensitive actions, audit, polling, printing, i18n, security, env. | Error codes / `details.reason` values, location-scope rows, document prefixes, idempotency targets and polling rows that belong **only** to purchasing, recipes (except the PreparedItem resale queue), bakery production, wholesale / field sales, stock transfers and attendance / roster / allowance. Those modules are not built (their routes return 404). |

---

## 1. Goal

The frontend (`apps/web`, React + TanStack Query) currently talks to an in-browser mock API (MSW). The NestJS backend must be a **drop-in replacement**: the FE switches by setting `VITE_API_MODE=real` and `VITE_API_BASE_URL=<backend origin>`. No component changes are planned, so **paths, query params, request bodies, response shapes, HTTP status codes and error codes must match this spec exactly**.

> **Phase 1:** Phase 1 = go live with the core POS (catalog, POS config, orders & sales, restaurant / KOT / delivery, customers & credit, stock ledger, employees / cash shifts / staff meals, reports & dashboard, settings). Features enabled for Phase 1 tenants: `POS_RETAIL`, `POS_RESTAURANT`, `KOT`, `TABLE_MANAGEMENT`, `DELIVERY`, `INVENTORY`, `HR`. `PURCHASING`, `RECIPES`, `BAKERY_PRODUCTION`, `WHOLESALE`, `FIELD_SALES`, `ATTENDANCE`, `ADVANCED_REPORTING` are OFF, so the FE hides their screens. Endpoints of out-of-scope modules are simply not built (404) — or, where a feature gate exists, `403 FEATURE_NOT_ENABLED`.

---

## 2. Tech stack (decided)

| Concern                | Choice                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Framework              | NestJS 10+ (Express adapter), TypeScript strict                                                                                        |
| Database               | PostgreSQL 15+                                                                                                                         |
| ORM                    | Prisma (see `11-prisma-schema.md` (P1-11) for the consolidated Phase 1 schema)                                                         |
| Tenancy                | Shared database, `tenantId` column on every tenant-owned table                                                                         |
| Auth                   | JWT access token (short-lived) + rotating refresh token (see P1-02 Part A)                                                             |
| Validation             | `class-validator` + `class-transformer` DTOs (global `ValidationPipe`), messages are **i18n keys** (see §8)                            |
| IDs                    | ULID strings (`ulid` package), optionally prefixed (see §10)                                                                           |
| Password / PIN hashing | argon2id (or bcrypt cost ≥ 12)                                                                                                         |
| Money                  | Integer minor units (`Int` for unit prices/line amounts; use `BigInt` for document totals/aggregates that can exceed 2^31 — see P1-09) |
| Testing                | Jest + Supertest e2e against a real Postgres (Testcontainers or docker-compose)                                                        |

---

## 3. Project layout (Phase 1)

```
src/
  main.ts                      # bootstrap: prefix, CORS, pipes, filters, helmet
  app.module.ts
  common/
    context/                   # RequestContext (ALS), RequestContextMiddleware
    guards/                    # JwtAuthGuard, LocationGuard, FeatureGuard, PermissionGuard
    decorators/                # @Public, @RequireFeature, @RequirePermission, @RequireLocation, @Ctx
    filters/                   # ApiExceptionFilter (error envelope)
    errors/                    # ApiException + error codes (mirror of @rbp/types ERROR_CODES)
    pagination/                # PaginationQueryDto, paginate()
    money/                     # percentOf, allocate, sumMoney (port of @rbp/utils money.ts)
    numbering/                 # DocumentNumberService (sequences)
    prisma/                    # PrismaService + tenant-scope extension
  modules/
    auth/  identity/  access/  audit/  catalog/  pos-config/  orders/  restaurant/
    delivery/  customers/  inventory/  staff/  reports/  dashboard/  settings/
prisma/
  schema.prisma
  seed.ts                      # see 12-seed-data.md (P1-12)
```

> **Phase 1:** the full layout also has `purchasing/`, `recipes/`, `production/` and `wholesale/` modules — they are **not created** in Phase 1. The Phase 1 NestJS modules are:
>
> | Module       | Phase 1 doc  | Contents                                                                                                                                          |
> | ------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
> | `auth`       | P1-02 Part A | login, refresh, logout, token service                                                                                                             |
> | `identity`   | P1-02 Part A | `/me`, `/me/preferences`, `/locations`, `/devices`, `/employees`, PIN verification + lockout                                                      |
> | `access`     | P1-02 Part B | permissions, features, `SENSITIVE_ACTIONS`, `SensitiveActionService`, employee permissions                                                        |
> | `audit`      | P1-02 Part C | `AuditService` (global), `/audit-events`, `/reasons`                                                                                              |
> | `catalog`    | P1-03        | categories, products, location products, pricing, quick pad, kitchen stations                                                                     |
> | `pos-config` | P1-03        | POS settings, charge types, adjustments, drawer events                                                                                            |
> | `orders`     | P1-04        | orders, lines, payments, void, returns, receipts, `TotalsService`                                                                                 |
> | `restaurant` | P1-05        | tables (incl. shared tables), KOTs                                                                                                                |
> | `delivery`   | P1-05        | deliveries, riders                                                                                                                                |
> | `customers`  | P1-06        | customers, phones, credit ledger, customer payments                                                                                               |
> | `inventory`  | P1-07        | stock views, movements, adjustments, `StockService` (ledger: `postMovement`, `assertCanSell`), PreparedItem resale queue. **No stock transfers.** |
> | `staff`      | P1-08        | employees, cash shifts, staff meals. **No attendance / roster / allowance.**                                                                      |
> | `reports`    | P1-09        | sales, products, voids, locations, stock reports. **No staff report.**                                                                            |
> | `dashboard`  | P1-09        | summary, locations                                                                                                                                |
> | `settings`   | P1-10        | business, locations, users, roles, devices, payments, charges, printers, stations, languages, features                                            |

Every module follows: `<name>.module.ts`, `<name>.controller.ts`, `<name>.service.ts`, `dto/*.dto.ts`, `<name>.e2e-spec.ts`.

**Cross-module services** (other modules inject these, never re-implement them):

| Service                                           | Defined in   | Used by                                |
| ------------------------------------------------- | ------------ | -------------------------------------- |
| `RequestContext`                                  | common       | everyone                               |
| `AuditService.record()`                           | P1-02 Part C | every write                            |
| `SensitiveActionService.consume()`                | P1-02 Part B | every PIN-protected write              |
| `StockService.postMovement()` / `assertCanSell()` | P1-07        | orders, staff meals, stock adjustments |
| `TotalsService.computeTotals()`                   | P1-04        | orders, pos adjustments                |
| `DocumentNumberService.next()`                    | this doc §11 | orders, inventory, staff               |
| `CashShiftsService.hasOpenShift()`                | P1-08        | settings (device update)               |

> **Phase 1:** the full doc names the ledger service `InventoryService.postMovement()` / `assertInStock()` and lists recipes, production, wholesale and purchasing as callers. In Phase 1 it is `StockService` in the `inventory` module, exposing the interface used by orders (`assertCanSell`, `postMovement` and the sale/void/return/disposition helpers named in P1-04). There is **never an active recipe**: every sold line posts `SALE −qty` of the product itself. Recipes will plug in later behind the same interface. `CashShiftsService.hasOpenShift()` is added to the table because settings device move/deactivate depends on it (`DEVICE_SHIFT_OPEN`).

---

## 4. HTTP basics

- **Global prefix**: `/api/v1` — every route in the docs is written with it.
- **Content type**: JSON only (`application/json; charset=utf-8`). Request bodies are JSON. (Image uploads: products/categories currently send `imageUrl` as a data URL — see P1-03.)
- **CORS**: allow the FE origin(s) from env `CORS_ORIGINS` (comma list); allow headers `Authorization, Content-Type, X-Location-Id, X-Device-Id, Accept-Language`; expose `X-Request-Id`; `credentials: true` (needed for the refresh-token cookie, see P1-02 Part A).
- **Methods used**: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`.
  - `PUT` = full replace / upsert of a sub-resource (e.g. `PUT /orders/:id/lines`).
  - `PATCH` = partial update.
  - Command-style actions are `POST /resource/:id/<verb>` (e.g. `/orders/:id/void`). They return the updated resource.
- **Success responses have NO envelope** — return the resource JSON directly (e.g. `Order`, `Customer[]`, `Paginated<Order>`).
  - `200` for reads and updates/commands; `201` for `POST` that creates a resource (FE does not distinguish 200/201, either is fine — **use 201 for creates**).
  - `204 No Content` with an **empty body** for: `POST /auth/logout`, `DELETE` endpoints unless the module doc says otherwise. The FE treats an empty body as `undefined`.
- **Request id**: generate a ULID per request (`req_<ulid>`) or accept an incoming `X-Request-Id`; always return it in the `X-Request-Id` response header **and** inside error bodies.

> **Phase 1:** the full doc's second `PUT` example (`PUT /recipes/:productId`) is dropped — recipes are out of scope.

### Query string rules (must match FE serialiser)

The FE client (`buildUrl` in `fe-reference/api-client/client.ts`):

- Drops `null`, `undefined` and `''` values — **absent param = "no filter"**.
- Serialises arrays as **repeated keys**: `?status=OPEN&status=HELD`. A DTO field that accepts an array must also accept a single value (use `@Transform(({ value }) => Array.isArray(value) ? value : [value])`).
- Booleans are sent as the strings `"true"`/`"false"`; numbers as decimal strings. Transform them in DTOs (`@Type(() => Number)`, `@Transform(({value}) => value === 'true')`).
- Dates in query are either ISO-8601 timestamps (`from`, `to`) or `YYYY-MM-DD` / `YYYY-MM` where a module doc says so.

---

## 5. Request context (headers)

Every authenticated request carries:

| Header                                | Required                          | Meaning                                                                                                                                                                 |
| ------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Authorization: Bearer <accessToken>` | yes (except `@Public` routes)     | Identifies the **TenantUser** (membership). The tenant is derived from the token — **the FE never sends a tenantId**, and any tenantId in a body/query must be ignored. |
| `X-Location-Id`                       | most POS / location-scoped routes | The location the device is operating in. Must be one of the user's allowed locations (§5.2).                                                                            |
| `X-Device-Id`                         | optional                          | The registered device (till/tablet/KDS). Resolved only if active, same tenant, and at the current location. Unknown → `device = null` (not an error).                   |
| `Accept-Language`                     | optional                          | `en` \| `ta` \| `si`. Used only for server-generated text (receipts, labels); error messages are localised client-side by **code**.                                     |

### 5.1 RequestContext object

Build it once per request in a guard/middleware and store it in `AsyncLocalStorage` (e.g. `nestjs-cls`). It mirrors `MeResponse` (`fe-reference/types/identity.ts`) plus sets for fast checks:

```ts
interface RequestContext {
  requestId: string;
  user: User; // login identity (no password)
  tenant: Tenant;
  tenantUser: TenantUser;
  roles: Role[];
  permissions: Set<Permission>; // union of role permissions
  features: Set<FeatureCode>; // tenant entitlements
  limits: Partial<Record<LimitCode, number>>;
  locations: Location[]; // allowed + active
  currentLocation: Location | null;
  device: Device | null;
  language: LanguageCode;
}
```

### 5.2 Resolution algorithm (port of `fe-reference/mocks/context.ts#resolveContext`)

```ts
async function resolveContext(req, opts: { requireLocation?: boolean } = {}) {
  const claims = verifyAccessJwt(req.headers.authorization);   // 401 UNAUTHENTICATED if missing/invalid/expired
  const tenantUser = await prisma.tenantUser.findUnique({ where: { id: claims.sub } });
  if (!tenantUser) throw Unauthenticated('Not signed in');
  if (tenantUser.status === 'INACTIVE') throw Unauthenticated('This sign-in has been deactivated'); // SET-003
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantUser.tenantId } });
  const user   = await prisma.user.findUnique({ where: { id: tenantUser.userId } });
  if (!tenant || !user) throw Unauthenticated('Session is no longer valid');
  // Decision for backend: a SUSPENDED tenant should also get 401 UNAUTHENTICATED (mock does not model it).

  const roles       = await rolesOf(tenantUser);                 // via TenantUserRole join
  const permissions = new Set(roles.flatMap(r => r.permissions));
  const features    = await enabledFeatures(tenant.id);
  const locations   = await prisma.location.findMany({
    where: { tenantId: tenant.id, isActive: true,
             ...(tenantUser.locationIds.length ? { id: { in: tenantUser.locationIds } } : {}) } });
  // TenantUser.locationIds EMPTY = ALL tenant locations.

  let currentLocation = null;
  const locHeader = req.headers['x-location-id'];
  if (locHeader) {
    currentLocation = locations.find(l => l.id === locHeader) ?? null;
    if (!currentLocation)
      throw new ApiException('LOCATION_NOT_ALLOWED', 403, 'Location is not available to this user',
                             { locationId: locHeader });
  } else if (opts.requireLocation) {
    throw new ApiException('VALIDATION_FAILED', 400, 'X-Location-Id header is required');
  }

  const devHeader = req.headers['x-device-id'];
  const device = devHeader ? await prisma.device.findFirst({ where: {
      id: devHeader, tenantId: tenant.id, isActive: true,
      ...(currentLocation ? { locationId: currentLocation.id } : {}) } }) : null;

  return { user, tenant, tenantUser, roles, permissions, features, locations, currentLocation, device, ... };
}
```

Important behaviours the FE relies on:

- A wrong/foreign `X-Location-Id` → **403 `LOCATION_NOT_ALLOWED`**. The FE then clears its stored location and sends the user to `/select-location`. This also applies to `GET /me`.
- A deactivated login → **401 `UNAUTHENTICATED`** on its next request (the FE signs the device out).
- An unknown/inactive/other-location `X-Device-Id` is **silently ignored** (`device: null`).

> **Phase 1:** P1-11 stores `TenantUser` locations in the `TenantUserLocation` join table; `tenantUser.locationIds` above is the array assembled from it (empty = all locations).

### 5.3 Location scoping

Resources are either **tenant-wide** or **location-scoped**:

| Scope                                                             | Resources                                                                                                                                                             |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Location-scoped (use `ctx.currentLocation`, `@RequireLocation()`) | orders, receipts, tables, KOTs, deliveries, pos-settings, charge types, cash shifts, prepared items, inventory views when `locationId` absent, employee verifications |
| Tenant-wide (location may be a filter param)                      | catalog, customers, staff employees, settings, reports, audit, reasons                                                                                                |

> **Phase 1:** removed rows for out-of-scope modules — "attendance day sheet" (location-scoped) and "purchasing, suppliers, wholesale" (tenant-wide).

When a module doc says "location-scoped", rows must be filtered by `locationId = ctx.currentLocation.id` **and** `tenantId = ctx.tenant.id`. When a `locationId` query/body param is accepted, it must be one of `ctx.locations`, else **403 `FORBIDDEN` with `details.reason: 'LOCATION_ACCESS'`** (this is what the mock and FE tests expect), unless the module doc says otherwise.

---

## 6. Multi-tenancy enforcement

- Every tenant-owned table has `tenantId String` + an index starting with `tenantId`.
- **Never** trust a tenantId from the client. Always use `ctx.tenant.id`.
- Implement a Prisma client extension (`$extends`) or a `TenantScopedPrisma` wrapper that injects `where: { tenantId }` on reads and `data: { tenantId }` on creates for tenant models. Keep a raw client for auth/bootstrap only.
- Looking up a resource of another tenant must return **404 `NOT_FOUND`** (never 403 — do not leak existence).
- `User` (login identity, email) is **global**; `TenantUser` is the membership (role, locations, status) inside one tenant. The prototype assumes one membership per user (see P1-02 Part A).

---

## 7. Error envelope

All non-2xx responses use this exact JSON body (`ApiErrorBody` in `fe-reference/types/errors.ts`):

```json
{
  "error": {
    "code": "CONFLICT",
    "message": "Not enough stock",
    "requestId": "req_01J9Z6Y2K3...",
    "details": { "reason": "OUT_OF_STOCK", "items": [ ... ] }
  }
}
```

- `code` — one of the stable codes below. **The FE localises by code + `details.reason`; `message` is an English fallback only.** Never change codes.
- `requestId` — same value as the `X-Request-Id` header.
- `details` — optional object; shapes listed below.

Implement as `ApiException extends HttpException` + a global `ApiExceptionFilter` that also maps:

- `class-validator` failures → `VALIDATION_FAILED` 400 with `details.fieldErrors`.
- Prisma `P2025` (record not found) → `NOT_FOUND` 404.
- Prisma `P2002` (unique violation) → `CONFLICT` 409 (module docs specify the `reason` / field for known uniques — prefer explicit pre-checks).
- Unknown errors → `INTERNAL_ERROR` 500 (log the stack, never leak it).
- JWT errors → `UNAUTHENTICATED` 401.

### 7.1 Error codes → HTTP status

| Code                      | HTTP | `details`                                                | When                                                                                                                                                                                                                                         |
| ------------------------- | ---- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNAUTHENTICATED`         | 401  | —                                                        | Missing/invalid/expired access token, deactivated login, revoked session. **FE: tries refresh once, then signs out** (see P1-02 Part A).                                                                                                     |
| `INVALID_CREDENTIALS`     | 401  | —                                                        | Login with wrong email/password. **Must not** be `UNAUTHENTICATED` (FE would treat as session end).                                                                                                                                          |
| `FORBIDDEN`               | 403  | `{ permission }` or `{ reason }`                         | Missing role permission (`details.permission`); disabled account at login (`details.reason: 'ACCOUNT_DISABLED'`).                                                                                                                            |
| `FEATURE_NOT_ENABLED`     | 403  | `{ feature }`                                            | Tenant has not bought the module.                                                                                                                                                                                                            |
| `LOCATION_NOT_ALLOWED`    | 403  | `{ locationId }`                                         | `X-Location-Id` / `locationId` param not in user's allowed locations.                                                                                                                                                                        |
| `TENANT_NOT_FOUND`        | 404  | —                                                        | Reserved (tenant missing / suspended — decision for backend).                                                                                                                                                                                |
| `NOT_FOUND`               | 404  | `{ entity?, id? }`                                       | Resource missing **or belongs to another tenant/location**.                                                                                                                                                                                  |
| `VALIDATION_FAILED`       | 400  | `{ fieldErrors: Record<string, string> }` or `{ field }` | DTO validation, business validation tied to a field. Values are **i18n keys** (e.g. `validation.required`).                                                                                                                                  |
| `INVALID_PIN`             | 422  | `{ attemptsRemaining }`                                  | Employee PIN wrong at `POST /employee-verifications` (does **not** sign out). Note: the mock returns **400** for a wrong PIN on cash-shift PIN entry (see P1-08) — **Decision for backend:** use 422 everywhere; the FE only reads the code. |
| `EMPLOYEE_LOCKED`         | 423  | `{ lockedUntil, attempts? }`                             | Too many wrong PINs on this device.                                                                                                                                                                                                          |
| `VERIFICATION_REQUIRED`   | 428  | `{ action, permission, reason? }`                        | Sensitive write without a valid verification; `reason: 'ACTION_MISMATCH'` when used for another action.                                                                                                                                      |
| `EMPLOYEE_NOT_AUTHORIZED` | 403  | `{ employee, permission, action? }`                      | Right PIN, but that employee's role lacks the permission.                                                                                                                                                                                    |
| `CONFLICT`                | 409  | `{ reason, ...extra }`                                   | Business-rule conflict — see §7.2.                                                                                                                                                                                                           |
| `INTERNAL_ERROR`          | 500  | —                                                        | Unexpected server error.                                                                                                                                                                                                                     |
| `NETWORK_ERROR`           | —    | —                                                        | **Client-side only**, never sent by the server.                                                                                                                                                                                              |

> **Phase 1:** removed `EMPLOYEE_WRONG_LOCATION` (403, staff clock-in only — attendance is out of scope). The `INVALID_PIN` note no longer mentions staff clock-in. Keep the code in the shared `ERROR_CODES` mirror (the FE type has it) but nothing raises it in Phase 1.

### 7.2 `details.reason` values (mostly with `CONFLICT`)

Unless the row says otherwise, the reason is sent with `CONFLICT` 409. Some 409s in the mock carry only `{ status }` without a reason — module docs recommend adding `reason: 'INVALID_STATE'`; the FE falls back to `message` when no reason is present.

The FE has translated messages for these (`apps/web/src/locales/*/common.json` → `errorReasons.*`). Use **exactly** these strings. The module docs specify which endpoint raises which reason and any extra detail fields.

| Reason                               | Module                       | Meaning                                                                                                                                                                         |
| ------------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OUT_OF_STOCK`                       | orders, staff meals          | Not enough on hand to sell; `details.items: [{ productId, name, onHand }]` (`onHand` clamped at 0)                                                                              |
| `INSUFFICIENT_STOCK`                 | inventory                    | Non-sale movement would take stock below zero                                                                                                                                   |
| `NOT_TODAY`                          | orders void, staff meal void | Same-day-only action on an older record                                                                                                                                         |
| `ALREADY_VOIDED`                     | orders, meals                | Already voided                                                                                                                                                                  |
| `HAS_RETURNS`                        | orders void                  | Invoice has returns — use return flow                                                                                                                                           |
| `WINDOW`                             | orders return                | Outside the location's return window                                                                                                                                            |
| `QUANTITY_REDUCED`                   | orders lines                 | Lines update tried to reduce a saved quantity (must use cancel-item)                                                                                                            |
| `UNSELLABLE`                         | orders                       | Product off/unavailable at location                                                                                                                                             |
| `PAYMENT_REQUIRED`                   | delivery                     | Can't mark DELIVERED without payment                                                                                                                                            |
| `RIDER_REQUIRED`                     | delivery                     | Can't go OUT_FOR_DELIVERY without rider                                                                                                                                         |
| `NOTHING_TO_SEND`                    | restaurant                   | No unsent kitchen items                                                                                                                                                         |
| `TABLE_OCCUPIED` / `TABLE_FREE`      | restaurant                   | Table transfer / order target state                                                                                                                                             |
| `ORDER_REQUIRED`                     | restaurant transfer          | Shared table has several bills — say which one (`orderId`)                                                                                                                      |
| `SAME_TABLE`                         | restaurant transfer          | Target table is the source table                                                                                                                                                |
| `INVALID_STATE`                      | many                         | Illegal state transition                                                                                                                                                        |
| `NOT_ASSIGNED`                       | delivery                     | Rider acting on a delivery not assigned to them                                                                                                                                 |
| `LOCATION_ACCESS`                    | inventory                    | **Sent with `FORBIDDEN` 403, not `CONFLICT`**: a `locationId` in a query/body is not one of the user's locations. (`X-Location-Id` header problems use `LOCATION_NOT_ALLOWED`.) |
| `CASH_OUT_EXCEEDS_DRAWER`            | staff cash shifts            | Cash out > expected drawer — **sent with `VALIDATION_FAILED` 400** (mock + FE tests), see P1-08                                                                                 |
| `SHIFT_OPEN`                         | staff cash shifts            | Device already has an open shift                                                                                                                                                |
| `DEVICE_REQUIRED`                    | staff cash shifts            | Needs a registered device (`X-Device-Id`) — **sent with `VALIDATION_FAILED` 400**, see P1-08                                                                                    |
| `ADJUSTMENT`                         | pos adjustments              | Adjustment already attached / voided / invalid                                                                                                                                  |
| `LAST_ADMIN`                         | settings users/roles         | Would leave no active login with `settings.manage`                                                                                                                              |
| `SELF_DEACTIVATE`                    | settings users               | Can't deactivate yourself                                                                                                                                                       |
| `ROLE_LOCKED`                        | settings roles               | Owner role can't be edited/deleted                                                                                                                                              |
| `ROLE_IN_USE`                        | settings roles               | Role still assigned                                                                                                                                                             |
| `STATION_IN_USE`                     | settings stations            | Station still used by products                                                                                                                                                  |
| `LIMIT_REACHED`                      | settings                     | Plan limit (locations/devices/users) reached; `details.limit`, `details.max`                                                                                                    |
| `CURRENT_LOCATION` / `LAST_LOCATION` | settings locations           | Can't deactivate current / last location                                                                                                                                        |
| `DEVICE_SHIFT_OPEN`                  | settings devices             | Device has an open cash shift                                                                                                                                                   |
| `ACCOUNT_DISABLED`                   | auth                         | (sent with `FORBIDDEN`, not `CONFLICT`)                                                                                                                                         |
| `ACTION_MISMATCH`                    | access                       | (sent with `VERIFICATION_REQUIRED` 428) verification issued for another action                                                                                                  |
| `STALE`                              | orders                       | _(proposed)_ optimistic-lock version mismatch — see P1-04                                                                                                                       |

> **Phase 1:** removed reasons raised only by out-of-scope modules: `INVOICE_VOIDED`, `SHOP_INACTIVE` (wholesale), `SUPPLIER_INACTIVE` (purchasing), `NOT_SENDER` / `NOT_DESTINATION` (stock transfers), `CLOCKED_IN_ELSEWHERE` (attendance). Dropped wholesale / recipes / production from the module column of `OUT_OF_STOCK`, `NOT_TODAY`, `ALREADY_VOIDED` and `LOCATION_ACCESS`. The FE still has translations for the removed reasons; nothing sends them in Phase 1.

Module docs may add reasons; if they do they must also be added to this table.

### 7.3 Field errors (`VALIDATION_FAILED`)

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Request body is invalid",
    "details": {
      "fieldErrors": { "phones.0.number": "validation.phone", "name": "validation.required" }
    }
  }
}
```

- Key = dotted path of the field (arrays use numeric index, e.g. `lines.2.quantity`) — same as zod's `toFieldErrors` in `fe-reference/validation/catalog.ts`.
- Value = **i18n key** from the zod schema message (e.g. `validation.email`, `validation.pinLength`, `validation.reasonRequired`, `validation.commentRequired`). Module docs list the keys per field. If a rule has no key in the FE schema use `validation.invalid`.
- Implement with a custom `exceptionFactory` on `ValidationPipe` that flattens `ValidationError[]` into this map, using each constraint's `message` (set every decorator's `message` to the i18n key).

---

## 8. Validation

- The FE validates with zod schemas in `fe-reference/validation/*.ts`; the backend **must enforce the same rules** (never trust the client). Each module doc translates its schemas into DTO rules.
- `ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false })` — unknown fields are stripped, not rejected.
- Trim strings where the zod schema uses `.trim()`.
- Optional vs nullable matters: the FE sends `null` to clear a field in several PATCH/PUT bodies (e.g. `uiMode: null`). Follow the TS types in each doc.

---

## 9. Pagination

`Paginated<T>` (`fe-reference/types/common.ts`):

```ts
interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
```

- Query params: `page` (1-based, default **1**), `pageSize` (default **25**, max **100**; values above are clamped to 100; non-positive/invalid → default).
- `total` = total matching rows **before** paging.
- Sort order is defined per endpoint (usually newest first).
- Some list endpoints extend the shape with a `summary` object or return a plain array or a custom shape — each module doc states the exact response type. **Do not wrap plain-array endpoints in `Paginated`.**

---

## 10. Data conventions

| Kind                   | Rule                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| IDs                    | ULID strings. The mock uses readable prefixes (`ord_…`, `cus_…`, `ver_…`, `req_…`); prefixes are **optional** for the backend, the FE treats IDs as opaque strings. Recommendation: `<prefix>_<ulid>` for debuggability.                                                                                           |
| Timestamps             | ISO-8601 UTC strings with milliseconds: `2026-09-26T08:30:00.000Z` (`IsoDateTime`). Store as `timestamptz`.                                                                                                                                                                                                        |
| Dates                  | `YYYY-MM-DD` strings (e.g. employee `joinedAt`), months `YYYY-MM`.                                                                                                                                                                                                                                                 |
| Business day / "today" | Computed in the **tenant timezone** (`Tenant.timezone`, e.g. `Asia/Colombo`). Used by "same-day void", reports, dashboard.                                                                                                                                                                                         |
| Money                  | `{ amount: number; currency: 'LKR' \| 'USD' \| 'INR' }`, `amount` in **integer minor units** (Rs 800.00 → `80000`). Never floats. Currency = tenant currency (A-108). Prisma: store `amountMinor Int` (+ currency on the tenant, or a `currency` column where the doc says so) and map to `Money` in the response. |
| Rates                  | Basis points (`bps`): 10 % = `1000`, 18 % = `1800`.                                                                                                                                                                                                                                                                |
| Rounding               | Half-up, once per computed amount: `percentOf(amount, bps) = Math.round(amount * bps / 10000)` with half-up semantics for positives (see `fe-reference/utils/money.ts`). Spreading an amount over lines uses **largest remainder** allocation (`allocate`). Port both functions verbatim into `common/money`.      |
| Quantities             | Integers everywhere (stock is counted in whole base units such as g / ml / pcs — A-255, A-262).                                                                                                                                                                                                                    |
| Names / translations   | `nameTranslations?: { ta?: string; si?: string }` on products & categories (JSONB).                                                                                                                                                                                                                                |
| Phones                 | Stored and returned as E.164 (`+94771234567`). The FE may send raw input (`078 555 1234`, `77…`, `+94…`) — the **server normalises** with the same rules as `normalizePhone` in `fe-reference/utils` (port it) and rejects invalid numbers with `validation.phone`.                                                |
| Booleans in JSON       | real booleans.                                                                                                                                                                                                                                                                                                     |
| Optional fields        | Omit the key when absent unless the TS type says `T \| null` — then send `null`.                                                                                                                                                                                                                                   |

> **Phase 1:** dropped "roster `weekStart`" from the Dates example and "attendance" from the business-day uses (out of scope). The Quantities row no longer points to recipes: ingredient products (`kind=INGREDIENT`) are not created in Phase 1.

---

## 11. Document numbering

Human-readable numbers are generated server-side, **gap-free per scope**, inside the same DB transaction as the document insert.

| Document                          | Format                            | Scope                    | Example           |
| --------------------------------- | --------------------------------- | ------------------------ | ----------------- |
| Sale invoice                      | `<LOCCODE>-<6 digits>`            | per location             | `MAIN-000001`     |
| Return                            | `RTN-<LOCCODE>-<6 digits>`        | per location             | `RTN-MAIN-000001` |
| KOT                               | `KOT-<LOCCODE>-<6 digits>`        | per location             | `KOT-MAIN-000012` |
| Others (`PAY-`, `ADJ-`, `SML-` …) | see module docs for exact padding | per tenant unless stated | `ADJ-000004`      |

> **Phase 1:** removed prefixes of out-of-scope documents: `TRF-` (stock transfers), `PO-`, `GRN-`, `SUP-` (purchasing), `PLN-`, `BAT-` (production), `WIN-`, `COL-`, `WRN-` (wholesale). Example changed from `PO-000004` to `ADJ-000004`.

Implementation: table `DocumentSequence(tenantId, scope, key, nextValue)` with `@@unique([tenantId, scope, key])`; increment with `UPDATE ... SET nextValue = nextValue + 1 RETURNING nextValue` (row lock) inside the caller's transaction. `DocumentNumberService.next(tx, { scope: 'ORDER', key: locationId, format })`.

---

## 12. Transactions & concurrency

- Every write endpoint runs in **one** Prisma interactive transaction (`prisma.$transaction(async tx => …)`) that covers: the main write, stock movements, ledger entries, number generation, verification consumption and the audit event. If anything throws, nothing is persisted (including the verification being marked used).
- Stock-affecting writes must lock the affected stock balance rows (`SELECT … FOR UPDATE`) — see P1-07.
- Orders: use an optimistic `version Int` column (or row lock) so two terminals can't pay/cancel the same order concurrently; the loser gets `409 CONFLICT { reason: 'INVALID_STATE' }`.
- **Idempotency (recommended)**: accept an optional `Idempotency-Key` header on `POST /orders`, `POST /orders/:id/payments`, `POST /orders/:id/returns`, `POST /customers/:id/payments`; store key+tenant+response for 24 h and replay. The current FE does not send it yet — it's safe to add.

> **Phase 1:** `POST /wholesale/invoices` removed from the idempotency list (wholesale out of scope).

---

## 13. Sensitive actions (summary)

Writes that need a manager PIN + reason carry:

```ts
verification?: { verificationId: string; reasonCode: string; reasonComment?: string }  // SensitiveActionContext
```

The full flow (PIN → verification → consume) is in P1-02 Part A §5.8 and Part B §5. Module docs list which endpoints/branches call `SensitiveActionService.consume(tx, ctx, verification, '<action code>')`.

---

## 14. Audit

Every write records an immutable `AuditEvent` via `AuditService.record(tx, ctx, {...})` — see P1-02 Part C. Module docs list the `action` string, `entity`, `entityId`, `before`/`after` for each write. Passwords, PINs and tokens are **never** written to audit.

---

## 15. Realtime & polling

The FE has **no WebSocket/SSE** today; it polls:

| Data                                          | Endpoint                             | Interval                                                                                     |
| --------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------- |
| KOTs (kitchen board)                          | `GET /kots`                          | 5 s                                                                                          |
| Tables                                        | `GET /tables`                        | 10 s                                                                                         |
| Deliveries                                    | `GET /deliveries`, `/deliveries/:id` | 30 s                                                                                         |
| POS live sync (catalog, pos settings, orders) | various                              | 45 s, plus at once when the till comes back online or back to the front (only while visible) |
| Dashboard, prepared items                     | various                              | 60 s                                                                                         |

> **Phase 1:** "attendance" removed from the 60 s row (attendance out of scope). Prepared items stay (PreparedItem resale queue, P1-07).

Requirements: these GETs must be cheap (indexed, no N+1). **Future (optional)**: a Socket.IO gateway `/ws` authenticated with the access token, rooms `tenant:<id>:location:<id>`, events `kot.created|updated`, `table.updated`, `delivery.updated`. Not required for go-live.

---

## 16. Printing

Printing is **simulated** server-side: the print endpoint (`POST /orders/:id/receipt/print`) records the copy type (`ORIGINAL` / `REPRINT` / `BILL`) and audits it; the browser then prints the receipt model on 80 mm paper. The backend does **not** talk to printers. Printer names per location come from settings (P1-10).

> **Phase 1:** `POST /wholesale/invoices/:id/print` removed (wholesale out of scope).

---

## 17. i18n

- Supported languages: `en`, `ta` (Tamil), `si` (Sinhala). Tenant chooses allowed languages (`Tenant.languages`, English always included) and a default.
- The server returns **stable codes**; the FE translates. Do not translate `error.message` (keep English).
- Translatable master data (products, categories) carries `nameTranslations`. Receipts use the names as stored; the FE picks the language.

---

## 18. Security checklist

- Helmet, rate limiting on `/auth/login`, `/auth/refresh` (e.g. 10/min/IP) and `/employee-verifications` (PIN lockout is also enforced, see P1-02 Part A).
- Hash passwords and PINs (argon2id). PINs are 4 digits — the lockout is the real protection.
- Never return `password`, `passwordHash`, `pinHash` in any response.
- Log `requestId`, `tenantId`, `tenantUserId`, route, status, latency (structured JSON logs).
- All IDs in paths are validated as strings; unknown → 404.

---

## 19. Environment variables (backend)

| Var                            | Example                                         | Notes                                                        |
| ------------------------------ | ----------------------------------------------- | ------------------------------------------------------------ |
| `DATABASE_URL`                 | `postgresql://…`                                | Prisma                                                       |
| `PORT`                         | `3000`                                          |                                                              |
| `CORS_ORIGINS`                 | `http://localhost:5173,https://pos.example.com` |                                                              |
| `JWT_ACCESS_SECRET`            | random 64 bytes                                 |                                                              |
| `JWT_ACCESS_TTL`               | `15m`                                           |                                                              |
| `REFRESH_TOKEN_TTL_DAYS`       | `30`                                            | sliding                                                      |
| `PIN_VERIFICATION_TTL_SECONDS` | `120`                                           | A-001                                                        |
| `PIN_MAX_ATTEMPTS`             | `5`                                             |                                                              |
| `PIN_LOCK_MINUTES`             | `5`                                             |                                                              |
| `PIN_PEPPER`                   | random 32+ bytes                                | HMAC key for `Employee.pinLookup` (P1-02 Part A §5.8, P1-08) |
| `LOG_LEVEL`                    | `info`                                          |                                                              |

> **Phase 1:** `PIN_PEPPER` added to this table — the full doc 02 §5.8 says "Add `PIN_PEPPER` to env" and P1-11 `Employee.pinLookup` depends on it, but 01 §19 did not list it. No module-specific variables existed for out-of-scope modules, so nothing was removed.

---

## Not in Phase 1

Purchasing (12), recipes (13 — except the `PreparedItem` resale queue, see P1-07), bakery production (14), wholesale / field sales (15), attendance / roster / food allowance (16), stock transfers (11), the staff report (17 `GET /reports/staff`), and the mock-only `/dev/*` routes. Their FE screens stay hidden because their features are off; their endpoints are not built (404) or, where a feature gate exists, return `403 FEATURE_NOT_ENABLED`.

## Open questions

1. Prepared-items endpoints (`GET/POST /prepared-items`, `POST /prepared-items/:id/dispose`) belong to full doc 13 and their FE screen is gated by `RECIPES` (OFF in Phase 1). Whether they are exposed in Phase 1 (and under which feature gate) is decided in P1-07; this doc keeps "prepared items" in the location-scope and polling tables only because the resale queue exists.
