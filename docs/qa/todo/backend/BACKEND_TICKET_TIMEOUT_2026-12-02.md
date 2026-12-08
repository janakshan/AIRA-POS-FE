# Backend ticket: phone order "Print KOT" timed out at the Pilot restaurant (2026-12-02 12:31)

> **Status 2026-12-07:** **Open (code parts done earlier):** 7 s statement timeout, 503 `SERVER_BUSY`, slow requests > 5 s logged as `SLOW_REQUEST`. Waiting for the live slow-request logs after the 2026-12-07 deploy (handover).

|                |                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | `packages/api-client/src/client.ts` (`DEFAULT_TIMEOUT_MS` = 30 s); `use-sale-actions.ts` `phoneOrder`; `real/orders.ts` `create`, `sendToKitchen` |
| Priority       | High: a live restaurant could not send an order to the kitchen, and the order may have been saved twice                                           |
| Raised         | 2026-12-02                                                                                                                                        |
| Status         | **Open**: needs the server logs for that minute (the frontend team does not access the Pilot tenant)                                              |
| Server checked | Not checked: the logs are only on the server                                                                                                      |
| Live frontend  | `944c18e` (git tag `live-2026-11-30`, Cloudflare version `b7f4931d`)                                                                              |
| Related        | ../../done/BACKEND_TICKET_IDEMPOTENCY.md (retries saved twice); BACKEND_TICKET_HTTPS.md (extra proxy hop)                                         |

## What happened

A video from the restaurant's till (Classic POS, `loc_MAIN`, Pilot `ten_01PILOT`) shows:

- **Tuesday 2 Dec 2026, 12:31 Sri Lanka time (07:01 UTC)**, clock on the till.
- **Phone order** dialog: 1 × Chicken Rice and Curry, LKR 650.00, phone typed as `595 7`, no name.
- The cashier pressed **Print KOT**. The button spun for 30 s (it was already spinning when the video
  starts, and kept spinning for about 16 s more).
- Then the till showed: _"The server is taking too long to respond. Check your connection and try again."_
  (error code `TIMEOUT`).
- No KOT was printed. The staff wrote the order on paper.

## What the till sends for "Print KOT"

Four requests, one after another. The till gives up on **each** after 30 s with no answer:

| #   | Request                                       | Purpose                     |
| --- | --------------------------------------------- | --------------------------- |
| 1   | `POST /api/v1/orders` (type TAKEAWAY, 1 line) | create the order            |
| 2   | `POST /api/v1/orders/{id}/hold`               | hold it under the phone no. |
| 3   | `GET /api/v1/orders/{id}`                     | read it back                |
| 4   | `POST /api/v1/orders/{id}/send-to-kitchen`    | create the KOT              |

The browser reaches the server through the Cloudflare Worker (`worker/index.ts`), which forwards to
`http://ec2-18-138-101-73…:8080`. The Worker has no timeout of its own, so the 30 s limit was the till's.

`TIMEOUT` is raised **in the browser**. The server never sees it, so it is **not** in the error journal
(`ErrorEvent`, `/admin/errors`) unless the server itself also answered with a 4xx/5xx.

## What we need from the backend team

Please look at **2026-12-02 06:58–07:03 UTC (12:28–12:33 Sri Lanka)** and send back what you find:

1. **Request log** (`RequestContextMiddleware` JSON lines in the pm2 output log, e.g.
   `~/.pm2/logs/aira-pos-out.log`): every request for `ten_01PILOT` / `loc_MAIN` in that window, with
   route, status and `ms`. In particular the four routes above.
2. **pm2 / process:** any restart, crash, `exited` or out-of-memory in that window
   (`~/.pm2/pm2.log`, `journalctl -u pm2-ubuntu`).
3. **Server load:** CPU, memory and Postgres at that minute (slow queries, locks, connection pool
   exhausted, long transaction).
4. **Error journal:** `npm run errors:find -- --tenant <Pilot> --around "2026-12-02 12:31" --minutes 5`.
5. **Data:** were orders or KOTs created for that sale? How many orders around 12:31 have a hold label
   like `5957` / `595 7` and 1 × Chicken Rice and Curry, and how many KOTs do they have?

## How to read the result

| What the log shows                                                            | Root cause                                                               |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **No request** from `loc_MAIN` at 07:00–07:01 UTC                             | Never reached the server: the restaurant's internet, or Cloudflare → EC2 |
| A request **arrived** and took **> 30 000 ms**                                | Server slow: find what that request waited on (query, lock, pool, CPU)   |
| A request arrived and finished **fast** (e.g. 200 ms), but the till timed out | The answer was lost on the way back (network or proxy)                   |
| A pm2 restart / crash at that time                                            | Server was down; the request waited until the till gave up               |

In the last three cases **the order may be saved on the server although the till showed an error**. If
the cashier pressed Print KOT again, the till created a **second order** (the first `POST /orders` had
no answer, so the till didn't know its id). The server ignores the `Idempotency-Key` header today
(../../done/BACKEND_TICKET_IDEMPOTENCY.md), so the retry is not recognised.

## Requested changes

1. **Find and fix the slow step** (once the logs show which one).
2. **Answer within 10 s or fail clearly.** A request that will not finish should end with a 503 / 504
   and an `error.ref` (logged in `ErrorEvent`), not hang until the till gives up. Suggest a Postgres
   `statement_timeout` and a per-request timeout in Nest for write routes.
3. **Log slow requests**: any request over 5 000 ms should be marked in the request log (or saved to
   the error journal with its route and timings), so the next one can be found by time alone.
4. **Idempotency** (../../done/BACKEND_TICKET_IDEMPOTENCY.md) is what stops a retry after a timeout from creating a
   second order; please keep its priority high.

## Acceptance checklist

- [ ] The log findings for 06:58–07:03 UTC are added to this ticket (which case of the table above).
- [ ] Any extra orders or KOTs from this sale are identified, so the restaurant can cancel them.
- [ ] Dev tenant only: a write request that takes longer than the server limit returns 503/504 with an
      `error.ref`, and it appears in `/admin/errors`.
- [ ] A request over 5 s can be found in the logs by time alone.

## Frontend status

- Live (`944c18e`): 30 s per request, then `TIMEOUT` and "Check your connection and try again". The sale
  stays on the till so it can be retried, which is where the duplicate comes from.
- Committed, not yet deployed (`96c7698`, A-402): every request sends `X-App-Version`; server errors show
  "(Ref ABCD1234 · 14:05)"; the till sends `Idempotency-Key` on `POST /orders` and reuses it when it
  retries a request with an unknown result. This does nothing until the server honours the key.
- To consider on our side after the log result: a shorter timeout for the create step with an automatic
  "did it save?" check (look up the held order before creating a new one).
- **2026-12-03, after the server change (A-412):** `503 SERVER_BUSY` is sent once more after `Retry-After` with the
  same key, then worded with its reference. Every write now carries an `Idempotency-Key`. The 30 s limit stays until
  Q7 is agreed (`FRONTEND_ANSWERS_2026-12-03.md`).
