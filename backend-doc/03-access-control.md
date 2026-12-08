# 03 — Access Control: Features, Permissions, Roles, Sensitive Actions

> Depends on: `01`, `02`.
> FE sources: `fe-reference/types/saas.ts`, `fe-reference/types/sensitive-actions.ts`, `fe-reference/mocks/context.ts`, `fe-reference/mocks/audit.ts` (`requireVerifiedAction`, `employeePermissions`), `apps/web/src/features/auth/access.ts`, `apps/web/src/app/router.tsx`, `fe-reference/mocks/db/seed.ts` (roles).
> Assumptions: A-001, A-002, A-005, A-212, A-213, A-215, A-216, A-219.

---

## 1. Model

**Access = tenant feature AND user permission.**

- **Features** (`FeatureCode`) — what the _tenant_ has bought/enabled. Checked per endpoint → `403 FEATURE_NOT_ENABLED { feature }`.
- **Permissions** (`Permission`) — what the _signed-in login_ (TenantUser) may do, via roles. Checked per endpoint → `403 FORBIDDEN { permission }`.
- **Sensitive actions** — specific writes that additionally require a **fresh employee PIN verification** for that action + a **reason**. The PIN-holder's permission is what counts (not the logged-in user's) — A-001.
- **Limits** — plan limits (`locations`, `devices`, `users`) enforced on create in settings (`409 CONFLICT { reason: 'LIMIT_REACHED' }`).

Order of checks in a request: authenticate (401) → resolve location (403 LOCATION_NOT_ALLOWED) → feature (403) → permission (403) → DTO validation (400) → load entity (404) → business rules (409) → sensitive action consume (428/403/400) → write.

> _Decision for backend:_ the mock sometimes validates the body before checking a permission. The FE does not depend on the order; use the order above.

---

## 2. Feature codes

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

| Feature              | Unlocks (module docs)                                       |
| -------------------- | ----------------------------------------------------------- |
| `POS_RETAIL`         | POS sale screen (05, 06, 07)                                |
| `POS_RESTAURANT`     | Restaurant order types (dine-in/takeaway/delivery) (07, 08) |
| `KOT`                | Kitchen tickets & board (08)                                |
| `TABLE_MANAGEMENT`   | Tables, transfer (08)                                       |
| `DELIVERY`           | Delivery board, riders (09)                                 |
| `INVENTORY`          | Stock ledger, adjustments, transfers (11)                   |
| `PURCHASING`         | Suppliers, POs, GRNs (12)                                   |
| `RECIPES`            | Ingredients, recipes, prepared items (13)                   |
| `BAKERY_PRODUCTION`  | Production plans/batches (14)                               |
| `WHOLESALE`          | Shops, invoices, collections, prices (15)                   |
| `FIELD_SALES`        | Van selling screen (15)                                     |
| `HR`                 | Employees, roster, cash shifts, staff meals, allowance (16) |
| `ATTENDANCE`         | Clock in/out (16)                                           |
| `ADVANCED_REPORTING` | Reserved (17)                                               |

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

Features and limits are **read-only** from the tenant's side (`GET /settings/features`, see 18) — managed by the platform operator (seed / admin script).

---

## 3. Permissions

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

| Permission                                                 | Feature             |
| ---------------------------------------------------------- | ------------------- |
| `restaurant.table.manage`, `restaurant.table.transfer`     | `TABLE_MANAGEMENT`  |
| `kot.view`, `kot.manage`                                   | `KOT`               |
| `inventory.view`, `inventory.adjust`, `inventory.transfer` | `INVENTORY`         |
| `purchasing.manage`                                        | `PURCHASING`        |
| `production.manage`                                        | `BAKERY_PRODUCTION` |
| `wholesale.manage`, `wholesale.prices`, `wholesale.void`   | `WHOLESALE`         |
| `delivery.manage`, `delivery.deliver`                      | `DELIVERY`          |
| `staff.view`, `staff.manage`                               | `HR`                |

Validation on role save: every permission string must be in `PERMISSIONS` (unknown → 400 `VALIDATION_FAILED`).

### 3.1 FE route gates (for reference — the API must enforce the same)

