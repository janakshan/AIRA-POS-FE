# Backend ticket: payments larger than the bill are accepted, change isn't saved, paid/due never update

|                |                                                                                                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | POS-008; `pay` and `amountDue` in `packages/api-client/src/real/orders.ts` / `real/mappers/order.ts`; `hooks/use-payment.ts`                                                                                         |
| Priority       | High for 1 (cash-up and customer balances can be wrong), Medium for 2–3                                                                                                                                              |
| Raised         | 2026-12-01                                                                                                                                                                                                           |
| Status         | Done on the server 2026-12-03 (`pos_backend` 63c3ce3); FE reads paid / due / change (A-412)                                                                                                                          |
| Server checked | Code at `pos_backend` f866801 (2026-11-29), still the same at 824da54 (2026-12-01): `orders/dto/payment.dto.ts`, `orders.service.ts` → `addPayment`, `common/utils/money.utils.ts`, `staff.service.ts` → close shift |
| Seen live      | Dev tenant 2026-11-28, MAIN-000269 (`docs/qa/PILOT_TEST_DATA_2026-11-28.md`)                                                                                                                                         |
| Related        | BACKEND_TICKET_IDEMPOTENCY.md (a retried part payment is the most likely way to overpay); BACKEND_TICKET_VOID.md (cash-up)                                                                                           |

## Background

`POST /orders/{id}/payments` takes `{ method, amount, tenderedAmount?, reference? }`:

- `amount`: what goes onto the bill (minor units);
- `tenderedAmount`: for cash, what the customer handed over. The difference is the change.

The order is set to PAID when the captured payments reach the total. One bill can have several payments
(split payment, deposit then balance).

On 2026-11-28, MAIN-000269 (takeaway, total **Rs 450**) was paid **Rs 225 + Rs 450 cash**. The server
accepted both. It now holds **Rs 675** of cash payments against a Rs 450 bill, with no change recorded.
The second payment came from a test script that read `totals.amountDue` from `GET /orders/{id}`. That value
still said Rs 450 after the first payment (see problem 3).

## Problems and requested changes

### 1. No check that a payment fits what is still owed (high)

`addPayment` checks the status (OPEN/HELD), the kitchen-before-pay rule, credit needing a customer, and
that the method is enabled. **It never compares `amount` with what is still owed.** `PaymentDto` has only
`@Min(1)` on `amount`. Any amount is saved as a CAPTURED payment, and the order turns PAID as soon as the sum
reaches the total.

What a payment over the bill does:

| Method               | Effect                                                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| CASH                 | Close-shift `cashSales` sums `Payment.amount`, so **expected cash is too high** and the drawer looks short (MAIN-000269 would add Rs 675, not Rs 450) |
| CREDIT               | Customer `outstandingMinor` and the ledger go up by more than the bill                                                                                |
| CARD / BANK_TRANSFER | Card and bank totals are higher than the sales they belong to                                                                                         |

How it can happen from a till:

- the same part payment retried after a timeout (see BACKEND_TICKET_IDEMPOTENCY.md);
- two devices settling the same open bill (shared table, waiter tablet and counter). Each sees the old
  balance. The second request reads the order after the first has committed, so the version check passes.
- any client or script that trusts `totals.amountDue` (problem 3).

**Change:** inside the transaction, after `SELECT … FOR UPDATE`, work out what is still owed from the
order's payments as they are now:

```
amountDue = total − Σ(CAPTURED SALE payments) + Σ(REFUND payments)
```

- If `amount > amountDue`, answer **409 `PAYMENT_EXCEEDS_DUE`** with `details: { amountDue }`.
  ("This bill only has Rs 225.00 left to pay.")
- If `amountDue` is already 0, the existing `INVALID_STATUS` is fine.
- Do the check after the lock and version check, so two payments at the same moment can't both pass it.

### 2. Change isn't saved (medium)

`Payment.changeAmount` exists in the schema but is never written. `tenderedAmount` is saved as sent, with
no check that it covers `amount`.

**Change:** for `method = CASH`:

