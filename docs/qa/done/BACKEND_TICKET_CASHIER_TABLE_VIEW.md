# Backend ticket: built-in Cashier role can't list tables (`restaurant.table.view` missing)

|                |                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Frontend ref   | `packages/api-client/src/real/permissions.ts` (`IMPLIED['pos.sale.create']`)                                                               |
| Priority       | High: cashiers can't use "Add to Table" on the POS (dine-in orders)                                                                        |
| Raised         | 2026-11-27                                                                                                                                 |
| Status         | **Fixed** — verified 2026-11-27 on the deployed site: `rol_CASHIER_T1` has `restaurant.table.view`, `GET /tables` as a cashier returns 200 |
| Server checked | EC2 test server (ap-southeast-1) and `pos_backend` `40e62b9`                                                                               |

## Problem

On the POS, **Add to Table** opens the tables dialog, which calls `GET /tables`. The endpoint
requires `restaurant.table.view` (`src/modules/restaurant/restaurant.controller.ts:44-46`):

```ts
@Get('tables')
@RequireFeature('TABLE_MANAGEMENT')
@RequirePermission('restaurant.table.view')
```

The seeded **Cashier** roles don't have that permission (`prisma/seed.ts`):

- `rol_CASHIER_T1` (ten_01PILOT): `pos.sale.create, pos.drawer.open, dashboard.view, catalog.view,
customer.view, customer.manage, inventory.view, delivery.manage, pos.shift.view, pos.sale.view`
- `rol_CASHIER_T2` (ten_02GROCERY): `pos.sale.create, pos.drawer.open, dashboard.view, catalog.view,
inventory.view, pos.sale.view`

So every user on Cashier gets `403 FORBIDDEN` (`details.permission: restaurant.table.view`), and
the dialog shows "You don't have permission to do that."

The roles are `locked: true`, so the tenant can't fix this from Settings → Roles:
`PATCH /settings/roles/rol_CASHIER_T1` returns `409 CONFLICT` / `ROLE_LOCKED`. The change has to be
made on the backend.

Roles **copied** from Cashier inherit the gap as well. The frontend now adds
`restaurant.table.view` whenever it saves a role that has `pos.sale.create`, so copies are fixed
on their next save. It can't do that for locked roles.

## Repro (curl)

```bash
API=http://ec2-18-138-101-73.ap-southeast-1.compute.amazonaws.com:8080/api/v1
# vageesan@penizula.demo is on rol_CASHIER_T1
T=$(curl -s -X POST $API/auth/login -H 'content-type: application/json' \
  -d '{"email":"vageesan@penizula.demo","password":"demo1234"}' | jq -r '.accessToken')

curl -s $API/tables -H "authorization: Bearer $T" -H 'x-location-id: loc_MAIN'
# → {"error":{"code":"FORBIDDEN","message":"Insufficient permissions",
#     "details":{"permission":"restaurant.table.view"}}}
# expected: 200 with the location's tables
```

Users on `rol_CASHIER_T1` on the test server today: `vageesan@penizula.demo`, `qa-esol3@pilot.demo`.

## Fix

1. **Seed:** add `'restaurant.table.view'` to both Cashier roles in `prisma/seed.ts`:

   ```ts
   {
     id: 'rol_CASHIER_T1', tenantId: 'ten_01PILOT', code: 'CASHIER', name: 'Cashier', locked: true,
     permissions: ['pos.sale.create','pos.drawer.open','dashboard.view','catalog.view','customer.view',
                   'customer.manage','inventory.view','delivery.manage','pos.shift.view','pos.sale.view',
                   'restaurant.table.view'],
   },
   …
   {
     id: 'rol_CASHIER_T2', tenantId: 'ten_02GROCERY', code: 'CASHIER', name: 'Cashier', locked: true,
     permissions: ['pos.sale.create','pos.drawer.open','dashboard.view','catalog.view','inventory.view',
                   'pos.sale.view','restaurant.table.view'],
   },
   ```

   The seed's `role.upsert` already writes `permissions` on update, so re-running the seed updates
   existing databases.

2. **Existing databases without a reseed** (test server, and any tenant whose locked CASHIER role
   was created from this template), as a one-off migration:

   ```sql
   UPDATE "Role"
   SET permissions = array_append(permissions, 'restaurant.table.view')
   WHERE code = 'CASHIER' AND locked = true
     AND NOT ('restaurant.table.view' = ANY(permissions));
   ```

   (Adjust the table / column names if the Prisma model maps them differently.)

3. **Optional:** if new tenants get their default roles from a template other than `seed.ts`
   (tenant onboarding), add the permission there too.

Only listing tables is affected. The other table steps in `restaurant.controller.ts` (send to
kitchen, bill, release) already require only `pos.sale.create`. Moving a table (`transfer-table`) stays a `restaurant.table.manage`
action, and cashiers don't need it.

## Verify

- `GET /settings/roles` → `rol_CASHIER_T1` and `rol_CASHIER_T2` include `restaurant.table.view`.
- The curl above returns `200`.
- POS (logged in as a Cashier user) → Add to Table → the table list loads.