| Area                   | Feature / permission                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| Dashboard `/`          | `dashboard.view`; `/dashboard/locations` → `report.sales.view`                             |
| POS `/pos`             | `POS_RETAIL` + `pos.sale.create`                                                           |
| Orders `/sales/orders` | `pos.sale.create`                                                                          |
| Tables                 | `TABLE_MANAGEMENT` + `restaurant.table.manage`                                             |
| Kitchen                | `KOT` + `kot.view` (actions `kot.manage`)                                                  |
| Deliveries             | `DELIVERY` + (`delivery.manage` OR `delivery.deliver`)                                     |
| Catalog                | products/categories `catalog.view`; location products, pricing, quick pad `catalog.manage` |
| Customers              | `customer.view`; external shops `WHOLESALE` + `wholesale.manage`                           |
| Inventory              | `INVENTORY` + `inventory.view` / `.transfer` / `.adjust`                                   |
| Purchasing             | `PURCHASING` + `purchasing.manage`                                                         |
| Recipes                | `RECIPES` + `production.manage` (prepared queue: `kot.manage`)                             |
| Bakery                 | `BAKERY_PRODUCTION` + `production.manage`                                                  |
| Wholesale              | `WHOLESALE` (field sales: `FIELD_SALES`) + `wholesale.manage`; prices `wholesale.prices`   |
| Staff                  | (`HR` or `ATTENDANCE`) + (`staff.view` or `staff.manage`)                                  |
| Reports                | `report.sales.view`; audit `report.audit.view`; staff report `HR` + `staff.view`           |
| Settings               | `settings.manage`                                                                          |

Each module doc gives the exact feature/permission per endpoint (some endpoints accept "any of" several permissions — implement `@RequirePermission('a', 'b', { any: true })`).

---

## 4. Roles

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

Role rules (enforced in 18): owner role locked (`ROLE_LOCKED`), role in use can't be deleted (`ROLE_IN_USE`), at least one active login must keep `settings.manage` (`LAST_ADMIN`).

---

## 5. Sensitive actions

### 5.1 Policy table (`SENSITIVE_ACTIONS`)

All 17 actions currently require **PIN = true** and **reason = true**. Copy this table into the backend as a constant (`src/modules/access/sensitive-actions.ts`).

| Action code                  | Required permission (of PIN employee) | Label                  | Stage       | Used by                                    |
| ---------------------------- | ------------------------------------- | ---------------------- | ----------- | ------------------------------------------ |
| `pos.item.quantity.decrease` | `pos.item.cancel`                     | Reduce item quantity   | saved-order | 07 cancel item                             |
| `pos.item.remove`            | `pos.item.cancel`                     | Remove item            | saved-order | 07 cancel item                             |
| `pos.order.cancel`           | `pos.order.void`                      | Cancel order           | saved-order | 07 cancel                                  |
| `pos.discount.apply`         | `pos.discount.apply`                  | Apply discount         | always      | 06 adjustments                             |
| `pos.price.override`         | `pos.price.override`                  | Change price           | always      | 06 adjustments, 05 price matrix (lowering) |
| `pos.charge.manage`          | `pos.charge.manage`                   | Change charges         | always      | 06 adjustments                             |
| `pos.drawer.open`            | `pos.drawer.open`                     | Open cash drawer       | always      | 06 drawer events, 16 cash shift open       |
| `pos.invoice.void`           | `pos.order.void`                      | Void invoice           | paid-order  | 07 void                                    |
| `pos.return`                 | `pos.refund`                          | Process return         | paid-order  | 07 returns                                 |
| `pos.refund`                 | `pos.refund`                          | Refund payment         | paid-order  | 07                                         |
| `restaurant.table.transfer`  | `restaurant.table.transfer`           | Transfer table         | saved-order | 08                                         |
| `inventory.adjust`           | `inventory.adjust`                    | Adjust stock           | always      | 11                                         |
| `production.wastage`         | `production.manage`                   | Write off bakery goods | always      | 14                                         |
| `wholesale.return`           | `wholesale.manage`                    | Accept shop return     | always      | 15                                         |
| `wholesale.void`             | `wholesale.void`                      | Void wholesale invoice | always      | 15                                         |
| `staff.meal`                 | `staff.manage`                        | Approve staff meal     | always      | 16                                         |
| `staff.meal.void`            | `staff.manage`                        | Void staff meal        | always      | 16                                         |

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

`VerifiedAction` is passed to `AuditService.record(..., { verified })`, which stores `employee`, `permission`, `reason` on the audit event (see 04).

`employeePermissions(tenantId, employeeId)`: find the TenantUser with `employeeId`; if none or INACTIVE → empty set; else union of its roles' permissions.

### 5.4 Conditional sensitivity

Some endpoints only require a verification on certain branches (e.g. discount always; charge only when custom/waived/removed; price only when lowered; adjustment void only when it lowers what the customer pays; order line reduction only for saved quantities). Each module doc states the exact condition. When the branch is not sensitive, `verification` may be absent and must be ignored if present (do **not** consume it).

### 5.5 System actions

Some voids are triggered by the system rather than a person (e.g. clearing a sale voids its adjustments): the body carries `system: 'SALE_CLEARED'` instead of a verification — see 06.

---

## 6. NestJS implementation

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

Some permission checks depend on the body or the resource (e.g. wholesale price change, customer payment "pos.drawer.open OR customer.manage", rider vs dispatcher). Do those in the service with `ctx.permissions.has()` and throw the same `FORBIDDEN { permission }`.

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

## 7. Acceptance tests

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
