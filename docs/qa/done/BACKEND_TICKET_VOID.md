# Backend ticket: voiding a paid sale — cash-up, returns, and "same day" in Sri Lanka time

> **Status 2026-12-07:** **Fixed** in `824da54` (409 `ORDER_HAS_RETURNS`, same day in the tenant's time zone, SALE payments REFUNDED + a REFUND row so the cash-up nets to zero); checked in code and in the release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5): Return-then-Void explains why not (pass), void refunds cash (item 1), shift close counted vs expected right (pass).

|                |                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | POS-012, A-225; `voidBlock` in `apps/web/src/features/pos/lib/order-rules.ts`; `orders.void`                    |
| Priority       | High for 1 (the cash-up is wrong after every cash void), Medium for 2–3                                         |
| Raised         | 2026-12-01                                                                                                      |
| Status         | **Fixed**: see the 2026-12-07 status above                                                                      |
| Server checked | Code at `pos_backend` f866801 (2026-11-29): `orders.service.ts` → `voidOrder`, `staff.service.ts` → close shift |
| Related        | BACKEND_TICKET_REPORT_TIMEZONE.md (same UTC problem in reports)                                                 |

## Background

A paid sale can be voided the same day (`POST /orders/{id}/void`, permission `pos.order.void`, PIN for
`pos.invoice.void`). Today the server:

- sets the order to VOIDED (never deleted) and writes an audit entry;
- reverses the sale's stock movements;
- reverses **credit** (on-account) payments: payment → REFUNDED, ledger entry, customer balance down;
- refuses non-PAID orders and sales not paid "today".

The app offers Void on Sales → Orders → a sale, and in the till's sales history. It hides Void when the
sale has returns or was paid on an earlier day (Return is used instead).

## Problems and requested changes

### 1. The cash-up still expects a voided sale's cash (high)

`closeShift` computes

```
expectedCash = openingFloat + cashSales − cashRefunds + cashIns − cashOuts
```

where `cashSales` sums every `Payment` with `method = CASH, kind = SALE` on the till since the shift
opened, **whatever the order's or payment's status**. `voidOrder` doesn't touch cash (or card) payments,
so after a cash sale is voided and the money handed back:

- the cash-up expects that money and shows the drawer **short** by the sale's amount;
- while every sales report already leaves VOIDED orders out (`o."status" = 'PAID'`), so the cash-up and
  the sales report disagree.

**Change:** in `voidOrder`, mark every CAPTURED SALE payment of the order as reversed, not only credit:

- set CASH / CARD / other payments to `REFUNDED` (as credit already is), so `cashSales` no longer counts
  them — or add a REFUND payment row of the same method and amount (kind `REFUND`), so the shift sees
  `cashRefunds`. Either works; the REFUND row is clearer on the drawer history. Please say which.
- Card payments: the server can't reverse the card terminal, but the record must say the money was given
  back (the cashier does the terminal reversal), so card totals in the cash-up/Z report are right too.
- Return the reversed payments in the order response (`payments[].status`), so the receipt and sale
  page can show "Voided — Rs 1,200 cash returned".

### 2. A sale with returns can be voided through the API (medium)

`voidOrder` has no returns check. The app blocks it (`voidBlock`: "return the remaining items instead"),
but a direct API call can void a sale that already had items returned. Its stock is then put back
**twice** (once by the return, again by the void), and a refund that was already paid is not taken into
account.

**Change:** if the order has any return, answer **409 `ORDER_HAS_RETURNS`** ("Return the remaining
items instead of voiding").

### 3. "Same day" is decided in UTC, not Sri Lanka time (medium)

The same-day check compares `paidAt` and `now` with `getFullYear/getMonth/getDate`, i.e. in the server's
time zone (UTC on EC2, see the related ticket). Sri Lanka is UTC+5:30:

| Paid (Sri Lanka) | Paid (UTC)   | Voided at (Sri Lanka) | Server says               | App says |
| ---------------- | ------------ | --------------------- | ------------------------- | -------- |
| 1 Dec 01:30 AM   | 30 Nov 20:00 | 1 Dec 09:00 AM        | 409 `VOID_WINDOW_EXPIRED` | allowed  |
| 30 Nov 11:00 PM  | 30 Nov 17:30 | 1 Dec 00:30 AM        | allowed (both 30 Nov UTC) | blocked  |

Late-night sales (the busiest time for a restaurant closing after midnight) are the ones affected.

**Change:** compare calendar days in the tenant's time zone (`Asia/Colombo` for Vinmeen; a tenant/location
setting if one exists, as asked in the report time-zone ticket). Optional: let the business day end at a
set hour (e.g. 4 AM) so a sale at 1 AM still belongs to "tonight".

## Acceptance checklist

- [ ] Open a shift, pay a Rs 1,000 cash sale, void it, close the shift with the float counted: expected
      cash = opening float, variance 0.
- [ ] Same with a card sale: card total for the shift excludes it.
- [ ] Credit sales behave as today (balance goes back down).
- [ ] Void a sale that has a return → 409 `ORDER_HAS_RETURNS`; stock unchanged.
- [ ] Sale paid at 01:30 Asia/Colombo, voided at 09:00 the same Colombo day → 200.
- [ ] Sale paid at 23:00 Asia/Colombo, voided at 00:30 the next Colombo day → 409 `VOID_WINDOW_EXPIRED`.

## Frontend status

Done 2026-12-02, against the server code at `824da54`:

- **1. Payments given back:** a voided sale's receipt prints what went back, per method, under the
  payments: "Voided · Cash returned : 1,200.00" (`Receipt.returned`, built from the REFUND rows by
  `voidReturns` in `@rbp/utils`; credit reads "Voided · taken off the account"). The sale's page
  already listed the REFUND rows. Mock mode writes the same rows.
- **2. `ORDER_HAS_RETURNS`:** shown as "This sale has returns — return the remaining items instead of
  voiding." (`errorReasons` in `common.json`). The app still hides Void on such sales first.
- **3. Colombo day:** `VOID_WINDOW_EXPIRED` reads "Only today's sales can be voided. Use Return for
  older sales." The app's own check uses the till's local day, which is the same in Sri Lanka.
- The mock answers with the server's reason codes (`ORDER_HAS_RETURNS`, `VOID_WINDOW_EXPIRED`).

Still to check live on the Dev tenant: the acceptance list above (cash-up after a cash void, card
totals, the 01:30 / 23:00 Colombo cases).
