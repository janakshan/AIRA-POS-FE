# Frontend ticket: a payment that went through is reported as failed after a lost answer (or when another till paid)

|                    |                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| Severity           | **Major** (money is safe, but the cashier is told the payment failed and may take cash twice)      |
| Screen             | POS → Cash payment (Classic), any payment method                                                   |
| Raised             | 2026-12-05, release test for 2026-12-06 (`fdc6025`)                                                |
| Suspected code     | `packages/api-client/src/real/orders.ts:73-91` (`pay`), `packages/api-client/src/client.ts:222`    |
| At live-2026-11-30 | **Yes, same code** (`pay` is identical at the tag). Not a regression, but A-412 promises this case |
| Related            | BACKEND_TICKET_IDEMPOTENCY.md (Retest 2026-12-06 note), old BUG-23 (409 wording)                   |

## Steps (local backend, Pilot seed tenant)

1. Cashier, takeaway, 2 × Chocolate Bun, CASH → Exact.
2. The connection drops after the server saved the payment, before the answer arrives (test: Playwright
   `route.fetch()` then `abort('connectionreset')` on `POST /orders/:id/payments`).
3. The till says "Can't reach the server…". Press Exact again.

## Expected

The retry carries the **same** `Idempotency-Key`, the server answers with the saved payment, the till shows Paid
(one payment). A-412: "retries safe on every write".

## Actual

- The retry sends a **new** key. `pay()` reads the order again first, finds `amountDue = 0`, and posts
  `amount: 0`. The body differs from the first try, so `client.ts:222` makes a new key.
- The server refuses it: 409 `CONFLICT` / `INVALID_STATUS` (order already PAID).
- The till shows **"This was changed by someone else. Refresh and try again. Payment didn't go through. The sale
  is saved as MAIN-000071 — try again."** but MAIN-000071 is PAID on the server (one CASH payment of Rs 330).
- Same message when another till paid the bill first (MAIN-000072): the money is safe, but the text tells the
  cashier the payment failed.

Screenshots: `qa/release-2026-12-06/evidence/40-cut-connection-1.png`, `…/40-cut-connection-2.png`,
`…/40-exceeds-due.png`. Keys sent: `order:4f2b00f7…`, `3a6b386b…`, `9e7bf2ba…`.

## Suggested fix

- Keep the amount of the first try for the retry (or key the payment by order + "pay attempt" instead of the
  body hash), so the retry is byte-identical and the server's stored answer comes back.
- When the order is already fully paid when Pay is pressed, don't post: show the paid state / receipt with a
  line "Already paid (by this till or another)".

## Fixed 2026-12-06 (working tree on top of `fdc6025`; committed 2026-12-08)

- Change: `packages/api-client/src/real/orders.ts` `pay`: after an unknown outcome (no answer, 5xx) the retry sends the same body, so the client keeps the same Idempotency-Key and the server replays the saved answer. An order that is already PAID is returned without a second payment (another till, or a reload). After a 4xx refusal the amount is computed again.
- Unit test: `real-api.test.ts`: lost answer → identical retry; PAID order → no POST; 409 → amount recomputed.
- Retest on localhost:3000 (`apps/web/e2e/release/80-fix-retest.release.ts`): F1 retest: Pay → answer cut after the server took it → Pay again: same key, same body, 201 replayed, one payment, PAID (MAIN-000097). Report:
  `qa/release-2026-12-06/report.html#fixes`.
