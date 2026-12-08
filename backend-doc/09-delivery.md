# 09 — Delivery (DEL-001…004, FLOW-DEL-001)

> Behaviour reference: `fe-reference/mocks/handlers/delivery.ts` (+ `delivery.test.ts`), `fe-reference/mocks/delivery.ts` (`DELIVERY_FLOW`, `isForward`, `withDeliveryStatus`), `fe-reference/mocks/db/delivery-seed.ts`, and the shared `payOrder` / `createKots` in `fe-reference/mocks/handlers/orders.ts`. Types: `fe-reference/types/order.ts` (`OrderDelivery`, `DeliveryStatus`, `DeliveryStatusRequest`, `DeliveryAssignRequest`, `DeliveryRider`, `DeliveryListParams`). Validation: `fe-reference/validation/order.ts` (`deliverySchema`, `deliveryStatusSchema`, `deliveryAssignSchema`).
> Conventions are in **01–04**. The `Order` resource, payment (`payOrder`), cancellation and stock are in **07-orders-and-sales.md**; KOTs are in **08-restaurant-and-kitchen.md**. Status: **prototype model, to be finalised after approval** (A-278).

---

## 1. Purpose & scope

A delivery is a `DELIVERY` order (created by `POST /orders` with `type:'DELIVERY'` and `delivery {address, phone, instructions?}` — 07 §4.3) that carries a **delivery sub-record** with its own status, rider and timeline (A-278):

- statuses `NEW → CONFIRMED → PREPARING → READY → OUT_FOR_DELIVERY → DELIVERED`, plus `CANCELLED` reached only through order cancel (07 §4.8);
- every status change is recorded on a timeline `{status, at, by}` (DEL-002);
- the **counter dispatches** (`delivery.manage`): confirm, send to the kitchen (PREPARING sends anything unsent), mark ready, assign a rider (A-279);
- **riders** (`delivery.deliver`) see only their own deliveries and can only take them out and mark them delivered, collecting cash or card at the door if unpaid — which pays the order through the normal POS payment (A-279, A-280);
- the delivery charge is the location's `DELIVERY` charge adjustment on the order (Rs 250 at Main) and appears in `totals.charges` (A-278).

**Endpoints (5):**

| #   | Method | Path                                 |
| --- | ------ | ------------------------------------ |
| 1   | GET    | `/api/v1/deliveries`                 |
| 2   | GET    | `/api/v1/deliveries/:id`             |
| 3   | GET    | `/api/v1/delivery-riders`            |
| 4   | POST   | `/api/v1/orders/:id/delivery-assign` |
| 5   | POST   | `/api/v1/orders/:id/delivery-status` |

Other places that change a delivery's status: `POST /orders/:id/send-kitchen` (→ PREPARING, 08), payment of a DELIVERY order with auto-send (→ PREPARING, 07), KOT ready/complete when all SEND tickets are ready (→ READY, `by:'Kitchen'`, 08), order cancel (→ CANCELLED, forced, 07).

**Realtime:** the FE polls deliveries and riders every **30 s**. No push needed.

Not in scope / future (A-280): rider cash settlement, failed-delivery state, zones, maps, customer notifications (SMS TBD), assigning riders from other locations.

---

## 2. Feature gate & permissions

**`deliveryContext`** (applied to all five endpoints):

1. Location required (`@RequireLocation()`).
2. Feature `DELIVERY` → else `403 FEATURE_NOT_ENABLED {feature:'DELIVERY'}`.
3. Caller must hold `delivery.manage` (**dispatcher**) or `delivery.deliver` (**rider**) → else `403 FORBIDDEN {permission:'delivery.manage'}`.
4. `dispatcher = has('delivery.manage')`; `riderId = has('delivery.deliver') ? tenantUser.employeeId ?? null : null`. A user with both is treated as a dispatcher (full access).

| Endpoint                           | Feature    | Permission                                                        | Rider restrictions                                            |
| ---------------------------------- | ---------- | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| `GET /deliveries`                  | `DELIVERY` | `delivery.manage` or `delivery.deliver`                           | rider sees only orders with `riderId = own employeeId`        |
| `GET /deliveries/:id`              | `DELIVERY` | `delivery.manage` or `delivery.deliver`                           | rider: own only, else `403 {reason:'NOT_ASSIGNED'}`           |
| `GET /delivery-riders`             | `DELIVERY` | `delivery.manage` or `delivery.deliver`                           | —                                                             |
| `POST /orders/:id/delivery-assign` | `DELIVERY` | **`delivery.manage`** (else `403 {permission:'delivery.manage'}`) | riders refused                                                |
| `POST /orders/:id/delivery-status` | `DELIVERY` | `delivery.manage` or `delivery.deliver`                           | rider: only `OUT_FOR_DELIVERY` / `DELIVERED`, own orders only |

Seeded roles (A-279): Cashier, Manager, Owner have `delivery.manage`; the **Delivery Rider** role has `dashboard.view` + `delivery.deliver` (demo `rider@pilot.demo`, Sameera Bandara, employee `emp_10`, PIN 8888). Waiters have neither (→ 403). Creating the delivery order itself uses the 07 seller guard + features `POS_RESTAURANT` + `DELIVERY`.

---

## 3. Data model (Prisma)

### 3.1 Enum

