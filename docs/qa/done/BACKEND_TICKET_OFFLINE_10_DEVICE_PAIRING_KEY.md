# Backend ticket OFFLINE-10: device pairing and device key

> **Status 2026-12-09:** **Done** (`pos_backend` 136b5d1). Checked live (`docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md` §3, `qa/offline-2026-12-09/logs/probe-be.log`): pairing code from Settings → Devices, "Pair this till" on the till (wrong code → 422 `PAIRING_CODE_INVALID` shown as a message), device shows paired; `GET /sync/device` with the key → 200, a wrong secret → 401, after `revoke-key` → 403 `DEVICE_REVOKED`, pairing again → 200. Open on the **frontend** side only: the till stores the key but never sends `X-Device-Key` (FRONTEND_TICKET_OFFLINE_08 D).

|              |                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------- |
| Frontend ref | `features/settings/pages/devices-page.tsx` ("Use here"); `real/settings.ts:195-196, :348` |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §10.8, §14; phase 4                                         |
| Priority     | High (uploads must not depend on who is signed in)                                        |
| Raised       | 2026-12-08                                                                                |
| Depends on   | OFFLINE-01 (`tillCode`, `offlineTill`, `offlineSelling`)                                  |
| Size         | 2–3 days                                                                                  |

## Background

- `DeviceActivation(deviceId, tenantId, code, paired, issuedAt)` (`schema.prisma:566-575`): the 6-digit `code` is
  stored **in plain text**, no endpoint pairs a device, and `paired` is never set.
- The device id is chosen by hand in Settings → Devices ("Use here") and sent as `X-Device-Id`; the JWT guard checks
  it only in `warn` mode by default (`src/common/guards/jwt-auth.guard.ts:131-170`).
- Offline, sales from Fathima's shift may upload while Kasun is signed in, or after every login has expired. The
  upload has to be trusted because of **the device**, not the user.
- The guard is also what sets the request context: CLS `tenantId` (used by the Prisma tenant scope,
  `src/common/prisma/tenant-scope.extension.ts`, which **skips scoping silently** when it is missing) and
  `req.appContext` (tenant, location, device, user, features, permissions), which services such as
  `orders.service.ts:862` (KOT feature check) rely on.

## Ask

### Pairing

1. `POST /settings/devices/:id/pairing-code` (permission `settings.device.manage`) →
   `{ "code": "483920", "expiresAt": "…" }`. Valid 10 minutes, single use. Stored as a hash
   (`DeviceActivation.codeHash`, drop the plain `code` column after migrating).
2. On the till, signed in: `POST /sync/pair` (user token, same location) with
   `{ "deviceId": "dev_…", "code": "483920", "platform": "Windows; Chrome 131" }` →

```jsonc
{
  "deviceId": "dev_…",
  "deviceKey": "dev_01JEXAMPLE.Q2hhbmdlTWVJc0FSYW5kb21TZWNyZXRPZjQzQ2hhcnM", // shown once; "<deviceId>.<secret>", secret 32 random bytes base64url
  "tillCode": "01",
  "offlineTill": true,
  "pairedAt": "2026-12-08T03:00:00.000Z",
}
```

- Stores `DeviceActivation.keyHash` (SHA-256 of the secret), `keyIssuedAt`, `paired = true`, `pairedAt`,
  `pairedByUserId`, `platform`.
- Wrong / expired code → `422 PAIRING_CODE_INVALID`; 5 wrong tries in 10 minutes → `429`.
- Pairing again issues a new key and invalidates the old one.

3. `POST /settings/devices/:id/revoke-key` (permission `settings.device.manage`) clears the key; deactivating or
   blocking the device does the same. Audit `device.pair` / `device.revoke`.
4. `GET /settings/devices` returns `paired`, `pairedAt`, `platform` (never the key).

### Device-key guard

For `/sync/*` routes only, accept `X-Device-Key: <deviceId>.<secret>` instead of a bearer token:

- Look up the device, compare the SHA-256 in constant time.
- Refuse: unknown / wrong key → `401 DEVICE_KEY_INVALID`; device inactive, blocked or key revoked →
  `403 DEVICE_REVOKED`; tenant not `ACTIVE` → as today for tokens.
- Set **everything a token login sets**: CLS `tenantId`, `locationId` (the device's), `deviceId`, `requestId`; and
  `req.appContext = { tenantId, locationId, deviceId, userId: null, features: <tenant's enabled features>, permissions: [] }`.
  Per-record "who did it" comes from the uploaded record (OFFLINE-11), not from the context.
- A bearer token still works on `/sync/*` (used while online); then the device comes from `X-Device-Id`, and it must
  be a paired offline till.

## Acceptance

- Pairing with a fresh code returns a key once; the key works on `GET /sync/snapshot` with no bearer token.
- The plain code is no longer readable in the database.
- A second pairing makes the first key fail with `401 DEVICE_KEY_INVALID`.
- Revoking, deactivating or blocking the device → `403 DEVICE_REVOKED`.
- A request with a device key of tenant A can't read or write tenant B data (test with `prisma.scoped` and
  `prisma.raw` paths).
- The KOT feature check and other `ctx.features` checks behave the same with a device key as with a token.

## Example (local backend, Dev tenant only)

```bash
curl -s -X POST http://localhost:3000/api/v1/settings/devices/$DEV_DEVICE/pairing-code \
  -H "Authorization: Bearer $DEV_OWNER_TOKEN" -H "X-Location-Id: $DEV_LOCATION"
curl -s -X POST http://localhost:3000/api/v1/sync/pair \
  -H "Authorization: Bearer $DEV_TOKEN" -H "X-Location-Id: $DEV_LOCATION" -H "X-Device-Id: $DEV_DEVICE" \
  -H "Content-Type: application/json" -d '{"deviceId":"'$DEV_DEVICE'","code":"483920","platform":"curl"}'
```

## Frontend side

Settings → Devices gets "Pair this till" (shows the code on the owner's screen, the till enters it). The key is kept
in IndexedDB on the till and sent as `X-Device-Key` by the sync worker. Until this ships, the sync worker uses the
user's token (online only), and offline selling stays off in real mode.
