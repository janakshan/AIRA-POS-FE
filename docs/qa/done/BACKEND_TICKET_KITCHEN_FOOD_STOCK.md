# Backend ticket: food taken back from the kitchen — corrections, staff meals, prepared items, recipes, KOT filter

|                |                                                                                                                                                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-398, A-403, A-404; `postPreparedDisposition` + `updateKotItemDisposition` on the server                                                                                                                                                                            |
| Priority       | High for 1–3 (stock numbers are wrong today), Medium for 4–6                                                                                                                                                                                                         |
| Raised         | 2026-12-01                                                                                                                                                                                                                                                           |
| Status         | **Parts 1–5 fixed on the server** in `0508f8f` + `5320c78` (checked in the code, and live on the local backend at `88bb13f` 2026-12-03: 15/15 steps of `packages/api-client/live/kitchen-food.live.ts`); frontend connected the same day. **Part 6 (recipes) open.** |
| Server checked | Code at `pos_backend` f866801 (2026-11-29); live EC2 test server, Dev tenant, 2026-12-01                                                                                                                                                                             |

## Background

When the cashier removes an item, or cancels a sale, after the food went to the kitchen, they choose
what happens to it: **Not prepared yet**, **Resell**, **Wastage** or **Staff meal** (`disposition` on
`POST /orders/{id}/cancel-item` and `POST /orders/{id}/cancel`). The kitchen board and the sale's page
can change that choice later (`PATCH /kots/{id}/items/{itemId}/disposition`).

What the server does today (`orders.service.ts` → `postPreparedDisposition`):

| Choice       | Today                                                          | Problem                                                                                |
| ------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Not prepared | nothing                                                        | none (correct: nothing was cooked)                                                     |
| Resell       | creates a `PreparedItem` (AVAILABLE, expires in 4 h)           | no endpoint lists, uses or disposes of it, so it is never resold and never written off |
| Wastage      | stock movement WASTAGE, −qty **of the dish**                   | dishes aren't stock items: their stock just goes negative; ingredients are untouched   |
| Staff meal   | stock movement STAFF_MEAL, −qty of the dish                    | no `StaffMeal` row: not on the employee's meal record or the staff report              |
| Later change | `updateKotItemDisposition` only rewrites `KotItem.disposition` | stock and prepared items keep the old choice; no audit                                 |

Unpaid sales have not moved stock yet (stock moves on payment, `postSaleMovement`), so the choice is
the only stock effect of a cancelled sale.

Most of the schema already exists: `PreparedItem` / `PreparedItemUse`, `StaffMeal.source = POS`,
`ProductKind.INGREDIENT`. The work is mostly wiring.

## Requested changes

### 1. Correcting the choice also corrects stock (small)

In `updateKotItemDisposition`, inside the transaction:

1. **Undo the old choice**
   - WASTAGE / STAFF_MEAL → post the reverse movement (+qty, same type, `referenceKind: KOT_CANCEL`,
     note "Correction: <old> → <new>"); for STAFF_MEAL also void its `StaffMeal` (change 2).
   - RESALE → if the `PreparedItem` is still untouched (`remaining == quantity`, AVAILABLE), mark it
     DISPOSED with outcome OTHER and reason "Correction"; if any of it was used, answer
     **409 `PREPARED_ITEM_USED`** ("already sold to another order").
   - NOT_PREPARED → nothing.
2. **Apply the new choice** with the same `postPreparedDisposition`.
3. **Audit** it: an entry `kot.item.disposition` with `entityType: 'Order'`, `entityId: kot.orderId`,
   `before: { disposition }`, `after: { disposition }`, and the ticket/item ids and item name in metadata
   (mock mode already does exactly this, `apps/web/src/mocks/handlers/restaurant.ts`). Today a correction
   leaves no trace.
4. Only CANCEL tickets (SEND items → 409), same location as today. Same disposition → no-op 200.

### 2. Staff meal creates a real staff meal (small)

- In `postPreparedDisposition` for STAFF_MEAL, create a `StaffMeal` with `source: POS`, one line per
  item at its selling price (as `createMeal` does), reason = the cancel's reason, approved by the
  verification's employee, and post its stock through `postStaffMealMovement` (instead of the bare
  movement, so there is exactly one movement, referencing the meal).
- **Who ate it:** optional `staffMealEmployeeId` on `CancelItemDto` and `CancelOrderDto`; when absent,
  the employee who approved the cancel (`verification.employeeId`).
- Link back: `StaffMeal.sourceOrderId/Number` (new, nullable) so the meal shows which sale it came from.
- The meal is voidable like any other (`POST /staff/meals/{id}/void`), which reverses its stock.

### 3. "Track stock" per product (small, stops negative dish stock now)

- `Product.trackStock Boolean @default(true)`; editable on the product (`PATCH /catalog/products/{id}`),
  returned on product reads.
- `postSaleMovement`, `postPreparedDisposition`, staff meals and returns skip products with
  `trackStock = false`. Existing movements stay.
- Frontend: a "Track stock" switch on the product form; stock screens hide untracked products.

### 4. Prepared-items queue: Resell for real (medium)

Endpoints (the frontend contract already exists, `packages/api-client/src/endpoints.ts` →
`preparedItems`; mock reference `apps/web/src/mocks/handlers/` prepared items):

