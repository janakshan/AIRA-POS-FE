# Frontend answers: backend changes of 2026-12-03 (FRONTEND_GUIDE_2026-12-03)

|         |                                                                 |
| ------- | --------------------------------------------------------------- |
| For     | Backend team                                                    |
| From    | Frontend                                                        |
| Date    | 2026-12-03                                                      |
| Answers | FRONTEND_GUIDE_2026-12-03 (`pos_backend` `08195ed` … `4139e43`) |
| App     | `feat/api-integration`, A-412 in `docs/ASSUMPTIONS.md`          |

**DRAFT.** Answers marked _(to confirm)_ are the frontend's proposal and wait for the client or the product
owner. The others are frontend decisions.

---

## 1. What the app does now, per ticket

| Ticket        | Done in the app                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IDEMPOTENCY   | `Idempotency-Key` on **every** signed-in write (not only the four routes). The same request retried within 10 min of an unknown outcome sends the same key. Keys of unanswered sales and payments survive a page reload (localStorage, filed by a hash of the request). `IDEMPOTENCY_IN_PROGRESS`: waits `retryAfterSeconds` (1 s) and resends, up to 10 times. `IDEMPOTENCY_ALREADY_SAVED`: no retry, message, order reloaded. |
| TIMEOUT       | `503 SERVER_BUSY` is sent once more after `Retry-After` (2 s), with the same key. Then "The server is busy and nothing was saved. Try again. (Ref K6KMGDCM · 14:05)". The client limit is still 30 s (see Q7).                                                                                                                                                                                                                  |
| OVERPAYMENT   | The amount sent is what the server says is still owed (`totals.amountDue`). `amountPaid` / `amountDue` / `changeAmount` and `payments[].changeAmount` are read from the server. `PAYMENT_EXCEEDS_DUE` → "This bill only has Rs X left to pay…" and the order is reloaded.                                                                                                                                                       |
| CASH_SHIFT    | The shift is the server's full view; cash in / out takes the shift from the answer (no second call). `CASH_OUT_EXCEEDS_DRAWER` → "Only Rs X in the drawer." under the amount. An event with an approver shows "approved by …". No PIN step yet (Q1).                                                                                                                                                                            |
| STOCK_AT_SALE | `stockAtSale` removed from the missing capabilities: Settings → Locations saves BLOCK / WARN. `OUT_OF_STOCK` and `INSUFFICIENT_STOCK` → "Not enough stock: Milk Packet (3 left)". `stockWarnings` is not read yet: in WARN the till already shows "Only N left" from its own stock figures.                                                                                                                                     |
| KOT_PRINTS    | On since this morning (`kots.print` calls the route, `kotPrints` removed). Now also: a role with `pos.sale.create` (Cashier) can list and print a sale's KOTs.                                                                                                                                                                                                                                                                  |
| PARCEL_LINES  | On since this morning (`lineServiceType` removed).                                                                                                                                                                                                                                                                                                                                                                              |

## 2. Answers

**Q1. Cash out PIN.** _(to confirm)_ Proposal: **always** ask for a manager PIN on **cash out**, never on cash in.
Then the server can require `verificationId` (action `pos.shift.cash`) on CASH_OUT. We add the PIN step when this is
confirmed; until then the app sends no `verificationId`.

**Q2. Customer on-account cash.** Yes, it is used: Customers → a customer → **Receive payment** takes Cash, Card or
Bank transfer (`POST /customers/{id}/payments`), for anyone with `pos.drawer.open` or `customer.manage`, and the
cashier can do it on the till. Please add the till (`X-Device-Id`, always sent) to the payment and count CASH in that till's
shift.

**Q3. Removing lines after a part payment.** Please **refuse** it (409, with a `details.reason` of your choice, e.g.
`LINES_BELOW_PAID`, and `amountPaid` / `total` in `details`). The till has no refund step when a bill is edited, so
the extra would stay on the order unseen. We will word the reason ("Already paid Rs X: return the items instead").

