# Backend ticket: per-order-type prices (dine-in / takeaway / delivery)

|                |                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-313 (`docs/ASSUMPTIONS.md`); FE done in mock mode                                                                          |
| Priority       | High: client requirement for restaurant pricing                                                                              |
| Raised         | 2026-11-24                                                                                                                   |
| Status         | **Fixed on the server** — verified 2026-11-28 in the Dev tenant (BACKEND_RETEST_2026-11-28.md); frontend integration pending |
| Server checked | `pos_backend` `40e62b9` (`LocationProduct`, `OrdersService.create` / `updateLines`)                                          |

## Requirement (from the client)

The same item can cost a different amount depending on the order type, per item and per location.
For example, Lemon Juice is LKR 100 for takeaway, LKR 150 at a table and LKR 120 for delivery. Each
business decides which order types get their own price. Most items have none and sell at the
normal price everywhere.

## Today

- `LocationProduct.priceOverrideMinor` is the only location price. `OrdersService.create` (step 7)
  charges `locationProduct.priceOverrideMinor ?? product.basePriceMinor` whatever `dto.type` is.
- There's no way to store, read or charge an order-type price.

## Pricing rule

For a line on an order of type `T` at location `L`:

```
unitPrice = LocationProduct(L).orderTypePricesMinor[T]      // if set (T ≠ RETAIL)
         ?? LocationProduct(L).priceOverrideMinor            // location price
         ?? Product.basePriceMinor                           // base price
```

- Order types that can have a price: `DINE_IN`, `TAKEAWAY`, `DELIVERY`. `RETAIL` always uses the
  standard price.
- Order-type prices are location-level only. There's no tenant-wide order-type price.
- The price is fixed on the line when the line is created, as today. Lines already on an order are
  never repriced.

## Requested changes

### 1. Schema

```prisma
model LocationProduct {
  …
  priceOverrideMinor   Int?
  /// A-313: { "DINE_IN": 15000, "DELIVERY": 12000 }. Missing key = standard price.
  orderTypePricesMinor Json     @default("{}")
  …
}
```

A JSON column keeps it to one migration and lets a business price any subset of types. A child table
`LocationProductPrice(tenantId, locationId, productId, orderType, priceMinor)` with a unique key on
`(tenantId, locationId, productId, orderType)` also works. Either way, the API shape below is what
the frontend reads.

### 2. Read: return it on location products

Every response that returns a `LocationProduct` row includes:

```jsonc
"orderTypePricesMinor": { "DINE_IN": 15000, "DELIVERY": 12000 }   // {} when none
```

This applies to `GET /catalog/locations/{locationId}/products` (the POS list; the frontend already
reads this field) and to `GET` / `PUT /catalog/products/{productId}/locations/{locationId}`.

### 3. Write: set or clear one order-type price

Extend `PUT /catalog/products/{productId}/locations/{locationId}` (`LocationProductDto`):

```jsonc
{
  "enabled": true,
  "orderTypePricesMinor": { "DINE_IN": 15000, "TAKEAWAY": null }, // null = remove that type
}
```

- Keys are limited to `DINE_IN` / `TAKEAWAY` / `DELIVERY`. Values are an int ≥ 0 or `null`.
  Anything else returns 400 `VALIDATION_FAILED`.
- **Merge, don't replace:** keys that aren't sent stay as they are.
- **Price cut = price override (same as a location price cut, REQ-224):** if the effective price of
  any type goes down (a lower value, or `null` where the type price was above the standard price),
  require `verification` with `pos.price.override` (employee PIN + reason). Otherwise return 428
  `VERIFICATION_REQUIRED`.
- **Audit:** write one audit entry per changed type, using `catalog.price.change` with
  before/after. Example label: `Lemon Juice · Main Restaurant · Dine-in`.
- Permission: `catalog.manage` (unchanged).

When the price matrix (BE-GAP B13, `GET` / `PUT /price-matrix`) is built, it needs the same data:
`orderTypePrices[locationId]` per row, and changes with an optional `orderType`. The frontend
contract is `PriceMatrixRow.orderTypePrices` and `PriceChange.orderType` in
`packages/types/src/catalog.ts`.

### 4. Charge it on orders

- **`POST /orders`:** in step 7, use the pricing rule above with `dto.type`.
- **`PUT /orders/{id}/lines`, new lines:** see `BACKEND_TICKET_ADD_ORDER_LINES.md`. Use the rule
  with the order's `type`. A dine-in table adding a juice later pays the dine-in price.
- **Totals, service charge and tax:** no other change. They're already computed from each line's
  `unitPriceMinor`.
- **Staff meals:** keep the standard price (`staff.service.ts`). A staff meal isn't an order type.

## Acceptance

- [ ] With `DINE_IN: 15000` set for Lemon Juice (standard 10000), a `DINE_IN` order line is
      `unitPriceMinor` 15000 and a `TAKEAWAY` / `RETAIL` line is 10000.
- [ ] A type that has no price falls back to the location price, then the base price.
- [ ] Changing an order-type price doesn't change lines already on open orders.
- [ ] `GET /catalog/locations/{id}/products` returns `orderTypePricesMinor` (`{}` when none).
- [ ] The PUT merges keys, removes a key on `null`, rejects `RETAIL` / unknown keys and negative
      values, needs a PIN for a cut, and audits each change.
- [ ] `/api/docs-json` documents the field.

## Frontend status

Done and tested in mock mode: types, Pricing screen ("Prices for: Standard / Dine-in / Takeaway /
Delivery"), Location products badges, POS (Quick Pad, search, scans, bill and totals follow the
sale's order type), and mock server pricing.

In real mode the adapter already reads `orderTypePricesMinor`
(`packages/api-client/src/real/mappers/catalog.ts`), so once items 2 and 4 are deployed the POS
shows and charges the type prices with no further frontend change. Deploy them together: the POS
shows the price from item 2, and without item 4 the server would charge a different amount. Setting the prices from the frontend in real
mode waits for item 3 (or the price matrix, B13).