| Method & path                       | Body → response                                                              | Permission |
| ----------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| `GET /prepared-items`               | `?status=AVAILABLE\|USED\|DISPOSED&productId=` → items at the location       | kot.view   |
| `POST /prepared-items`              | `{ productId, quantity, note? }` → item (source MANUAL)                      | kot.manage |
| `POST /prepared-items/{id}/dispose` | `{ outcome: WASTAGE\|STAFF_MEAL\|DISPOSED\|OTHER, quantity, reason }` → item | kot.manage |

- **Use when selling:** on `send-to-kitchen` (and on pay for takeaway/delivery), for each line take
  AVAILABLE, unexpired prepared items of that product first (oldest first): write `PreparedItemUse`,
  lower `remaining` (USED at 0), and send only the rest to the kitchen. Return what was used so the till
  can say "1 × Egg Kottu Roti from prepared".
- **Expiry:** past `expiresAt` an item is not used; it is listed as expired until someone disposes of it.
- **Stock:** disposal as WASTAGE / STAFF_MEAL posts that movement (STAFF_MEAL through change 2).
  A resold item is counted once, when the new sale is paid. Nothing is counted twice.

### 5. `GET /kots?orderId=`: one sale's tickets (small)

The sale's page (Orders → a sale) lists the food taken back from the kitchen, read from that sale's
CANCEL tickets. `ListKotsQuery` has no `orderId`, and with `forbidNonWhitelisted` an unknown field is a
400, so the frontend calls `GET /kots?includeCompleted=true` and filters itself. That returns **every
ticket the location ever printed**, unpaged, and grows every day (the Dev location already has 200+).

- Add `orderId?: string` to `ListKotsQuery`, applied as `where.orderId`.
- With `orderId`, include completed tickets without needing `includeCompleted=true`.
- An unknown order id → `[]`, not 400.

### 6. Recipes: wastage and staff meals use ingredients (large)

- **Units:** add base units `g`, `ml` (and keep `pcs`, `portion`, `pack`) to `StockUnit`; quantities stay
  integers in the base unit (2.5 kg = 2500 g), so `onHand` stays `Int`.
- **Recipes:** `Recipe` (productId, yield) and `RecipeLine` (ingredient productId of kind INGREDIENT,
  quantity per portion in the ingredient's unit). Frontend contract and rules exist (`recipes`,
  `ingredients` in `endpoints.ts`; mock in `apps/web/src/mocks/handlers/`).
- **One consume function** used by sale payment, wastage, staff meal and prepared-item disposal: a
  product with a recipe posts each ingredient (qty × recipe quantity); a product without one posts itself
  (if `trackStock`). NOT_PREPARED still posts nothing.

## Acceptance checklist

- [ ] `GET /kots?orderId=ord_…` returns only that sale's tickets, completed ones included.

- [ ] Change Not prepared → Wastage on a cancel ticket: one WASTAGE movement appears; Wastage → Not
      prepared: a reverse movement appears; stock ends where it started; an audit entry exists.
- [ ] Resell → anything after the item was resold: 409 `PREPARED_ITEM_USED`.
- [ ] Cancel with Staff meal: a `StaffMeal` (source POS) for the approving employee, visible in
      `GET /staff/meals` and the staff report, with exactly one stock movement.
- [ ] A product with `trackStock = false` gets no movements from sales, wastage or staff meals.
- [ ] Resell, then sell the same dish within 4 h: the kitchen is not sent that unit, a
      `PreparedItemUse` links the two sales, stock moves once (on payment).
- [ ] An expired prepared item is not used; disposing of it as Wastage posts one movement.
- [ ] With a recipe, paying for 1 Egg Kottu Roti lowers eggs/roti/oil by the recipe, not the dish.

## Frontend status

Connected 2026-12-03 for parts 1–5 (part 6, recipes, still runs on demo data in real mode):

- **Resell everywhere.** The `resaleQueue` capability is gone: the till, the kitchen board and the
  sale's page offer all four choices on the real server too (A-404).
- **Prepared items from the server.** `preparedItems` is no longer taken from demo data
  (`withDemoModules`); the Prepared items screen (REC-005) is live in real mode, gated on the KOT
  feature and `kot.manage` like the server. "Made extra" lists the location's catalog products.
  Disposing of an item as Staff meal can say who ate it.
- **"From prepared" on the till.** When send-to-kitchen answers `fromPrepared`, the till says
  "From the prepared shelf, not cooked again: 1 × Egg Kottu Roti". Not shown for the takeaway /
  delivery payment path, whose response the frontend reads back as the order.
- **Who ate it?** The food step of the approval (remove an item, cancel a sale) shows an optional
  employee picker when Staff meal is chosen; it sends `staffMealEmployeeId`, default the approver.
- **Track stock.** A switch on the product form (`trackStock`); products with it off are left out of
  the stock list and show no stock on the till.
- **KOT filter.** `kots.list` sends `orderId` and no longer filters the location's tickets itself
  (BE-GAP B21 removed).
- **Corrections.** The sale page's correction now says stock follows the new choice; a 409
  `PREPARED_ITEM_USED` reads "Already sold to another order". The real adapter keeps unknown
  server codes as `details.reason` so they can be worded.
