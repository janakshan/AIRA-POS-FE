# Backend ticket: cash shift counts cash on the wrong till, shows no live figures, and cash in/out isn't audited

|                |                                                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | HR-004b / SCN-005 (Staff → Shifts, drawer tab); A-283; `staff.cashShifts` in `packages/api-client/src/real/staff.ts` (BE-GAP B15)                                                                                               |
| Priority       | High for 1 (expected cash is wrong whenever more than one device is used), Medium for 2–3                                                                                                                                       |
| Raised         | 2026-12-01                                                                                                                                                                                                                      |
| Status         | Done on the server 2026-12-03 (`pos_backend` 61cf28f); FE uses the full shift view (A-412)                                                                                                                                      |
| Server checked | Code at `pos_backend` f866801 (2026-11-29), rechecked at 824da54 (2026-12-01): `staff.service.ts` → `closeShift`, `addShiftEvent`, `getCurrentShift`; `staff.controller.ts`; `orders.service.ts` → `addPayment`, `createReturn` |
| Spec           | `backend-doc/phase-1/08-staff-shifts-meals.md` §4.13, §5 rules 19–22, `cashShiftView()`; `04-orders-and-sales.md` §9.5 (`Payment.deviceId`)                                                                                     |
| Related        | BACKEND_TICKET_VOID.md (fixed in 824da54: void writes REFUND rows); BACKEND_TICKET_OVERPAYMENT.md; BACKEND_TICKET_IDEMPOTENCY.md                                                                                                |

## Background

Each till (device) has one cash shift at a time. It is opened with a PIN and a float, takes cash in / cash
out during the day, and is closed with a count and a PIN. The server works out **expected cash**:

```
expectedCash = openingFloat + cashSales − cashRefunds + cashIns − cashOuts
```

At close, `variance = counted − expected` tells the manager whether the drawer is short or over. That only
means something if `cashSales` and `cashRefunds` are the cash that went through **this drawer**.

The Phase-1 spec decides this (08 §5 rule 22, 04 §9.5): every payment stores `Payment.deviceId`, the
device that took or handed out the money. Expected cash groups by it, falling back to `Order.deviceId`
only for old rows. It also says shift responses carry the events and live figures while the shift is open,
and that cash in/out is audited and capped.

## Problems and requested changes

### 1. Cash is counted on the till that created the order, not the till that took the money (high)

`closeShift` sums cash payments with:

```sql
FROM "Payment" p JOIN "Order" o ON o.id = p."orderId"
WHERE o."tenantId" = … AND o."deviceId" = ${shift.deviceId}
  AND p.method = 'CASH' AND p."createdAt" >= ${shift.openedAt}
```

`Payment.deviceId` exists in the schema, but `addPayment` and the REFUND payment in `createReturn` leave
it null. Only the void REFUND row (824da54) sets it, and the shift query doesn't read it. `Order.deviceId` is set once, when the order is created; resuming a held
sale on another till changes only `openedByDeviceId`. So:

| What happens in the shop                                                                   | Where the cash is counted today               | Result at close                                       |
| ------------------------------------------------------------------------------------------ | --------------------------------------------- | ----------------------------------------------------- |
| Waiter takes a dine-in order on a tablet, the counter till takes the cash                  | The tablet (usually has no shift), so nowhere | Counter drawer shows **over** by the bill             |
| Phone order or held sale started on Till 1, resumed and paid on Till 2                     | Till 1                                        | Till 1 **short**, Till 2 **over**                     |
| Return of last week's Till 1 sale, cash refund handed out at Till 2                        | Till 1's open shift (if it has one)           | Till 1 **over**, Till 2 **short**                     |
| Two counter tills at one location, either can settle any open bill (Current Sales, tables) | The till that rang the sale up                | Both drawers wrong by the bills the other one settled |

With one till and no tablets, the numbers happen to be right. They break as soon as a second device takes
orders, which is the normal restaurant setup (waiter tablets, kitchen-before-pay, Current Sales).

**Change (as spec 08 rule 22 / 04 §9.5):**

- Set `Payment.deviceId = X-Device-Id` (from the request context) on every payment row:
  - SALE payments in `addPayment`;
  - REFUND payments in `createReturn`;
  - refund rows added by a void (done in 824da54).
- Count expected cash with `COALESCE(p."deviceId", o."deviceId") = shift.deviceId`, so older rows still
  count somewhere.
- Bound it to the shift: `p."createdAt" >= openedAt AND (closedAt IS NULL OR p."createdAt" <= closedAt)`.
- **Don't** filter SALE rows by status. Since 824da54 a void sets the sale payment to REFUNDED **and**
  writes a REFUND row, so `SALE − REFUND` already nets it out. Dropping REFUNDED sale rows as well would
  subtract the voided cash twice. A sale voided at another till then shows as cash in on Till 1 and cash
  out on Till 2. That is right: each drawer handled that money.
- Use the same query for the live figures (2) and for close, so the two never disagree.

Rider-collected delivery: today the app records collect-on-delivery from whichever device marks the order
delivered, so that cash lands in that device's shift. The spec says rider cash should not hit a drawer.
Tell us if the server should leave those out (for example a `collectedBy: 'RIDER'` flag), and we'll send it.

### 2. An open shift has no events, no running totals and no expected cash (medium)

`GET /staff/cash-shifts/current`, `GET /staff/cash-shifts` and `POST /staff/cash-shifts` return the bare
`CashShift` row. While the shift is open:

