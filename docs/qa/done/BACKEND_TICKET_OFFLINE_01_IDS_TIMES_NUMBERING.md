# Backend ticket OFFLINE-01: till-made ids, real times, origin, per-till numbers

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 3bb0315 (see below).

## Verified 2026-12-11 (read the code and tests at `pos_backend` 3bb0315; tests read, not run here)

**Done.** Client ids: shape → lookup of the saved record → time window (`client-id.service.ts:103-118`); an
8-day-old saved id sent again → 200, another body → 409 (`test/api/off01.mjs:49-59`); replay, 409, 422 cases
(`off01.mjs:31-40`); per-till numbers, switch off, `TILL_CODE_TAKEN` (`off01.mjs:116-181`); shift view by `shiftId`
(`off01.mjs:96-105`); late cash re-works a closed shift (`off17.mjs:70-84`). Owner decisions: keep `409 CONFLICT` +
`ID_CONFLICT`; look up first. Follow-up: BACKEND_TICKET_OFFLINE_19 (none for this ticket).

## Re-check 2026-12-10 (read the code at `pos_backend` a988368; supersedes the older "Remaining" lists below)

**Still open: tests and two decisions.** Done since 12-09: online numbers of an offline till (`lastNumbers` in the
feed and heartbeat, number races re-run with `-D1`, OFFLINE-15 / 17 U1); late cash in a closed shift (`recomputeClosedShifts`).

- **Tests:** client ids (same id + same body → 200 replay, other body → 409, bad prefix or time 10 min ahead → 422);
  per-till numbers (`{LOC}-{TILL}-000001` with the switch on, unchanged off, `TILL_CODE_TAKEN`); shift view by
  `shiftId`; late cash re-working a closed shift.
- **Decision:** keep `409 CONFLICT` + `details.reason: ID_CONFLICT` for online creates (`client-id.service.ts:52-58`)?
  The frontend accepts it as is.
- **Decision:** an existing id older than 7 days gets `422 invalid_client_id` online instead of the saved record
  (`client-id.service.ts:29, 66-72`), because the time check runs before the "already saved" lookup. Accept, or look
  up first? (`/sync/upload` is not affected.)

|              |                                                               |
| ------------ | ------------------------------------------------------------- |
| Frontend ref | `docs/OFFLINE_MASTER_PLAN.md` §6, §9.2, §10.2, §10.3; D4, D16 |
| Plan section | Phase 1                                                       |
| Priority     | High: every other offline ticket builds on it                 |
| Raised       | 2026-12-08                                                    |
| Depends on   | none                                                          |
| Size         | about 1 week                                                  |

## Background

An offline till has to create orders, payments, returns, customers, customer payments and cash-shift records
without the server, then upload them later. That needs four things the server doesn't have today.

1. **The till can't send an id.**
   - Ids are made only on the server by `generateId(model)` (`src/common/utils/ulid.factory.ts`), for example
     orders at `src/modules/orders/orders.service.ts:272`, lines at `:249`, payments at `:791` and customers at
     `src/modules/customers/customers.service.ts:155`.
   - The global `ValidationPipe` uses `forbidNonWhitelisted: true` (`src/app.setup.ts:24`), so an `id` in a request
     body is refused with `400` today.
2. **The server stamps its own time on everything.**
   - `Order.createdAt` defaults to `now()` (`prisma/schema.prisma:1025`), and `Order.paidAt` is set to `now()` in SQL
     (`orders.service.ts:846`).
   - `Payment` has only `createdAt @default(now())` (`schema.prisma:1088-1115`).
   - Nothing records that a sale was made offline, or when it arrived.
3. **The shift view finds payments by time, not by shift.**
   - `cash-shift-view.ts:42-44` picks a shift's payments by `deviceId` and a `createdAt` window. A payment uploaded
     the next morning would land outside its shift, or inside the wrong one.
4. **Numbers come from one counter per location.**
   - `DocumentSequence` is keyed `(tenantId, scope, key)` (`schema.prisma:307-317`).
   - `DocumentNumberService` formats `{LOC}-000001`, `KOT-{LOC}-000001` and `RTN-{LOC}-000001`
     (`src/common/utils/document-number.service.ts`), keyed by `locationId`.
   - Customer payments use one tenant series `PAY-000001` (`customers.service.ts:251-259`), and cash shifts use
     `SFT-000001` (`staff.service.ts:401-406`).
   - An offline till can't take the next number from a shared counter.

The decision (D4, D16) is **one continuous number series per till**, used online and offline, in tenants that switch
on "Offline selling". Other tenants keep today's numbering.