```prisma
enum DeliveryStatus {
  NEW
  CONFIRMED
  PREPARING
  READY
  OUT_FOR_DELIVERY
  DELIVERED
  CANCELLED
}
```

The forward flow is the ordered list `DELIVERY_FLOW = [NEW, CONFIRMED, PREPARING, READY, OUT_FOR_DELIVERY, DELIVERED]`; `CANCELLED` is **not** in it (index −1).

### 3.2 `OrderDelivery` (1:1 with `Order`)

```prisma
model OrderDelivery {
  orderId       String          @id              // = Order.id (DELIVERY orders only)
  tenantId      String
  locationId    String                           // denormalised from Order for list queries
  address       String          @db.VarChar(200)
  phone         String          @db.VarChar(20)  // as typed (not normalised in the mock)
  instructions  String?         @db.VarChar(200)
  status        DeliveryStatus  @default(NEW)
  riderId       String?                          // Employee id
  riderName     String?                          // snapshot of Employee.fullName at assignment
  assignedAt    DateTime?
  updatedAt     DateTime        @updatedAt

  order    Order                 @relation(fields: [orderId], references: [id])
  history  DeliveryStatusEvent[]

  @@index([tenantId, locationId, status])
  @@index([tenantId, locationId, riderId, status])
}

model DeliveryStatusEvent {
  id         String         @id                  // ULID
  tenantId   String
  orderId    String
  status     DeliveryStatus
  at         DateTime       @default(now())
  byName     String                              // user display name, or "Kitchen" for kitchen-driven READY
  byUserId   String?                             // null for system ("Kitchen")
  seq        Int                                 // order of events within the delivery

  delivery OrderDelivery @relation(fields: [orderId], references: [orderId])

  @@index([tenantId, orderId, seq])
}
```

API shape (embedded in `Order.delivery`):

```ts
interface OrderDelivery {
  address: string;
  phone: string;
  instructions?: string; // omitted when empty
  status: DeliveryStatus;
  riderId?: string; // omitted until assigned
  riderName?: string;
  assignedAt?: string;
  history?: { status: DeliveryStatus; at: string; by: string }[]; // oldest first; always present for new orders
}
```

Rider records are **Employees** (staff module): `{ id, code, fullName, phone, isActive, locationIds[] }`, linked to a tenant user (sign-in) whose roles give the permissions (A-300). No delivery-specific rider table.

### 3.3 `DeliveryRider` (computed response)

```ts
interface DeliveryRider {
  id: string; // employee id
  code: string; // employee code
  fullName: string;
  phone: string | null;
  active: number; // assigned deliveries in NEW, CONFIRMED, PREPARING, READY or OUT_FOR_DELIVERY
  outNow: number; // assigned deliveries in OUT_FOR_DELIVERY
}
```

---

## 4. Endpoints

Common: `Authorization`, `X-Location-Id` (required), `X-Device-Id` (optional — riders typically have none), `Accept-Language`. Common errors (401, missing location 400, `LOCATION_NOT_ALLOWED` 403, `FEATURE_NOT_ENABLED {feature:'DELIVERY'}` 403, `FORBIDDEN {permission:'delivery.manage'}` 403 when the caller has neither delivery permission) apply to all and are not repeated.

### 4.1 `GET /api/v1/deliveries`

DEL-001: a day's delivery orders at the current location; open deliveries always show.

**Query params**

| Param     | Type             | Default                               | Rule                                                                                                                                     |
| --------- | ---------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `date`    | `YYYY-MM-DD`     | today (server local date in the mock) | include orders whose `createdAt` local date = `date`, **plus every active delivery** (status not DELIVERED/CANCELLED) regardless of date |
| `status`  | `DeliveryStatus` | —                                     | `delivery.status = status`                                                                                                               |
| `riderId` | string           | —                                     | `delivery.riderId = riderId`                                                                                                             |

Filters, in order: tenant + current location + `type = 'DELIVERY'` + has delivery → (date match OR active) → if not dispatcher: `delivery.riderId = own employeeId` (a rider without an employee link sees nothing) → `status` → `riderId`. Sort `createdAt ASC`.

> **Decision for backend:** "local date" / "today" must use the tenant time zone (SET-001, A-303), not the server's. Invalid `date` strings simply match nothing in the mock; recommend `400 {fieldErrors:{date:'validation.invalid'}}`.

**Response `200`:** `Order[]` (full 07 `Order` objects, plain array, not paginated).

