# Backend ticket OFFLINE-06: X report and location day-end

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 3bb0315 (see below).

## Verified 2026-12-11 (read the code and tests at `pos_backend` 3bb0315; tests read, not run here)

**Done.** X report = shift close (`off06.mjs:92`); D3 (`off17.mjs:133-141`); `SHIFTS_OPEN` (`off06.mjs:86`);
`SALES_PENDING_SYNC` then automatic close (`off06.mjs:104, 127-133`, `off13.mjs:103-107`); forced day-end
(`off06.mjs:163-169`); late records D5 (`off06.mjs:154-167`, `off17.mjs:171-175`); X1 (`off17.mjs:166`); D1
(`off13.mjs:91-107`). Owner decision D4: an earlier day's open shift keeps blocking (new test `off06.mjs:171-182`).
The frontend shows its own `SHIFTS_OPEN` message with each shift's `openedAt`, so the server text ("this day")
doesn't reach users. Small gaps: D3 checks only the second shift's X report; no test for an `isActive: false` till.

## Re-check 2026-12-10 (read the code at `pos_backend` a988368; supersedes the older "Remaining" lists below)

**Still open: tests and one decision.** Done since 12-09: X1 provisional compare (`till-reports.service.ts:307-323`),
D1 (unpaired / revoked / inactive tills not waited for, `:274-276`), D3 (shift X report counts only its own payments),
D5 (sales after a day-end allowed and counted as late, `day-end-late.ts`).

- **Tests:** X report equals the shift close; a bill paid across two shifts (D3); 409 `SHIFTS_OPEN`; 409
  `SALES_PENDING_SYNC` then automatic close when the till reports 0; forced day-end keeps reason and approver; late
  records counted (D5); provisional `difference` from `tillTotals.expectedCash` (X1); unpaired / revoked tills not
  waited for (D1).
- **Decision (D4):** a shift left open from an earlier day blocks every later day-end (`openedAt < end`, no lower
  bound, `:262-268`). Keep that, or only check shifts of that business day?

|              |                                                                                     |
| ------------ | ----------------------------------------------------------------------------------- |
| Frontend ref | `features/staff/pages/shifts-page.tsx`; plan §9.2                                   |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §4.4, §9.2, D7; phase 3                               |
| Priority     | Medium                                                                              |
| Raised       | 2026-12-08                                                                          |
| Depends on   | OFFLINE-01 (`Payment.shiftId`, `occurredAt`); OFFLINE-12 (pending uploads per till) |
| Size         | 4–5 days                                                                            |

## Background

- Cash shifts exist: `/staff/cash-shifts` list, current, get, open, events, close (`staff.controller.ts:123-204`).
  Close stores expected cash and variance (`CashShift`, `schema.prisma:1529-1561`).
- `/reports` has sales, products, locations, stock and voids (`reports.controller.ts:30-66`). **No X report** (sales
  so far on a till) and **no day-end** for a location.
- With offline tills, a day can't be closed for real while a till still has sales waiting to upload (D7).

## Ask

### X report

`GET /reports/x?shiftId=sft_…` (or `?deviceId=dev_…` for that device's open shift). Permission `pos.shift.view` (or
the one that lets a cashier see the shift today).

```jsonc
{
  "generatedAt": "2026-12-08T15:04:00.000Z",
  "shift": {
    "id": "sft_…",
    "number": "SFT-MAIN-01-000007",
    "deviceId": "dev_…",
    "deviceName": "Till 1",
    "tillCode": "01",
    "status": "OPEN",
    "openedAt": "…",
    "openedBy": "Kasun",
    "closedAt": null,
  },
  "sales": {
    "count": 84,
    "gross": 9950000,
    "discounts": 120000,
    "serviceCharge": 450000,
    "charges": 30000,
    "tax": 0,
    "net": 10310000,
  },
  "byMethod": [
    { "method": "CASH", "count": 60, "amount": 7100000 },
    { "method": "CARD", "count": 24, "amount": 3210000 },
  ],
  "refunds": { "count": 2, "amount": 90000, "byMethod": [{ "method": "CASH", "amount": 90000 }] },
  "voids": { "count": 1, "amount": 45000 },
  "cancelled": { "count": 3 },
  "customerPayments": {
    "count": 1,
    "amount": 50000,
    "byMethod": [{ "method": "CASH", "amount": 50000 }],
  },
  "cash": {
    "openingFloat": 500000,
    "cashSales": 7100000,
    "cashRefunds": 90000,
    "cashIn": 0,
    "cashOut": 20000,
    "cashOnAccount": 50000,
    "expected": 7540000,
  },
  "openOrders": { "count": 2, "amount": 310000 },
}
```

- Payments counted by `shiftId` (OFFLINE-01). Amounts in minor units.

### Day-end

