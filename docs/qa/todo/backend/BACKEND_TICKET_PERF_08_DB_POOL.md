# Backend ticket PERF-08: database connection pool is not configured; check where the database runs

> **Status 2026-12-07:** **Can't verify from code.** `39bbeaf` documents `connection_limit=10&pool_timeout=5` in SETUP.md; whether the live `DATABASE_URL` has it is only visible on the server. Pool waits show as `SLOW_REQUEST` / 503 `SERVER_BUSY`. Backend to confirm on live.

|              |                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------- |
| Side         | **Backend / deployment**. No frontend change.                                                  |
| Priority     | **P2**: can turn a busy minute into `503 SERVER_BUSY` or timeouts at the till                  |
| Raised       | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F9)              |
| Backend code | `pos_backend` `4139e43`, `src/common/prisma/prisma.service.ts:21-27, 65-75`; `.env` / SETUP.md |
| Related      | BACKEND_TICKET_TIMEOUT_2026-12-02.md (30 s timeout at the restaurant), PERF-03, PERF-04        |

## What the customer sees

At a busy moment (several tills paying, kitchen board polling), a payment spins and then fails with "The
server is busy…" or "taking too long". This matches the 2026-12-02 timeout ticket.

## Cause (code + config review, not measured in production)

- No `connection_limit` / `pool_timeout` in code or in the local `DATABASE_URL`, so Prisma's default
  pool is `num_cpus × 2 + 1` (5 connections on a 2-vCPU server).
- A payment holds one connection for a transaction of ~60 statements (PERF-04). `TX_MAX_WAIT_MS` = 3 s, so a
  transaction that can't get a connection in 3 s fails with 503.
- The local `.env` uses a localhost database now; the Neon `-pooler` line in it is commented out, and it has no
  `pgbouncer=true`. If production uses a pooler like that, Prisma needs that flag behind PgBouncer in
  transaction mode. Check the production `DATABASE_URL`.
- SETUP.md:504 reports ~200 ms per statement from the team to us-east-2. If production's database is not on the
  same machine or region as the API, every round trip in PERF-02/03/04/05 is paid at that price. SETUP.md:300
  suggests production uses Postgres on the EC2 box. Please confirm.

## Fix

1. Production `DATABASE_URL`: set `connection_limit` (e.g. 10–20, within the database's max) and
   `pool_timeout`. Add `&pgbouncer=true` when going through a transaction-mode pooler.
2. Keep the database in the same region (ideally the same host or VPC) as the API. Write the measured round-trip
   time in SETUP.md.
3. Log pool waits: Prisma metrics (`$metrics`), or the existing slow-request log (commit 4139e43) with
   "waited for connection" time.

## How to verify

`node qa/perf/api-timing.mjs --tills 1,5,10` against a staging copy with production settings: no errors at 10
tills, and payment p95 at 10 tills within 2× of 1 till.

## Risk

Low (configuration). A pool bigger than the database's `max_connections` across all API instances fails at
start-up, so size it to fit.