```json
[
  {
    "id": "ord_del_4",
    "number": "PH-MAIN-0004",
    "type": "DELIVERY",
    "status": "OPEN",
    "table": null,
    "locationId": "loc_01MAIN",
    "deviceId": null,
    "openedByDeviceId": null,
    "customer": { "id": "cus_08", "name": "Priyanka Rajapaksha", "phone": "+94788901234" },
    "delivery": {
      "address": "Flat 4B, Marine Drive Apartments, Wellawatte",
      "phone": "+94788901234",
      "instructions": "Gate code 2468",
      "status": "OUT_FOR_DELIVERY",
      "riderId": "emp_10",
      "riderName": "Sameera Bandara",
      "assignedAt": "2026-10-15T11:58:00.000Z",
      "history": [
        { "status": "NEW", "at": "2026-10-15T11:20:00.000Z", "by": "Fathima Rizvi" },
        { "status": "CONFIRMED", "at": "2026-10-15T11:28:00.000Z", "by": "Fathima Rizvi" },
        { "status": "PREPARING", "at": "2026-10-15T11:36:00.000Z", "by": "Fathima Rizvi" },
        { "status": "READY", "at": "2026-10-15T11:58:00.000Z", "by": "Kitchen" },
        { "status": "OUT_FOR_DELIVERY", "at": "2026-10-15T12:02:00.000Z", "by": "Sameera Bandara" }
      ]
    },
    "lines": [
      { "code": "K01", "name": "Chicken Kottu", "quantity": 1, "sentQuantity": 1, "…": "…" },
      { "code": "S03", "name": "Chicken Roll", "quantity": 2, "sentQuantity": 2, "…": "…" }
    ],
    "adjustments": [
      {
        "id": "adj_del_4",
        "kind": "CHARGE",
        "scope": "ORDER",
        "mode": "FIXED",
        "value": 25000,
        "chargeCode": "DELIVERY",
        "label": "Delivery",
        "status": "ACTIVE",
        "…": "…"
      }
    ],
    "totals": {
      "charges": [
        {
          "id": "adj_del_4",
          "code": "DELIVERY",
          "label": "Delivery",
          "amount": { "amount": 25000, "currency": "LKR" }
        }
      ],
      "…": "…"
    },
    "payments": [],
    "returns": [],
    "createdBy": "Fathima Rizvi",
    "createdAt": "2026-10-15T11:20:00.000Z"
  }
]
```

**Side effects:** none.

---

### 4.2 `GET /api/v1/deliveries/:id`

DEL-002: one delivery (a rider only their own).

**Processing:** deliveryContext → load order by id at current location (`404 NOT_FOUND`) → `order.delivery` null → `404 NOT_FOUND` ("Not a delivery order") → rider ownership (R-03).

**Response `200`:** `Order`.

| Code      | HTTP | details                   | When                                                                                           |
| --------- | ---- | ------------------------- | ---------------------------------------------------------------------------------------------- |
| NOT_FOUND | 404  | —                         | no order at this location, or the order has no delivery                                        |
| FORBIDDEN | 403  | `{reason:'NOT_ASSIGNED'}` | rider (non-dispatcher) and `delivery.riderId ≠ own employeeId` (or rider has no employee link) |

---

### 4.3 `GET /api/v1/delivery-riders`

DEL-003: riders at this location and what they're carrying.

**Riders** = employees of the tenant where:

