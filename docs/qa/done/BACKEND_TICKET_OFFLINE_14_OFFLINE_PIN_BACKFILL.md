# Backend ticket OFFLINE-14: existing staff PINs have no offline PIN check

> **Status 2026-12-10:** **Done** (`pos_backend` 185bf8c). Checked live: `offlinePinReady` on every `GET /staff/employees` item; `POST /employee-verifications/offline-pin` wrong PIN → 422 `INVALID_PIN`, right → 200. Frontend: badge on Staff → Employees, "enter your PIN once" on the till's offline panel, `staffWithoutPinCheck` in the heartbeat (A-435 (7)).

|                |                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------- |
| Frontend ref   | `e2e/offline/30-day.offline.ts` "Switch staff with PIN"; FE `features/offline/pin-check.ts` |
| Priority       | **High** (most staff can't switch in at an offline till)                                    |
| Raised         | 2026-12-09                                                                                  |
| Server checked | Local `pos_backend` 21199ea (code read only, no edits)                                      |

## What happens (live)

Offline, "Switch staff" with Fathima Nizar's PIN 3333 does not switch (wrong PIN 9999 is refused correctly).
Local database (read-only query): only **emp_01 Nirmala** and **emp_02 Suresh** have `offlinePinCheck`; emp_03–06 and
the QA employee have a `pinHash` but **no** `offlinePinCheck`. OFFLINE-09 writes it when a PIN is set, and backfills
only after a successful online `verifyPin`, so staff who haven't used their PIN online since 2026-12-09 can't sign in
offline.

## Requested change

- A one-off way to fill `offlinePinCheck` for existing PINs isn't possible from the bcrypt hash; so either ask staff to
  re-enter their PIN once (report which employees are missing it: `GET /staff/employees` → `offlinePinReady: boolean`),
  or compute it at the next successful **login / PIN check / clock-in**, and expose the flag so the till's ready list
  and Settings → Staff can show "PIN not ready for offline".

## Acceptance

- [ ] `offlinePinReady` per employee in the staff list; a till snapshot lists who can switch in offline.
