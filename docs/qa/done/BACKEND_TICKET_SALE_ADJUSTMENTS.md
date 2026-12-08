# Backend ticket: discounts, charges and price changes on POS sales

|                |                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-211, A-220 (`docs/ASSUMPTIONS.md`); BE-GAP B3 / BE-18; FE done, capability `saleAdjustments` (`src/lib/integration.ts`) |
| Priority       | **High**: client request — the POS Discount and Charges buttons show "Needs API"                                          |
| Raised         | 2026-11-27                                                                                                                |
| Status         | **Fixed** — server verified 2026-11-28 in the Dev tenant; frontend connected the same day                                 |
| Server checked | `pos_backend` `40e62b9` (`pos-config.service.ts`, `orders.service.ts`, `money.utils.ts`, `schema.prisma`)                 |

## Requirement (from the client)

Cashiers must be able to give a discount (whole sale or one item, % or fixed amount, or a configured
promotion) and add charges (delivery, packaging, service, other) on a POS sale. Each one needs a
manager/permitted employee PIN and a reason, is audited, shows on the receipt and in the order totals,
and can be removed (voided, never deleted) before payment.

## How the till works (already built, live in mock mode)

1. The sale is a local draft until Hold / Pay (A-220), so there is **no order id** when a discount is given.
2. Discount / charge / price dialog → employee PIN + reason (`POST /employee-verifications` with action
   `pos.discount.apply`, `pos.charge.manage` or `pos.price.override`) → `verificationId`.
3. The till asks the server to approve the adjustment **without an order**: `POST /pos-config/adjustments`.
   The server checks the verification and limits, stores it `ACTIVE` with `orderId = null`, audits it,
   returns it. The draft keeps the returned record and shows it in the totals.
4. Removing it before Hold/Pay: `POST /pos-config/adjustments/{id}/void` (PIN + reason), or with no
   verification when the whole draft is cleared (`system: 'SALE_CLEARED'`).
5. At Hold / Pay the till sends `adjustmentIds: [...]` on `POST /orders` (or `PUT /orders/{id}/lines`
   for a held/table order). The server attaches them and recomputes the totals itself.

## What the server has today

`POST /pos-config/adjustments` (+ `/void`), `SaleAdjustment` model, `GET/PUT /pos-config/charge-types/{loc}`,
`GET /pos-config/promotions`, and the PIN actions above. `computeTotals` already reads order adjustments.
What's missing is below.

## Changes asked for

### 1. Attach approved adjustments to an order (blocking)

- `orders/dto/create-order.dto.ts` and `orders/dto/update-order-lines.dto.ts`: add
  `@IsOptional() @IsArray() @IsString({ each: true }) adjustmentIds?: string[]`. Today
  `forbidNonWhitelisted` (`main.ts:42`) rejects the field with 400.
- `orders.service.ts` `createOrder` (l.122, totals built with `adjustments: []`) and `updateLines` (l.332),
  inside the same transaction:
  - each id must exist, be `ACTIVE`, same tenant **and location**, and have `orderId` null or equal to this
    order — otherwise `409 adjustment_already_attached` / `404`;
  - LINE scope: `productId` must be on the order (with quantity > 0) — else `422 adjustment_product_missing`;
  - set `orderId`; ids previously attached to this order but **not** in the new list (update only) are left
    as they are — the till voids removed ones explicitly;
  - compute totals with the attached ACTIVE adjustments.

### 2. Verify the PIN when an adjustment is created (security)

`pos-config.service.ts` `createAdjustment` accepts `verificationId` but never uses it, so any logged-in
user can grant any discount with no approval.

- Require `verificationId` and consume it with `sensitiveAction.consume(tx, verificationId, action, tenantId)`
  where action is `pos.discount.apply` (DISCOUNT), `pos.charge.manage` (CHARGE), `pos.price.override` (PRICE).
  A charge type marked `automatic` may be created without one.
- Store `approvedById`, `approvedByName`, `reasonCode`, `reasonLabel`, `reasonComment` from the verification.
- Audit `permission` should be the action used, not the generic `pos.adjust`.

### 3. Validate the values

- PERCENT DISCOUNT: `value <= PosSettings.maxDiscountBps` for the location, else
  `422 discount_above_limit` (with `details.max`). PERCENT values never above 10000.
- `promotionCode`: load the `Promotion`; take `mode`, `value`, `scope`, `label` from it (ignore client values).
- `chargeCode`: must exist in the location's charge types; default `label` = charge type name.
- PRICE: `scope = LINE`, `productId` required, `mode = FIXED`, `value` = new unit price (minor units);
  store `previousValue` = current location price.