- `events` aren't included, so the till can't list today's cash in / cash out;
- `cashSalesMinor`, `cashRefundsMinor` and `expectedCashMinor` are null; they are only filled at close.

So the till can't show "should be in the drawer: Rs X" during the day. The cashier can't check the drawer
before closing, and a manager can't take a mid-shift (X) reading. The app shows the float as expected cash
until close, which is misleading (BE-GAP B15). `POST /staff/cash-shifts/:id/events` returns only the new
event, and there is no `GET /staff/cash-shifts/:id`, so the app has to read the shift again from `current`
or the list.

**Change (as spec 08 `cashShiftView()`):** every shift response (list items, current, open, events, close)
returns the full view:

- `events[]` (ordered by `at`) with `id, type, amountMinor, note, byName, at`;
- `cashSalesMinor`, `cashRefundsMinor`, `cashInsMinor`, `cashOutsMinor`, `expectedCashMinor`. For OPEN
  shifts these are worked out now (same query as 1). For CLOSED shifts use the stored values.
- Add `GET /staff/cash-shifts/:id` (same view), for the drawer report and for reading a shift that isn't
  this device's current one.

A per-method breakdown (card, bank, credit totals for the shift) would make this the X / Z report. That can
be a follow-up ticket; the cash figures above come first.

### 3. Cash in / cash out isn't audited, checked or locked (medium)

`addShiftEvent` today:

- writes the `CashShiftEvent` **outside a transaction**, with **no audit entry**. The spec asks for
  `action: 'staff.shift.cash'` with type, amount and note;
- has **no cap**. Spec rule 20: a CASH_OUT larger than the current expected cash is
  `400 VALIDATION_FAILED`, `details: { reason: 'CASH_OUT_EXCEEDS_DRAWER', expectedCash, fieldErrors: { amount: 'validation.moreThanInDrawer' } }`;
- doesn't check the caller can access the shift's location, so any device in the tenant can add events to
  any shift;
- is guarded by **`pos.shift.view`** (`staff.controller.ts`), so a role that may only look at shifts can
  take money out. It should need the same permission as opening the drawer or the shift (spec:
  `pos.drawer.open`);
- validates `note` only as a string. The spec asks for 3–120 characters and `amount` ≤ 100,000,000.

**Change:** do it in one transaction:

1. lock the shift row `FOR UPDATE`;
2. work out expected cash;
3. apply the cap;
4. insert the event;
5. write the audit entry;
6. return the updated shift view (2).

Then tighten the permission, add the location check and complete the validation.

**Client decision (optional):** the spec has no PIN on cash in / cash out (the signed-in user is recorded).
If the business wants a manager PIN for **cash out**, accept an optional `verificationId` (action
`pos.shift.cash`) and record the approver on the event and in the audit, as the drawer and shift-open
actions do. We'll add the PIN step in the app.

## Acceptance checklist

Use the Dev tenant only, with two devices at Main (Till 1, Till 2), each with an open shift (float Rs 5,000):

- [ ] Till 1 creates a Rs 1,000 order; Till 2 takes Rs 1,000 cash for it. `GET current` on Till 2 shows
      `cashSalesMinor: 100000`, `expectedCashMinor: 600000`. Till 1 shows `cashSalesMinor: 0`.
- [ ] The payment row has `deviceId` = Till 2.
- [ ] Return of a Till 1 sale, cash refund given at Till 2 → Till 2 `cashRefundsMinor` goes up, Till 1 unchanged.
- [ ] Held sale started on Till 1, resumed and paid on Till 2 → counted on Till 2.
- [ ] After a cash in of Rs 500 and a cash out of Rs 200 on Till 2, `GET current` lists both events and
      `expectedCashMinor` = 5,000 + 1,000 − refund + 500 − 200 (in minor units).
- [ ] Cash out of expected + 1 → 400 `CASH_OUT_EXCEEDS_DRAWER`; nothing saved. Cash out of exactly expected → 200.
- [ ] Each cash in / cash out has a `staff.shift.cash` audit entry.
- [ ] A role with `pos.shift.view` only → 403 on `POST /:id/events`.
- [ ] Close Till 2 counting exactly the expected cash → `varianceMinor: 0`. The figures stored at close
      equal the last live figures.
- [ ] Payments made after a shift closed don't change that shift's stored figures.
- [ ] `GET /staff/cash-shifts/:id` returns the same view.

## Frontend status

- The app already sends `X-Device-Id` on every request, so `Payment.deviceId` can be filled without any app change.
- `toShift` already reads `events`, `cashSalesMinor`, `cashRefundsMinor` and `expectedCashMinor` from the
  response. When 2 ships, the live figures appear on the Shifts screen. We'll then drop the B15 fallback
  (expected = float) and the "Reading the shift" fallback, and use `GET /:id`.
- `CASH_OUT_EXCEEDS_DRAWER` is already translated (en/ta/si) and shown in mock mode, so nothing to change for 3.
- If the client wants a PIN on cash out, we add the PIN step and send `verificationId`.
- Not yet in the app: a rule that a till must have an open shift before it can sell, and an X / Z report
  screen. Both are planned once 1 and 2 ship.
- **2026-12-03, after the server change (A-412):** cash in / out takes the shift from the answer (the "Reading the
  shift" fallback is gone). `CASH_OUT_EXCEEDS_DRAWER` shows "Only Rs X in the drawer." from `expectedCash`. An event's
  approver shows as "approved by …". No PIN step yet: see Q1 in `FRONTEND_ANSWERS_2026-12-03.md`.
