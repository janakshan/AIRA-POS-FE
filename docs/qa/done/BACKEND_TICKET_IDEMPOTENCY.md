# Backend ticket: a retried sale or payment is saved twice (use the `Idempotency-Key` header)

|                |                                                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | `packages/api-client/src/client.ts` (`IDEMPOTENT_POSTS`, `pendingKeys`); A-402; `e2e/double-submit.spec.ts`                                                                           |
| Priority       | High: money is recorded twice, and the Pilot tenant is live                                                                                                                           |
| Raised         | 2026-12-01                                                                                                                                                                            |
| Status         | Done on the server 2026-12-03 (`pos_backend` 08195ed, 10301f1); FE: key on every write (A-412)                                                                                        |
| Server checked | Code at `pos_backend` f866801 (2026-11-29), still the same at 824da54 (2026-12-01): `main.ts`, `prisma/schema.prisma` (`IdempotencyKey`), `orders.service.ts`, `customers.service.ts` |
| Spec           | `backend-doc/phase-1/01-foundation.md` §12 "Idempotency"                                                                                                                              |
| Related        | BACKEND_TICKET_OVERPAYMENT.md; BACKEND_TICKET_VOID.md; `docs/OFFLINE_MASTER_PLAN.md` phase 0                                                                                          |

## Background

Shops run on mobile data and shared Wi-Fi. A request can reach the server, be saved, and the answer can
still be lost on the way back (timeout, dropped connection, a 502 from the proxy). The till then doesn't
know whether the sale or payment went through, and the cashier taps the button again.

The spec (P1-01 §12) handles this with an `Idempotency-Key` header:

> accept an optional `Idempotency-Key` header on `POST /orders`, `POST /orders/:id/payments`,
> `POST /orders/:id/returns`, `POST /customers/:id/payments`; store key+tenant+response for 24 h and replay.

**The frontend already sends it** on those four routes. If a request fails with no clear answer (network
error, timeout, or 5xx), the next identical request (same path and body, within 10 minutes) carries the
**same key**. The key is a UUID v4.

**The server never reads it.** The only traces in the backend are:

- `main.ts:59`: `Idempotency-Key` is in the CORS allowed headers;
- `prisma/schema.prisma:306`: the `IdempotencyKey` model and table exist;
- `ulid.factory.ts:45`, `tenant-copy.ts:19`: id prefix and tenant copy.

No service, guard or interceptor uses the model. So every retry is handled as a new request.

## What goes wrong today

