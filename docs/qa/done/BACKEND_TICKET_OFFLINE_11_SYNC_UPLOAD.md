# Backend ticket OFFLINE-11: upload offline work (`POST /sync/upload`) and the review list

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 3bb0315 (see below).

## Verified 2026-12-11 (read the code and tests at `pos_backend` 3bb0315; tests read, not run here)

**Done.** `test/api/off11d.mjs` (11 checks): same batch twice → all DUPLICATE and 21 tables identical
(`:43-78`); return before its order → `retry: true`, then saved (`:89-95`); `SHIFT_OVERLAP` (`:102`); taken-over bill
cancelled with the right `baseVersion` → no CONFLICT, stale → CONFLICT HIGH (`:112-120`). Every one of the 19 issue
codes has a test (off11a-d, off12, off16, off17, off06). CONFLICT keeps payments (`off11c.mjs:72-74`); stock and
ledger times (`off11b`), no double restock (`off17.mjs:116-131`); offline KOTs never NEW (`off11b.mjs:63, 71`); BLOCK →
`OUT_OF_STOCK` (`off11b.mjs:144`, BLOCK by default); U1–U5, U9 (`off17.mjs`).

## Re-check 2026-12-10 (read the code at `pos_backend` a988368; supersedes the older "Remaining" lists below)