**Q4. Rider-collected delivery cash.** _(to confirm)_ The app has no "rider collects" flow: a delivery is paid on
the till (before or after it leaves), and that payment counts on the till that records it. That is what we want
for now, so no flag. If the client wants cash-on-delivery handed in later, we will ask for a flag then.

**Q5. Parcel "Later" items.** Neither is needed now. (a) Hold parcels until the bill: not asked for. (b) Changing an
unsent line between Dine-in and Takeaway: the client asked us on 2026-12-03 to **remove** that switch (an item in the
wrong part is removed and added again, A-407).

**Q6. Vinmeen stock setting.** _(to confirm)_ The client decides; the owner switches it in Settings → Locations →
"When an item is out of stock" (it is per location). A list of what went below zero would help them decide: yes,
please (as a report or a filter on stock movements).

**Q7. Timeout on the till.** _(to confirm)_ Proposal: lower the till's limit from 30 s to **15 s** once the deploy
is live. A separate "did it save?" check is no longer needed: every write now carries a key, and the key of an
unanswered sale or payment survives a reload, so retrying the same request gets the first answer back
(`Idempotent-Replayed`) instead of a second sale.

**Q8. `IDEMPOTENCY_ALREADY_SAVED` / `SERVER_BUSY` text.** We translate by code (English, Tamil, Sinhala) and don't
show the server's `message`. Our wording:

- `SERVER_BUSY`: "The server is busy and nothing was saved. Try again." + "(Ref K6KMGDCM · 14:05)".
- `IDEMPOTENCY_ALREADY_SAVED`: "This was already saved. Refresh to see it before trying again."
- `IDEMPOTENCY_IN_PROGRESS` (only if still running after ~10 tries): "The server is still saving this. Wait a
  moment, then refresh to check before trying again."

**Q9. Message language.** We build the text from `code` + `details.reason` + `details` (translated); `message` is
only the fallback for a reason we don't know yet. So please keep these `details` fields stable: `items[].name`,
`items[].onHand` (OUT_OF_STOCK), `name` / `onHand` (INSUFFICIENT_STOCK), `amountDue` (PAYMENT_EXCEEDS_DUE),
`expectedCash` (CASH_OUT_EXCEEDS_DRAWER).

**Q10. X / Z report.** _(to confirm)_ Not for the next release unless the client asks: the app has no X / Z screen
yet. When it does, it will need the per-method totals (card / bank / credit) at shift close.

**Q11. Old KOTs.** OK as you did it (every ticket made before the deploy counts as printed once). Until 2026-12-03
the till could skip a print at Add to Table, so a skipped ticket of an order still open at the deploy would reprint
as COPY. The deploy is after closing, so there should be none.

## 3. Test on Dev after the deploy

We run the checklist of the guide (§4) on the Dev tenant only, against the server you name, and report back.

**Local run, 2026-12-03:** the local backend (`pos_backend` `4139e43`, seed tenant) through the app's own client and
real adapter: `packages/api-client/live/guide-2026-12-03.live.ts`, **27 / 27 steps passed**. Checked: same key twice →
same order + `Idempotent-Replayed`; same key, other body → 422 `IDEMPOTENCY_KEY_REUSED`; a double tap through the app
client → one order (the second copy waits through `IDEMPOTENCY_IN_PROGRESS`); `PAYMENT_EXCEEDS_DUE` with `amountDue`,
nothing saved; cash with change → `changeAmount`, `amountPaid`, `amountDue` 0; the cash sale raises this till's
expected cash; `CASH_OUT_EXCEEDS_DRAWER` with `expectedCash`; the cash in / out answer is the whole shift;
`GET /staff/cash-shifts/{id}`; `stockAtSale` on the settings; WARN → saved with `stockWarnings`; a stock adjustment
below zero → `INSUFFICIENT_STOCK` with `name` / `onHand`; KOT print `copy` false then true, `printCount`; a Cashier
lists and prints the sale's KOTs. Not run: BLOCK (the local location is on WARN; the setting wasn't changed) and
`SERVER_BUSY` (needs the backend to force one). The Dev run after the deploy is still to do.
