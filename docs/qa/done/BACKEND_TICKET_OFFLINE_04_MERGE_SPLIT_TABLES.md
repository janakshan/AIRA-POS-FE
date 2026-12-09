# Backend ticket OFFLINE-04: merge bills and split a bill

> **Status 2026-12-09:** **Done** (`pos_backend` 9954d23). Checked live on the local backend (`qa/offline-2026-12-09/logs/probe-be.log`): merge without a PIN → 428; with a manager PIN (`restaurant.table.merge`) → 200, both lines on the target, the source CANCELLED with `mergedIntoOrderId`; split of one line → 201; a split that takes everything → 422 `SPLIT_TAKES_EVERYTHING` (sent as `VALIDATION_FAILED` + `details.reason`, which the frontend reads). Extras beyond the ticket (`MERGE_DISCOUNT_CLASH`, `MERGE_TYPE_MISMATCH`) are handled in FRONTEND_TICKET_OFFLINE_08. Code-review notes for later (not reproduced): FAILED payments also block merge/split; split doesn't check that a target table is free; KOT items keep pointing at the source bill (listed in BACKEND_TICKET_OFFLINE_17_CODE_REVIEW.md).

|              |                                                                        |
| ------------ | ---------------------------------------------------------------------- |
| Frontend ref | tables screen, `use-sale-actions.ts` (table transfer); plan §4.2, §4.4 |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §4.4; phase 3                            |
| Priority     | Medium                                                                 |
| Raised       | 2026-12-08                                                             |
| Depends on   | OFFLINE-01 (client ids, per-till numbers)                              |
| Size         | 3–4 days                                                               |

## Background

- `POST /orders/:id/transfer-table` moves one bill to another table with a manager PIN
  (`restaurant.service.ts:253`, `:406-425`). It refuses an empty target in the frontend adapter.
- There is **no merge** (two bills of a party become one) and **no split** (one bill becomes two, e.g. friends paying
  separately). Both are needed online and offline (D17). "Split by amount" is not a new order: it is several payments
  on one bill (OFFLINE-03).
- `OrderLine` carries `quantity`, `cancelledQuantity`, `returnedQuantity`, `sentQuantity`
  (`schema.prisma:1055-1087`); KOT items point at lines (`KotItem.lineId`).

## Ask

Both are written as apply functions that OFFLINE-11 can call in `RECORD` mode.

### Merge

`POST /orders/:id/merge` — `:id` is the bill that stays (the target). Permission `pos.order.merge` (new; give it to
the roles that have `pos.table.transfer`). **Manager PIN + reason required** (decided 2026-12-08): new sensitive action
`restaurant.table.merge`, checked like `transfer-table` (same reasons as a transfer, approver must hold
`pos.order.merge`). Without a verification the answer is `428 VERIFICATION_REQUIRED`. Offline merges arrive through
OFFLINE-11 with `verifiedOffline` instead and raise `APPROVED_OFFLINE`.

```jsonc
// request (verification fields flat, as on POST /orders/:id/transfer-table)
{
  "sourceOrderIds": ["ord_…", "ord_…"],
  "expectedVersions": { "ord_target": 4, "ord_src1": 2 },
  "verificationId": "…",
  "reasonCode": "CUSTOMER_REQUEST",
  "reasonComment": "Party joined" // optional
}
// 200 response
{
  "order": { /* the target, as GET /orders/:id returns it */ },
  "merged": [{ "id": "ord_src1", "number": "MAIN-01-000118", "status": "CANCELLED", "mergedIntoOrderId": "ord_target" }]
}
```

- Target and sources: same location, status `OPEN` or `HELD`, **no payments** (`409 MERGE_HAS_PAYMENTS`, details
  name the bill). Version mismatch → `409 VERSION_CONFLICT`.
- Lines of each source are moved to the target (keep their ids; `sentQuantity` moves with them, so nothing is sent to
  the kitchen again). A product already on the target with the same service type and note is **not** combined: lines
  stay separate (simpler and keeps KOT history).
- Line-scope adjustments move with their product's line. Order-scope adjustments of the sources are voided with the
  reason `MERGED` (the frontend shows which ones, from `voidedAdjustments` in the response).
- Each source becomes `CANCELLED` with new column `Order.mergedIntoOrderId`, no stock and no audit "cancel"; audit
  event `order.merge` on the target lists the sources, the approver and the reason. The sources' tables are released.
- Totals of the target are recalculated.

### Split

`POST /orders/:id/split` — permission `pos.order.split` (new, same roles). No PIN.

```jsonc
// request
{
  "newOrderId": "ord_…",                 // optional, OFFLINE-01
  "lines": [ { "lineId": "ln_…", "quantity": 1, "newLineId": "ln_…" } ],   // newLineId optional
  "tableId": "tbl_…"                     // optional, default the source's table; null for no table
}
// 201 response
{ "source": { /* Order */ }, "created": { /* Order, new number in the device's series */ } }
```

- Source: `OPEN` or `HELD`, **no payments** (`409 SPLIT_HAS_PAYMENTS`); each quantity 1…(line quantity), at least one
  line, and the source must keep at least one item (`422 SPLIT_TAKES_EVERYTHING` otherwise).
- The new order copies the source's type, customer, delivery and table (unless `tableId` is given). For each moved
  quantity a new line is created; `sentQuantity` moves first (the kitchen already has those items).
- Line-scope adjustments stay on the source unless the whole line moves (then they move). Order-scope adjustments stay
  on the source.
- Audit event `order.split` on both. Totals of both recalculated.

## Acceptance

- Merge two open bills on tables 3 and 4 into table 3: one bill with all lines, table 4 free, nothing re-sent to the
  kitchen, the source shows `CANCELLED` + `mergedIntoOrderId`, no stock movement.
- Merge a bill that has a payment → `409 MERGE_HAS_PAYMENTS`.
- Split 1 of 3 kottu into a new bill: source has 2, new bill has 1 with a new number, sent quantities kept.
- Split everything → `422 SPLIT_TAKES_EVERYTHING`.
- Both work with client ids sent twice (same body → same answer).

## Example (local backend, Dev tenant only)

```bash
curl -s -X POST http://localhost:3000/api/v1/orders/$TARGET/merge \
  -H "Authorization: Bearer $DEV_TOKEN" -H "X-Location-Id: $DEV_LOCATION" -H "X-Device-Id: $DEV_DEVICE" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" \
  -d '{"sourceOrderIds":["'$SOURCE'"]}'
```

## Frontend side

Merge and Split actions on the table screen and the open bill. Until this ships, they are disabled in real mode with a
"Needs API" tooltip (Capability `orders.merge` / `orders.split`). Offline they are applied to the local copy and
uploaded as final states: the source order with `status: "CANCELLED"` and `mergedIntoOrderId`, the new order with
`splitFromOrderId` (OFFLINE-11).
