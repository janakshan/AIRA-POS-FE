# Backend ticket OFFLINE-12: till heartbeat, limits and per-device rate limit

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 3bb0315 (see below).

## Verified 2026-12-11 (read the code and tests at `pos_backend` 3bb0315; tests read, not run here)

**Done.** Heartbeat 3 pending on `GET /sync/tills` (`off12.mjs:45`); `SALES_PENDING_SYNC` (`off06.mjs:104`,
`off13.mjs:103`); heartbeat 0 completes it (`off06.mjs:127-133`); revoked / never-paired till not waited for, a
switched-off paired till waited for (`off13.mjs:91-105`); per-device limits not per IP (`off12.mjs:80-96`,
`off15.mjs:80-84`); `offlineSelling: false` on the next heartbeat (`off12.mjs:73`, `off13.mjs:65`).

## Re-check 2026-12-10 (read the code at `pos_backend` a988368; supersedes the older "Remaining" lists below)

**Code done; tests open.** Done since 12-09: D1 (decided: unpaired / revoked tills not waited for; a switched-off
till can still heartbeat 0 or be forced), `lastUploadAt` (the till sends it, FRONTEND_TICKET_OFFLINE_15), snapshot
limit (OFFLINE-15).

- **Tests:** heartbeat with 3 pending shows on `GET /sync/tills` and gives day-end `409 SALES_PENDING_SYNC`; heartbeat
  with 0 completes it; unpaired / revoked till not waited for; per-device limits (upload, heartbeat, snapshot with
  the 304 exemption) don't use the per-IP limit; `offlineSelling: false` on the next heartbeat after switching off.

|              |                                                                                 |
| ------------ | ------------------------------------------------------------------------------- |
| Frontend ref | plan §5.5 ("Offline ready"), §10.8; dashboard, Settings → Devices               |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §10.8; phase 7                                    |
| Priority     | Medium                                                                          |
| Raised       | 2026-12-08                                                                      |
| Depends on   | OFFLINE-10 (device key); used by OFFLINE-06 (day-end waits for pending uploads) |
| Size         | 2–3 days                                                                        |

## Background

- `Device.lastSeenAt` is updated on signed-in requests at most every 5 minutes (`schema.prisma:540-564`), but the
  server can't know whether a till holds sales that haven't been uploaded.
- The day-end (OFFLINE-06) must wait for those, and owners need to see "Till 2: 3 sales not uploaded".
- Rate limiting is one global limit per client IP, 1,200 requests a minute (`src/app.module.ts:34`,
  `src/common/security/ip-throttler.guard.ts`). All tills of a shop share one IP, so a till uploading a whole day
  after an outage could slow the other tills.

## Ask

### Heartbeat

`POST /sync/heartbeat` (device key or token; offline tills only) every minute while online:

```jsonc
// request
{
  "deviceId": "dev_…",
  "deviceTime": "…",
  "appVersion": "2026.12.08-1",
  "schemaVersion": 1,
  "catalogVersion": "2026-12-08T02:30:00.000Z#184467",
  "cursor": "184912",
  "pendingRecords": 3,
  "rejectedRecords": 0,
  "oldestPendingAt": "2026-12-08T08:15:02.000Z",
  "lastUploadAt": "…",
  "offlineReady": {
    "ok": false,
    "checks": { "copyFresh": true, "tillCode": true, "pinChecks": false, "persistentStorage": true, "installed": true },
    "staffWithoutPinCheck": 2
  }
}
// response
{
  "serverTime": "…",
  "offlineSelling": true,            // the tenant switch (D16); false = the till stops offline selling after uploading
  "offlineTill": true,
  "resnapshot": false,               // true = take a new snapshot (schema change, admin request)
  "minAppVersion": "2026.12.01-1"    // older apps must update before selling offline
}
```

- Stored on `Device`: `lastHeartbeatAt`, `pendingRecords`, `rejectedRecords`, `oldestPendingAt`, `appVersion`,
  `catalogVersion`, `offlineReady Json`.
- A pending `DayEnd` (OFFLINE-06) is completed when every till in its `pendingDevices` reports `pendingRecords: 0`
  after its last upload.

### Till status for owners

`GET /sync/tills?locationId=` (permission `settings.device.view`):

```jsonc
[
  { "deviceId": "dev_…", "name": "Till 1", "tillCode": "01", "offlineTill": true, "paired": true,
    "lastSeenAt": "…", "lastHeartbeatAt": "…", "pendingRecords": 3, "rejectedRecords": 0,
    "oldestPendingAt": "…", "appVersion": "…", "offlineReady": { "ok": true, "checks": { … } } }
]
```

`GET /dashboard/summary` adds `tillsWithPending: [{ deviceId, name, pendingRecords, lastSeenAt }]`.

### Limits

- Upload record times: no later than server time + 2 min (after clock correction); not before the device was paired;
  older than 24 h → `STALE_SALE`; older than 7 days → `REJECTED TOO_OLD` unless `Tenant.allowOldUploads` (admin only,
  audited).
- 50 records per upload call (`422` above).
- **Per-device rate limits** on `/sync/*`, keyed by device id instead of IP and exempt from the IP limit:
  `upload` 60/min, `changes` 120/min, `snapshot` 12/hour, `heartbeat` 4/min, `pair` 5 per 10 min. Over the limit →
  `429 RATE_LIMITED` with `Retry-After`.

## Acceptance

- After a heartbeat with 3 pending, `GET /sync/tills` shows 3 and the time; the day-end of that location answers
  `409 SALES_PENDING_SYNC` naming the till.
- After the uploads and a heartbeat with 0, a pending day-end completes.
- A till uploading 1,000 records (20 calls) doesn't trip the IP limit for the other tills of the shop.
- Turning `offlineSelling` off returns `offlineSelling: false` on the next heartbeat.

## Example (local backend, Dev tenant only)

```bash
curl -s -X POST http://localhost:3000/api/v1/sync/heartbeat \
  -H "X-Device-Key: $DEV_DEVICE_KEY" -H "Content-Type: application/json" \
  -d '{"deviceId":"'$DEV_DEVICE'","deviceTime":"2026-12-08T09:00:00Z","appVersion":"dev","schemaVersion":1,"pendingRecords":0,"rejectedRecords":0,"offlineReady":{"ok":true,"checks":{}}}'
```

## Frontend side

The sync worker sends the heartbeat every minute while online and follows its answer (resnapshot, switch off, app
update). Settings → Devices and the dashboard show each till's pending uploads and "Offline ready". Until this ships,
the till shows its own state only, and the day-end can't wait for other tills.

## Re-check 2026-12-09 (offline E2E run on local `pos_backend` 21199ea, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: heartbeat stored (`lastHeartbeatAt`), per-device limits enforced (snapshot 12/h, heartbeat 4/min seen as 429). Remaining: day-end PENDING never clears for a switched-off till (D1); `lastUploadAt` only from the heartbeat, which the till doesn't send (FRONTEND_TICKET_OFFLINE_15); snapshot limit too low for reloads (BACKEND_TICKET_OFFLINE_15).
