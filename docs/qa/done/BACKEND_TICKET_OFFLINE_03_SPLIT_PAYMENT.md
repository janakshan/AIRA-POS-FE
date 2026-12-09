# Backend ticket OFFLINE-03: split / mixed payment in one request

> **Status 2026-12-09:** **Done** (`pos_backend` aceb1ca, local server at 21199ea). Checked live on the local backend (`qa/offline-2026-12-09/logs/probe-be.log`): `POST /orders/:id/payments/batch` cash + card → 201 PAID with two payments; two CASH tenders → 422; more than is due → 409 `PAYMENT_EXCEEDS_DUE`, nothing saved. Offline, a card part payment made on the till uploaded with the right amount (MAIN-97-000006, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`). Left as a note, not a blocker: when earlier tenders already cover the bill, the last one gets a 422 "amount ≥ 1" instead of a clearer reason. The till still sends tenders one at a time (FE choice, A-417).
> this ticket adds one atomic request for several tenders.

|              |                                                                                 |
| ------------ | ------------------------------------------------------------------------------- |
| Frontend ref | `features/pos/components/payment-dialog.tsx` ("one method per sale"), plan §4.4 |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §4.2, §4.4; phase 3                               |
| Priority     | Medium                                                                          |
| Raised       | 2026-12-08                                                                      |
| Depends on   | OFFLINE-01 (payment ids, `occurredAt`, `shiftId`)                               |
| Size         | 1–2 days                                                                        |

## Background

- `POST /orders/:id/payments` (`orders.controller.ts:143`, `orders.service.ts:690-930`) takes **one** tender. A
  payment smaller than what is owed is a part payment; the order becomes `PAID` when the payments reach the total
  (`isFullyPaid`, `:837-850`), and stock and takeaway KOTs are posted then (`:860-880`).
- So "Rs 500 cash + the rest by card" works today as two requests. If the connection drops between them, the bill is
  left half paid, and the cashier has to finish it by hand.
- Change is worked out per cash payment (`tenderedAmount − amount`).

## Ask

`POST /orders/:id/payments/batch`, same permission and checks as a single payment, all tenders in **one transaction**:

```jsonc
// request
{
  "tenders": [
    { "id": "pay_01J…", "method": "CASH", "amount": 50000, "tenderedAmount": 50000 },
    { "id": "pay_01J…", "method": "CARD", "amount": 31000, "reference": "123456" },
  ],
}
// 201 response: the order, exactly as POST /orders/:id/payments returns it (status, payments, totals with
// amountPaid / amountDue / changeAmount)
```

Rules:

- 1 to 6 tenders. Each tender has the fields of `PaymentDto` (`method`, `amount`, `tenderedAmount`, `reference`,
  `customerId`) plus the optional `id` (OFFLINE-01).
- `amount` is required on every tender except the last, which may leave it out to mean "what is still owed".
- **At most one `CASH` tender**, and only it may carry `tenderedAmount`; change = `tenderedAmount − amount` on it.
- The sum must not exceed what is owed: `409 PAYMENT_EXCEEDS_DUE` (same details as today), nothing saved.
- `CREDIT` needs a customer on the order (`409 CREDIT_REQUIRES_CUSTOMER`); disabled methods are refused as today.
- Stock check, `PAID`, `paidAt`, stock movements and takeaway KOTs happen once, when the batch makes the order fully
  paid. Idempotency works on the whole request.
- Each payment row gets `occurredAt` and `shiftId` (OFFLINE-01).

## Acceptance

- Cash 500 + card 310 on an 810 bill: one request, the order is `PAID`, two payments, change 0, stock posted once.
- Cash tendered 1,000 for 500 + card 310 on 810: change 500.
- Two cash tenders → `422 VALIDATION_FAILED` on `tenders`.
- A sum over the due → `409 PAYMENT_EXCEEDS_DUE`, no payment saved.
- The receipt lists both payments; the shift counts only the cash part.

## Example (local backend, Dev tenant only)

```bash
curl -s -X POST http://localhost:3000/api/v1/orders/$ORDER/payments/batch \
  -H "Authorization: Bearer $DEV_TOKEN" -H "X-Location-Id: $DEV_LOCATION" -H "X-Device-Id: $DEV_DEVICE" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" \
  -d '{"tenders":[{"method":"CASH","amount":50000,"tenderedAmount":50000},{"method":"CARD"}]}'
```

## Frontend side

The payment dialog takes several tenders. Until this ships, the `real/` adapter sends them as consecutive single
payments (works today, but can leave a bill part-paid if the connection drops; the till then shows what is still owed).
Offline, the tenders are part of the uploaded order (OFFLINE-11).
