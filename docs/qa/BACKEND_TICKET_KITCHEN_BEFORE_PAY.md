# Backend ticket: per-location "send dine-in to the kitchen before payment"

|                |                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Frontend ref   | A-328 (`docs/ASSUMPTIONS.md`); FE done, capability `kitchenBeforePay` (`src/lib/integration.ts`) |
| Priority       | Medium: the rule is enforced already (default on); only switching it off needs this              |
| Raised         | 2026-11-27                                                                                       |
| Status         | **Open**                                                                                         |
| Server checked | `pos_backend` `40e62b9` (`PosSettings`, `PosSettingsDto`, `pos-config.service.ts`)               |

## Requirement (from the client)

At a restaurant, a dine-in order must reach the kitchen (KOT printed / order saved to its table)
before the cashier can take payment, so nothing is paid for that the kitchen never saw. Some
locations (pay-at-counter cafés) take payment first, so it must be a **per-location** setting,
**on by default**.

The till enforces it: while a dine-in sale has items for a kitchen station that haven't been sent,
CASH / Pay is off. The backend only needs to store the switch.

## Changes asked for

1. `prisma/schema.prisma`, `model PosSettings`:

   ```prisma
   kitchenBeforePay Boolean @default(true)
   ```

   plus a migration (existing rows get `true`).

2. `src/modules/pos-config/dto/pos-settings.dto.ts`: accept it (optional, `@IsBoolean()`).
   Today `forbidNonWhitelisted` rejects the field with 400, so the frontend doesn't send it.

3. `src/modules/pos-config/pos-config.service.ts`:
   - `upsertPosSettings`: `if (dto.kitchenBeforePay !== undefined) updateData.kitchenBeforePay = …`,
     and `kitchenBeforePay: dto.kitchenBeforePay ?? true` in the `create` branch.
   - `getPosSettings`: add `kitchenBeforePay: true` to the defaults returned when no row exists.

4. Return it from `GET` and `PUT /pos-config/settings/{locationId}` (comes with the column).

5. Audit: include it in the settings change before/after like the other fields, if that update is
   audited.

Optional (not needed by the FE now): `POST /orders/{id}/payments` could refuse payment of a
`DINE_IN` order with unsent kitchen items when the location's switch is on, so a stale or modified
client can't bypass it.

## What the frontend does until then (BE-GAP)

- Real mode never sends the field (`savePos` in `packages/api-client/src/real/settings.ts` lists
  fields explicitly) and reads it as absent, which means **on**.
- Settings → Locations → edit shows the checkbox disabled with a "Needs API" badge (hidden when
  "Show only connected" is on).

## Frontend follow-up once deployed

- `packages/api-client/src/real/settings.ts`: add `kitchenBeforePay` to `savePos` and to the
  `pos` mapping in `toLocation`.
- `apps/web/src/lib/integration.ts`: remove the `kitchenBeforePay` capability (type, list and
  `CAPABILITY_ENDPOINTS`) so the checkbox is live.
- Update A-328 in `docs/ASSUMPTIONS.md`.
