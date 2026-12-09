# Frontend ticket OFFLINE-01: till-made ids, the "Offline selling" setting, till codes and last numbers

> **Status:** Done (2026-12-09).

|            |                                                                                                                                                     |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side       | **Frontend**                                                                                                                                        |
| Priority   | P2: groundwork for offline selling                                                                                                                  |
| Raised     | 2026-12-08                                                                                                                                          |
| Plan       | `docs/OFFLINE_MASTER_PLAN.md` §6, §7.1, §10.2, §10.3; decisions D4, D12, D16                                                                        |
| Depends on | BACKEND_TICKET_OFFLINE_01_IDS_TIMES_NUMBERING                                                                                                       |
| Code       | `packages/utils/src/ids.ts:4`; `apps/web/src/features/settings/pages/devices-page.tsx`; `packages/types/src/identity.ts:154-164`, `settings.ts:206` |

## Why

Offline, the till must make ids and numbers itself: an order, its lines, payments, adjustments, KOTs and returns need
ids before the server has seen them, and a bill needs its number before it is printed. The owner also needs a way to
turn offline selling on for a shop and to say which computer is the offline till.

## Current code

- `newId(prefix?)` (`packages/utils/src/ids.ts:4`) already wraps `ulid`; used only for draft line ids.
- `Device` (`packages/types/src/identity.ts:154-164`): `name`, `type`, `isActive`, `uiMode`; no till code.
- Devices page (`devices-page.tsx`) has "Use here" (`:113-115`); the activation code is simulated
  (`packages/types/src/settings.ts:206`).
- Order numbers are passed through unchanged (`real/mappers/order.ts`); nothing parses them, so a new format needs no
  display change.

## Change

1. **Ids** (`packages/utils/src/ids.ts`): export `ID_PREFIX` with the server prefixes (`ord`, `ln`, `pay`, `adj`, `cus`,
   `kot`, `ki`, `rtn`, `rtl`, `cpay`, `sft`, `sfe`, `del`) and `tillId(kind)` = `newId(ID_PREFIX[kind])`. Unit test:
   format `prefix_` + 26-char ULID, time-ordered.
2. **Send ids** (`packages/api-client/src/real/orders.ts`, `customers.ts`, `staff.ts`): when the backend declares
   support (capability `clientIds`), create calls send `id` (order, lines, payments, customer, customer payment, shift,
   cash events). Without it, send nothing (today's behaviour).
3. **Tenant setting "Offline selling"**: types (`TenantSettings.offlineSelling: boolean`), real adapter, mock answer,
   and a switch on the Features or Business settings page (owner only). Off by default.
4. **Device fields**: `Device.tillCode: string | null`, `Device.offlineTill: boolean`. Settings → Devices: till code
   field (2 characters, unique per location, validated with a shared Zod schema in `@rbp/validation`), "Offline till"
   switch shown only when the tenant has "Offline selling" on, and a warning when a location has none.
5. **Last numbers**: a small store `features/offline/store/numbers.ts` keeps, per device and scope (`ORDER`, `KOT`,
   `RETURN`, `CUSTOMER_PAYMENT`, `CASH_SHIFT`), the last number seen in a server answer. It moves to IndexedDB in
   OFFLINE-04; localStorage until then. `nextNumber(scope)` formats `{LOC}-{TILL}-{000000}` (KOT `KOT-…`, return `RTN-…`,
   customer payment `PAY-…`).
6. `src/lib/integration.ts`: capabilities `clientIds`, `offlineSelling`, `tillCodes` with their endpoints, until the
   backend ships.
7. i18n: new strings in `locales/{en,ta,si}/settings.json`.

## Tests

- `ids.test.ts`: every prefix, uniqueness over 10,000 ids, sort order = creation order.
- `numbers.test.ts`: per-scope formats, +1 after the last seen, never goes back when a lower number arrives.
- Devices page test: the till code is validated, the switch is hidden when the tenant setting is off.
- `real-api.test.ts`: `id` sent only with the capability on.
- `locale-parity.test.ts` passes.

## How to verify

Mock mode: turn "Offline selling" on, give the device till code `01`, mark it as offline till; sell once and see the
number `MAIN-01-000001` on the receipt (mock). Real mode after the backend ticket: the same on the Dev tenant.

## Status

Built on `feat/offline-selling` (2026-12-08):

- Done: tenant setting "Offline selling" (Settings → Business), device till code + offline till (Settings → Devices),
  types, validation, mock answers, capability `offlineSelling`; per-till numbering in the mock when the tenant has it on;
  last numbers kept by the offline engine (`mergeNumbers`, never goes back).
- Done differently: ids are made with the existing `newId(prefix)`; no separate `ID_PREFIX` export.
- Open (needs BACKEND_TICKET_OFFLINE_01/03): the real adapter sending till-made ids on online calls, and the real
  adapter fields for `tillCode` / `offlineTill` / `offlineSelling` (gated by `offlineSelling` until then).

## Re-check 2026-12-09 (offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: per-till numbers MAIN-93/94/96/97/98/99-xxxxxx work offline and online; business switch and device till fields work through **Edit**. Remaining: (1) **Add device drops till code / Offline till** → FRONTEND_TICKET_OFFLINE_14; (2) online creates still send no till-made ids (item 2, or record a decision to drop it); (3) the Offline selling switch isn't owner-only on the client; (4) no warning when a location has no offline till; (5) unit test for the settings mapping; (6) duplicate numbers after an online sale → FRONTEND_TICKET_OFFLINE_10.

## Fixed 2026-12-09 (verified)

All six remaining items from the re-check are closed:

1. Add device keeps till code / Offline till: FRONTEND_TICKET_OFFLINE_14 (done).
2. Till-made ids online: **offline tills only** (A-431). Order, line and payment ids made on the till; reused when a
   hung sale is finished offline; sent once more without ids when the server refuses them (`invalid_client_id`).
   Unit: `e2e-fixes.test.ts` "OFFLINE_01 #2" (5 tests), `real-api.test.ts` "OFFLINE-01: sends the order, line and
   payment ids". Live (local server, till 93): same id twice → same order back (200); line and payment ids kept;
   9-day-old id → 422 `invalid_client_id`. e2e `10-sell` passes on the new build.
3. "Offline selling" switch and threshold owner-only on the client (greyed out with "Only the owner can change
   this."); the server also refuses with `OWNER_ONLY`.
4. Settings → Devices warns when a location that sells (an active POS terminal or tablet) has no active offline till
   (`features/settings/lib/offline-tills.ts`, 4 tests).
5. Settings mapping unit test: `real-api.test.ts` "OFFLINE-01: reads and saves Offline selling …".
6. Duplicate numbers: FRONTEND_TICKET_OFFLINE_10 (done).

Not done, by design: customers, shifts, returns and adjustments still get server ids when made online.
