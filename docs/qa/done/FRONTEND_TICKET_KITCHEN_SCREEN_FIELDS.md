# Frontend ticket: the Kitchen screen switch and wait times don't save any more (real fields on the server)

|          |                                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend** (`real/` adapter). The server is done: ../../done/BACKEND_TICKET_KITCHEN_SCREEN.md (`pos_backend` `3d49fbc`, release `2c0b5e5`).                                         |
| Priority | **P1**: since the 2026-12-07 backend release, changing the switch or a wait time in Business settings looks saved but isn't. Turning the kitchen screen on is impossible in real mode |
| Raised   | 2026-12-07, release test (`qa/release-2026-12-07`, 50-kitchen); handover item 5 (FRONTEND_HANDOVER_2026-12-07.md)                                                                     |
| Code     | `packages/api-client/src/real/settings.ts:315-320` (save), `real/mappers/business.ts:14-18, 51-72` (read, `KITCHEN_SCREEN_KEY` / `WAIT_TIMES_KEY`)                                    |

> **Status 2026-12-07 (evening):** **Fixed; merged into `feat/api-integration` 2026-12-08.** `real/settings.ts` saves `kitchenScreen` / `waitTimes` as real fields and sends `customerDisplay` without the old `__` keys; `mappers/business.ts` reads the old keys only when the field is missing. Server 400 wait-time errors are shown on the alerts table row (`business-page.tsx`). Tests: `real-api.test.ts` (2 rewritten). Live on localhost: `50-kitchen` passes: switch saved, KOT to the board (MAIN-001333, nothing printed), tile In kitchen → Preparing → Food ready (`qa/release-2026-12-07-fixes/`).

## What happens

1. Settings → Business, switch **Kitchen screen** on, Save. The page says saved.
2. Reload: the switch is **off** again. The till keeps printing KOTs at the till, `/kitchen` says the screen is
   off, Current Sales tiles never show In kitchen / Preparing / Food ready.

Release test 2026-12-07, `50-kitchen.release.ts`: after Save, the server answers `kitchenScreen: false`
(`steps.jsonl`, "Kitchen screen ON saved…"); the next three checks fail as a result
(evidence `50-alerts-table-on.png`, `50-screen-on-*`).

## Cause

The adapter still saves both values inside `customerDisplay` (`__kitchenScreen`, `__waitTimes`), the workaround from
before the server had fields. It reads the **real field first** ("a real field always wins"). Since `2c0b5e5` the
server always returns `kitchenScreen` (default `false`) and `waitTimes`, so what we save is never read back.
Wait-time edits have the same problem once `waitTimes` is not null (the migration copied the old values, so it
is not null for any tenant that had set them).

## Fix

- Save: `PATCH /settings/business` with `kitchenScreen` (real boolean) and `waitTimes` (`{ kind: { amber, red } }`,
  kinds `phone | held | tables | kitchen | collect`, whole minutes 1–600, `red > amber`; `null` resets).
- Drop `__kitchenScreen` / `__waitTimes` from `customerDisplay` on that save (the server left them in place).
- Read: `tenant.kitchenScreen` / `tenant.waitTimes` from `/me` and `/settings/business`; read `amber` / `red` by
  name (Postgres may return the keys in any order). Keep the `__` fallback only if `waitTimes` is null.
- Map `400 VALIDATION_FAILED` `fieldErrors["waitTimes.<kind>"]` onto the alerts table row.
- Update `real-api.test.ts` and remove the BE-GAP comments; release test `50-kitchen` must pass (it now checks
  the server's `kitchenScreen`, not the `__` key).

## Checked on the server (local, 2026-12-07, `qa/release-2026-12-07/api/handover-results.json` item 5)

Real fields on GET and `/me`; red ≤ amber → 400 with `fieldErrors["waitTimes.held"]`; unknown kind → 400; PATCH
saves and reads back by name. 6/6 pass.
