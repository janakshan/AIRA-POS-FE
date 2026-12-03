# Backend ticket: stock check at sale, set per location to "block" or "warn"

|                |                                                                                                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-405; Settings → Locations (SET-002) "When an item is out of stock"; `features/catalog/lib/stock.ts`; capability `stockAtSale` in `lib/integration.ts`                     |
| Priority       | High: stock goes below zero without anyone seeing it, so the stock report and low-stock alerts can't be trusted                                                             |
| Raised         | 2026-12-01                                                                                                                                                                  |
| Status         | Done on the server 2026-12-03 (`pos_backend` ad66c80); FE capability `stockAtSale` on                                                                                       |
| Server checked | Code at `pos_backend` 824da54 (2026-12-01): `inventory/stock.service.ts` (`assertCanSell`, `postMovement`), `orders.service.ts`, `staff/staff-meal-writer.ts`, `pos-config` |
| Spec           | `backend-doc/phase-1/00-README.md` D4; `07-stock-ledger.md` §3.7.3–3.7.4, §10.2; P1-04 R-20                                                                                 |
| Decision       | **Client, 2026-12-01:** make it a setting. Each location chooses **Block the sale** or **Warn and allow**                                                                   |

## Background

The spec (D4, P1-07 §3.7.4) says an item with nothing on hand can't be sold. The server re-checks at save
and at payment and answers `409 OUT_OF_STOCK`. The client wants this to be a choice. A shop with good
stock counts blocks the sale. A shop still setting up its counts, or a bakery that bakes all day, warns the
cashier and lets the sale go through.

**Today the server does neither.**

- `StockService.assertCanSell` exists (`stock.service.ts:99`) but **nothing calls it**. `POST /orders`,
  `PUT /orders/{id}/lines`, `POST /orders/{id}/payments` and staff meals never check stock.
- At payment, `postSaleMovement` → `postMovement` takes on hand below zero, and nothing records that it happened.
- `postMovement` has **no negative-stock rule for any movement type**. Spec §3.7.3: only SALE may go below
  zero; adjustments, wastage and staff meals must answer `409 INSUFFICIENT_STOCK`.

The till already greys out items at 0 and won't add more than is on hand. It uses the stock it loaded
with the item list, though. A second till, a waiter tablet or an item list a few minutes old can still
sell stock that is already gone, and the server takes it.

## Requested change

### 1. New per-location setting

Add to `PosSettings` (`GET` / `PUT /pos-config/settings/{locationId}`):

```ts
stockAtSale: 'BLOCK' | 'WARN'; // default 'BLOCK'
```

- Prisma enum `StockAtSale { BLOCK WARN }`, column default `BLOCK` (matches the spec and what the till
  does today).
- Add it to `PosSettingsDto` as optional `@IsIn(['BLOCK','WARN'])`. The global `ValidationPipe` uses
  `forbidNonWhitelisted`, so **the app won't send it until this ships** (it would get 400). The app
  watches for the field in `GET` and turns the setting on by itself.
- Audit the change with the other POS settings changes.
- Before deploying, set the Pilot's locations to whatever the client chooses. If no choice has been made,
  leave them on the default.

### 2. Make `assertCanSell` match the spec, then call it

Fix `assertCanSell` to:

- **sum lines per product** (two lines of the same item count together);
- **skip products with `trackStock = false`** (dishes made to order). Today it would refuse them at 0;
- keep counting AVAILABLE, not-expired prepared items (already done);
- **lock** the `StockLevel` rows (`FOR UPDATE`, in a fixed product order to avoid deadlocks) when called
  inside the payment transaction, so two tills can't both take the last unit;
- report every short product at once.

Call it at these points:

| Where                                         | When                                    | Why                                                      |
| --------------------------------------------- | --------------------------------------- | -------------------------------------------------------- |
| `POST /orders`                                | lines with quantity > 0                 | early answer, before the kitchen gets the order          |
| `PUT /orders/{id}/lines`                      | the order's live lines after the change | same                                                     |
| `POST /orders/{id}/payments`                  | the payment that makes the order PAID   | **the one that counts**: stock leaves at payment (A-245) |
| `POST /staff/meals` (and `staff-meal-writer`) | the meal lines                          | same rule as sales                                       |

