# Backend ticket OFFLINE-15: changes feed without shifts and last numbers; snapshot limit hit by normal use

> **Status 2026-12-10:** **Done** (`pos_backend` 318e6cd). Checked live: `lastNumbers` on `/sync/changes` and the heartbeat; snapshot ETag sent back → 304. Frontend: `cashShift` feed rows, counters raised from `lastNumbers`, `If-None-Match` on the snapshot (A-435 (5), (6)).

|                |                                                        |
| -------------- | ------------------------------------------------------ |
| Frontend ref   | FRONTEND_TICKET_OFFLINE_10, \_11, \_12                 |
| Priority       | **High**                                               |
| Raised         | 2026-12-09                                             |
| Server checked | Local `pos_backend` 21199ea (code read only, no edits) |

## What happens (live)

1. **Shifts:** a shift opened online after the till's snapshot never reaches the till's copy (no `cashShift` entity in
   `/sync/changes`). Offline cash in/out and close fail; offline sales upload with `shiftId: null`
   (SFT-MAIN-97-000001 still OPEN on the server, MAIN-97-000001/2 `shiftId` null).
2. **Numbers:** the server numbers an offline till's online orders from the per-till series; the till only learns the
   last number from a snapshot, so it reuses it → `-D1` + `NUMBER_DUPLICATE` (MAIN-96-000001-D1, MAIN-98-000001-D1,
   MAIN-11-000001-D1).
3. **Snapshot limit:** 12 an hour per device; normal reloads hit it (429, `retryAfterSeconds` 3532 on two tills).

## Requested change

- `/sync/changes`: add `cashShift` (open / close / events of this device) and `till.lastNumbers` (or put
  `lastNumbers` in the heartbeat answer).
- A 304 (`If-None-Match`) snapshot answer does not count against the limit; consider 30 an hour.
- Optionally: online writes from an offline till could use a separate sub-series, so they can never meet the till's
  offline numbers (decision for the plan, D4).

## Acceptance

- [ ] FE tickets 10 / 11 / 12 pass their acceptance with this backend.
