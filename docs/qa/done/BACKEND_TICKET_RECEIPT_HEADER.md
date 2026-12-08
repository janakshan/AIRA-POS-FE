# Backend ticket: receipt header — business type line and "print location name" switch

|                |                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-319 (`docs/ASSUMPTIONS.md`); FE done, stored via a BE-GAP workaround (see below)                                                                                        |
| Priority       | Medium: client wants their receipt header in their own format                                                                                                             |
| Raised         | 2026-11-27                                                                                                                                                                |
| Status         | **Fixed** — verified 2026-11-27: `tagline` / `receiptShowsLocation` on GET/PATCH `/settings/business` and `/me`, 61 chars → 400, `""` clears; FE now uses the real fields |
| Server checked | `pos_backend` `40e62b9` (`Tenant`, `UpdateBusinessDto`, `AuthService` `/me`)                                                                                              |

## Requirement (from the client)

The receipt header should read:

```
Vinmeen                  ← business name (Tenant.name, exists)
Restaurant and Bakery    ← business type (NEW)
87 Main Street           ← location address, line 1 (Location.address, exists)
Nelliyady                ← location address, line 2
Tel: 0212261051, …       ← Tenant.phone (exists)
```

The location name ("Main Restaurant") is no longer printed by default; a business setting turns it
back on for businesses that want the branch on the receipt.

## Changes asked for

1. `prisma/schema.prisma`, `model Tenant`:

   ```prisma
   tagline              String?             // business type under the name on receipts, max 60
   receiptShowsLocation Boolean @default(false)
   ```

2. `src/modules/settings/dto/update-business.dto.ts`: accept both (optional; `tagline` `@IsString()
@MaxLength(60)`, empty string clears it; `receiptShowsLocation` `@IsBoolean()`), and set them in
   `settings.service.ts` next to `phone` / `taxRegNo`.
3. Return both from `GET /settings/business` and `PATCH /settings/business`.
4. Return both on `/me` → `tenant` (`auth.service.ts`, next to `phone` / `taxRegNo`), since tills
   build the receipt from `/me` (BE-GAP B13: no receipt preview endpoint).
5. Keep newlines in `Location.address` (it does today; please don't trim them). The frontend now
   edits it as a multi-line box and prints one line per line.
6. Audit: include both in the `settings.business.update` before/after, like the other fields.

## What the frontend does until then (BE-GAP)

`UpdateBusinessDto.customerDisplay` is a free object (`@IsObject`), so the frontend stores the two
values there under reserved keys and strips them out on read
(`packages/api-client/src/real/mappers/business.ts`):

```json
"customerDisplay": { "enabled": true, "…": true,
  "__tagline": "Restaurant and Bakery", "__receiptLocationName": false }
```

## Migration / follow-up

- Optional data migration: copy `customerDisplay.__tagline` / `__receiptLocationName` into the new
  columns and remove the keys.
- Frontend follow-up once deployed: read and write the real fields in `real/settings.ts` and
  `real/identity.ts` (`toMe`), and drop `mappers/business.ts`.
