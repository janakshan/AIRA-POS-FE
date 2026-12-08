# Backend ticket: let an empty order be cancelled without a second PIN

> **Status 2026-12-07:** **Fixed** in `e50c570` (`ALL_ITEMS_REMOVED`, no second PIN); checked in code and in the release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5): `40-mistakes` "Empty order … Cancel Order without a second PIN" passes.

|                |                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-384 (`features/pos/hooks/use-sale-actions.ts` `cancelEmptyOrder`, `classic/classic-sale-page.tsx`, `classic/current-sales-page.tsx`) |
| Priority       | **Medium**: empty orders sit OPEN at LKR 0 on Current Sales and hold their table until a manager enters a PIN                          |
| Raised         | 2026-11-30                                                                                                                             |
| Status         | **Fixed**: see the 2026-12-07 status above                                                                                             |
| Server checked | `pos_backend` `f866801` (`OrdersService.cancelOrder`)                                                                                  |

## Background

On the till, the cashier can remove items from a saved order one by one. Each removal already needs
an employee PIN (`pos.item.remove`) and is audited. When the **last** item is removed, the order
stays `OPEN` with no live lines and a total of 0:

- it keeps its table (the table shows as busy),
- it stays on **Current Sales** as a LKR 0 bill,
- nothing closes it automatically.

Since A-384 the frontend asks the cashier, when they leave an empty saved order: **Cancel Order /
Keep Open / Stay**, and Current Sales marks such bills "Empty" with a Cancel Order button.

## Problem

`POST /orders/{id}/cancel` always requires `verificationId` and `reasonCode`. So closing an order
that has nothing left on it asks for a **second** manager PIN, even though every item removal was
already approved. Cashiers will choose "Keep Open" to avoid it, and the empty bills pile up.

## Requested change

In `cancelOrder`, treat an order as **empty** when it has no line with `quantity > 0` and no
`CAPTURED` payment. Then:

| Request                           | Order has items / payment     | Order is empty            |
| --------------------------------- | ----------------------------- | ------------------------- |
| `verificationId` + `reasonCode`   | Cancel (as today)             | Cancel (as today)         |
| `verificationId`, no `reasonCode` | 422 `reasonCode` required     | 422 `reasonCode` required |
| No `verificationId`               | 422 `verificationId` required | **Cancel**, no approval   |

For an empty cancel without a verification:

- `cancellationReasonCode` = the given `reasonCode`, or `ALL_ITEMS_REMOVED` (label "All items
  removed" when the tenant has no such reason).
- `cancellationApprovedById` / `Name` = null.
- Audit entry `after` gets `emptyOrder: true`.
- Everything else as today (status `CANCELLED`, table freed, `version + 1`, kitchen tickets closed).

`CancelOrderDto`: `verificationId` and `reasonCode` become optional (`@IsOptional`), with the rule
above enforced in the service.

## Acceptance

1. Open order with one item → remove it (PIN, `pos.item.remove`) → `POST /orders/{id}/cancel` with
   body `{}` → **200**, `status: "CANCELLED"`, `cancellation.reasonCode: "ALL_ITEMS_REMOVED"`,
   approver null. The audit entry has `emptyOrder: true`.
2. Open order with an item → `POST /orders/{id}/cancel` `{}` → **422**, `fieldErrors.verificationId`.
3. Empty order with a captured payment → `{}` → **422** (needs approval).
4. Cancel with `verificationId` + `reasonCode` → unchanged behaviour.
5. `verificationId` without `reasonCode` → **422**, `fieldErrors.reasonCode`.

## Repro (curl, Dev tenant)

```bash
API=http://<test-server>:8080/api/v1
LOC=loc_01M8DSYM3SD0AQTZ6X2T5N2MGR   # Dev tenant only, never Pilot
H=(-H "authorization: Bearer $T" -H "x-location-id: $LOC" -H 'content-type: application/json')

ID=<id of an OPEN order whose lines were all removed>
curl -s "${H[@]}" -X POST $API/orders/$ID/cancel -d '{}' | jq
# today → 422 VALIDATION_FAILED (verificationId, reasonCode required)
# after → 200, status CANCELLED, reasonCode ALL_ITEMS_REMOVED
```

## Frontend

Already shipped (frontend `0739a0b`). The frontend sends `{}` for an empty order and, if the server
answers `VALIDATION_FAILED`, falls back to the normal PIN + reason flow. So it works before the
deploy (with a PIN) and after it (without). No frontend change needed after deploy; the mock API
(`apps/web/src/mocks/handlers/orders.ts`) already follows the rule above.