- if `tenderedAmount` is sent, it must be ≥ `amount`; otherwise 422 `VALIDATION_FAILED` on `tenderedAmount`;
- save `changeAmount = tenderedAmount − amount` (0 when equal, `null` when no tendered amount was sent);
- `amount` stays the money kept against the bill, so the cash-up formula doesn't change.

For other methods, ignore or reject `tenderedAmount`, and save `changeAmount` as `null`.

Return `tenderedAmount` and `changeAmount` on each item of `payments[]` in the order response. Receipts,
reprints on another till and the X/Z report can then show change without working it out again.

### 3. `totals.amountPaid` / `amountDue` / `changeAmount` never change after a payment (medium)

`computeTotals` (`money.utils.ts`) returns `amountPaid`, `amountDue` and `changeAmount`. These are saved
into `Order.totals` when lines change, with `amountPaid` defaulting to 0. `addPayment` never works the
totals out again. So on every order, **paid and fully paid ones included**, `GET /orders/{id}` returns:

```json
"totals": { "total": 45000, "amountPaid": 0, "amountDue": 45000, "changeAmount": 0 }
```

Anything that reads these fields gets the wrong answer: the test script above, the reports and
integrations to come, and offline sync later.

**Change:** after each payment (and each refund or void that reverses a payment), update `Order.totals`
with:

- `amountPaid` = captured SALE payments − REFUND payments;
- `amountDue` = max(0, total − amountPaid);
- `changeAmount` = sum of `Payment.changeAmount` on the order.

Do the same wherever lines or adjustments change totals on an order that already has payments
(`computeTotals` takes `amountPaid`; pass the real value instead of the default 0). A one-off backfill for
existing orders would be good, so old orders read correctly.

## Acceptance checklist

Use the Dev tenant only. Order total Rs 450:

- [ ] Pay Rs 225 cash → 201; `GET /orders/{id}` shows `amountPaid: 22500`, `amountDue: 22500`, status OPEN.
- [ ] Then pay Rs 450 → **409 `PAYMENT_EXCEEDS_DUE`**, `details.amountDue: 22500`; nothing saved.
- [ ] Then pay Rs 225 → 201, status PAID, `amountPaid: 45000`, `amountDue: 0`.
- [ ] New order Rs 450, cash `amount: 45000, tenderedAmount: 50000` → `changeAmount: 5000` on the
      payment and in `totals.changeAmount`.
- [ ] Cash `amount: 45000, tenderedAmount: 40000` → 422.
- [ ] Credit order Rs 450, pay Rs 500 credit → 409; customer outstanding unchanged.
- [ ] Two devices: both load the Rs 450 bill; device A pays Rs 300, device B then sends Rs 450 → 409.
- [ ] Close the shift after these: expected cash = float + cash kept on bills (no overpayment counted).
- [ ] After a void or return, `totals.amountPaid` / `amountDue` match the payments.

## Frontend status

- The till already sends `amount` = what is owed (cash: the smaller of tendered and owed) and
  `tenderedAmount` for cash. It works out what is owed from the payment rows, not from `totals.amountDue`,
  and shows change from tendered − amount. So the app itself doesn't overpay today. The risk is retries and
  two devices.
- When 1 ships: show `PAYMENT_EXCEEDS_DUE` as "This bill was already partly paid. Rs X left to pay", then
  reload the order.
- When 2 and 3 ship: read `changeAmount` and `totals.amountPaid/amountDue` from the server and drop the
  frontend calculations.
- MAIN-000269 was voided during the 2026-11-28 cleanup, so its Rs 225 overpayment is out of sales. That void
  ran before 824da54, so no REFUND rows were written for it.
- **2026-12-03, after the server change (A-412):** paying sends what the server says is owed (`totals.amountDue`);
  `amountPaid` / `amountDue` / `changeAmount` and `payments[].changeAmount` are read from the server.
  `PAYMENT_EXCEEDS_DUE` shows "This bill only has Rs X left to pay…" and reloads the order. Live test still to run
  on Dev.
