# Backend ticket: takeaway (parcel) items on a dine-in table bill

|                |                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-407 (`docs/ASSUMPTIONS.md`), mockup `docs/mockups/parcel-lines.html`; FE done in mock mode          |
| Priority       | High: client request for restaurant tables                                                            |
| Raised         | 2026-12-02                                                                                            |
| Status         | Done on the server 2026-12-03 (`pos_backend` 14b1ae9); FE capability `lineServiceType` on             |
| Server checked | `pos_backend` (`OrderLine`, `OrdersService.createOrder` / `updateLines`, `computeTotals`, `toKotApi`) |
| Depends on     | `BACKEND_TICKET_ORDER_TYPE_PRICES.md` (A-313, done)                                                   |

## Requirement (from the client)

A table eats in and also wants some food to take home, on the same bill. For example, two Chicken
Kottu are eaten at the table and one Seafood Fried Rice is packed to take away. The take-away items:

- are charged at the product's **Takeaway** price (A-313), not the Dine-in price,
- don't get the service charge,
- get the location's **Packaging** charge once per item, added automatically,
- are marked **PARCEL** on the kitchen ticket, so the kitchen packs them,
- count as **Takeaway** in the sales-by-order-type report.

It stays one order, one table, one bill and one payment.

## Today

- `OrderType` exists only on `Order` (`Order.type`, copied to `Kot.orderType`). `OrderLine` has no
  type field.
- `unitPriceFor(product, locProduct, order.type)` prices every line by the order's type, in both
  `createOrder` and `updateLines`.
- `OrderLine.serviceCharge` is copied from `LocationProduct.serviceCharge`, whatever the type.
- The PACKAGING charge type exists (`ChargeType`, code `PACKAGING`), but it's only ever added by hand
  as an order-level `SaleAdjustment`.
- KOT items (`toKotApi`) have no per-item flag.
- Today the only way to mark a parcel is a free-text note on the line, which doesn't change price,
  charges or reports.

## Requested changes

### 1. Schema

```prisma
enum LineServiceType {
  DINE_IN
  TAKEAWAY
}

model OrderLine {
  …
  /// A-407: null = same as the order's type. Only TAKEAWAY is set today, on DINE_IN orders.
  serviceType LineServiceType?
  …
}

model ChargeType {
  …
  /// A-407: PACKAGING + FIXED only. Add `defaultValue` once per TAKEAWAY item on a DINE_IN order.
  perParcel Boolean @default(false)
  …
}
```

### 2. Write: accept `serviceType` on new lines

`POST /orders` (`CreateOrderDto.lines[]`) and the `{ productId }` form of `PUT /orders/{id}/lines`
both accept an optional `serviceType`:

```jsonc
PUT /api/v1/orders/01J…/lines
{ "lines": [
  { "productId": "prd_…", "quantity": 1, "serviceType": "TAKEAWAY" }
] }
```

- `serviceType` is allowed only when the order is `DINE_IN`. On any other type, return 400
  `VALIDATION_FAILED` with `fieldErrors.lines`.
- `DINE_IN` is accepted and stored as `null` (same as the order).
- As today, new lines are never merged. A product can be on the order twice, once per service type.
- The `{ lineId }` form doesn't need `serviceType`: the frontend only lets the cashier change a line's
  type before the line is saved.

### 3. Price, service charge and packing

- **Unit price:** `unitPriceFor(product, locProduct, line.serviceType ?? order.type)`, in
  `createOrder` and in `updateLines` for new lines. The price is still fixed when the line is
  created.
- **Service charge:** `serviceCharge = false` for a `TAKEAWAY` line, so the table's service charge
  only covers what's eaten in.
- **Packing:** in `computeTotals`, when the order is `DINE_IN` and the location's PACKAGING charge
  type is `offered`, `mode = FIXED` and `perParcel = true`, add one charge:

  ```jsonc
  { "code": "PACKAGING", "label": "<charge type name>", "amount": defaultValue × Σ(quantity of TAKEAWAY lines) }
  ```

  No tax, same as the other charges. It's computed (not a stored adjustment), so it follows the
  quantities, and it's on the order's `totals.charges` and on the receipt. If the cashier also adds
  a PACKAGING adjustment by hand, both are charged.

- **Settings:** `GET` / `PUT /pos-config/charge-types/{locationId}[/{code}]` return and accept
  `perParcel` (boolean). Return 400 when it's set on a code other than PACKAGING. `perParcel` with
  `mode = PERCENT` is stored but has no effect.

### 4. Read: return it

- Order lines: `"serviceType": "TAKEAWAY" | null` on every line in `GET /orders/{id}`, list rows that
  include lines, and the send-to-kitchen response.
- KOT items (`toKotApi`): `"parcel": true` when the line is `TAKEAWAY` on a non-takeaway order
  (`false` or absent otherwise). One KOT per station as today, with parcel and dine-in items on the
  same ticket.

### 5. Reports

Sales by order type (`byOrderType`) splits each order by its lines. A line's type is
`line.serviceType ?? order.type`, and its amount is the line's net share. The packing charge goes to
TAKEAWAY and the service charge to DINE_IN. `count` counts an order once for each type it has lines
in.

### Later (not needed now)

- **Hold parcels until the bill:** `POST /orders/{id}/send-to-kitchen` with `{ "holdParcels": true }`
  doesn't send TAKEAWAY lines; `POST /orders/{id}/bill` then sends them.
- **Changing an unsent line's service type:** `{ lineId, serviceType }` on `PUT …/lines` while
  `sentQuantity = 0`, returning 409 `LINE_ALREADY_SENT` otherwise. It reprices the line.

## Acceptance

- [ ] A DINE_IN order with Seafood Fried Rice (`DINE_IN` 1250, `TAKEAWAY` 1150) added as
      `serviceType: TAKEAWAY` gets `unitPriceMinor` 115000 on that line, and 125000 on a second line
      of the same product without `serviceType`.
- [ ] The TAKEAWAY line has `serviceCharge = false`. The service charge covers only the other lines.
- [ ] With PACKAGING `FIXED 5000`, `perParcel = true`, and 3 TAKEAWAY items, `totals.charges` has a
      PACKAGING row of 15000. With `perParcel = false` it has none.
- [ ] `serviceType` on a TAKEAWAY, DELIVERY or RETAIL order returns 400.
- [ ] Lines return `serviceType`. KOT items return `parcel: true` for TAKEAWAY lines.
- [ ] Sales by order type puts the TAKEAWAY lines (and the packing) under TAKEAWAY.
- [ ] `/api/docs-json` documents the new fields.

## Frontend status

Done in mock mode: the order-type bar with Dine-in and Takeaway both on, "Add items to", a Takeaway
switch on unsaved lines (modern and classic POS), takeaway prices, packing, the KOT PARCEL band, the
kitchen board chip, the "-- Parcel --" section on the bill, and the Packaging setting "Add for each
takeaway item on a table bill". In real mode it's behind the capability `lineServiceType`
(`src/lib/integration.ts`), and the Takeaway button works as before. The real adapter already sends
`serviceType` and `perParcel` and reads `serviceType` / `parcel`. To switch it on, remove
`lineServiceType` from `CAPABILITIES`.
