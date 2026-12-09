# Frontend ticket OFFLINE-14: "Add device" drops the till code and Offline till

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**                                                                                            |
| Priority | P2 (a new till silently isn't an offline till)                                                          |
| Raised   | 2026-12-09                                                                                              |
| Found by | F-01, `e2e/offline/00-setup.offline.ts`                                                                 |
| Code     | `packages/api-client/src/real/settings.ts` `devices.create` (sends only name, type, locationId, uiMode) |

## What happens

Settings → Devices → Add device, type POS terminal, **Till code 95**, tick **Offline till**, save: toast "created",
but the server has `tillCode: null, offlineTill: false` (also `isActive` from the form is dropped). The backend's
create DTO refuses those fields (`property tillCode should not exist`), and the adapter leaves them out.

## Change

In `devices.create`: after the POST, PATCH `{ tillCode, offlineTill, isActive }` when given (as `update` does), and
show `TILL_CODE_TAKEN` on the field. (Or the backend accepts them on create.)

## Acceptance

- [x] `00-setup.offline.ts` "Add device with a till code and Offline till keeps both" passes.
- [x] `real-api.test.ts`: create with till fields sends the PATCH.

## Fixed 2026-12-09 (verified)

`devices.create` sends the till fields with a PATCH after the POST. e2e `00-setup` "Add device keeps till code and Offline till" passes; unit `real-api.test.ts`.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