| Request retried                                                   | What the server does on the retry                                                                                                             | Effect in the shop                                                                                                                                           |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /orders`                                                    | Creates a second order with a new number                                                                                                      | A duplicate open sale appears in Current Sales / unpaid orders. For dine-in it can take the table a second time                                              |
| `POST /orders/:id/payments` (pays the full bill)                  | First call marks the order PAID; the retry gets **409 `INVALID_STATUS`**                                                                      | The cashier sees "cannot accept payment" for a sale that **was paid**, and may take the money again another way or ring the sale up again                    |
| `POST /orders/:id/payments` (part payment, e.g. split or deposit) | Saves a **second payment row**. The order's version lock doesn't stop it, because the retry arrives after the first payment committed (see 3) | Paid amount counted twice; the order can flip to PAID early; cash-up expects money that was never taken. With `CREDIT`, the customer's balance goes up twice |
| `POST /orders/:id/returns`                                        | Saves a second return while returnable quantity remains                                                                                       | Refund paid twice, stock put back twice                                                                                                                      |
| `POST /customers/:id/payments`                                    | Saves a second `CustomerPayment` with a new `PAY-` number                                                                                     | The customer's balance drops twice; the cash-up expects money that was never taken                                                                           |

The frontend can't fix this alone. Its double-tap guard stops two taps while a request is still running.
It can't tell whether a request that timed out was saved.

## Requested change

### 1. Honour the header on the four routes

For `POST /orders`, `POST /orders/:id/payments`, `POST /orders/:id/returns`, `POST /customers/:id/payments`:

| Case                                                       | Server answer                                                                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| No header                                                  | As today (header stays optional)                                                                                       |
| New key                                                    | Run the request. On success, store tenant + key + method + path + body hash + status + response body, expiring in 24 h |
| Same key, same method + path + body hash, finished         | **Don't run it again.** Return the stored status and body, with the header `Idempotent-Replayed: true`                 |
| Same key, still running (first request not finished)       | **409 `IDEMPOTENCY_IN_PROGRESS`** ("The same request is still being processed. Try again in a moment.")                |
| Same key, different method, path or body                   | **422 `IDEMPOTENCY_KEY_REUSED`**                                                                                       |
| First request failed with 4xx or 5xx and nothing was saved | Nothing stored; a retry with the same key runs normally                                                                |

- Keys are scoped per tenant (`@@id([tenantId, key])` already does this). Accept any string of 1–255 characters.
- Body hash: SHA-256 of the JSON body with keys sorted, so key order doesn't matter.
- A replayed response must be byte-for-byte the first response (same order id, number, totals), not a fresh read.

### 2. Make it safe when the server crashes or two copies arrive together

Write the key **inside the same database transaction** as the sale or payment, so both are saved or
neither is. A possible approach:

1. In the service's `$transaction`, first `INSERT` the `IdempotencyKey` row (status 0 = in progress).
   A second copy of the request blocks on the primary key. Once the first commits, it gets a unique
   violation and answers from the stored row (step 3).
2. Do the write as today. If anything throws, the transaction rolls back and the key row goes with it,
   so a retry can run again.
3. After commit, update the row with status code and response body. If the server dies between commit
   and this update, a retry finds a row with status 0 that is older than a few seconds. Answer it by
   reading the saved resource again (for example `GET /orders/:id` for a payment) instead of running the
   write again.

An interceptor that stores the key in a separate transaction **is not enough**: a crash between the sale
commit and the key insert gives a duplicate on the next retry.

### 3. Why the existing order lock doesn't help

`addPayment` locks the order (`SELECT … FOR UPDATE`) and checks `Order.version`. Every payment bumps the
version. That stops two payments **at the same moment** from both using the same old state. It does not
stop a **retry**: the retry arrives after the first payment has committed, reads the new version and
passes. Only the key can tell that the retry is the same request.

A retried payment that is larger than what is still owed is also covered by BACKEND_TICKET_OVERPAYMENT.md
(check the amount against what is owed). That limits the damage but doesn't replace this ticket. A retried
part payment that still fits the balance passes that check.

### 4. Clean up

Use a daily job or a delete on read to remove rows past `expiresAt` (the `@@index([expiresAt])` already exists).

## Acceptance checklist

Use the Dev tenant only. For each of the four routes:

- [ ] Send the request with `Idempotency-Key: K1` → 201. Send it again with the same key and body →
      same status and body, header `Idempotent-Replayed: true`, and **no new row** (order, payment,
      return, customer payment, ledger entry, stock movement, KOT, audit event).
- [ ] Same key `K1`, different body → 422 `IDEMPOTENCY_KEY_REUSED`, nothing saved.
- [ ] No header → works as today.
- [ ] Two copies with the same key sent at the same moment → exactly one row saved; the other answer is a
      replay or 409 `IDEMPOTENCY_IN_PROGRESS`.
- [ ] A request that fails validation (4xx) → retry with the same key and a fixed body is accepted (the key
      wasn't kept).

Also:

- [ ] Order total Rs 1,000: pay Rs 1,000 cash with key K2, then retry K2 → the replayed 201 (not 409
      `INVALID_STATUS`). The order has one payment.
- [ ] Order total Rs 1,000: pay Rs 400 with key K3, retry K3 → still one Rs 400 payment, order still OPEN.
- [ ] Credit sale part-paid with key K4, retry → customer outstanding goes up once.
- [ ] Rows older than 24 h are removed.
- [ ] Day end: cash shift expected cash = sum of cash payments, with no duplicates.

## Frontend status

- Already sends the key on the four routes and reuses it when retrying a request whose outcome is
  unknown. Nothing to change when this ships.
- After it ships we will add a live test: take a payment, drop the connection before the answer arrives,
  tap Pay again, and check that there is one payment and the receipt opens.
- Offline selling (`docs/OFFLINE_MASTER_PLAN.md`) depends on this: queued sales are uploaded with their key, so
  the same sale can be sent more than once safely.
- **2026-12-03, after the server change (A-412):** every signed-in write now sends a key (the server honours it
  on all of them). `IDEMPOTENCY_IN_PROGRESS` waits and resends (up to 10 times); `IDEMPOTENCY_ALREADY_SAVED` is
  worded and reloads the order; the keys of unanswered sales and payments survive a page reload. Live test still to
  run on Dev. Answers to the backend's questions: `FRONTEND_ANSWERS_2026-12-03.md`.

## Retest 2026-12-06

Release test of `fdc6025` against the local backend (`pos_backend` 4139e43), Pilot seed tenant on localhost:

- **Server side works.** Double-tapping Add to Table and Exact gave one order / one KOT (MAIN-000070) and one
  payment. A dropped connection during send-to-kitchen showed `409 IDEMPOTENCY_IN_PROGRESS` once and the till's
  resend succeeded.
- **Pay after a lost answer still goes wrong on the frontend.** The retry is not byte-identical: `pay()` re-reads
  the order, posts `amount: 0`, gets a new key and a `409 CONFLICT INVALID_STATUS`; the till says the payment
  didn't go through though the order is PAID with one payment (MAIN-000071). Money is safe. Frontend ticket:
  `FRONTEND_TICKET_PAYMENT_RETRY.md`. No backend change needed for this.
