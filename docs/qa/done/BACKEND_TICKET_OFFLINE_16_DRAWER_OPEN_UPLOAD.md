# Backend ticket OFFLINE-16: accept cash-drawer openings made offline

> **Status 2026-12-10:** **Done** (`pos_backend` 208b4fc). Checked live: the offline drawer opening uploads as `drawerEvent` and shows in `GET /pos-config/drawer-events` with `origin: OFFLINE` and `syncedAt` (`sync.live.test.ts`). Frontend: the BE-GAP workaround is gone (A-435 (4)).

|                |                                                           |
| -------------- | --------------------------------------------------------- |
| Frontend ref   | FRONTEND_TICKET_OFFLINE_13; `real/sync-upload.ts:406-412` |
| Priority       | Medium                                                    |
| Raised         | 2026-12-09                                                |
| Server checked | Local `pos_backend` 21199ea (code read only, no edits)    |

## What happens (live)

Open drawer offline (PIN + reason) → the till queues a `drawerOpen` record; the adapter refuses it locally as
`UNSUPPORTED_KIND` because `/sync/upload` has no such kind. The till shows a refused item for ever.

## Requested change

Upload kind `drawerEvent` `{ id, deviceId, shiftId, at, reasonCode, verifiedOffline }` → the same audit / drawer
report row as `POST /pos-config/drawer-events`, plus an `APPROVED_OFFLINE` issue like other PIN actions.

## Acceptance

- [ ] An offline drawer opening shows in Reports → Drawer opens after upload.
