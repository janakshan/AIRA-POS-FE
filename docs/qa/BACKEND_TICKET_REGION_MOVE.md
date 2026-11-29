# Backend ticket: move the API and database to ap-south-1 (Mumbai) before go-live

|                |                                                            |
| -------------- | ---------------------------------------------------------- |
| Frontend ref   | `API_ORIGIN` (`wrangler.jsonc`), `VITE_API_PROXY_TARGET`   |
| Priority       | High before real customers; not needed for the test server |
| Raised         | 2026-11-24                                                 |
| Status         | **Done differently** — moved to ap-southeast-1 (Singapore) on 2026-11-24, not Mumbai |
| Server checked | EC2 test server (us-east-1)                                |

## Problem

The users are in Sri Lanka and the server is in us-east-1 (N. Virginia). Every API call pays the
round trip across the world before the server does any work, and that time is almost all of what
users wait for. Server query time is negligible: an auth-rejected request (no DB work) and a
100-row product page take about the same time.

Round trip from Sri Lanka, measured 2026-11-24 (TCP connect to the regional EC2 endpoint):

| Region                     | Round trip  |
| -------------------------- | ----------- |
| us-east-1 (current)        | ~290–370 ms |
| **ap-south-1 (Mumbai)**    | **~80 ms**  |
| ap-southeast-1 (Singapore) | ~70 ms      |
| eu-west-1 (Ireland)        | ~190 ms     |

This affects every action, not just loading: adding a line, payment, KOT, order refresh. The POS
needs 3–4 sequential round trips to open, so start-up drops from ~1.2 s of pure network wait to
~0.3 s, and each button press saves ~250 ms.

## Requested change

1. Run the API **and PostgreSQL** in **ap-south-1**. They must move together. An API in Mumbai
   with the database in us-east-1 makes every query cross the ocean, and one request runs several
   queries, so that would be slower than today.
2. Set it up with HTTPS from the start (BACKEND_TICKET_HTTPS.md) and compression
   (BACKEND_TICKET_COMPRESSION.md).
3. Data: if the us-east-1 data must be kept, migrate with `pg_dump`/`pg_restore` (or an RDS
   snapshot copied across regions) during a short freeze. If it's only test data, re-seed.
4. Keep the old server running until the frontend has switched, then shut it down.

## Handover to frontend

Send the new HTTPS base URL. The frontend then changes:

- `wrangler.jsonc` → `vars.API_ORIGIN`, then `pnpm run deploy:cf`;
- `apps/web/.env` → `VITE_API_PROXY_TARGET` for local development;
- the live QA config (`LIVE_API_URL`).

## Acceptance

- From Sri Lanka, `curl -o /dev/null -w '%{time_connect} %{time_starttransfer}\n' https://<new>/api/v1/me`
  shows connect < 100 ms and an unauthenticated 401 in < 200 ms.
- Database and API in the same region (show the RDS/EC2 region, or the DB host on the same instance).
- The live QA suites pass against the new URL (`e2e:live`, `vitest.live.config.ts`).
- On the deployed POS, product tiles appear in under ~1.5 s on a fresh load (now ~3–4 s).