Not checked: a staff meal recorded from food already made and taken back from the kitchen (it is already
cooked), returns, voids.

### 3. What each setting does

**`BLOCK`:** refuse with

```json
409 CONFLICT
{
  "code": "CONFLICT",
  "message": "Not enough stock: Fish Rice & Curry (3 left)",
  "details": {
    "reason": "OUT_OF_STOCK",
    "items": [{ "productId": "prd_…", "name": "Fish Rice & Curry", "requested": 4, "onHand": 3 }]
  }
}
```

`onHand` is never below 0 in the answer. Nothing is saved.

**`WARN`:** save as usual, and:

- the stock goes below zero at payment (SALE is allowed to);
- add `stockWarnings` to the order response, in the same shape as `items` above. It can be empty or left out
  when nothing is short. The till already warns from its own data, so this is for other clients and for checking;
- in the `order.payment` audit entry, add `after.oversold: [{ productId, name, requested, onHand }]`. A
  manager can then see which sales took stock negative.

### 4. Negative-stock rule for everything else (spec §3.7.3)

In `postMovement`: if the movement would take on hand below zero and its type is not `SALE`, refuse with
`409 CONFLICT { reason: 'INSUFFICIENT_STOCK', productId, onHand }`. This covers adjustments, wastage and
transfers. Staff meals follow the location's `stockAtSale`: blocked under BLOCK, allowed below zero under
WARN. Reversals (returns, voids, cancelled meals) only put stock back, so they are never refused.

## Acceptance checklist

Use the Dev tenant only. Product "Milk Packet" (tracked) with 3 on hand at Main:

- [ ] `GET /pos-config/settings/{Main}` → `stockAtSale: 'BLOCK'` by default; `PUT` with `'WARN'` → saved and audited.
- [ ] BLOCK: `POST /orders` with 4 → 409 `OUT_OF_STOCK`, `items[0]: { requested: 4, onHand: 3 }`; nothing saved.
- [ ] BLOCK: two lines of 2 each → 409 (summed).
- [ ] BLOCK: order of 3 saved on Till 1; Till 2 sells 1 and pays; Till 1 pays → 409, order still OPEN, no payment row.
- [ ] BLOCK: two payments for the last unit at the same moment → exactly one succeeds.
- [ ] BLOCK: a dish with `trackStock = false` and 0 on hand → sells normally.
- [ ] WARN: order of 4 → 201 with `stockWarnings[0].onHand: 3`; pay → on hand −1; the audit entry has `oversold`.
- [ ] Staff meal of 4 → 409 under BLOCK, allowed under WARN.
- [ ] Stock adjustment of −5 → 409 `INSUFFICIENT_STOCK` under either setting.
- [ ] Void or return of a sale → stock goes back up, never refused.
- [ ] Low-stock list shows items below zero as OUT.

## Frontend status (A-405, done)

- **Settings → Locations:** new "When an item is out of stock" choice (Block the sale / Warn and allow), one
  per location. It is marked "Needs API" and disabled in live mode until the server returns `stockAtSale`.
  It works fully in demo mode.
- **Till, BLOCK** (as today): out-of-stock items are greyed and can't be added; quantity is capped at
  what's on hand. If the server still answers `OUT_OF_STOCK` (stale list), the cashier sees which items
  and how many are left.
- **Till, WARN:** out-of-stock items stay tappable with an "Out of stock" chip. Adding more than is on hand
  shows a warning ("Only 3 Milk Packet left — selling more takes stock below zero"). The bill line keeps an
  amber "Only 3 left" badge, and payment is allowed.
- When this ships we remove `stockAtSale` from the missing-capability list. Nothing else changes.
- **2026-12-03, after the server change:** `stockAtSale` removed from the missing capabilities, so the choice saves
  in live mode. `INSUFFICIENT_STOCK` (stock adjustment, wastage, transfer below zero) shows "Not enough stock: Milk
  Packet (3 left)". `stockWarnings` in the answers isn't read: the till's own WARN badge covers it. Live test still
  to run on Dev.