- `isActive = true`,
- `locationIds` includes the current location,
- their linked sign-in (tenant user, status not INACTIVE) has `delivery.deliver` **and not** `delivery.manage` (dispatchers aren't listed as riders — A-279). An employee without an active linked sign-in has no permissions (A-002) and is never a rider.

Counts are over **all** delivery orders at the location (any date):

- `active` = deliveries assigned to the rider with status in `NEW, CONFIRMED, PREPARING, READY, OUT_FOR_DELIVERY`;
- `outNow` = those in `OUT_FOR_DELIVERY`.

Order: employee list order (mock: seed order). **Decision for backend:** `ORDER BY fullName`.

**Response `200`:** `DeliveryRider[]`

```json
[
  {
    "id": "emp_10",
    "code": "E010",
    "fullName": "Sameera Bandara",
    "phone": "+94771112233",
    "active": 2,
    "outNow": 1
  }
]
```

(`code`/`phone` values illustrative.)

Any caller passing deliveryContext (dispatcher or rider) may call it.

---

### 4.4 `POST /api/v1/orders/:id/delivery-assign`

DEL-003: assign or reassign a rider, until the order leaves the shop.

**Request body**

```ts
interface DeliveryAssignRequest {
  riderId: string;
}
```

Validation (`deliveryAssignSchema`): `riderId` string min 1 → `validation.riderRequired`.

**Processing (exact order)**

1. deliveryContext; caller must be a dispatcher → else `403 FORBIDDEN {permission:'delivery.manage'}`.
2. Load order at current location (404).
3. No delivery → `409 CONFLICT {type: order.type}` ("Not a delivery order").
4. `isForward(delivery.status, 'OUT_FOR_DELIVERY')` must be true, i.e. current status index < index of OUT_FOR_DELIVERY → else `409 CONFLICT {status: delivery.status}`.
5. Parse body → 400.
6. `riderId` must be in the location's rider list (§4.3) → else `400 VALIDATION_FAILED {fieldErrors:{riderId:'validation.riderRequired'}}` ("Not a rider here").
7. `before = delivery.riderName ?? null`; set `riderId`, `riderName = rider.fullName`, `assignedAt = now`.
8. Audit `delivery.assign`: `entity:'order'`, `entityId: order.id`, `entityLabel: "<number> → <rider name>[ (was <previous rider name>)]"`, `before: {rider: <previous name> | null}`, `after: {rider: <new name>}`.

Notes:

- **Mock quirk:** `CANCELLED` has index −1, so `isForward(CANCELLED, OUT_FOR_DELIVERY)` is true and a cancelled delivery can be (re)assigned. **Decision for backend:** also reject `delivery.status = CANCELLED` (and order status CANCELLED/VOIDED) with `409 {status}`. The FE never offers it.
- Order status (OPEN/PAID) is not checked — paid deliveries can be assigned.
- No status change, no history entry.

**Response `200`:** `Order`.

**Errors**

| Code              | HTTP | details                                              | When                                           |
| ----------------- | ---- | ---------------------------------------------------- | ---------------------------------------------- |
| FORBIDDEN         | 403  | `{permission:'delivery.manage'}`                     | rider / non-dispatcher                         |
| NOT_FOUND         | 404  | —                                                    |                                                |
| CONFLICT          | 409  | `{type}`                                             | not a delivery order                           |
| CONFLICT          | 409  | `{status}`                                           | already OUT_FOR_DELIVERY or DELIVERED          |
| VALIDATION_FAILED | 400  | `{fieldErrors:{riderId:'validation.riderRequired'}}` | empty riderId, or not a rider at this location |

**Transaction:** one transaction (update + audit).

---

### 4.5 `POST /api/v1/orders/:id/delivery-status`

DEL-004: move a delivery forward. PREPARING sends anything not yet sent to the kitchen; OUT_FOR_DELIVERY needs a rider; DELIVERED needs the order paid — or payment collected now. Cancelling goes through order cancel.

**Request body**

```ts
interface DeliveryStatusRequest {
  status:
    'NEW' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  /** DEL-004 collect on delivery (the order must be paid to be Delivered). */
  payment?: { method: 'CASH' | 'CARD'; tendered?: Money };
}
```

Validation (`deliveryStatusSchema`): `status` enum; `payment.method` `'CASH' | 'CARD'`; `payment.tendered` = `moneySchema` (int > 0, currency enum), optional.

**Processing (exact order — tests depend on it)**

1. deliveryContext.
2. Load order at current location (404).
3. No delivery → `409 CONFLICT {type}`.
4. Parse body → 400.
5. `from = delivery.status`, `to = status`. If `to === 'CANCELLED'` **or** `!isForward(from, to)` → `409 CONFLICT {from, to}` ("Can't move from X to Y"). Skipping steps is allowed (e.g. NEW → READY).
6. If not dispatcher and `to ∉ {OUT_FOR_DELIVERY, DELIVERED}` → `403 FORBIDDEN {permission:'delivery.manage'}`.
7. Rider ownership (non-dispatcher): `delivery.riderId` must equal own employeeId → else `403 FORBIDDEN {reason:'NOT_ASSIGNED'}`.
8. If `index(to) ≥ index(OUT_FOR_DELIVERY)` and no `riderId` → `409 CONFLICT {reason:'RIDER_REQUIRED'}` ("Assign a rider first").
9. If order `status ∈ {CANCELLED, VOIDED}` → `409 CONFLICT {status}`. _(A cancelled delivery has `from = CANCELLED` (index −1), which passes step 5 for any target; this step is what refuses it.)_
10. **Collect on delivery:** if `to === 'DELIVERED'` and order status ≠ PAID:
    - no `payment` → `409 CONFLICT {reason:'PAYMENT_REQUIRED'}` ("Collect payment first");
    - else `payOrder(ctx, order, {method, tendered?})` — the full 07 payment (requires order status OPEN → a HELD order gives `409 {status}`; method enabled; CASH tendered ≥ total → `400 tenderedShort`; CARD simulated auth; stock re-check `409 OUT_OF_STOCK`; stock movements; customer `lastOrderAt`; audit `pos.order.pay`). Payment `createdBy` = the caller (e.g. the rider). Since the order is DELIVERY, `payOrder` auto-sends any unsent items to the kitchen (with `KOT` feature) and advances to PREPARING (no-op when already later).
    - If the order is already PAID, a supplied `payment` is ignored.
11. **Kitchen send on PREPARING or later:** if `index(to) ≥ index(PREPARING)` and the tenant has `KOT` and the order (after step 10) is OPEN or HELD and some line has `quantity > sentQuantity` → `createKots(order, 'SEND', unsent)` (08) and set every line `sentQuantity = quantity`. (If the order is PAID, nothing is sent here.)
12. Set delivery `status = to` and append history `{status: to, at: now, by: user.displayName}` (forward-only helper; only the **target** status is recorded when steps are skipped).
13. Persist.
14. **Dispatcher overrides the kitchen:** if `index(to) ≥ index(READY)`, for every `SEND` KOT of the order that is not COMPLETED:
    - `to = READY` → set `READY`, `readyAt = now` (tickets already READY untouched);
    - `to = OUT_FOR_DELIVERY | DELIVERED` → set `COMPLETED`, `completedAt = now`.
15. Audit `pos.delivery.status`: `entity:'order'`, `entityLabel: "<number> delivery <from> → <to>[ · paid <method lower-case> at the door]"` (suffix when a payment was supplied and the order was not already paid), `before: {status: from}`, `after: {status: to}`.

**Response `200`:** `Order` (if paid at the door: `status 'PAID'`, new SALE payment, `paidAt`).

Example request (rider at the door):

```json
{
  "status": "DELIVERED",
  "payment": { "method": "CASH", "tendered": { "amount": 500000, "currency": "LKR" } }
}
```

**Errors**

| Code              | HTTP | details                                                                                   | When                                                  |
| ----------------- | ---- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| NOT_FOUND         | 404  | —                                                                                         | order not at this location                            |
| CONFLICT          | 409  | `{type}`                                                                                  | not a delivery order                                  |
| VALIDATION_FAILED | 400  | fieldErrors                                                                               | body invalid                                          |
| CONFLICT          | 409  | `{from, to}`                                                                              | `to` is CANCELLED or not forward of `from`            |
| FORBIDDEN         | 403  | `{permission:'delivery.manage'}`                                                          | rider asking for NEW/CONFIRMED/PREPARING/READY        |
| FORBIDDEN         | 403  | `{reason:'NOT_ASSIGNED'}`                                                                 | rider, not their delivery                             |
| CONFLICT          | 409  | `{reason:'RIDER_REQUIRED'}`                                                               | OUT_FOR_DELIVERY/DELIVERED with no rider              |
| CONFLICT          | 409  | `{status}`                                                                                | order CANCELLED/VOIDED (also from `payOrder` if HELD) |
| CONFLICT          | 409  | `{reason:'PAYMENT_REQUIRED'}`                                                             | DELIVERED, unpaid, no payment                         |
| VALIDATION_FAILED | 400  | `{fieldErrors:{tendered:'validation.tenderedShort'}}` / `{method:'validation.methodOff'}` | from `payOrder`                                       |
| CONFLICT          | 409  | `{reason:'OUT_OF_STOCK', items}`                                                          | from `payOrder`                                       |

**Side effects:** delivery status + history; optional payment (07 side effects incl. stock); optional SEND KOTs and line `sentQuantity`; KOT status overrides; audit `pos.delivery.status` (and `pos.order.pay` when paid here).

**Transaction:** one transaction for everything above (payment, stock, KOTs, delivery, audits).

---

## 5. Business rules

**R-01 A delivery is an order (A-278).** Created by `POST /orders` with `type:'DELIVERY'`: needs features `POS_RESTAURANT` + `DELIVERY`, `delivery.address` (5–200 chars, `validation.addressRequired`), `delivery.phone` (9–20 chars, `validation.phoneInvalid`), optional `instructions` (≤200). Initial `status:'NEW'`, `history:[{status:'NEW', at, by: creator}]`. The customer's delivery address is remembered (07 R-12, A-236). The delivery charge is a normal `CHARGE`/`DELIVERY` sale adjustment attached by the POS (A-298). On `PUT /orders/:id/lines`, a supplied `delivery` merges address/phone/instructions into the existing record (status, rider, history kept).

**R-02 Forward only (A-234, A-278).** `isForward(from, to) = index(to) > index(from)` over `DELIVERY_FLOW`. Every automatic or manual move goes forward; skipping is allowed; moving to the same status is refused. `CANCELLED` is reached only via order cancel (07 §4.8), which forces it (even from OUT_FOR_DELIVERY) and records it in history. Nothing leaves CANCELLED (the order-status check refuses it). DELIVERED is terminal.

**R-03 Rider scoping (A-279).** A rider (has `delivery.deliver`, not `delivery.manage`) sees only deliveries with `riderId = own employeeId`, may only set `OUT_FOR_DELIVERY` and `DELIVERED`, only on their own deliveries, and cannot assign. Dispatchers can do everything. A rider is identified by the `employeeId` linked to their sign-in.

**R-04 Riders list (A-279).** Active employees working at the location whose sign-in can deliver but not dispatch.

**R-05 Assignment (A-280).** A rider can be assigned/changed while the delivery is before OUT_FOR_DELIVERY. Audited `delivery.assign` with the previous rider.

**R-06 Rider required (A-280).** OUT_FOR_DELIVERY and DELIVERED require an assigned rider (`409 RIDER_REQUIRED`).

**R-07 Paid before delivered (A-280).** DELIVERED requires the order PAID, or `payment` (CASH/CARD only) collected in the same call through the standard 07 payment — stock moves at that moment. Riders have no device, so rider cash doesn't count in any counter drawer (A-280, 07 §9.5).

**R-08 Kitchen integration (A-234, A-279).**

- PREPARING (or any later target) sends anything unsent to the kitchen as SEND KOTs (if `KOT` feature and the order is still unpaid OPEN/HELD).
- `POST /orders/:id/send-kitchen` and payment auto-send also move the delivery to PREPARING (forward only).
- When the kitchen marks the last SEND ticket READY/COMPLETED, the delivery becomes READY with history `by:'Kitchen'` (08 R-10).
- When the dispatcher marks READY, open SEND tickets become READY; OUT_FOR_DELIVERY/DELIVERED complete them ("the dispatcher's word wins").

**R-09 Timeline (DEL-002).** Every status change appends `{status, at, by}`; `by` = the acting user's display name, or `"Kitchen"` for kitchen-driven READY. Assignment does not add a history entry.

**R-10 Day view (DEL-001).** The list shows the selected day's deliveries plus every still-active delivery from earlier days.

**R-11 Numbering.** Deliveries created through the POS use the normal invoice sequence (`MAIN-000001`, 07 R-05). The seed's phone orders use `PH-MAIN-0001…0006` (4 digits) so POS numbers still start at 000001 — seed-only, no `PH-` sequence is needed.

**R-12 Sales history quick button.** The POS sales-history quick status button stops at READY; dispatching happens on the Deliveries screen (A-280). Server rules are the same for both.

---

## 6. State machine

```mermaid
stateDiagram-v2
    [*] --> NEW: POST /orders type=DELIVERY
    NEW --> CONFIRMED: delivery-status (dispatcher)
    NEW --> PREPARING: delivery-status / send-kitchen / pay auto-send
    CONFIRMED --> PREPARING: delivery-status (dispatcher) / send-kitchen / pay auto-send
    PREPARING --> READY: delivery-status (dispatcher) / all SEND KOTs ready (Kitchen)
    READY --> OUT_FOR_DELIVERY: delivery-status (dispatcher or own rider; rider required)
    OUT_FOR_DELIVERY --> DELIVERED: delivery-status (paid or payment collected)
    NEW --> CANCELLED: POST /orders/:id/cancel (forced)
    CONFIRMED --> CANCELLED: order cancel
    PREPARING --> CANCELLED: order cancel
    READY --> CANCELLED: order cancel
    OUT_FOR_DELIVERY --> CANCELLED: order cancel (if unpaid)
    DELIVERED --> [*]
    CANCELLED --> [*]
```

(Any forward skip, e.g. NEW → READY or CONFIRMED → OUT_FOR_DELIVERY, is also allowed via `delivery-status`, subject to the rider/payment guards.)

| From                                       | To               | Who                                                 | Guards                            | Side effects                             |
| ------------------------------------------ | ---------------- | --------------------------------------------------- | --------------------------------- | ---------------------------------------- |
| NEW                                        | CONFIRMED        | dispatcher                                          | —                                 | history                                  |
| NEW/CONFIRMED                              | PREPARING        | dispatcher; or system (send-kitchen, pay auto-send) | —                                 | unsent → SEND KOTs (KOT feature, unpaid) |
| ≤PREPARING                                 | READY            | dispatcher; or Kitchen                              | —                                 | open SEND KOTs → READY (dispatcher)      |
| ≤READY                                     | OUT_FOR_DELIVERY | dispatcher or assigned rider                        | rider assigned                    | open SEND KOTs → COMPLETED               |
| ≤OUT_FOR_DELIVERY                          | DELIVERED        | dispatcher or assigned rider                        | rider assigned; paid or `payment` | payment + stock (07); KOTs → COMPLETED   |
| any non-DELIVERED (order unpaid OPEN/HELD) | CANCELLED        | order cancel (PIN `pos.order.cancel`)               | 07 §4.8                           | forced; history                          |

Illegal transitions:

| Attempt                                                           | Error                                |
| ----------------------------------------------------------------- | ------------------------------------ |
| backwards or same status, or `to = CANCELLED` via delivery-status | `409 {from, to}`                     |
| any move on a CANCELLED/VOIDED order                              | `409 {status}`                       |
| OUT_FOR_DELIVERY/DELIVERED without rider                          | `409 {reason:'RIDER_REQUIRED'}`      |
| DELIVERED unpaid without payment                                  | `409 {reason:'PAYMENT_REQUIRED'}`    |
| rider → NEW/CONFIRMED/PREPARING/READY                             | `403 {permission:'delivery.manage'}` |
| rider on someone else's delivery                                  | `403 {reason:'NOT_ASSIGNED'}`        |
| assign at/after OUT_FOR_DELIVERY                                  | `409 {status}`                       |

Order cancel is only possible while the order is OPEN/HELD (07), so a delivered (paid) order can't be cancelled; a paid-but-undelivered delivery can only be voided (07 §4.9), which does **not** change the delivery status. **Decision for backend:** on void of a DELIVERY order, also force the delivery to CANCELLED (FE-compatible; the mock leaves it unchanged).

---

## 7. Sensitive actions used

None directly. Cancelling a delivery = order cancel with `pos.order.cancel` (07 §7). Collecting payment at the door needs no PIN.

---

## 8. Acceptance tests (from `fe-reference/mocks/handlers/delivery.test.ts`)

Fixtures (seed, A-278…A-280): Main Restaurant `loc_01MAIN`, DELIVERY charge Rs 250 (`25000`). Seeded phone orders (created by dispatcher "Fathima Rizvi", `deviceId null`, one Rs 250 DELIVERY charge each):

- `PH-MAIN-0001` NEW, unpaid (cus_05; Chicken Kottu ×2, Iced Coffee ×2);
- `PH-MAIN-0002` CONFIRMED, unpaid (cus_06; Cheese Kottu ×1, Fish Bun ×4);
- `PH-MAIN-0003` READY, paid CARD, rider Sameera;
- `PH-MAIN-0004` OUT_FOR_DELIVERY, unpaid (cash on delivery), rider Sameera, instructions "Gate code 2468";
- `PH-MAIN-0005/0006` DELIVERED earlier today.
  Rider `emp_10` Sameera Bandara (`rider@pilot.demo`, no device). Cashier `cashier@pilot.demo` (dispatcher), waiter, Demo Grocery owner at `loc_02TOWN` with `dev_06`.

**T-09-01 Lists today's deliveries with charge, rider and timeline (DEL-001, SCN-009).**

- Given cashier, when `GET /deliveries`, then the statuses include `NEW, CONFIRMED, READY, OUT_FOR_DELIVERY, DELIVERED`.
- The OUT_FOR_DELIVERY one is `{status:'OPEN', delivery:{riderName:'Sameera Bandara', instructions:'Gate code 2468'}}`, `totals.charges[0] = {code:'DELIVERY', amount:{amount:25000}}`, history statuses `['NEW','CONFIRMED','PREPARING','READY','OUT_FOR_DELIVERY']`.
- When `GET /delivery-riders`, then exactly `[{id:'emp_10', fullName:'Sameera Bandara', outNow:1, …}]`.

**T-09-02 Confirms, sends to the kitchen, assigns, and collects at the door (FLOW-DEL-001).**

- Given cashier and `PH-MAIN-0001` (NEW),
- When `delivery-status {status:'CONFIRMED'}`, then `delivery.status 'CONFIRMED'`.
- When `{status:'PREPARING'}`, then every line has `sentQuantity = quantity` and `GET /kots` contains a ticket for the order.
- When `{status:'READY'}`, then OK.
- When `{status:'OUT_FOR_DELIVERY'}` with no rider, then `409 {reason:'RIDER_REQUIRED'}`.
- When `delivery-assign {riderId:'emp_10'}`, then `delivery {riderId:'emp_10', riderName:'Sameera Bandara'}`.
- Record Chicken Kottu on-hand at Main.
- Given the rider (no device), when `{status:'OUT_FOR_DELIVERY'}`, then OK; when `{status:'DELIVERED'}` without payment, then `409 {reason:'PAYMENT_REQUIRED'}`.
- When `{status:'DELIVERED', payment:{method:'CASH', tendered:{amount:500000, currency:'LKR'}}}`, then the order is `{status:'PAID', delivery:{status:'DELIVERED'}}`, `payments[0] = {method:'CASH', createdBy:'Sameera Bandara', …}`, last history entry `{status:'DELIVERED', by:'Sameera Bandara'}`.
- Then (cashier) Chicken Kottu on-hand at Main is 2 lower (stock left at payment).

**T-09-03 Riders only see/touch their own deliveries; dispatch steps stay with the counter.**

- Given the rider, when `GET /deliveries`, then every item has `delivery.riderId = 'emp_10'`.
- Given `PH-MAIN-0002` (CONFIRMED), when the rider posts `{status:'PREPARING'}`, then `403 FORBIDDEN`; when the rider posts `delivery-assign {riderId:'emp_10'}`, then `403 FORBIDDEN`.
- Given a waiter, when `GET /deliveries`, then `403 FORBIDDEN`.
- Given the Demo Grocery owner at `loc_02TOWN`, when `GET /deliveries`, then `403 FEATURE_NOT_ENABLED`.

**T-09-04 Cancelling the order cancels the delivery.**

- Given cashier and `PH-MAIN-0002`, when `POST /orders/:id/cancel` with manager PIN 2222 for `pos.order.cancel`, reason `CUSTOMER_CANCELLED` (no kitchen food sent yet → no disposition), then `delivery.status 'CANCELLED'` and the last history entry has `status 'CANCELLED'`.
- When `delivery-status {status:'PREPARING'}` on it, then `409 CONFLICT`.

Related restaurant test (08 T-08-08): delivery becomes PREPARING on send, READY only when **both** kitchen tickets are ready; `PREPARING` after `READY` → `409`; OUT_FOR_DELIVERY needs a rider.

---

## 9. Implementation notes for Claude Code

### 9.1 Files

```
src/modules/delivery/
  delivery.module.ts
  deliveries.controller.ts        // GET /deliveries, GET /deliveries/:id, GET /delivery-riders
  delivery-actions.controller.ts  // POST /orders/:id/delivery-assign, POST /orders/:id/delivery-status
  delivery.service.ts             // list, get, riders, assign, changeStatus
  delivery-status.service.ts      // DELIVERY_FLOW, isForward, advance(), force() — exported (used by 07/08)
  delivery-access.guard.ts        // deliveryContext → req.delivery = { dispatcher, riderId }
  dto/
    delivery-assign.dto.ts
    delivery-status.dto.ts
    list-deliveries.query.ts
```

### 9.2 Cross-module dependencies

| Needs                                                                          | From                | For                                 |
| ------------------------------------------------------------------------------ | ------------------- | ----------------------------------- |
| `OrdersRepository` (load scoped, update, toApi)                                | orders (07)         | everything                          |
| `OrdersService.payOrder(tx, ctx, order, input)`                                | orders (07)         | collect at the door                 |
| `KotService.createKots`, KOT status updates                                    | restaurant (08)     | PREPARING send, dispatcher override |
| `EmployeesRepository` + `PermissionsService.forEmployee(tenantId, employeeId)` | staff / access (03) | riders list and validation          |
| `AuditService.record`                                                          | audit (04)          | assign, status                      |

`DeliveryStatusService` is a dependency **of** 07 (cancel → CANCELLED, pay auto-send → PREPARING) and 08 (send → PREPARING, kitchen → READY); keep it free of dependencies on those modules to avoid cycles.

### 9.3 Status helper (verbatim logic)

```ts
export const DELIVERY_FLOW: DeliveryStatus[] = [
  'NEW', 'CONFIRMED', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED',
];

export const isForward = (from: DeliveryStatus, to: DeliveryStatus) =>
  DELIVERY_FLOW.indexOf(to) > DELIVERY_FLOW.indexOf(from);   // CANCELLED → -1

/**
 * Move a delivery to `status`, recording who and when (DEL-002 timeline). Automatic updates
 * (kitchen, payment) only ever move forward; `force` is for cancellation.
 */
async advance(tx: Tx, orderId: string, status: DeliveryStatus, by: { name: string; userId: string | null }, force = false) {
  const d = await tx.orderDelivery.findUnique({ where: { orderId } });
  if (!d) return;                                           // not a delivery order → no-op
  if (!force && !isForward(d.status, status)) return;       // silently ignore non-forward automatic moves
  const seq = await tx.deliveryStatusEvent.count({ where: { orderId } });
  await tx.orderDelivery.update({ where: { orderId }, data: { status } });
  await tx.deliveryStatusEvent.create({ data: { id: ulid(), tenantId: d.tenantId, orderId, status, byName: by.name, byUserId: by.userId, seq } });
}
```

### 9.4 `changeStatus` pseudo-code

```ts
async changeStatus(ctx: Ctx, access: { dispatcher: boolean; riderId: string | null }, id: string, dto: DeliveryStatusDto) {
  return this.prisma.$transaction(async (tx) => {
    let order = await this.orders.loadScoped(tx, ctx, id, { lock: true });              // 404
    if (!order.delivery) throw conflict('Not a delivery order', { type: order.type });
    const from = order.delivery.status, to = dto.status;
    if (to === 'CANCELLED' || !isForward(from, to)) throw conflict(`Can't move from ${from} to ${to}`, { from, to });
    if (!access.dispatcher && !['OUT_FOR_DELIVERY', 'DELIVERED'].includes(to))
      throw forbidden('Missing permission delivery.manage', { permission: 'delivery.manage' });
    if (!access.dispatcher && (!access.riderId || order.delivery.riderId !== access.riderId))
      throw forbidden('Not your delivery', { reason: 'NOT_ASSIGNED' });
    const idx = (s: DeliveryStatus) => DELIVERY_FLOW.indexOf(s);
    if (idx(to) >= idx('OUT_FOR_DELIVERY') && !order.delivery.riderId) throw conflict('Assign a rider first', { reason: 'RIDER_REQUIRED' });
    if (order.status === 'CANCELLED' || order.status === 'VOIDED') throw conflict(`Order is ${order.status}`, { status: order.status });
    const wasPaid = order.status === 'PAID';
    if (to === 'DELIVERED' && !wasPaid) {
      if (!dto.payment) throw conflict('Collect payment first', { reason: 'PAYMENT_REQUIRED' });
      order = await this.ordersService.payOrder(tx, ctx, order, { method: dto.payment.method, tendered: dto.payment.tendered });
    }
    if (idx(to) >= idx('PREPARING') && ctx.features.has('KOT') && (order.status === 'OPEN' || order.status === 'HELD')) {
      const unsent = order.lines.filter(l => l.quantity > l.sentQuantity).map(line => ({ line, quantity: line.quantity - line.sentQuantity }));
      if (unsent.length) { await this.kots.createKots(tx, ctx, order, 'SEND', unsent); await this.orders.markAllSent(tx, order.id); }
    }
    await this.status.advance(tx, order.id, to, { name: ctx.userDisplayName, userId: ctx.userId });
    if (idx(to) >= idx('READY')) await this.kots.overrideSendTickets(tx, order.id, to === 'READY' ? 'READY' : 'COMPLETED');
    await this.audit.record(tx, ctx, { action: 'pos.delivery.status', entity: 'order', entityId: order.id,
      entityLabel: `${order.number} delivery ${from} → ${to}${dto.payment && !wasPaid ? ` · paid ${dto.payment.method.toLowerCase()} at the door` : ''}`,
      before: { status: from }, after: { status: to } });
    return this.orders.toApi(await this.orders.reload(tx, order.id));
  });
}
```

`overrideSendTickets(orderId, 'READY')` = `UPDATE "Kot" SET status='READY', "readyAt"=now() WHERE "orderId"=? AND kind='SEND' AND status IN ('NEW','PREPARING')`; `'COMPLETED'` = `UPDATE … SET status='COMPLETED', "completedAt"=now() WHERE … AND status <> 'COMPLETED'`.

### 9.5 Riders query

```ts
const employees = await tx.employee.findMany({
  where: { tenantId, isActive: true, locationIds: { has: locationId } },
});
const riders = [];
for (const e of employees) {
  const perms = await this.permissions.forEmployee(tenantId, e.id); // via linked active tenant user's roles; empty if none
  if (perms.has('delivery.deliver') && !perms.has('delivery.manage')) riders.push(e);
}
// counts: one GROUP BY over OrderDelivery where tenantId, locationId, riderId IN (...), status IN (...)
```

### 9.6 Ambiguities summary (Decisions for backend)

1. Local date / "today" → tenant time zone; invalid `date` handling (§4.1).
2. Riders list ordering (§4.3).
3. Assigning a CANCELLED delivery is allowed by the mock — reject it (§4.4).
4. Voiding a paid DELIVERY order leaves the delivery status unchanged — consider forcing CANCELLED (§6).
5. Phone is stored as typed (not normalised to E.164) on the delivery record (§3.2) — keep as typed; the customer module normalises customer phones.
