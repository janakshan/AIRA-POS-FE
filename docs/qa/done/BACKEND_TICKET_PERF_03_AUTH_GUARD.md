# Backend ticket PERF-03: every API request makes ~9 database round trips in the auth guard, one after another

> **Status 2026-12-07:** **Fixed** in `c968681` (parallel lookups, 30 s cache cleared on settings / admin changes; a role change elsewhere can take up to 30 s). Measured, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5): small reads ~3× faster (settings 2.3 → 0.6 ms, `/reasons` 2.4 → 0.8 ms).

|              |                                                                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Side         | **Backend**. No frontend change.                                                                                                              |
| Priority     | **P2**: small on a database next to the API (~2 ms); **P1 if production's database is remote** (each query then costs its network round trip) |
| Raised       | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F5)                                                             |
| Backend code | `pos_backend` `4139e43`, `src/common/guards/jwt-auth.guard.ts:53-96`                                                                          |
| Related      | BACKEND_TICKET_PERF_08 (database pool / location), PERF-01 (fewer requests per sale)                                                          |

## What the customer sees

Every tap that reaches the server (add to table, pay, hold, open Current Sales) waits for this work first.
With the database on the same machine it's a few ms. With the database further away (Neon, another region),
each round trip costs 1–200 ms (SETUP.md:504 reports ~200 ms per statement to us-east-2), so every request
pays this ~9 times **before** the handler starts.

## Cause

`JwtAuthGuard` runs these one after another on every authenticated request, with no cache:

1. `tenantUser.findFirst` with `include: { user, roles: { include: { role } }, locations, employee }`
   (:53). Prisma 5 without `relationJoins` makes this **about 6 separate SELECTs**.
2. `tenantFeature.findMany` (:65)
3. `location.findFirst` (:84)
4. `device.findFirst` (:93)

2–4 don't depend on each other. The handlers often load the location again
(e.g. `orders.service.ts:147`, `catalog.service.ts:294-297`) and the features again
(`orders.service.ts:837`).

## Measured

Local backend, database on the same machine (`qa/perf/results/2026-12-06/api-timing-296.json`):
`GET /pos-config/payment-methods` (handler = one primary-key read) takes **2.0 ms p50 / 3.2 ms p95** in total.
So locally the guard costs ~1–2 ms per request: cheap. The issue is the **count**: one sale makes ~21 requests
(PERF_REPORT F1), so **~190 guard queries per sale**. With the database at round-trip time _r_, the guard adds
about _9 × r_ to **every** request. With r = 1 ms (same VPC) that's ~9 ms; with r = 20–200 ms (another region or
host, see PERF-08) it's 0.2–1.8 s per request.

## Fix

1. Run 2–4 with `Promise.all` after 1, or in one query with `relationJoins` / a raw join.
2. Cache the resolved context per `(tenantUserId, locationId, deviceId)` in memory for 30–60 s. Clear the
   entry when that user's roles, locations, features or the device change (the admin endpoints already know
   when). The token's `jti` can be part of the key.
3. Pass the loaded location and features to the handlers (`ctx`) instead of loading them again.

## Expected gain

With the cache: about 0 extra queries on most requests (~190 fewer per sale). On a remote database that's
**seconds** saved per sale. On a database on the same machine, ~1–2 ms per request (small).

## How to verify

Postgres `pg_stat_statements` on a busy till: calls to the `TenantUser` / `TenantFeature` / `Location` /
`Device` selects per minute should fall by about 10×. `node qa/perf/api-timing.mjs` against a server whose
database is remote (staging): p50 of the small reads (`/pos-config/payment-methods`, `/reasons`) falls from about
10 round trips to about 1.

## Risk

Medium. A cache that isn't cleared would let a removed role or feature work for up to the TTL. Keep the TTL
short and clear it on every admin change to roles, features, locations and devices.