New model `DayEnd(id, tenantId, locationId, businessDate Date, status PENDING|CLOSED|FORCED, requestedAt,
requestedByUserId, requestedByName, closedAt, forcedReasonCode, forcedComment, approvedByEmployeeId, totals Json,
pendingDevices Json, provisional Json)`, `@@unique([tenantId, locationId, businessDate])`.

`POST /reports/day-end` — permission `reports.day_end` (new; owner / manager), PIN verification for `pos.day_end`
(new sensitive action):

```jsonc
// request
{
  "locationId": "loc_…",
  "businessDate": "2026-12-08",
  "verification": { "verificationId": "…" },
  "force": { "reasonCode": "TILL_OFFLINE", "comment": "Till 2 broken" }, // optional
}
```

Answers:

- `409 SHIFTS_OPEN` with `details.shifts: [{ "id", "number", "deviceName" }]` while a shift of that location and
  date is still open.
- `409 SALES_PENDING_SYNC` with
  `details.devices: [{ "deviceId", "name", "tillCode", "pendingRecords", "oldestPendingAt", "lastSeenAt" }]` when an
  offline till of the location reports waiting uploads (OFFLINE-12) and `force` is absent. A `PENDING` day-end is
  stored, and **completes automatically** (status `CLOSED`) when every listed till reports 0 pending after its uploads.
- `201` with the day-end (`CLOSED`, or `FORCED` when forced; audit event `day_end.force` with the reason).

```jsonc
// 201 / GET response
{
  "id": "dye_…",
  "locationId": "loc_…",
  "businessDate": "2026-12-08",
  "status": "CLOSED",
  "requestedAt": "…",
  "requestedBy": "Fathima",
  "closedAt": "…",
  "totals": {
    /* same blocks as the X report: sales, byMethod, refunds, voids, cancelled, customerPayments, cash */
  },
  "shifts": [
    {
      "id": "sft_…",
      "number": "…",
      "deviceName": "Till 1",
      "expected": 0,
      "counted": 0,
      "variance": 0,
    },
  ],
  "provisional": [
    // till closes made offline (OFFLINE-11 shiftClose.tillTotals) and how they differ from the final figures
    {
      "shiftId": "sft_…",
      "tillTotals": { "net": 10310000, "cash": 7540000 },
      "difference": { "net": 0, "cash": 0 },
    },
  ],
  "pendingDevices": [],
  "lateRecords": 0,
}
```

- `GET /reports/day-end?locationId=&businessDate=` returns it (404 when none); `GET /reports/day-ends?locationId=&from=&to=`
  lists them.
- **Added 2026-12-08 (the day-end screen needs it before closing):**
  `GET /reports/day-end/preview?locationId=&businessDate=` — permission `reports.day_end`. Returns the location's tills
  (selling devices plus any device that ran a shift that day) each with its shifts and `pendingRecords` (from the
  heartbeat, OFFLINE-12), the day's shifts, the day's totals (same blocks as the X report, cash from the day's shifts)
  and the day-end if one exists (any status). Frontend contract: `api.tillReports.dayEndPreview`, types `DayEndPreview`
  in `packages/types/src/day-end.ts` (A-422).
- Records uploaded after a day-end for that date are saved with issue `SHIFT_CLOSED` (OFFLINE-11) and increase
  `lateRecords`; the totals are not rewritten.

## Acceptance

- The X report of an open shift matches the shift's figures at close.
- Day-end with a shift still open → `409 SHIFTS_OPEN`.
- Day-end while Till 2 reports 3 pending uploads → `409 SALES_PENDING_SYNC` naming Till 2; after Till 2 uploads and
  reports 0, the day-end becomes `CLOSED` by itself.
- Forced day-end stores the reason and the approver; later uploads raise `SHIFT_CLOSED` and `lateRecords` goes up.

## Example (local backend, Dev tenant only)

```bash
curl -s "http://localhost:3000/api/v1/reports/x?shiftId=$SHIFT" \
  -H "Authorization: Bearer $DEV_TOKEN" -H "X-Location-Id: $DEV_LOCATION" -H "X-Device-Id: $DEV_DEVICE"
```

## Frontend side

X report and Day-end screens (print on the receipt printer). Offline, the till works out its own X report from its
local sales and prints a **provisional** close (D7). Until this ships, real mode shows the screens as "Needs API"
(Capabilities `reports.x`, `reports.dayEnd`); the till's local X report still works.

## Re-check 2026-12-09 (offline E2E run on local `pos_backend` 21199ea, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: X report of a till's shift works online; Day end page preview lists tills, shifts and waiting uploads (the day was **not** closed on the local DB). Remaining: provisional compare always empty (X1), `pendingRecords` of a switched-off till never cleared (D1, also BACKEND_TICKET_OFFLINE_13), D3–D5; no tests.