**Code done; tests open.** Done since 12-09: upload after offline selling is off (OFFLINE-13), shift records (U2),
drawer openings (OFFLINE-16), U1 number race, U3 double restock, U4 one bad envelope, U5 A → B → A, X2 (the cause was
the till's `baseVersion: 0`, fixed in the frontend, A-436).

- **Tests for `/sync/upload`:** same batch twice → identical database and DUPLICATE; each issue code produced;
  CONFLICT keeps all payments; stock and customer balances after late uploads; offline KOTs never NEW; `BLOCK`
  location → `OUT_OF_STOCK`; return before its order → REJECTED `retry: true`, then succeeds; the OFFLINE-17 fixes
  U1–U5 and U9. Also a cancel of a taken-over bill with the right `baseVersion` (only the pay path was tested live).

|              |                                                                                      |
| ------------ | ------------------------------------------------------------------------------------ |
| Frontend ref | plan §2, §5.4, §10.6, §10.7; outbox in `packages/api-client/src/offline/` (new)      |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §10.6–10.7; phase 5 (and 6 for the other record kinds) |
| Priority     | High                                                                                 |
| Raised       | 2026-12-08                                                                           |
| Depends on   | OFFLINE-01, 02, 04, 05, 08, 09, 10                                                   |
| Size         | 2–3 weeks (apply-function split included)                                            |

## Background

- Every write today is a **command** the server may refuse (`409`, `422`, `428`). An offline sale is a **fact**: the
  customer paid and left. The upload must **save it and flag** anything unusual, never refuse it for a business rule
  (plan §2).
- `src/modules/orders/orders.service.ts` is 1,835 lines; every public method mixes HTTP-style checks (about 50
  `Errors.*` throws, version checks, use of PIN verifications) with the writes, and calls the restaurant and stock
  services directly. An upload path that copies those rules would drift from them.
- Rules an offline sale may already have broken and that must be let through: `stockAtSale: BLOCK`
  (`409 OUT_OF_STOCK`, `schema.prisma:880`), the same-day void window (`VOID_WINDOW_EXPIRED`,
  `orders.service.ts:1370`), the return window, the server-side PIN verification (offline approvals carry
  `verifiedOffline` instead), a product switched off meanwhile.
- Stock: sales are posted when the order becomes fully paid (`postSaleMovements`, `orders.service.ts:872`);
  `StockMovement` keeps a running `balanceAfter` in `seq` order under a row lock (`stock.service.ts:255-320`), so a
  movement can't be inserted "in the past".
- Idempotency keys live 24 h (`src/common/idempotency/idempotency.ts`); an outbox can be older, so the upload removes
  duplicates **by record id and content hash**.

## Ask

### 1. Apply functions with a mode

Split `OrdersService` (and the return, customer-payment, cash-shift writers) into `apply*` functions that take
`(tx, ctx, data, mode)`:

- `STRICT` (online endpoints): throw as today. Existing endpoints call these; behaviour unchanged.
- `RECORD` (upload): never throw for a business rule; **collect issues** and save. Still throws for invalid data
  (wrong tenant, unknown table id in another tenant, negative quantities, malformed ids).

Functions: create order, set lines, attach adjustment (inline, with client id), take payment, send to kitchen (KOT,
completed offline), cancel item, cancel order, void, return, move table, merge, split (OFFLINE-04), open shift, cash
event, close shift, create customer, customer payment.

### 2. `POST /sync/upload`

Device key (`X-Device-Key`, OFFLINE-10) or bearer token; only offline tills of `offlineSelling` tenants
(`403 OFFLINE_NOT_ALLOWED`). At most **50 records**, applied **in the order given**, each in its own transaction. An
`Idempotency-Key` per call is accepted as usual.

```jsonc
{
  "deviceId": "dev_…",
  "deviceTime": "2026-12-08T09:12:03.120Z", // the till's clock now, for the skew check
  "appVersion": "2026.12.08-1",
  "schemaVersion": 1,
  "records": [/* see below */],
}
```

Every record has this envelope:

```jsonc
{
  "kind": "order", // shiftOpen | cashEvent | shiftClose | customer | customerPayment | order | return
  "id": "ord_01J…", // the record's own id (OFFLINE-01 prefixes)
  "createdAt": "2026-12-08T08:15:02.000Z", // till time the record was finished
  "actor": { "userId": "usr_…", "employeeId": "emp_…", "name": "Kasun" }, // who did it on the till
  "hash": "sha256 of the canonical JSON of data", // for DUPLICATE detection
  "data": {/* per kind */},
}
```

`verifiedOffline` (manager approval made offline, OFFLINE-09), wherever it appears:
`{ "employeeId": "emp_…", "action": "pos.invoice.void", "at": "…", "reasonCode": "CUSTOMER_LEFT", "reasonComment": "…" }`.

#### `shiftOpen` (id `sft_…`)

```jsonc
{ "number": "SFT-MAIN-01-000008", "openedAt": "…", "openingFloat": 500000, "openedByEmployeeId": "emp_…",
  "verifiedOffline": { … } }
```

#### `cashEvent` (id `sfe_…`)

```jsonc
{ "shiftId": "sft_…", "type": "CASH_OUT", "amount": 20000, "note": "Gas", "at": "…", "verifiedOffline": { … } }
```

#### `shiftClose` (id = the shift's `sft_…`)

```jsonc
{ "closedAt": "…", "closedByEmployeeId": "emp_…", "countedCash": 7530000, "note": null,
  "tillTotals": { "net": 10310000, "expectedCash": 7540000, "byMethod": [{ "method": "CASH", "amount": 7100000 }] },
  "verifiedOffline": { … } }
```

`tillTotals` is what the provisional report printed; stored on new column `CashShift.provisionalTotals Json?` and
compared in the day-end (OFFLINE-06).

#### `customer` (id `cus_…`)

```jsonc
{
  "name": "Nimal",
  "type": "INDIVIDUAL",
  "phones": [{ "number": "+94771234567", "primary": true }],
  "address": null,
  "deliveryAddress": null,
  "notes": null,
}
```

#### `customerPayment` (id `cpay_…`)

```jsonc
{
  "customerId": "cus_…",
  "number": "PAY-MAIN-01-000046",
  "method": "CASH",
  "amount": 50000,
  "reference": null,
  "occurredAt": "…",
  "shiftId": "sft_…",
}
```

#### `order` (id `ord_…`): the order's **final state** on the till

```jsonc
{
  "number": "MAIN-01-000121",
  "baseVersion": null,                 // server version it started from when it was taken over mid-sale; null = born offline
  "catalogVersion": "2026-12-08T02:30:00.000Z#184467",
  "type": "DINE_IN",                   // RETAIL | DINE_IN | TAKEAWAY | DELIVERY
  "status": "PAID",                    // OPEN | HELD | PAID | CANCELLED | VOIDED
  "tableId": "tbl_…",
  "customerId": "cus_…",
  "holdLabel": null,
  "delivery": null,                    // { address, phone, instructions? } for DELIVERY
  "createdAt": "…", "heldAt": null, "paidAt": "…",
  "shiftId": "sft_…",
  "mergedIntoOrderId": null,           // OFFLINE-04: this bill was merged into another (status CANCELLED)
  "splitFromOrderId": null,            // OFFLINE-04: this bill was split off another
  "lines": [
    { "id": "ln_…", "productId": "prd_…", "name": "Vegetable Kottu", "quantity": 2, "cancelledQuantity": 0,
      "sentQuantity": 2, "unitPrice": 45000, "taxMode": "INCLUSIVE", "serviceCharge": true, "note": null,
      "serviceType": null },
    { "id": "ln_…", "productId": null, "openItem": { "name": "Cake 1 kg", "unitPrice": 450000, "taxMode": "INCLUSIVE",
      "serviceCharge": false, "stationId": null }, "quantity": 1, "cancelledQuantity": 0, "sentQuantity": 1 }
  ],
  "adjustments": [
    // same fields as SaleAdjustment, created on the till; ACTIVE or VOIDED
    { "id": "adj_…", "kind": "DISCOUNT", "scope": "ORDER", "productId": null, "mode": "PERCENT", "value": 1000,
      "label": "10% off", "promotionCode": null, "chargeCode": null, "previousValue": null, "status": "ACTIVE",
      "reasonCode": "LOYAL_CUSTOMER", "createdAt": "…", "verifiedOffline": { … } }
  ],
  "totals": { /* OrderTotals as the till computed them; total is what the customer paid */ },
  "payments": [
    { "id": "pay_…", "method": "CASH", "amount": 50000, "tenderedAmount": 100000, "changeAmount": 50000,
      "reference": null, "occurredAt": "…", "shiftId": "sft_…", "customerId": null },
    { "id": "pay_…", "method": "CARD", "amount": 31000, "reference": null, "occurredAt": "…", "shiftId": "sft_…" }
  ],
  "kots": [
    { "id": "kot_…", "number": "KOT-MAIN-01-000301", "kind": "SEND", "stationId": "stn_…", "printedAt": "…",
      "items": [ { "id": "ki_…", "lineId": "ln_…", "quantity": 2, "note": null, "parcel": false } ] }
  ],
  "events": [
    { "type": "MOVE_TABLE", "at": "…", "fromTableId": "tbl_…", "toTableId": "tbl_…", "verifiedOffline": { … } },
    { "type": "CANCEL_ITEM", "at": "…", "lineId": "ln_…", "quantity": 1, "reasonCode": "…", "verifiedOffline": { … } },
    { "type": "CANCEL", "at": "…", "reasonCode": "…", "verifiedOffline": { … } },
    { "type": "VOID", "at": "…", "reasonCode": "…", "refunds": [ { "id": "pay_…", "method": "CASH", "amount": 81000, "occurredAt": "…", "shiftId": "sft_…" } ], "verifiedOffline": { … } },
    { "type": "BILL_PRINTED", "at": "…" },
    { "type": "RECEIPT_PRINTED", "at": "…", "copy": "ORIGINAL" }
  ]
}
```

#### `return` (id `rtn_…`)

```jsonc
{ "orderId": "ord_…", "number": "RTN-MAIN-01-000013", "createdAt": "…", "restock": true,
  "lines": [ { "id": "rtl_…", "lineId": "ln_…", "quantity": 1, "amount": 45000 } ],
  "amount": 45000,
  "refunds": [ { "id": "pay_…", "method": "CASH", "amount": 45000, "occurredAt": "…", "shiftId": "sft_…" } ],
  "verifiedOffline": { … } }
```

### 3. Response: one result per record, never all-or-nothing

```jsonc
{
  "serverTime": "2026-12-08T09:12:03.400Z",
  "clockSkewMs": -1200,
  "results": [
    { "id": "ord_…", "result": "CREATED" },
    { "id": "ord_…", "result": "DUPLICATE" },
    { "id": "ord_…", "result": "MERGED" },
    {
      "id": "ord_…",
      "result": "NEEDS_ATTENTION",
      "issues": [
        {
          "id": "sis_…",
          "code": "PRICE_DIFFERS",
          "severity": "LOW",
          "detail": { "tillTotal": 81000, "serverTotal": 81500 },
        },
      ],
    },
    {
      "id": "rtn_…",
      "result": "REJECTED",
      "error": { "code": "ORDER_NOT_FOUND", "message": "…", "retry": true },
    },
  ],
}
```

- `CREATED`, `DUPLICATE` (same id, same `hash`), `MERGED` and `NEEDS_ATTENTION` mean **saved**: the till removes the
  record from its outbox.
- `REJECTED` = not saved. `error.retry: true` when it may succeed later (a dependency not uploaded yet, e.g. a return
  whose order is in a later batch; a server error), `false` when it never will (`DEVICE_REVOKED`, `ID_CONFLICT`,
  `INVALID_DATA`, `TOO_OLD`). Rejected records stay on the till and show on its Sync status screen.
- `5xx` for the whole call only when nothing could be processed (the till retries the batch).

### 4. Processing each record

1. Device, tenant, location: active paired offline till (`403` for the whole call otherwise). The actor and every
   `verifiedOffline.employeeId` must belong to the tenant (else `REJECTED INVALID_DATA`).
2. Times: `clockSkewMs = deviceTime − serverTime`. If |skew| > 2 min, every till time in the record is corrected by
   the skew and the record gets `CLOCK_CORRECTED`. A time more than 7 days old → `REJECTED TOO_OLD` (unless the tenant
   has `allowOldUploads`); older than 24 h → `STALE_SALE`.
3. Same id already stored: same `hash` → `DUPLICATE`. Different hash:
   - an `order` whose server `version` equals `baseVersion` (started online, finished offline) → apply the till's
     final state → `MERGED`;
   - otherwise (changed on another device too) → **payments win** (money was taken; all payments kept), the till's
     lines and status are applied, both versions stored in the issue → `NEEDS_ATTENTION` + `CONFLICT`.
4. Numbers: per OFFLINE-01 (`NUMBER_DUPLICATE` on a clash; the record is saved with a suffix `-D1`).
5. Apply in `RECORD` mode. Totals are recalculated (OFFLINE-02); a difference keeps the **till's** totals and raises
   `PRICE_DIFFERS`.
6. KOTs are stored **as `COMPLETED`** with `origin OFFLINE`, so they never appear as new on the kitchen screen.
7. **Stock and customer ledger are posted at upload time**, in order, with new column
   `StockMovement.occurredAt` (and `CustomerLedgerEntry.occurredAt`) = the sale's real time for reports.
8. Audit events are written as for online actions, with `details.offline = true`, the actor and the approver.
9. `origin = OFFLINE`, `syncedAt = now()` on everything written.

### 5. Issue codes

| Code                                   | Severity   | When                                                                                        |
| -------------------------------------- | ---------- | ------------------------------------------------------------------------------------------- |
| `PRICE_DIFFERS`                        | LOW        | Server total ≠ till total                                                                   |
| `PRODUCT_INACTIVE` / `PRODUCT_DELETED` | LOW        | Sold after it was switched off (lines keep name and price)                                  |
| `EMPLOYEE_INACTIVE`                    | MEDIUM     | Actor or approver removed during the outage                                                 |
| `OUT_OF_STOCK`                         | LOW        | Sold in a location set to block sales without stock                                         |
| `LATE_VOID`                            | MEDIUM     | Void uploaded after the same-day void window                                                |
| `RETURN_WINDOW`                        | MEDIUM     | Return outside the return window                                                            |
| `APPROVED_OFFLINE`                     | LOW / HIGH | Manager action approved offline (HIGH above the tenant threshold or without the permission) |
| `SHIFT_CLOSED`                         | MEDIUM     | Arrived after its shift or the day-end was closed                                           |
| `CONFLICT`                             | HIGH       | Same order changed online and offline                                                       |
| `CLOCK_CORRECTED`                      | LOW        | Till clock was off by more than 2 minutes                                                   |
| `NUMBER_DUPLICATE`                     | MEDIUM     | Number already used in that till's series                                                   |
| `CUSTOMER_DUPLICATE`                   | LOW        | New customer has the phone of an existing one (kept as a separate customer)                 |
| `STALE_SALE`                           | LOW        | Sale older than 24 h                                                                        |

### 6. Review list

Model `SyncIssue(id 'sis_', tenantId, locationId, deviceId, recordKind, recordId, recordNumber, code, severity
LOW|MEDIUM|HIGH, detail Json, status OPEN|RESOLVED, createdAt, resolvedAt, resolvedByUserId, resolvedByName, note)`.

- `GET /sync/issues?status=OPEN&locationId=&code=&severity=&page=1&pageSize=50` (permission `sync.issues.view`, new;
  owner / manager) →

```jsonc
{
  "items": [
    {
      "id": "sis_…",
      "locationId": "loc_…",
      "deviceId": "dev_…",
      "deviceName": "Till 1",
      "recordKind": "order",
      "recordId": "ord_…",
      "recordNumber": "MAIN-01-000121",
      "code": "APPROVED_OFFLINE",
      "severity": "HIGH",
      "detail": {
        "action": "pos.invoice.void",
        "employeeId": "emp_…",
        "employeeName": "Fathima",
        "amount": 81000,
      },
      "status": "OPEN",
      "createdAt": "…",
      "resolvedAt": null,
      "resolvedBy": null,
      "note": null,
    },
  ],
  "page": 1,
  "pageSize": 50,
  "total": 1,
  "summary": { "open": 1, "high": 1 },
}
```

- `POST /sync/issues/:id/resolve` `{ "note": "Checked with Fathima" }` (permission `sync.issues.resolve`) → the issue.
- `GET /dashboard/summary` adds `syncIssuesOpen` (count) for the dashboard badge.

## Acceptance

- The same batch uploaded twice leaves an identical database (fingerprint test) and answers `DUPLICATE` the second
  time.
- Each issue code is produced by a test.
- An order started online, finished offline and changed on another till meanwhile → `CONFLICT`, all payments kept.
- Stock running balances and customer balances are right after late uploads; `occurredAt` keeps the sale time.
- Offline KOTs are never `NEW` on the kitchen board.
- A paid offline sale in a `BLOCK` stock location is saved with `OUT_OF_STOCK`.
- A return uploaded before its order (other batch) → `REJECTED` with `retry: true`; after the order arrives it
  succeeds.
- Existing online endpoints pass their current jest and live smoke tests after the apply-function split.

## Example (local backend, Dev tenant only)

```bash
curl -s -X POST http://localhost:3000/api/v1/sync/upload \
  -H "X-Device-Key: $DEV_DEVICE_KEY" -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" \
  -d @offline-batch.json | jq
```

## Frontend side

The till keeps one outbox record per finished thing, uploads in order as soon as it is online (oldest first, new
customers before their orders, sales before their returns), removes saved records, and shows rejected ones on the
Sync status screen. Owners see the review list in the back office. The frontend is built and tested against an MSW
handler of this exact contract until the backend ships.

## Re-check 2026-12-09 (offline E2E run on local `pos_backend` 21199ea, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: orders, KOT, payments, part payments, table orders taken over offline (no false CONFLICT in that path), 40 records in one call (0.7 s on the server), `NUMBER_DUPLICATE` with `-D1`, issues + resolve — pass. Remaining: **upload refused once offline selling is off** (BACKEND_TICKET_OFFLINE_13); shift records (U2) and drawer openings (BACKEND_TICKET_OFFLINE_16); CONFLICT HIGH on orders cancelled at the till (4 open on POS Terminal 1 this morning, X2); U1, U3–U5; no tests.
