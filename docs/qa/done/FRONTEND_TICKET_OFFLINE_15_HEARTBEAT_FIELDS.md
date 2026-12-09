# Frontend ticket OFFLINE-15: heartbeat — empty deviceId on the first sync, no lastUploadAt / rejectedRecords, no throttle

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                  |
| -------- | ---------------------------------------------------------------- |
| Side     | **Frontend**                                                     |
| Priority | P2 (Offline sync page can't show last upload; console 400 / 429) |
| Raised   | 2026-12-09                                                       |
| Found by | F-02, F-03, heartbeat 429 in `20-risks.offline.ts`               |
| Code     | `features/offline/runtime.ts:200-225`; `real/sync.ts:312-330`    |

## What happens

1. **First sync of a new / cleared copy:** `deviceId` is read from the copy's `/me` before the snapshot has written
   it → `"deviceId": ""` → **400 "must be this till"**. Captured request:
   `{"deviceId":"","deviceTime":"…","appVersion":"…","pendingRecords":0,"offlineReady":{"ok":false}}` with header
   `X-Device-Id: dev_01M9CX52…`. Later syncs are fine.
2. The server takes `lastUploadAt` (and `rejectedRecords`) **from the heartbeat** (`sync.service.ts:138`); the till
   never sends them, so `/sync/tills` shows `lastUploadAt: null` after three uploads, and refused items never reach
   the Offline sync page.
3. Every reconnect / Sync now sends a heartbeat; with a flapping line the server answers **429** (4 a minute) and the
   console shows errors.

## Change

Use the session's device id (`useSessionStore`) for heartbeat and upload; send `lastUploadAt` (= `lastPushAt`) and
`rejectedRecords`; skip a heartbeat if one went out in the last 20 s. Also run the heartbeat even when push / pull
threw (X7).

## Acceptance

- [x] No 400 / 429 heartbeat in `10-sell.offline.ts` and `20-risks.offline.ts`.
- [x] `/sync/tills` shows `lastUploadAt` right after an upload.

## Fixed 2026-12-09 (verified)

Heartbeat uses the session's device id, sends `rejectedRecords`, `lastUploadAt`, `schemaVersion`; paced at ≥ 20 s per device in localStorage (survives reloads and tabs), follows `retryAfterSeconds` after a 429, and a skipped heartbeat goes out when the gap ends. Live: no heartbeat 429 in `20-risks` (tills 93, 94); `/sync/tills` shows `lastUploadAt` for 93, 94, 98, 99. Unit: `runtime.test.ts`.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
