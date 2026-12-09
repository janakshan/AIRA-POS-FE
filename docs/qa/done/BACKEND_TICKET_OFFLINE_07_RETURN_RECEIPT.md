# Backend ticket OFFLINE-07: return receipts

> **Status 2026-12-09:** **Done** (`pos_backend` 60e3b5e). Checked live on the local backend (`qa/offline-2026-12-09/logs/probe-be.log`): a return RTN-MAIN-93-000001 shows in `GET /orders/:id` `returns[]`; `POST /orders/:id/returns/:rid/receipt` answers `receiptPrints` 1, then 2 (print, then reprint).

|              |                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------- |
| Frontend ref | `packages/api-client/src/real/orders.ts:418,451` (`unsupported('Return receipts')`); `Receipt` type |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §4.4, §5.0 B4; phase 3                                                |
| Priority     | Low–medium                                                                                          |
| Raised       | 2026-12-08                                                                                          |
| Depends on   | none                                                                                                |
| Size         | 1 day                                                                                               |

## Background

- `POST /orders/:id/returns` makes a return (`orders.service.ts:1560-1720`), numbered `RTN-{LOC}-000001`.
- The frontend builds the sale receipt itself from the order (`toReceipt` in `real/mappers/order.ts`) and counts
  prints with `POST /orders/:id/receipt` (`orders.controller.ts:222`).
- For a return it can't: `GET /orders/:id` doesn't include the order's returns (`real/orders.ts:398-402` works around
  it), and nothing counts return-receipt prints. So the refund slip can't be printed or reprinted in real mode.

## Ask

1. `GET /orders/:id` includes `returns` (same row shape as the `POST /orders/:id/returns` answer: id, number, lines
   with lineId / productId / name / quantity / amount, amount, refundMethod, approval, createdAt, createdBy, and the
   refund payments), oldest first. An empty array when none.
2. `POST /orders/:id/returns/:returnId/receipt` increments new column `OrderReturn.receiptPrints Int @default(0)` and
   writes audit `return.receipt.print` (first) or `.reprint` (later), like the sale receipt. Response:
   `{ "receiptPrints": 2 }`.

## Acceptance

- After a return, `GET /orders/:id` lists it with its lines and refund payment.
- Printing twice gives `receiptPrints` 1 then 2 and two audit events.

## Example (local backend, Dev tenant only)

```bash
curl -s -X POST http://localhost:3000/api/v1/orders/$ORDER/returns/$RETURN/receipt \
  -H "Authorization: Bearer $DEV_TOKEN" -H "X-Location-Id: $DEV_LOCATION" -H "X-Device-Id: $DEV_DEVICE"
```

## Frontend side

The frontend builds the return receipt (`Receipt.kind = "RETURN"`) from the order and the return, as it does for
sales, and offline from its local copy. Until this ships, return receipts are printed only right after the return
(from the return answer), and reprints are disabled in real mode.
