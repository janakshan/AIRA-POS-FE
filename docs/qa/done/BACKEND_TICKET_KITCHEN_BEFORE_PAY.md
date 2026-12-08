# Backend ticket: per-location "send dine-in to the kitchen before payment"

|                |                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Frontend ref   | A-328 (`docs/ASSUMPTIONS.md`); FE done, capability `kitchenBeforePay` (`src/lib/integration.ts`) |
| Priority       | Medium: the rule is enforced already (default on); only switching it off needs this              |
| Raised         | 2026-11-27                                                                                       |
| Status         | **Fixed** — server verified 2026-11-28 in the Dev tenant; frontend switch connected the same day |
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

## Retest 2026-11-28 (Pilot, `loc_MAIN`, raw HTTP)

All passed: `GET` returns the field; switch on → unsent dine-in payment `409 CONFLICT`
`KITCHEN_NOT_SENT` with `items[]` (no payment, no KOT); sent then paid → OK; counter-only dine-in →
OK; `PUT false` saved without touching other fields; switch off → unsent dine-in pays (no KOT).
The switch was set back to `true`.

## Follow-up (low priority): `kitchenBeforePay` isn't validated as a boolean

`PUT /pos-config/settings/{locationId}` accepts any value for `kitchenBeforePay` and converts it,
while number fields are validated (`maxDiscountBps: "abc"` → `400`):

| Sent            | Response                                  | Stored    |
| --------------- | ----------------------------------------- | --------- |
| `"false"`       | 200                                       | `true`    |
| `"no"`, `"abc"` | 200                                       | `true`    |
| `0`             | 200                                       | `false`   |
| `null`          | **500** `INTERNAL_ERROR` (ref `XAA14NZ4`) | unchanged |

Probably implicit conversion (`Boolean("false") === true`) runs before `@IsBoolean()`. Expected: only
JSON `true` / `false` accepted, anything else → `400 VALIDATION_ERROR` with
`details.fieldErrors.kitchenBeforePay`. The frontend always sends a real boolean, so the app isn't
affected; other clients could turn the switch the wrong way without an error.

## Frontend follow-up once deployed (done 2026-11-28)

- `packages/api-client/src/real/settings.ts`: add `kitchenBeforePay` to `savePos` and to the
  `pos` mapping in `toLocation`.
- `apps/web/src/lib/integration.ts`: remove the `kitchenBeforePay` capability (type, list and
  `CAPABILITY_ENDPOINTS`) so the checkbox is live.
- Update A-328 in `docs/ASSUMPTIONS.md`.