- `label` optional for promotions/charges (server fills it), required otherwise.

### 4. Void

- `voidAdjustment`: require `verificationId` (action `pos.discount.apply` / `pos.charge.manage` by kind)
  unless body `system: 'SALE_CLEARED'` and the adjustment has no `orderId`.
- If attached to an `OPEN`/`HELD` order, **recompute the order totals** (today they are not).
- Return `409` for voiding an adjustment on a PAID order.

### 5. Totals (`common/utils/money.utils.ts`)

- **Bug**: the line discount is `adjustments.find(a => a.kind === 'DISCOUNT' && a.scope === 'LINE' && a.productId)`
  with no match on the line's product, so one item discount is applied to **every line**. Match
  `a.productId === line.productId` (pass `productId` in the line input).
- `PRICE` adjustments are ignored: use `value` as the unit price for that product's lines.
- Every caller (`orders.service.ts` ~l.400, ~l.740, `createAdjustment`) passes `order.adjustments`
  **including VOIDED ones** — filter `status === 'ACTIVE'` (or put the filter in the Prisma `include`).
- Return per-adjustment amounts in `totals` (`discounts: [{ adjustmentId, label, amount }]`,
  `charges: [{ adjustmentId, code, label, amount }]`) so the receipt matches the server.

### 6. Response shape

`POST /pos-config/adjustments`, `/void`, and `order.adjustments[]` should return:

```json
{
  "id": "…",
  "kind": "DISCOUNT",
  "scope": "ORDER",
  "productId": null,
  "mode": "PERCENT",
  "value": 1000,
  "promotionCode": null,
  "chargeCode": null,
  "label": "Manager 10%",
  "previousValue": null,
  "status": "ACTIVE",
  "reasonCode": "LOYALTY",
  "reasonLabel": "Loyal customer",
  "reasonComment": null,
  "approvedById": "…",
  "approvedByName": "…",
  "createdByName": "…",
  "createdAt": "…",
  "locationId": "…",
  "deviceId": "…",
  "orderId": null
}
```

(The frontend maps this flat shape itself.)

### 7. Charge settings (SET-007)

The settings screen shows one row per charge code with an **offered** switch (shown on this
location's POS or not). `ChargeType` has no such field.

- `schema.prisma` `model ChargeType`: `offered Boolean @default(true)` + migration; accept it in
  `ChargeTypeDto`; return it from `GET /pos-config/charge-types/{loc}`.
- Optional: `PUT /pos-config/charge-types/{loc}` taking the whole list in one call (today one `PUT` per code).

## Acceptance checks

1. Verify PIN (`pos.discount.apply`) → `POST /pos-config/adjustments` 10% ORDER discount, no `orderId`
   → 201, `approvedByName` set, audit row.
2. `POST /orders` with `adjustmentIds: [id]` → order totals show the 10% discount; adjustment has `orderId`.
3. Same id on a second order → 409.
4. Discount above `maxDiscountBps` → 422. Missing/used `verificationId` → 403/409.
5. PIN of an employee without `pos.discount.apply` → 403.
6. Two-product order, item discount on one product → only that line is discounted.
7. Void the discount on a HELD order → totals back to undiscounted.
8. Delivery charge (FIXED 25000) → `totals.charges` has it and `total` includes it (and tax per tax mode).
9. Pay the order → receipt totals equal the server's.

## What the frontend does until then (BE-GAP B3)

- `packages/api-client/src/real/orders.ts`: `pos.adjustments.create/void` throw `unsupported`,
  `chargeTypes` and `promotions` return `[]`, and `adjustmentIds` on create/update throw.
- POS Discount / Charges / price change buttons are disabled with "Needs API" (hidden with
  "Show only connected"). Settings → Charges runs on demo data.

## Frontend follow-up once deployed

- `real/orders.ts`: wire `adjustments.create` → `POST /pos-config/adjustments`
  (`verification` → `verificationId`), `void` → `/pos-config/adjustments/{id}/void`; pass `adjustmentIds`
  on create/update; `chargeTypes` → `GET /pos-config/charge-types/{loc}` (only `offered`);
  `promotions` → `GET /pos-config/promotions`.
- `real/settings.ts` charges get/save → charge-types endpoints; `real/index.ts` stop sending
  `settings.charges` to demo data; drop `charges` from `SCREEN_ENDPOINTS`.
- `src/lib/integration.ts`: remove the `saleAdjustments` capability (and its label in en/ta/si `settings.json`).
- Tests in `real-api.test.ts`; live check in modern and classic POS.
