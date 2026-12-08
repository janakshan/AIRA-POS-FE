# Backend ticket: platform admin console API

> **Status 2026-12-07:** **Fixed, every row** (`e93830a`, `d5616ec`, `7252c31`, `ead1fdd`, `c290563`); checked live with `ADMIN_API_KEY` set on the local backend, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5) (`api/admin-results.json` items 9–10, 20/20): auth (401s, `adms_` token 12 h, `/admin/me`, logout), tenant list / detail / usage, LIMIT_BELOW_USAGE, status rules, EMAIL_IN_USE, VIEWER → 403 `ADMIN_PERMISSION`, admin audit, billing reads, announcements reach the till and withdraw. Codes come in `details.reason` (error `code` is CONFLICT / FORBIDDEN). Billing writes and suspend / block were not tried. Frontend side: ../todo/frontend/FRONTEND_TICKET_SERVER_MODULES_2026-12-07.md.

In real mode the `/admin` console uses the server (since 2026-12-03 there is no demo data in real
mode): list and create tenants today; everything else shows Needs API until the endpoints below exist.
Mock mode still runs the whole console on mock data (MSW).
The mock is the reference implementation: `apps/web/src/mocks/handlers/admin/*.ts`.
Request/response types: `packages/types/src/admin.ts`. Validation rules: `packages/validation/src/admin.ts`.
Rules and edge cases: `docs/ASSUMPTIONS.md` A-320 … A-326.

All paths are under `/api/v1`. Auth: header `X-Admin-Key` carrying either the platform key or an
admin session token. Errors use the usual `{ error: { code, message, details } }` shape;
field errors as `details.fieldErrors` keyed like `limits.locations`, `business.code`, `pin`.

Status: ✅ = exists on the server, ❌ = missing.

## Tenants

|     | Method & path                                    | Body → response                                                                                                                                                 | Permission     |
| --- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| ✅  | `GET /admin/tenants`                             | → `AdminTenantRow[]`, should add `createdAt`, `trialEndsAt`, `suspendedReason`, `health`, `lastActivityAt`, `sales30d`, `_count`                                | tenants.view   |
| ✅  | `POST /admin/tenants?dryRun=`                    | `CreateTenantDto` → created tenant, owner password, device codes                                                                                                | tenants.create |
| ❌  | `GET /admin/tenants/:id`                         | → `AdminTenantDetail` (usage, locations, users with `roleId`/`locationIds`/`lastLoginAt`, devices with `paired`/`lastSeenAt`/`blocked`/`pinLockedUntil`, roles) | tenants.view   |
| ❌  | `PATCH /admin/tenants/:id`                       | `AdminBusinessPatch` → detail                                                                                                                                   | tenants.edit   |
| ❌  | `PATCH /admin/tenants/:id/status`                | `{status, reason?, trialEndsAt?}` → detail. SUSPENDED needs reason; TRIAL needs future date                                                                     | tenants.status |
| ❌  | `PUT /admin/tenants/:id/features`                | `{features[]}` → detail. Keep ATTENDANCE/ADVANCED_REPORTING                                                                                                     | tenants.plan   |
| ❌  | `PUT /admin/tenants/:id/limits`                  | `{locations, devices, users}` → detail. 409 + fieldErrors when below usage                                                                                      | tenants.plan   |
| ❌  | `GET /admin/tenants/:id/usage?days=30`           | → `AdminTenantUsage`                                                                                                                                            | tenants.view   |
| ❌  | `POST /admin/tenants/:id/locations`              | `TenantLocationDto` → detail. 409 LIMIT_REACHED                                                                                                                 | tenants.edit   |
| ❌  | `PATCH /admin/tenants/:id/locations/:locationId` | `AdminLocationPatch` → detail. 409 LAST_LOCATION                                                                                                                | tenants.edit   |

## Users and sessions

|     | Method & path                                  | Body → response                                                                                             | Permission      |
| --- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------- |
| ❌  | `POST /admin/tenants/:id/users`                | `AdminUserInput` → `{email, password?}` (generated password once). 409 on email / PIN in use, LIMIT_REACHED | users.manage    |
| ❌  | `PATCH /admin/tenants/:id/users/:tuId`         | `{roleId?, locationIds?, status?}` → detail. 409 OWNER_REQUIRED for the owner                               | users.manage    |
| ❌  | `POST …/users/:tuId/reset-password`            | → `{email, password}`; also revokes sessions                                                                | users.manage    |
| ❌  | `POST …/users/:tuId/reset-pin`                 | → `{pin}` unique within the tenant                                                                          | users.manage    |
| ❌  | `POST …/users/:tuId/sign-out`                  | revoke all sessions (refresh tokens + access tokens issued before now)                                      | users.manage    |
| ❌  | `POST …/users/:tuId/make-owner`                | → detail; old owner → MANAGER                                                                               | users.manage    |
| ❌  | `POST /admin/tenants/:id/sign-out-all`         | revoke every session of the tenant                                                                          | users.manage    |
| ❌  | `POST /admin/tenants/:id/owner/reset-password` | → `{email, password}`                                                                                       | users.manage    |
| ❌  | `POST /admin/tenants/:id/support-session`      | `{tenantUserId, reason, minutes≤60}` → `{accessToken, expiresAt, user, tenant}`; not refreshable, audited   | support.session |

