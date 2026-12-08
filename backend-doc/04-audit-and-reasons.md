# 04 — Audit Log & Reasons

> Depends on: `01`, `02`, `03`.
> FE sources: `fe-reference/types/audit.ts`, `fe-reference/validation/reason.ts`, `fe-reference/mocks/audit.ts` (`recordAudit`), `fe-reference/mocks/handlers/audit.ts`, seed reasons in `fe-reference/mocks/db/seed.ts`.
> Assumptions: A-003, A-004, A-216, A-219. Screens: REP-006 (audit report), every PIN/reason dialog.

---

## 1. Purpose & scope

- **Audit log**: an append-only, tenant-wide history of every write (who, which device/location, before/after, and for sensitive actions the approving employee + reason). Never edited or deleted. Read on the audit report and on entity history panels.
- **Reasons**: tenant-configured reason list offered in the reason dialog for sensitive actions, filtered per action (`appliesTo`).

## 2. Feature gate & permissions

| Endpoint            | Feature | Permission          |
| ------------------- | ------- | ------------------- |
| `GET /reasons`      | —       | any signed-in user  |
| `GET /audit-events` | —       | `report.audit.view` |

(`GET /employees`, used for audit filters, is in `02` §5.9.)

## 3. Data model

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

## 4. `AuditService.record(tx, ctx, event)`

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

## 5. Endpoints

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
| `page`, `pageSize` | int           | see 01 §9                                                                                                                  |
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

## 6. Reason validation (used by `SensitiveActionService`, 03 §5.3)

- `reasonCode` must exist for the tenant and apply to the action (empty `appliesTo` = all) → else 400 `fieldErrors.reasonCode = 'validation.reasonRequired'`.
- If `requiresComment` (code `OTHER`), `reasonComment.trim().length >= 3` → else 400 `fieldErrors.reasonComment = 'validation.commentRequired'`.
- `reasonComment` max 500 chars (`validation.commentMax`).

## 7. Default reasons (seed for every tenant)

Groups: ITEM = `pos.item.quantity.decrease, pos.item.remove, pos.order.cancel`; RETURN = `pos.return, pos.refund`; VOID = `pos.invoice.void, wholesale.void`; BAKE = `production.wastage`; WHO = `wholesale.return`; MEAL_VOID = `staff.meal.void`.

| Code                | Label                           | appliesTo                                                 |
| ------------------- | ------------------------------- | --------------------------------------------------------- |
| CUSTOMER_CHANGED    | Customer changed order          | ITEM, RETURN, VOID                                        |
| CUSTOMER_RETURNED   | Customer returned item          | RETURN                                                    |
| WRONG_ITEM_SOLD     | Wrong item sold                 | RETURN, VOID                                              |
| PAYMENT_ERROR       | Payment error                   | VOID, pos.refund                                          |
| DUPLICATE_SALE      | Duplicate sale                  | VOID, pos.order.cancel                                    |
| CUSTOMER_REQUEST    | Customer request                | restaurant.table.transfer                                 |
| CUSTOMER_CANCELLED  | Customer cancelled item         | ITEM                                                      |
| WRONG_ITEM          | Wrong item entered              | ITEM, RETURN, MEAL_VOID                                   |
| WRONG_QTY           | Wrong quantity entered          | ITEM                                                      |
| KITCHEN_MISTAKE     | Kitchen mistake                 | ITEM, pos.discount.apply                                  |
| UNAVAILABLE         | Product unavailable             | ITEM                                                      |
| DAMAGED             | Damaged item                    | RETURN, inventory.adjust, pos.discount.apply, BAKE, WHO   |
| STOCK_COUNT         | Stock count difference          | inventory.adjust                                          |
| EXPIRED             | Expired                         | inventory.adjust, BAKE, WHO                               |
| SPOILED             | Spoiled / not fit to sell       | inventory.adjust, BAKE, WHO                               |
| UNSOLD              | Unsold, taken back              | WHO                                                       |
| BURNT               | Burnt / over-baked              | BAKE                                                      |
| UNDERBAKED          | Under-baked                     | BAKE                                                      |
| MISSHAPEN           | Misshapen / not fit to sell     | BAKE                                                      |
| FOUND               | Found in store / miscount       | inventory.adjust                                          |
| STAFF_MEAL          | Staff meal                      | inventory.adjust, staff.meal                              |
| MEAL_BREAK          | Meal on shift                   | staff.meal                                                |
| COMPLAINT           | Customer complaint              | pos.discount.apply, pos.charge.manage, RETURN             |
| LOYAL_CUSTOMER      | Loyal customer                  | pos.discount.apply                                        |
| PRICE_CORRECTION    | Price correction                | pos.price.override, pos.charge.manage, pos.discount.apply |
| DUPLICATE           | Duplicate entry                 | ITEM, pos.charge.manage, MEAL_VOID                        |
| WRONG_EMPLOYEE      | Recorded for the wrong employee | MEAL_VOID                                                 |
| CHANGE_FOR_CUSTOMER | Change for customer             | pos.drawer.open                                           |
| CASH_PICKUP         | Cash pickup                     | pos.drawer.open                                           |
| SHIFT_COUNT         | Shift count                     | pos.drawer.open                                           |
| MANAGER_INSTRUCTION | Manager instruction             | _(all)_                                                   |
| OTHER               | Other (`requiresComment: true`) | _(all)_                                                   |

## 8. Acceptance tests

1. `GET /reasons?action=pos.drawer.open` → contains CHANGE_FOR_CUSTOMER, CASH_PICKUP, SHIFT_COUNT, MANAGER_INSTRUCTION, OTHER; does not contain STOCK_COUNT.
2. `GET /reasons` (no action) → all 32.
3. Cashier (no `report.audit.view`) → `GET /audit-events` → 403.
4. After a PIN-approved discount, `GET /audit-events?sensitive=true` newest item has `employee`, `permission: 'pos.discount.apply'`, `reason.code`.
5. `actionPrefix=catalog.` returns only catalog events; `search` matches a product name in `entityLabel`.
6. Events from tenant T002 never appear for T001.
7. Renaming a location does not change `locationName` on old events.

## 9. Implementation notes

```
src/modules/audit/
  audit.module.ts (global)  audit.service.ts  audit.controller.ts (GET /audit-events)
  reasons.controller.ts (GET /reasons)  reasons.service.ts
  dto/audit-list-query.dto.ts
```

`AuditService` is exported globally and injected by every module. Keep `record()` free of business logic.