## Ask

### 1. Client-made ids on creates

Accept an optional `id` (`@IsOptional() @Matches(...)`) on:

| DTO / body                                                | Prefix              | Notes                                |
| --------------------------------------------------------- | ------------------- | ------------------------------------ |
| `CreateOrderDto`                                          | `ord`               | `POST /orders`                       |
| `CreateOrderLineDto` (create and `PUT /orders/:id/lines`) | `ln`                | per line                             |
| `PaymentDto`                                              | `pay`               | `POST /orders/:id/payments`          |
| `CreateAdjustmentDto`                                     | `adj`               | `POST /pos-config/adjustments`       |
| `ReturnOrderDto`                                          | `rtn` (lines `rtl`) | `POST /orders/:id/returns`           |
| `CreateCustomerDto`                                       | `cus`               | `POST /customers`                    |
| customer payment body                                     | `cpay`              | `POST /customers/:id/payments`       |
| open cash shift body                                      | `sft`               | `POST /staff/cash-shifts`            |
| cash shift event body                                     | `sfe`               | `POST /staff/cash-shifts/:id/events` |

Rules (one shared validator, e.g. `ClientIdPipe` / `assertClientId(model, id)`):

- Format `^{prefix}_[0-9A-HJKMNP-TV-Z]{26}$`, the same as `generateId`.
- The ULID time part is at most 5 minutes in the future and at most 7 days in the past (the offline limit, D2).
  Otherwise `422 VALIDATION_FAILED` with `details.fieldErrors.id = ["invalid_client_id"]`.
- The id **already exists in the same tenant with the same content** (same request body hash; the idempotency table
  can help, but it must work after 24 h too): return the existing record with `200` (create endpoints return what
  they return today).
- The id exists with **different content**, or in **another tenant**: `409 ID_CONFLICT`
  (`details: { id, model }`).
- No id: generate one as today. Current clients don't change.

### 2. Times and origin (migration)

| Model                                                                                           | New column                                                     | Meaning                                                                       |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `Payment`                                                                                       | `occurredAt DateTime @db.Timestamptz(3)`                       | When the money was taken. Online = `now()`. Backfill `= createdAt`            |
| `Payment`                                                                                       | `shiftId String?` (FK `CashShift`)                             | The open shift of the paying device. Online: set from the device's open shift |
| `Order`, `Payment`, `OrderReturn`, `CustomerPayment`, `CashShift`, `CashShiftEvent`, `Customer` | `origin SaleOrigin @default(ONLINE)`, enum `ONLINE \| OFFLINE` | Set to `OFFLINE` only by `/sync/upload` (OFFLINE-11)                          |
| same                                                                                            | `syncedAt DateTime? @db.Timestamptz(3)`                        | When the upload arrived; null online                                          |
| `Order`                                                                                         | `clientClockSkewMs Int?`                                       | Till clock minus server clock at upload                                       |
| `Order`                                                                                         | `catalogVersion String?`                                       | The snapshot version the till priced with (OFFLINE-08)                        |

- **Shift view by `shiftId`:** `cash-shift-view.ts` sums payments where `shiftId = shift.id`. Rows without `shiftId`
  (older than the migration) keep the current `deviceId` + time-window rule. Backfill `shiftId` for existing payments
  with the same rule, so new and old rows agree.
- Reports that use `Payment.createdAt` for "when paid" move to `occurredAt` (sales by hour, payments by day).
  `Order.paidAt` stays the order's "when paid".

### 3. Devices and the tenant switch (migration)

- `Device.tillCode String? @db.VarChar(4)`, `@@unique([tenantId, locationId, tillCode])`. Digits only, `"01"`…`"99"`.
  Can be moved to a replacement device (clear it on the old one first, in one request or two).
- `Device.offlineTill Boolean @default(false)`.
- `Tenant.offlineSelling Boolean @default(false)`.
- `PATCH /settings/devices/:id` accepts `{ "tillCode": "01" | null, "offlineTill": true | false }`
  (permission `settings.device.manage`). Errors: `409 TILL_CODE_TAKEN` (`details: { deviceId, deviceName }`),
  `422 VALIDATION_FAILED` for a bad code. `GET /settings/devices` and `GET /me` (`device`) return both fields.
- `PATCH /settings/business` accepts `{ "offlineSelling": true | false }` (owner only, audited). `GET /me` returns
  `tenant.offlineSelling`.

### 4. Per-till number series