Tenant-side effects: a suspended tenant's logins and requests get 403/401 with
`details.reason = TENANT_SUSPENDED`; revoked sessions 401 `SESSION_REVOKED`; a blocked device 403
`DEVICE_BLOCKED` on any request carrying its `X-Device-Id`.

## Devices

|     | Method & path                             | Body → response                                                       | Permission     |
| --- | ----------------------------------------- | --------------------------------------------------------------------- | -------------- |
| ❌  | `POST /admin/tenants/:id/devices`         | `{name, type, locationId}` → `{id, …, activationCode}`. LIMIT_REACHED | devices.manage |
| ❌  | `PATCH …/devices/:deviceId`               | `{name?, locationId?, blocked?}` → detail                             | devices.manage |
| ❌  | `POST …/devices/:deviceId/code`           | → `{activationCode}`; device unpaired                                 | devices.manage |
| ❌  | `POST …/devices/:deviceId/unpair`         | → detail                                                              | devices.manage |
| ❌  | `POST …/devices/:deviceId/clear-pin-lock` | → detail                                                              | devices.manage |

## Announcements

|     | Method & path                          | Body → response                                               | Permission           |
| --- | -------------------------------------- | ------------------------------------------------------------- | -------------------- |
| ❌  | `GET /admin/announcements`             | → `Announcement[]` newest first                               | tenants.view         |
| ❌  | `POST /admin/announcements`            | `{title, body, level, tenantIds[] (empty = all), expiresAt?}` | announcements.manage |
| ❌  | `DELETE /admin/announcements/:id`      | sets `withdrawnAt`                                            | announcements.manage |
| ❌  | `GET /me/announcements` (tenant token) | → live `TenantAnnouncement[]` for the caller's tenant         | any tenant user      |

## Billing

|     | Method & path                                                     | Body → response                                                                                                       | Permission                    |
| --- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| ❌  | `GET /admin/plans`, `POST /admin/plans`, `PATCH /admin/plans/:id` | `AdminPlan`                                                                                                           | billing.view / billing.manage |
| ❌  | `GET/PUT /admin/tenants/:id/subscription`                         | `{planId, graceDays, autoSuspend}` → `AdminSubscription`; applying a plan sets features + limits (409 PLAN_TOO_SMALL) | billing.view / billing.manage |
| ❌  | `GET /admin/invoices?status=&tenantId=`                           | → `AdminInvoice[]` (status derived: DUE / OVERDUE / PAID / VOID)                                                      | billing.view                  |
| ❌  | `POST /admin/tenants/:id/invoices`                                | issue now → invoice                                                                                                   | billing.manage                |
| ❌  | `POST /admin/invoices/:id/pay`                                    | `{method, reference?, reactivate?}`                                                                                   | billing.manage                |
| ❌  | `POST /admin/invoices/:id/void`                                   | `{reason}`                                                                                                            | billing.manage                |
| ❌  | `GET /admin/billing/summary`                                      | → `{currency, mrr, dueAmount, overdueAmount, overdueTenants}`                                                         | billing.view                  |
| ❌  | daily job                                                         | issue monthly invoices; suspend when overdue past `graceDays` and `autoSuspend`                                       | —                             |

## Admin accounts and audit

|     | Method & path                                                                                | Body → response                                        | Permission    |
| --- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------- |
| ❌  | `POST /admin/auth/login`                                                                     | `{email, password}` → `{token, admin}`                 | public        |
| ❌  | `GET /admin/me`                                                                              | → `PlatformAdmin`                                      | any admin     |
| ❌  | `GET/POST /admin/admins`, `PATCH /admin/admins/:id`, `POST /admin/admins/:id/reset-password` | keep ≥ 1 active SUPER_ADMIN (409 LAST_SUPER_ADMIN)     | admins.manage |
| ❌  | `GET /admin/audit?tenantId=&limit=`                                                          | → `AdminAuditEvent[]` newest first, actor = admin name | tenants.view  |

Role permissions: `ADMIN_ROLE_PERMISSIONS` in `packages/types/src/admin.ts`.
