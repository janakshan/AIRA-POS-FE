# Backend ticket: takeaway / delivery paid at the counter never reach the kitchen (no KOT on payment)

|                |                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| Frontend ref   | Mock `apps/web/src/mocks/handlers/orders.ts` (payment → `createKots`), `receipt-dialog.tsx`             |
| Priority       | **High**: paid food is not cooked — the kitchen gets no ticket and no KDS entry                         |
| Raised         | 2026-11-27                                                                                              |
| Status         | **Fixed** — server verified 2026-11-28 in the Dev tenant; frontend send-before-pay removed the same day |
| Server checked | `pos_backend` `40e62b9` (`OrdersService.addPayment`, `RestaurantService.createKots`)                    |

## Problem

A takeaway or delivery sale is usually paid straight away at the counter: the cashier taps the items
and presses CASH, without "Send to kitchen". On the server, paying only records the payment. No
kitchen ticket (KOT) is created, so:

- nothing prints in the kitchen, and nothing shows on the kitchen display;
- the receipt's automatic kitchen print after the bill finds no ticket and prints nothing;
- "KOT only" on the Paid screen shows "No kitchen tickets for this order".

Dine-in is not affected: those orders go through "Add to Table" (`POST /orders/{id}/send`) first.

`RestaurantService.createKots` exists for exactly this ("Create KOTs from an external caller (e.g.,
orders module at payment time)", and `RestaurantModule` exports the service for it), but nothing
calls it: `OrdersModule` imports only `InventoryModule`, and `OrdersService.addPayment` has no
kitchen step.

## Repro (real backend)

1. Location with the `KOT` feature; a product with a kitchen station at that location
   (Catalog → Location products → Kitchen station), e.g. Fried Rice → Main Kitchen.
2. POS → Takeaway → add Fried Rice → CASH → pay the exact amount
   (`POST /orders` then `POST /orders/{id}/payments`, never `/send`).
3. `GET /kots?includeCompleted=true` → no KOT with that `orderId`.
   Expected: one `SEND` KOT for Main Kitchen with `1 x Fried Rice`.

## Expected behaviour

When a **TAKEAWAY** or **DELIVERY** order becomes **fully paid**, and the tenant has the `KOT`
feature, every line with unsent quantity (`quantity > sentQuantity`) whose product has a kitchen
station at the location goes to the kitchen in the same transaction — the same result as calling
`POST /orders/{id}/send` just before paying:

- one `SEND` KOT per station (`createKots(tx, ctx, order, 'SEND', items)`), numbered as today;
- `OrderLine.sentQuantity = quantity` for those lines (so a later `/send` or reprint doesn't
  duplicate them);
- delivery orders: advance the delivery to `PREPARING` (forward only), as `sendToKitchen` does;
- items without a station are skipped (counter items, bottled drinks), as today.

DINE_IN is unchanged: the waiter sends it to the kitchen as the meal goes.

## Changes asked for

1. `orders.module.ts`: import `RestaurantModule`; inject `RestaurantService` into `OrdersService`.
2. `OrdersService.addPayment`, inside the transaction, in the `isFullyPaid` branch:
   - if `order.type` is `TAKEAWAY` or `DELIVERY` and the tenant has `KOT`, collect
     `order.lines.filter(l => l.quantity > l.sentQuantity)` and call
     `restaurantService.createKots(tx, ctx, order, 'SEND', lines.map(line => ({ line, quantity: line.quantity - line.sentQuantity })))`;
   - set `sentQuantity = quantity` on those lines; for DELIVERY, move the delivery to `PREPARING`.
     Simplest is to reuse the body of `sendToKitchen` as a `tx`-taking helper and call it from both.
3. Audit: write the same `pos.order.send` audit entry that `/send` writes.
4. Optional: return the created KOTs in the payment response (`{ payment, fullyPaid, kots }`). The
   frontend reads them from `GET /kots` today, so this isn't required.

## What the frontend does

- Mock mode already behaves as above (`mocks/handlers/orders.ts`, "Takeaway/delivery paid at the
  counter: anything not yet sent goes to the kitchen now").
- After printing the bill, the receipt dialog prints any takeaway / delivery KOTs this till hasn't
  printed yet (`printKitchenTickets('auto')`); it starts working as soon as the server creates them.
- Until this is deployed, the real adapter sends unsent kitchen items with
  `POST /orders/{id}/send-to-kitchen` just before paying a takeaway / delivery order
  (`packages/api-client/src/real/orders.ts` `pay`, A-234; BE-GAP workaround, remove it afterwards).
  Checked on the live server 2026-11-28: the audit log shows a separate `pos.order.send` ~0.3 s
  before each `order.payment` (e.g. MAIN-000243, MAIN-000249), so the server still doesn't do it
  itself. It costs an extra round trip per takeaway sale and isn't atomic with the payment.

## Retest 2026-11-28 (Pilot, `loc_MAIN`, raw HTTP, no `/send` calls)

| Check                       | Order       | Result                                                                                                                 |
| --------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| Takeaway, one payment       | MAIN-000267 | ✅ payment response `kots: [1]`; KOT-MAIN-000190 `SEND` Main Kitchen, 2× Vegetable Kottu Roti; line `sentQuantity` 2/2 |
| Sent first, then paid       | MAIN-000268 | ✅ one KOT only; payment returns `kots: []`                                                                            |
| Split payment               | MAIN-000269 | ✅ half: `fullyPaid=false`, no KOT; rest: `fullyPaid=true`, 1 KOT                                                      |
| Takeaway, counter item only | MAIN-000270 | ✅ paid, no KOT                                                                                                        |
| Delivery                    | MAIN-000271 | ✅ 1 KOT, delivery `PREPARING`                                                                                         |
| Dine-in (counter item)      | MAIN-000272 | ✅ paid, no KOT from the payment                                                                                       |
| Tenant without `KOT`        | —           | not tested (no such tenant on the test server)                                                                         |

## Acceptance

- Takeaway with a station item, paid in one payment → one KOT per station, lines `sentQuantity`
  = `quantity`, KOT visible on `GET /kots` and the kitchen display.
- Takeaway sent to the kitchen first, then paid → no second KOT.
- Split payment (two partial payments) → KOTs only when the order becomes fully paid.
- Dine-in paid → no KOT created by the payment.
- Takeaway with only non-station items → no KOT, payment succeeds.
- Tenant without `KOT` → no KOT, payment succeeds.
