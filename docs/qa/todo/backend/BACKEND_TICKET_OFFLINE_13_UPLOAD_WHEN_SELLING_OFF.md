# Backend ticket OFFLINE-13: sales made offline can't upload once offline selling is turned off

> **Status 2026-12-09:** **Open.** Found by the offline E2E run on the local backend (`pos_backend` 21199ea), report `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`.

|                |                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| Frontend ref   | `e2e/offline/20-risks.offline.ts` "shop turns Offline selling off"; FE runtime `OFFLINE_NOT_ALLOWED` |
| Priority       | **High** (sales stuck on the till; day-end blocked)                                                  |
| Raised         | 2026-12-09                                                                                           |
| Server checked | Local `pos_backend` 21199ea (code read only, no edits)                                               |

## What happens (live)

Till E sold MAIN-98-000002 offline. The owner turned **Offline selling** off in Settings → Business. Back online the
till's upload got **403 `FORBIDDEN` `details.reason: OFFLINE_NOT_ALLOWED`** ("This device may not sell offline")
twice; the sale stayed on the till (badge 1) until offline selling was turned back on.
Code: `sync-data.service.ts:94-96` refuses `/sync/upload` as soon as the business or the device is off.

The same applies to a device switched from "Offline till" to off, and (code review, D1) `pendingRecords` is never
cleared for such a till, so the day-end waits on `SALES_PENDING_SYNC` for ever.

## Requested change

- `/sync/upload` (and heartbeat) keep working for a **paired** device after offline selling / `offlineTill` is
  turned off: records made **before** the switch (`createdAt` ≤ the time it was turned off) are accepted; later ones
  are refused with `OFFLINE_NOT_ALLOWED`.
- Clear / ignore `pendingRecords` of a device that is unpaired, revoked or no longer an offline till, for the day-end.

## Acceptance

- [ ] The live repro above uploads with offline selling off.
- [ ] Day-end is not blocked by a till that was switched off with nothing to upload.