When `tenant.offlineSelling` is true **and** the request's device has a `tillCode`:

| Scope              | `DocumentSequence` key    | Format                    | Today                 |
| ------------------ | ------------------------- | ------------------------- | --------------------- |
| `ORDER`            | `{locationId}:{tillCode}` | `{LOC}-{TILL}-000001`     | `{LOC}-000001`        |
| `KOT`              | `{locationId}:{tillCode}` | `KOT-{LOC}-{TILL}-000001` | `KOT-{LOC}-000001`    |
| `RETURN`           | `{locationId}:{tillCode}` | `RTN-{LOC}-{TILL}-000001` | `RTN-{LOC}-000001`    |
| `CUSTOMER_PAYMENT` | `{locationId}:{tillCode}` | `PAY-{LOC}-{TILL}-000001` | `PAY-000001` (tenant) |
| `CASH_SHIFT`       | `{locationId}:{tillCode}` | `SFT-{LOC}-{TILL}-000001` | `SFT-000001` (tenant) |

- Otherwise numbering stays exactly as today (tenants without the switch; a device without a till code also falls
  back to the location series, and the frontend asks for a till code before such a device sells).
- Numbers stay unique per location (`@@unique([tenantId, locationId, number])` on Order, Kot and OrderReturn). For
  `CustomerPayment` and `CashShift` the uniqueness is per tenant today, which still holds because the format
  contains the location code.
- **Client-supplied numbers** (only from `/sync/upload`, OFFLINE-11): accepted when the number is in the uploading
  device's series format and not used yet; the sequence then moves past it (`nextValue = max(nextValue, n + 1)`). A
  used number keeps the record and raises `NUMBER_DUPLICATE`.
- **Next numbers for the till**: `GET /sync/snapshot` (OFFLINE-08) returns
  `till.lastNumbers: { "ORDER": 120, "KOT": 301, "RETURN": 12, "CUSTOMER_PAYMENT": 45, "CASH_SHIFT": 7 }` (the last
  issued value per scope, 0 when none).

## Acceptance

- `POST /orders` with `"id": "ord_<valid ULID>"` creates the order with that id; sending it again with the same body
  returns the same order (200), with a different body returns `409 ID_CONFLICT`.
- An id with the wrong prefix, bad characters, or a time part 10 minutes ahead returns `422` on `id`.
- Requests without `id` behave exactly as today (existing jest and smoke tests unchanged).
- A payment made online has `occurredAt ≈ createdAt` and `shiftId` = the device's open shift.
- Closing a shift sums payments by `shiftId`. A payment whose `occurredAt` is in the shift but which arrived after it
  closed still belongs to that shift.
- With `offlineSelling` on and till code `01` at location `MAIN`: orders `MAIN-01-000001`, KOTs `KOT-MAIN-01-000001`,
  returns `RTN-MAIN-01-000001`, customer payments `PAY-MAIN-01-000001`, shifts `SFT-MAIN-01-000001`. Till `02` counts
  separately. With the switch off nothing changes.
- `PATCH /settings/devices/:id { "tillCode": "01" }` on a second device of the same location returns
  `409 TILL_CODE_TAKEN`.

## Example (local backend, Dev tenant only)

```bash
curl -s -X POST http://localhost:3000/api/v1/orders \
  -H "Authorization: Bearer $DEV_TOKEN" -H "X-Location-Id: $DEV_LOCATION" -H "X-Device-Id: $DEV_DEVICE" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" \
  -d '{"id":"ord_01JEXAMPLE0000000000000000","lines":[{"id":"ln_01JEXAMPLE0000000000000001","productId":"'$PRODUCT'","quantity":1}],"adjustmentIds":[],"status":"OPEN"}'
```

## Frontend side

- The till makes ids with `newId()` (`packages/utils/src/ids.ts`, ULID) plus these prefixes, and sends them online
  too, so a retried request after a timeout can never create a second order or payment.
- Until this ships, the `real/` adapter leaves `id` out (as today). The till code and "Offline selling" settings are
  hidden in real mode (`<NeedsApi>`-style notice), and the offline mode stays off.

## Re-check 2026-12-09 (offline E2E run on local `pos_backend` 21199ea, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: per-till numbers and client ids work through `/sync/upload`; online payments get `shiftId`. Remaining: online orders of an offline till use the same per-till series the till uses offline → duplicates (BACKEND_TICKET_OFFLINE_15); error shape decision (`CONFLICT` + `details.reason` vs `ID_CONFLICT`), 7-day replay vs 422, late cash in closed shifts; **no tests**.
