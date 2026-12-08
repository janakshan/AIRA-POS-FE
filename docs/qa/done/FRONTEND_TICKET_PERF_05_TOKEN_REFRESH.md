# Frontend ticket PERF-05: every 15 minutes one till action waits for a failed request + refresh + retry

> **Status:** fixed (2026-12-07, A-414; merged into `feat/api-integration` 2026-12-08). Re-test: Token renewed 60 s before it expires (unit tests in client.test.ts); no failed request + retry. See §11 of PERF_REPORT_2026-12-06.md.

> **Status 2026-12-07 (final, with backend 2c0b5e5):** re-tested on localhost: still holds — Pay 3 calls in all 26 scenarios, 0 failed sales, memory flat over 60 sales (see PERF_REPORT_2026-12-07.md). Stays here until `perf/frontend-fixes` is committed and merged.

|          |                                                                                      |
| -------- | ------------------------------------------------------------------------------------ |
| Side     | **Frontend**. Backend already sends what is needed (`accessTokenExpiresAt`).         |
| Priority | **P2**: a classic "slow sometimes": one tap in 15 minutes is slow, the rest are fine |
| Raised   | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F7)    |
| Code     | `packages/api-client/src/client.ts:166-180, 275-290` (refresh on 401 only)           |
| Backend  | `pos_backend` `src/modules/auth/auth.service.ts:370` (access token 15 min)           |

## What the customer sees

Now and then a tap (add to table, pay, open Current Sales) takes noticeably longer than the same tap a minute
before. It happens about every 15 minutes, and after the till has been idle.

## Cause

The access token lives **15 minutes**. The client only refreshes **after a request has failed** with 401:

1. the request goes out with the expired token → 401 (full round trip, plus the server's auth guard, PERF-03)
2. `POST /auth/refresh` (round trip)
3. the request is sent again (round trip)

The login answer carries `accessTokenExpiresAt`, but nothing in `apps/web` or `packages/api-client` reads it
(only the mocks set it).

## Measured / estimated

Two extra round trips on one action every 15 minutes. With the latencies measured in the report (Slow 4G
~150 ms RTT, high latency ~400 ms), that's **+0.3 s to +0.9 s** on that action, plus server time. During a
payment it delays charge → receipt by the same amount. The 100-sale long shift (report §H) runs under 15
minutes, so this was worked out from the code path, not seen in that run.

## Fix

- Keep `accessTokenExpiresAt` from login / refresh. Refresh in the background ~60 s before it expires
  (single-flight, as today), and on `visibilitychange` / `online` when the token is close to expiry.
- Keep the 401 path as the fallback.

## Expected gain

The slow tap every 15 minutes goes away (0 extra round trips on user actions).

## How to verify

Unit test in `real/http.test.ts`-style: fake timers, the token expires in 61 s, so a refresh is sent at about 60 s
and the next request carries the new token with no 401. Live: watch the Network tab for 15+ minutes; no
`401` before a `POST /auth/refresh`.

## Risk

Low. Make sure two tabs, or the customer display, don't refresh in a loop. The single-flight refresh
already handles requests made at the same time.
