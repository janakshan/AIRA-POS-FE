# Backend ticket: Quick Pad layout for a location is never updated (`PUT /catalog/quick-pad/{locationId}`)

|                |                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | BE-GAP B20 (`packages/api-client/src/real/catalog.ts`, `quickPad.update`)                                                    |
| Priority       | High: Quick Pad Setup (CAT-007) can't save for "All devices"                                                                 |
| Raised         | 2026-11-24                                                                                                                   |
| Status         | **Fixed on the server** — verified 2026-11-28 in the Dev tenant (BACKEND_RETEST_2026-11-28.md); frontend integration pending |
| Server checked | EC2 test server and `pos_backend` `40e62b9`                                                                                  |

## Problem

Saving the location-wide layout (no `deviceId`) returns 200 with the new order, but nothing changes:
the next `GET /catalog/quick-pad/{locationId}` returns the old layout. Each save adds another row.

`catalog.service.ts`:

- `upsertQuickPadLayout` looks the row up with
  `tenantId_locationId_deviceId: { …, deviceId: deviceId ?? '' }`. The stored location layout has
  `deviceId = NULL`, and `''` never matches `NULL`, so the upsert always goes to `create`. The
  `@@unique([tenantId, locationId, deviceId])` index doesn't stop it, because Postgres treats NULLs
  as distinct.
- `getQuickPadLayout` uses `findFirst({ where: { locationId, deviceId: null } })` with no `orderBy`,
  so it returns the first (oldest) of those rows.

Per-device layouts (`deviceId` set) are not affected.

The frontend now reads the layout back after a save and shows an error instead of "Saved" when the
server returns a different row.

## Repro (curl)

```bash
API=http://ec2-54-235-158-156.compute-1.amazonaws.com:8080/api/v1
T=$(curl -s -X POST $API/auth/login -H 'content-type: application/json' \
  -d '{"email":"owner@pilot.demo","password":"demo1234"}' | jq -r '.accessToken // .data.accessToken')

curl -s $API/catalog/quick-pad/loc_MAIN -H "authorization: Bearer $T" | jq '{id, updatedAt}'
# → qpl_01M7282RP94EZGCR2DJKVY8R3G, 2026-11-10T08:09:36.202Z

curl -s -X PUT $API/catalog/quick-pad/loc_MAIN -H "authorization: Bearer $T" \
  -H 'content-type: application/json' \
  -d '{"categoryOrder":["cat_RICE","cat_KOTTU"],"categoryColors":{},"productOrder":{}}' | jq '{id, updatedAt}'
# → a NEW id (e.g. qpl_01M853X22RVV8SKF353FPTT8VA), updatedAt now

curl -s $API/catalog/quick-pad/loc_MAIN -H "authorization: Bearer $T" | jq '{id, updatedAt}'
# → still qpl_01M7282…, 2026-11-10 (expected: the row just saved)
```

## Suggested fix

Don't use the compound unique key when `deviceId` is null:

```ts
async upsertQuickPadLayout(ctx: RequestContext, locationId: string, dto: QuickPadDto) {
  const deviceId = dto.deviceId ?? null;
  const data = {
    categoryOrder: dto.categoryOrder as Prisma.InputJsonValue,
    categoryColors: dto.categoryColors as Prisma.InputJsonValue,
    productOrder: dto.productOrder as Prisma.InputJsonValue,
  };
  const existing = await this.prisma.raw.quickPadLayout.findFirst({
    where: { tenantId: ctx.tenantId, locationId, deviceId },
    orderBy: { updatedAt: 'desc' },
  });
  if (existing) {
    return this.prisma.raw.quickPadLayout.update({ where: { id: existing.id }, data });
  }
  return this.prisma.raw.quickPadLayout.create({
    data: { id: generateId('QuickPadLayout'), tenantId: ctx.tenantId, locationId, deviceId, ...data },
  });
}
```

Also add `orderBy: { updatedAt: 'desc' }` to `getQuickPadLayout`, so the latest save wins on data that
already has duplicates. Then delete the older duplicate rows. On the test server, `loc_MAIN` has at
least two (`qpl_01M7282…` and `qpl_01M853X…`). A partial unique index (`… WHERE "deviceId" IS NULL`)
would stop new duplicates.
