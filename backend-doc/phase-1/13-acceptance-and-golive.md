# P1-13 — Acceptance, Definition of Done & Go-live

> Phase 1 subset of ../21-frontend-integration-checklist.md (+ the "Acceptance tests" sections of ../02 … ../11, ../16, ../17, ../18). Full doc wins on any contradiction until Phase 1 is frozen.

> **In / Out for Phase 1**
>
> - **In:** (a) an end-to-end acceptance checklist per business flow, each step traced to the module acceptance tests; (b) the Phase 1 definition of done; (c) FE switch-over — env, FE changes, contract changes, compliance checklist, contract-test strategy, go-live smoke test; (d) the endpoint inventory (123 endpoints → Phase 1 file) and the "Not built in Phase 1" list.
> - **Out:** acceptance tests, smoke steps and endpoints of stock transfers, purchasing, recipes / ingredients, bakery production, wholesale / van sales, attendance / roster / allowance and the staff report; mock-only `/dev/*`.

---

## 0. How to read the test references

Each checklist row names the source acceptance tests in the full docs. They are copied into the Phase 1 module files under the same ids:

| Reference  | Meaning                                                                   | Phase 1 file |
| ---------- | ------------------------------------------------------------------------- | ------------ |
| `02 #7`    | test 7 in `../02-auth-and-identity.md` §7                                 | P1-02        |
| `03 #3`    | test 3 in `../03-access-control.md` §7                                    | P1-02        |
| `04 #4`    | test 4 in `../04-audit-and-reasons.md` §8                                 | P1-02        |
| `05 #11`   | test 11 in `../05-catalog.md` §8                                          | P1-03        |
| `06 #2`    | test 2 in `../06-pos-config-and-adjustments.md` §8                        | P1-03        |
| `T-07-03`  | `../07-orders-and-sales.md` §8                                            | P1-04        |
| `T-08-02a` | `../08-restaurant-and-kitchen.md` §8                                      | P1-05        |
| `T-09-02`  | `../09-delivery.md` §8                                                    | P1-05        |
| `10-T11`   | test T11 in `../10-customers.md` §8                                       | P1-06        |
| `11-T6`    | test T6 in `../11-inventory.md` §8                                        | P1-07        |
| `16 #8`    | test 8 in `../16-staff-and-hr.md` §8                                      | P1-08        |
| `17 #2`    | test 2 in `../17-reports-and-dashboard.md` §8                             | P1-09        |
| `18 #16`   | test 16 in `../18-settings.md` §8                                         | P1-10        |
| `P1-new`   | a Phase 1 test with no full-doc id (behaviour from the brief's decisions) | as stated    |
| `smoke #n` | row n of the go-live smoke test (§3.5)                                    | this file    |

**Seed:** all flows run against a database seeded by P1-12 (password `demo1234`; PINs owner `1111`, manager Suresh `2222`, cashier Fathima `3333`, waiter Kasun `4444`, kitchen Arun `5555`, Priya `6666` (no login), rider Sameera `8888`). Default context `X-Location-Id: loc_01MAIN`, `X-Device-Id: dev_01` unless a row says otherwise.

> **Phase 1:** where a source test asserts data that is not seeded in Phase 1 (van, transfers, wholesale, attendance, ingredients), use the Phase 1 value from P1-12 §12. The affected rows are marked "(P1 value)" below.

---

## 1. (a) End-to-end acceptance checklist by flow

Each flow is a scripted run through the API (and then the FE in `real` mode). A flow passes when every expected result holds **and** every referenced source test passes as an automated e2e test.

### 1.1 Sign-in, context and PIN (foundation for every flow)

| #   | Steps                                                                         | Expected                                                                                                                                                                                    | Source                   |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 1   | `POST /auth/login` owner with wrong password                                  | 401 `INVALID_CREDENTIALS`                                                                                                                                                                   | 02 #1                    |
| 2   | Login cashier → `GET /me`                                                     | `tenant.code 'T001'`; permissions include `pos.sale.create`, not `settings.manage`; location codes `['MAIN']`; `tenant` carries `palette`, `modernTheme`, `sharedTables`, `customerDisplay` | 02 #2, 18 #26            |
| 3   | Grocery owner with `X-Location-Id: loc_01MAIN`; cashier with `loc_01BAKERY`   | both 403 `LOCATION_NOT_ALLOWED`                                                                                                                                                             | 02 #3, #5, smoke #14     |
| 4   | Manager `GET /locations`; without / with location header `GET /me`            | `['BAK','MAIN']`; `currentLocation` null / `BAK`                                                                                                                                            | 02 #4, #6                |
| 5   | Manager at MAIN: PIN 3333 for `pos.drawer.open`; PIN 6666                     | Fathima; 422 `INVALID_PIN` (Priya is Bakery-only)                                                                                                                                           | 02 #7                    |
| 6   | 5× wrong PIN, then correct PIN                                                | 5th and the correct one → `EMPLOYEE_LOCKED`; device not signed out                                                                                                                          | 02 #8, smoke #11         |
| 7   | PIN 3333 for `pos.discount.apply`                                             | 403 `EMPLOYEE_NOT_AUTHORIZED`, failure counter unchanged; 6× for `pos.refund` never locks                                                                                                   | 02 #9, 06 #7             |
| 8   | Login → refresh → reuse old refresh token                                     | 401 and the new token is revoked too                                                                                                                                                        | 02 #10, smoke #12        |
| 9   | Owner deactivates `tu_03`; cashier's next `GET /me`, then refresh, then login | 401; 401; 403 `ACCOUNT_DISABLED`                                                                                                                                                            | 02 #11, 18 #9, smoke #13 |
| 10  | `PUT /me/preferences {uiMode:'retro'}` / `{uiMode:'classic'}`                 | 400 `field uiMode`; `/me.tenantUser.uiMode = 'classic'`                                                                                                                                     | 18 #24                   |

### 1.2 Retail sale — cash and card

| #   | Steps                                                                                 | Expected                                                                                                                                                                                       | Source                           |
| --- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| 1   | Cashier, MAIN / `dev_01`: `GET /location-products`                                    | 81 items, D04 absent, D03 price 40000, R06 `isAvailable false`, `stock` on items (S02 OUT, R03 LOW)                                                                                            | 05 #11, 11-T8                    |
| 2   | `POST /orders {lines: 2×K01 + 3×S01, status:'OPEN'}` twice                            | `MAIN-000001` then `MAIN-000002`; totals subtotal 216000, service 21600, total 237600; `openedByDeviceId 'dev_01'`                                                                             | T-07-01                          |
| 3   | `POST /orders` with R06                                                               | 409 `{reason:'UNSELLABLE', productIds:['prd_01R06']}`                                                                                                                                          | T-07-01                          |
| 4   | `POST /orders` with R03 ×4 (on hand 3); with S02 ×1                                   | 409 `{reason:'OUT_OF_STOCK', items:[{productId, onHand}]}`                                                                                                                                     | 11-T6                            |
| 5   | Pay CASH tendered 200000, then 300000, then again                                     | 400 `validation.tenderedShort`; PAID with change 62400; 409                                                                                                                                    | T-07-03                          |
| 6   | New order, pay CARD; another BANK_TRANSFER without reference; CREDIT with no customer | `reference /^AUTH-\d{6}$/`; 400; 400 `validation.creditNeedsCustomer`                                                                                                                          | T-07-03                          |
| 7   | Stock after payment                                                                   | each sold product −qty (`SALE` movement referencing the invoice); stock unchanged before payment                                                                                               | 11-T6, smoke #2                  |
| 8   | `GET /orders/:id/receipt`, `POST …/receipt/print` ×2                                  | ORIGINAL receipt fields (business, location, cashier, device, lines, rows, payments, footer); print ORIGINAL then REPRINT; audit `pos.order.pay` → `pos.receipt.print` → `pos.receipt.reprint` | T-07-04                          |
| 9   | `Payment.deviceId`                                                                    | stored = `dev_01` on every payment taken at the till                                                                                                                                           | P1-new (decision D6, P1-04 §9.5) |
| 10  | Order with no `type`                                                                  | `type 'RETAIL'`                                                                                                                                                                                | T-08-09                          |

### 1.3 Discount (and other adjustments) with manager PIN

| #   | Steps                                                                                                                      | Expected                                                                                                                                                                        | Source                 |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1   | Cashier `POST /pos/adjustments` bill 10 % without verification                                                             | 428 `VERIFICATION_REQUIRED {action, permission:'pos.discount.apply'}`                                                                                                           | 06 #2, 03 #3           |
| 2   | Verify PIN 3333 for `pos.discount.apply`                                                                                   | 403 `EMPLOYEE_NOT_AUTHORIZED {employee:'Fathima Rizvi'}`                                                                                                                        | 06 #2                  |
| 3   | Verify PIN 2222 + `MANAGER_INSTRUCTION`, create                                                                            | 201 ACTIVE, `approvedBy Suresh Kumar`, `deviceId dev_01`; audit `pos.discount.apply` with employee + reason, label `Bill: 10% discount · 10% · Main Restaurant · Counter POS 1` | 06 #2, 04 #4, smoke #3 |
| 4   | Value 6000 bps; STAFF20 LINE with client value 9999; STAFF20 on ORDER                                                      | 400 `maxBps 5000`; value forced to 2000; 400                                                                                                                                    | 06 #3                  |
| 5   | Verification for another action / reused / older than 2 min / reason not for the action / `OTHER` with short comment       | 428 `ACTION_MISMATCH`; 428; 428; 400 `validation.reasonRequired`; 400 `validation.commentRequired`                                                                              | 03 #4–#8, 06 #8, #9    |
| 6   | Attach the discount to an order; attach again to a second order; attach a voided charge                                    | total 213840; 409 `{reason:'ADJUSTMENT'}`; 409                                                                                                                                  | T-07-02                |
| 7   | Charges: default DELIVERY (no PIN); changed charge without PIN; with `pos.charge.manage` PIN; charge not offered at Bakery | 201; 428; 201; 400                                                                                                                                                              | 06 #4                  |
| 8   | Line price change D03 → 35000 with `pos.price.override` PIN                                                                | `previousValue 40000`; audit before/after unit price                                                                                                                            | 06 #11                 |
| 9   | Void adjustments (discount, charge with/without PIN, `system:'SALE_CLEARED'`)                                              | statuses + audit labels as listed                                                                                                                                               | 06 #5                  |
| 10  | Drawer open: invalid verification; PIN 3333 + `CHANGE_FOR_CUSTOMER`                                                        | 428; 201, audit `pos.drawer.open` with location/device names                                                                                                                    | 06 #10                 |

### 1.4 Held sale

| #   | Steps                                           | Expected                                                           | Source  |
| --- | ----------------------------------------------- | ------------------------------------------------------------------ | ------- |
| 1   | Create `status:'HELD', holdLabel:'Table 4'`     | HELD, `openedByDeviceId null`; listed by `GET /orders?status=HELD` | T-07-05 |
| 2   | Pay the held order                              | 409                                                                | T-07-05 |
| 3   | Resume on `dev_01`; manager resumes on `dev_02` | OPEN; 409 (open on another terminal)                               | T-07-05 |
| 4   | `PUT /lines` reducing K01 2 → 1                 | 428 `{reason:'QUANTITY_REDUCED'}`                                  | T-07-06 |
| 5   | Additions via `PUT /lines`                      | free, no PIN                                                       | T-07-06 |

### 1.5 Credit sale and customer payment

| #   | Steps                                                                                                 | Expected                                                                                                                     | Source               |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 1   | Phone lookup in 4 formats; unknown / invalid phone                                                    | Nimal Perera, outstanding 250000; `[]` (200)                                                                                 | 10-T1, 10-T2         |
| 2   | Quick create `'  Janani R  ' / '078 555 1234'`; duplicate phone; bad body                             | normalised + audited; 409 `phoneTaken` with `customerId`; 400 exact fieldErrors                                              | 10-T4, 10-T5         |
| 3   | Sale for `cus_01` paid CREDIT                                                                         | `cus_01.outstanding 487600`; ledger `CREDIT_SALE`                                                                            | T-07-03, 10-T10      |
| 4   | Statement `cus_09`; credit sale + return ORIGINAL + credit sale + void                                | kinds `OPENING, CREDIT_SALE, CREDIT_SALE` then `CREDIT_SALE, RETURN, CREDIT_SALE, VOID`; last balance = outstanding          | 10-T10               |
| 5   | Waiter receives payment                                                                               | 403                                                                                                                          | 10-T11               |
| 6   | Cashier: amount > owed; BANK_TRANSFER without reference; CASH 100000; BANK_TRANSFER 150000 `BOC-7781` | 400 `amountTooHigh`; 400; `PAY-000001`, outstanding 150000; outstanding 0; audit `PAY-000002 · Nimal Perera · BANK TRANSFER` | 10-T11               |
| 7   | Filters, sort, summary; stats and orders across locations; full create/edit with phones               | as listed                                                                                                                    | 10-T3, 10-T6 … 10-T9 |

### 1.6 Cancel item / cancel order / void

| #   | Steps                                                                                                  | Expected                                                                                 | Source          |
| --- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | --------------- |
| 1   | Cancel 1 of 2 K01 with cashier PIN; with manager PIN `pos.item.quantity.decrease` + `CUSTOMER_CHANGED` | 403; line `{quantity 1, cancelledQuantity 1}`, total 138600, audit `Chicken Kottu 2 → 1` | T-07-06         |
| 2   | Cancel a whole line with a `pos.item.quantity.decrease` verification                                   | 428 `ACTION_MISMATCH` (needs `pos.item.remove`)                                          | T-07-06         |
| 3   | Cancel sent kitchen food without / with disposition `STAFF_MEAL`                                       | 400; CANCEL KOT with disposition; stock `STAFF_MEAL −1` ref `KOT_CANCEL`                 | T-08-06, 11-T7  |
| 4   | Cancel HELD order with 5 % discount (PIN `pos.order.cancel`); resume it                                | CANCELLED, adjustment VOIDED; 409                                                        | T-07-11         |
| 5   | Cancel order with sent food without / with `WASTAGE`                                                   | 400; CANCEL tickets for routed items only                                                | T-08-07         |
| 6   | Void CREDIT sale with cashier PIN; manager PIN `DUPLICATE_SALE`                                        | 403; VOIDED, payments `[[SALE,REFUNDED],[REFUND,CAPTURED]]`, customer back to 0          | T-07-09         |
| 7   | Void after a return; void a sale paid 36 h ago                                                         | 409 `HAS_RETURNS`; 409 `NOT_TODAY`                                                       | T-07-10         |
| 8   | Stock after void                                                                                       | every SALE reversed as `RETURN` (ref `VOID`); ledger Σ unchanged                         | 11-T6, smoke #6 |

### 1.7 Return

| #   | Steps                                              | Expected                                                 | Source            |
| --- | -------------------------------------------------- | -------------------------------------------------------- | ----------------- |
| 1   | Cashier PIN for `pos.return`; return 3 K01 of 2    | 403; 400 `validation.returnTooMany`                      | T-07-07           |
| 2   | Return 1 K01 CASH; then 1 K01 + 3 S01 ORIGINAL     | `RTN-MAIN-000001` 99000; second 138600; Σ refunds 237600 | T-07-07, smoke #7 |
| 3   | Return receipt                                     | `kind 'RETURN'`, original number, refund payments        | T-07-07           |
| 4   | Credit sale return ORIGINAL; sale paid 40 days ago | outstanding −13200; 409 `{reason:'WINDOW', days:30}`     | T-07-08           |
| 5   | Stock: restock default / `restock:false`           | `RETURN +1`; `RETURN +1` then `WASTAGE −1`               | 11-T6             |

### 1.8 Dine-in, shared tables and table transfer

| #   | Steps                                                                 | Expected                                                                                        | Source                           |
| --- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------- |
| 1   | Waiter `GET /tables`                                                  | 15 tables, 3 areas, all FREE, `orders: []`                                                      | T-08-01                          |
| 2   | Dine-in on T4                                                         | `table {tbl_T4,'T4'}`; T4 OCCUPIED with `orders:[{itemCount 6, unsent 3, billPrinted false}]`   | T-08-01                          |
| 3   | Second dine-in on T4 (sharing off); dine-in without `tableId`         | 409 `TABLE_OCCUPIED`; 400                                                                       | T-08-01, 18 #29                  |
| 4   | Print bill; receipt; pay                                              | O1 BILLING; `copy 'BILL'`; O1 FREE                                                              | T-08-02                          |
| 5   | `sharedTables = true`: two bills on O1, bill each, pay each           | OCCUPIED → still OCCUPIED after first bill → BILLING after both → BILLING with one order → FREE | T-08-02a, 18 #29, smoke #15      |
| 6   | Transfer T1 → T2 (occupied) / → B1 with waiter PIN / manager PIN      | 403; 409 `TABLE_OCCUPIED`; moved, KOTs follow (`table 'B1'`), audit `T1 → B1`                   | T-08-03                          |
| 7   | Shared: transfer without `orderId`; same table; move bill `b` T1 → T2 | 409 `ORDER_REQUIRED`; 409 `SAME_TABLE`; T1 `[a]`, T2 `[b, c]`                                   | T-08-03a, smoke #15              |
| 8   | Concurrency (sharing off): two parallel dine-ins on one free table    | exactly one succeeds (row lock, no unique index)                                                | P1-new (P1-05 R-02a, P1-11 §5.1) |

### 1.9 Send to kitchen and KOT board

| #   | Steps                                                                                          | Expected                                                                                                | Source            |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------- |
| 1   | `POST /orders/:id/send-kitchen`                                                                | one KOT per station (`KOT-MAIN-000001` Main Kitchen, Bar); Fish Bun (no station) marked sent, no ticket | T-08-04, smoke #4 |
| 2   | Send again; add Kottu and send                                                                 | 409 `NOTHING_TO_SEND`; exactly 1 new KOT with the delta                                                 | T-08-04           |
| 3   | Waiter starts a KOT; kitchen lists by station; complete a NEW ticket; start → ready → complete | 403; filtered list; 409; forward-only, timestamps set                                                   | T-08-05, smoke #5 |
| 4   | Completed tickets                                                                              | hidden by default, shown with `includeCompleted=true`                                                   | T-08-05           |
| 5   | Dashboard counts                                                                               | `openTables` / `pendingKots` follow real orders and tickets                                             | 17 #10            |

### 1.10 RESALE disposition (prepared-items queue)

| #   | Steps                                                                                                                | Expected                                                                                                                                                                                                                                              | Source                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 1   | Waiter dine-in K01 ×3 on T5, send; cancel 1 with manager PIN `pos.item.quantity.decrease` and `disposition:'RESALE'` | line quantity 2; CANCEL KOT item `disposition 'RESALE'`; **no stock movement** for K01; a `PreparedItem {productId K01, locationId MAIN, quantity 1, remaining 1, sourceKind KOT_CANCEL, sourceOrderNumber, status AVAILABLE, expiresAt = now + 4 h}` | P1-new (decision D5; 07 R-23 kitchen dispositions, P1-04 / P1-07) |
| 2   | Cashier sells K01 ×2 and pays                                                                                        | sale stock check counts the available prepared plate first; payment records `PreparedItemUse {quantity 1}` and the item becomes `USED`; stock posts `SALE −2` (the **full** quantity) with note `1 from the prepared queue`                           | P1-new (07 R-20, R-21)                                            |
| 3   | Prepared item older than 4 h                                                                                         | treated as EXPIRED (derived); not used by sales                                                                                                                                                                                                       | P1-new (P1-07)                                                    |
| 4   | Void that sale                                                                                                       | SALE reversed as `RETURN +2`; the plate is not re-queued                                                                                                                                                                                              | P1-new (P1-04 void, P1-07)                                        |
| 5   | Seeded queue                                                                                                         | `prep_seed_1` (R01, available) is used first by the next R01 sale at Main; `prep_seed_2` (expired) is not                                                                                                                                             | P1-12 §8.1                                                        |

### 1.11 Takeaway

| #   | Steps                                         | Expected                                                        | Source  |
| --- | --------------------------------------------- | --------------------------------------------------------------- | ------- |
| 1   | Create `type:'TAKEAWAY'`                      | `table null`, `delivery null`; send → 2 KOTs                    | T-08-09 |
| 2   | Another takeaway paid by CARD without sending | every line `sentQuantity = quantity`, 2 KOTs created at payment | T-08-09 |

### 1.12 Delivery with rider to DELIVERED

| #   | Steps                                                                                                             | Expected                                                                                                                         | Source           |
| --- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1   | `GET /deliveries` (cashier)                                                                                       | seeded `PH-MAIN-0001…0006` with all statuses; DELIVERY charge 25000; history; rider Sameera                                      | T-09-01          |
| 2   | `GET /delivery-riders`                                                                                            | `[{id:'emp_10', fullName:'Sameera Bandara', outNow:1}]`                                                                          | T-09-01          |
| 3   | DELIVERY order without `delivery`; with address; for `cus_03`                                                     | 400; status NEW; `cus_03.deliveryAddress` updated                                                                                | T-08-08          |
| 4   | `PH-MAIN-0001`: CONFIRMED → PREPARING (sends to kitchen) → READY; OUT_FOR_DELIVERY without rider; assign `emp_10` | OK, lines sent, KOT exists; 409 `RIDER_REQUIRED`; rider set                                                                      | T-09-02, T-08-08 |
| 5   | Kitchen marks KOTs ready one by one                                                                               | delivery READY only when **all** tickets are ready; backwards status → 409                                                       | T-08-08          |
| 6   | Rider: OUT_FOR_DELIVERY; DELIVERED without payment; DELIVERED with CASH 500000                                    | OK; 409 `PAYMENT_REQUIRED`; order PAID, payment `createdBy 'Sameera Bandara'`, history last `DELIVERED`; K01 stock −2 at payment | T-09-02          |
| 7   | Rider list / dispatch steps; waiter; grocery owner                                                                | own deliveries only, 403 for dispatch steps; 403; 403 `FEATURE_NOT_ENABLED`                                                      | T-09-03          |
| 8   | Cancel `PH-MAIN-0002` (PIN `pos.order.cancel`)                                                                    | delivery CANCELLED, history entry; further status → 409                                                                          | T-09-04          |

### 1.13 Cash shift: open → events → close

| #   | Steps                                                                                           | Expected                                                                                                       | Source                                      |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 1   | `GET /staff/cash-shifts?locationId=loc_01MAIN`; `GET /current` on `dev_01`                      | yesterday's variance −20000; current OPEN, float 330000                                                        | 16 #8                                       |
| 2   | Pay a Milk Tea sale CASH on `dev_01`; `CASH_OUT 50000`                                          | `expectedCash = 330000 + total − 50000` (sums `Payment.deviceId`)                                              | 16 #8                                       |
| 3   | `CASH_OUT` of expected + 1                                                                      | 400 `{reason:'CASH_OUT_EXCEEDS_DRAWER', fieldErrors.amount:'validation.moreThanInDrawer'}`, expected unchanged | 16 #8                                       |
| 4   | Open a second shift on the same device                                                          | 409 `SHIFT_OPEN`                                                                                               | 16 #8                                       |
| 5   | Close with PIN 3333 and counted = expected − 10000; reopen with PIN 2222; close with waiter PIN | CLOSED variance −10000; OPEN by Suresh; `EMPLOYEE_NOT_AUTHORIZED`                                              | 16 #8, 16 #15 (event on closed shift → 409) |
| 6   | Open without `X-Device-Id`                                                                      | 400 `DEVICE_REQUIRED`                                                                                          | 16 #14                                      |
| 7   | Settings: move / deactivate `dev_01` while its shift is open; rename; after close               | 409 `DEVICE_SHIFT_OPEN`; rename OK; deactivate OK after close                                                  | 18 #16, #25                                 |
| 8   | Selling with no open shift                                                                      | allowed (shifts never block selling)                                                                           | P1-new (decision D6)                        |

### 1.14 Staff meal

| #   | Steps                                                                                                      | Expected                                                                                                                                                     | Source                                     |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| 1   | Manager PIN 2222 `staff.meal`, `POST /staff/meals {employeeId:'emp_05', lines:[R02×1, D02×2], MEAL_BREAK}` | 201 `employeeName 'Arun Selvam'`, `approvedBy 'Suresh Kumar'`; **R02 −1 (P1 value)** and D02 −2 as `STAFF_MEAL` movements ref `STAFF_MEAL`; no order created | 16 #2                                      |
| 2   | Cashier PIN for `staff.meal`; meal with S02 (out); meal for Priya at Main                                  | `EMPLOYEE_NOT_AUTHORIZED`; 409 `OUT_OF_STOCK`; 400                                                                                                           | 16 #3                                      |
| 3   | Same-day void with PIN 2222 `WRONG_EMPLOYEE`; void again                                                   | VOIDED, stock back as `RETURN` ref `VOID`; audit `staff.meal.void`; 409 `ALREADY_VOIDED`                                                                     | 16 #4 (P1 value: product stock, no recipe) |
| 4   | Void a previous-month meal                                                                                 | 409 `NOT_TODAY`                                                                                                                                              | 16 #5                                      |
| 5   | Same product twice in one meal                                                                             | 400 `lines.1.productId: validation.lineTwice`                                                                                                                | 16 #16                                     |
| 6   | Employees: list / detail / create `E009` / duplicate PIN / location rules                                  | as listed (Kasun `clockedIn: null` — P1 value)                                                                                                               | 16 #9, #10, #17                            |

### 1.15 Stock adjustment and stock views

| #   | Steps                                                                                                                   | Expected                                                                                                                                                     | Source                      |
| --- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| 1   | Manager `GET /inventory` at Main; `status=LOW`; `locationId=all&search=bread`; `locationId=loc_01STORE`                 | R03 3 LOW, S05 2 LOW, S02 0 OUT, summary low 2 out 1; `['R03','S05']`; Bakery + Main; 403                                                                    | 11-T1                       |
| 2   | `GET /inventory/prd_01B03`; movements Σ                                                                                 | levels **`[BAKERY 24 LOW, MAIN 60, STORE 80]` (P1 value)**; Σ Bakery = 24                                                                                    | 11-T2                       |
| 3   | Seed invariant                                                                                                          | `balanceAfter` chain holds; no zero quantity; every enabled product except S02@Main has stock                                                                | 11-T3, P1-new (decision D4) |
| 4   | Adjustment: bad verification; cashier PIN; wrong reason; WASTAGE 2 with PIN 2222 `EXPIRED`; COUNT 70; REMOVE below zero | 428; 403; 400; `ADJ-000003` + `WASTAGE −2` movement; `ADJ-000004` count; 400 `validation.belowZero`; audit `ADJ-000004 · Fish Bun @ Main Restaurant · count` | 11-T4, smoke #8             |
| 5   | Min stock 90 on S01; low-stock list; dashboard; cashier edit                                                            | LOW; contains S01; `lowStockItems 4`; 403                                                                                                                    | 11-T5                       |
| 6   | Engine: non-SALE below zero; two parallel payments for the last unit; level = ledger Σ                                  | 409 `INSUFFICIENT_STOCK`; exactly one succeeds; invariant holds                                                                                              | 11 additional tests         |

### 1.16 Reports and dashboard after the day

| #   | Steps                                                                                         | Expected                                                                                                                                                                   | Source                      |
| --- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| 1   | Owner `GET /reports/sales` last 30 days, all                                                  | orders > 400, 30 `byDay`, sums equal `totals.net`, Fathima + Priya in `byCashier`, **`channels.wholesale` zero (P1 value)**, `channels.staffMeals.meals > 0`               | 17 #1                       |
| 2   | Today's sale A (discounted), B (voided), C (returned)                                         | sales / refunds / net / orders / discounts deltas as specified; products `returned ≥ 1`; voids report rows with approver + reason                                          | 17 #2                       |
| 3   | Earlier sale refunded today                                                                   | refund lands in today; all breakdowns sum to `totals.net`                                                                                                                  | 17 #3                       |
| 4   | `GET /reports/locations`                                                                      | POS rows sum to REP-001 net; **no wholesale / van row (P1 value)**                                                                                                         | 17 #4                       |
| 5   | `GET /reports/stock` Main last 7 days                                                         | `closing = onHandNow`; S01 matches inventory, `sold > 0`                                                                                                                   | 17 #5                       |
| 6   | Access                                                                                        | cashier 403; manager at STORE 403; manager locations `['Bakery Outlet','Main Restaurant']`                                                                                 | 17 #6                       |
| 7   | Dashboard summary at Main / at STORE; `GET /dashboard/locations` owner / manager / cashier    | real counts; zeros at STORE; ids **`[BAKERY, MAIN, STORE]` (P1 value)**; `[BAKERY, MAIN]`; 403                                                                             | 17 #10–#14                  |
| 8   | Date edge cases; local-time bucketing; category filter; LOW filter; dashboard = REP-001 today | as listed                                                                                                                                                                  | 17 #15–#20                  |
| 9   | Audit list filters after the day                                                              | `actionPrefix`, `sensitive`, `employeeId`, `search`, `from`                                                                                                                | 04 #1–#7, 06 #12            |
| 10  | Day reconciliation                                                                            | for `dev_01`: shift `cashSales` = Σ CASH SALE payments of the day − cash refunds; REP-001 `totals.net` for Main today = Σ payments − refunds; inventory on hand = ledger Σ | P1-new (definition of done) |

### 1.17 Catalog and prices (back office)

| #   | Steps                                                                                                                                 | Expected  | Source                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------------------- |
| 1   | Categories (root list, tree, cycle, deactivation guard, audit)                                                                        | as listed | 05 #1, #15–#19        |
| 2   | Products (pagination, filters, cross-tenant 404, permissions, validation, duplicates, barcodes, create/update, translations & images) | as listed | 05 #2–#9, #28         |
| 3   | POS feed, per-location feed, switch on/off, other location                                                                            | as listed | 05 #10–#14, #20, #21  |
| 4   | Price grid; increases without PIN; lowering with PIN                                                                                  | as listed | 05 #22–#25            |
| 5   | Quick Pad layouts (default, save, device override, permissions) and stations                                                          | as listed | 05 #26, #27, #29, #30 |
| 6   | Config lists (`charge-types`, `promotions`, `payment-methods`)                                                                        | as listed | 06 #1, #6             |

### 1.18 Settings changes

| #   | Steps                                                                                                                          | Expected                                                                                                                                                      | Source                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| 1   | Manager on every settings group                                                                                                | 403                                                                                                                                                           | 18 #1, #2                       |
| 2   | Business: rename, logo text, colour, tax no.                                                                                   | `/me.tenant` and the next receipt reflect it                                                                                                                  | 18 #14                          |
| 3   | Business: `uiMode` / `allowStaffUiChoice`; palette / modernTheme (invalid theme); customerDisplay partial; sharedTables on/off | defaults `modern`/`false`; branding reflects both, 400 `validation.invalid`; merge over defaults; second DINE_IN allowed / 409                                | 18 #22, #26–#29, smoke #15, #16 |
| 4   | Locations: create `gal`; duplicate code; reach limit; deactivate current / another                                             | `GAL` with POS settings, no charges; 409 `codeTaken`; **7** more then 409 `LIMIT_REACHED max 10` (P1 value); 409 `CURRENT_LOCATION`; hidden from `/me`        | 18 #5–#7                        |
| 5   | Users: sign-in for Priya; duplicate employee / email; deactivate; self rules; password reset                                   | PIN 6666 then authorised; `employeeHasLogin`, `emailTaken`; 401 / `ACCOUNT_DISABLED`; `SELF_DEACTIVATE`, `LAST_ADMIN`; new password works, audit `after:null` | 18 #8–#11, smoke #10, #13       |
| 6   | Roles: create, duplicate name, permissions flow to `/me`, delete in use, locked owner                                          | as listed                                                                                                                                                     | 18 #12, #13, smoke #10          |
| 7   | Devices: create + code; deactivate own device; `uiMode` override; limit                                                        | `paired false`, 6-digit code; `/me.device null`; keep / null semantics; **25** tablets then 26th `LIMIT_REACHED` (P1 value)                                   | 18 #15, #17, #23, smoke #10     |
| 8   | Payments: CASH and BANK_TRANSFER off                                                                                           | `payment-methods` reflect it; BANK_TRANSFER pay → 400 `validation.methodOff`                                                                                  | 18 #18                          |
| 9   | Charges: SERVICE 1200, PACKAGING off; invalid combos                                                                           | `serviceChargeBps 1200`, charge list updated, audit; 400 fieldErrors                                                                                          | 18 #3, #4, smoke #10            |
| 10  | Printers & stations                                                                                                            | receipt printer used on print; station in use → 409; create / delete station                                                                                  | 18 #19                          |
| 11  | Languages                                                                                                                      | `defaultLanguageOff`; `en` always kept                                                                                                                        | 18 #20                          |
| 12  | Features                                                                                                                       | `ACTIVE`; KOT true, ADVANCED_REPORTING false; **limits `[{locations,3,10},{devices,5,30},{users,6,50}]` (P1 value)**                                          | 18 #21                          |

### 1.19 Access and feature gates

| #   | Steps                                                                   | Expected                                             | Source                         |
| --- | ----------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------ |
| 1   | Missing permission                                                      | 403 `FORBIDDEN {permission}`                         | 03 #1, 05 #5                   |
| 2   | Grocery tenant on `/kots`, `/tables`, `/deliveries`, `/staff/employees` | 403 `FEATURE_NOT_ENABLED {feature}`                  | 03 #2, T-08-10, T-09-03, 16 #9 |
| 3   | Tenant without INVENTORY; missing `X-Location-Id` on inventory          | 403 `FEATURE_NOT_ENABLED {feature:'INVENTORY'}`; 400 | 11 additional tests            |
| 4   | Verification consumed then business rule fails                          | verification still unused (rolled back)              | 03 #9, #10                     |
| 5   | Cross-tenant ids                                                        | 404 `NOT_FOUND`                                      | 05 #4, 10-T3, 04 #6            |
| 6   | Out-of-scope endpoints (§4.2)                                           | 404 (not built)                                      | P1-new                         |

---

## 2. (b) Definition of done — Phase 1

Phase 1 is done when **all** of the following hold:

1. **Endpoints.** Every endpoint in §4.1 (123) exists with the exact method and path under `/api/v1`, and every endpoint in §4.2 is absent (404). No endpoint outside §4.1 exists except `/health` (P1-01).
2. **Contract.** Request/response shapes, status codes, error codes, `details.reason` values and `details.fieldErrors` keys match the Phase 1 module docs (P1-02 … P1-10) — verified by the compliance checklist (§3.3) per module.
3. **Database.** `prisma/schema.prisma` equals P1-11 §3; the init migration includes P1-11 §5 (partial indexes, CHECKs, append-only triggers); the stock consistency query (P1-11 §5.4) returns no rows after the full test run.
4. **Seed.** `prisma db seed` reproduces P1-12 (ids, logins, PINs, document numbers, stock targets), is idempotent, supports `--reset` and `SEED_NOW`, and every enabled product except the deliberate `S02@MAIN` has stock.
5. **Acceptance tests.** Every acceptance test in P1-02 … P1-10 is an automated e2e test (Jest + Supertest) and passes against a freshly seeded database, using the Phase 1 values where P1-12 §12 changes a figure. Every checklist row in §1 passes.
6. **Decisions honoured.** D1 features; D3 `StockService` (`assertCanSell`, `postSaleStock`, `postPreparedDisposition`, `reverseSaleStock`) with no recipe path; D4 opening stock; D5 RESALE queue (§1.10); D6 `Payment.deviceId` stored and `DEVICE_SHIFT_OPEN`; D7 shared tables without a unique index; D8 customer display options stored on the tenant.
7. **Cross-cutting.** Every write runs in one transaction with its audit event and stock movements; sensitive actions consume a single-use verification inside the write transaction; tenant isolation (404 cross-tenant) holds on every endpoint; `Cache-Control: no-store` on API responses; CORS and cookie settings per §3.1.
8. **FE.** The FE built with `VITE_API_MODE=real` runs the go-live smoke test (§3.5) end to end with no mock and no FE change other than those in §3.2; the FE e2e suite (`apps/web/e2e`) passes against the backend for Phase 1 screens.
9. **Reconciliation.** After the smoke test: the cash shift's expected cash, the day's sales report and the stock ledger agree with each other (§1.16 #10).

---

## 3. (c) FE switch-over and contract

### 3.1 Switching the FE to the real API

FE env (`apps/web/.env`, see `apps/web/.env.example` and `apps/web/src/lib/env.ts`):

```env
VITE_API_MODE=real                      # mock = MSW in the browser; real = NestJS
VITE_API_BASE_URL=https://api.example.com   # origin only; the client adds /api/v1/...
VITE_ENABLE_DEVTOOLS=false              # devtools are mock-only anyway
```

Effects of `real` mode:

- MSW is not started; the PWA service worker is registered (`apps/web/src/main.tsx`) — make sure the backend sends correct `Cache-Control: no-store` on API responses so the SW never caches them.
- The dev tools panel (tenant switcher, impersonation, scenario/latency injection) is hidden. The `/dev/*` endpoints are **not** needed.

Backend requirements for the browser:

- CORS for the FE origin incl. headers `Authorization, Content-Type, X-Location-Id, X-Device-Id, Accept-Language`, `exposedHeaders: ['X-Request-Id']`, `credentials: true` (refresh cookie).
- If FE and API are on different sites, the refresh cookie needs `SameSite=None; Secure`. Prefer serving the API on a sub-domain of the same site (`api.example.com` + `pos.example.com`) so `SameSite=Strict/Lax` works.
- Alternative: deploy the API behind the same origin (`/api/v1` reverse-proxied) and leave `VITE_API_BASE_URL` empty.

> **Phase 1:** the FE hides purchasing, recipes, production, wholesale, field sales, attendance / roster / allowance and the staff report because the tenant's features are off (`/me.features`). Make sure `/me` returns exactly the Phase 1 feature list (P1-12 §2.2).

### 3.2 FE changes required

| #   | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Where (FE repo)                                                                                        | Why                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 1   | **Done (2026-10-19).** **Refresh-token flow**: on `UNAUTHENTICATED` from a non-auth route, call `POST /api/v1/auth/refresh` once (single-flight shared by concurrent requests), store the new access token, retry the original request once; on refresh failure call `onUnauthenticated()`                                                                                                                                                                                                  | `packages/api-client/src/client.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/stores/session-store.ts` | Decision: access + refresh tokens (P1-02 §4)                                                  |
| 2   | **Done (2026-10-19).** Send cookies: `fetch(..., { credentials: 'include' })`                                                                                                                                                                                                                                                                                                                                                                                                               | `packages/api-client/src/client.ts`                                                                    | refresh cookie                                                                                |
| 3   | **Done (2026-10-19).** Add `auth.refresh()` to the API surface; `logout` stays the same                                                                                                                                                                                                                                                                                                                                                                                                     | `packages/api-client/src/endpoints.ts`                                                                 |                                                                                               |
| 4   | **Done (2026-10-19).** Mock parity: add `/auth/refresh` to `apps/web/src/mocks/handlers/auth.ts` so mock mode keeps working                                                                                                                                                                                                                                                                                                                                                                 | mocks                                                                                                  |                                                                                               |
| 5   | Product/category images: the mock stores `imageUrl` as a data URL. If the backend stores uploads elsewhere (see P1-03), accept data URLs in the JSON body and return an `https://` URL — no FE change needed. A separate upload endpoint would need FE work.                                                                                                                                                                                                                                | —                                                                                                      | A-110                                                                                         |
| 6   | _(Optional)_ send `Idempotency-Key` on payment/return posts                                                                                                                                                                                                                                                                                                                                                                                                                                 | `packages/api-client/src/endpoints.ts`                                                                 | P1-01 §12                                                                                     |
| 7   | **Done (2026-10-19).** **Cash shifts reachable without attendance**: gate the Shifts page (`/staff/shifts`, HR-004) on `HR` + `staff.manage` instead of `ATTENDANCE`; show the Roster tab only when `ATTENDANCE` is on, and open on the Drawer tab otherwise                                                                                                                                                                                                                                | `apps/web/src/navigation/nav-config.ts`, `apps/web/src/features/staff/pages/shifts-page.tsx`           | Product decision 2026-10-19 (P1-00 D9): cash shifts are in Phase 1, attendance/roster are not |
| 8   | **Done (2026-10-19).** **Hide screens whose backend is not in Phase 1** (build the Phase 1 FE with `VITE_RELEASE=1`; empty = every screen) although their feature is on: Inventory Transfers (`/inventory/transfers`, INV-005), Food Allowance (`/staff/allowance`, HR-006), Staff Report (`/reports/staff`, REP-007). Suggested: a build/env switch (e.g. a release-phase flag compared with the existing `phase` field in `nav-config.ts`) that hides nav items and routes beyond Phase 1 | `apps/web/src/navigation/nav-config.ts`, `apps/web/src/app/router.tsx`                                 | Product decision 2026-10-19 (P1-00 D10)                                                       |

No other FE changes are planned — **all other endpoints must match the docs exactly.**

> **Phase 1:** row 6 no longer lists invoice posts (wholesale out). Screens of modules whose feature is off stay hidden with no FE change. Rows 7–8 cover the two cases where a feature is on but only part of its backend ships. The `RECIPES`-gated prepared-items screen stays hidden (accepted: RESALE plates are used first by the next sale and expire after 4 h).

**Contract changes since the first edition (2026-10-19)** — the FE already depends on these:

- `GET /tables` returns `orders: TableOrder[]` instead of `order | null`; `POST /tables/:id/transfer` takes optional `orderId` and can answer `ORDER_REQUIRED` / `SAME_TABLE` (P1-05 §4.1–4.2).
- `GET/PUT /settings/business` carry `palette`, `modernTheme`, `sharedTables`, `customerDisplay`; `/me.tenant` returns them (P1-10 §4.1–4.2, P1-02 §5).
- Customer display: a second browser window on the same till (BroadcastChannel); it needs nothing from the backend except `/me.tenant.customerDisplay`. Slides and QR stay in the till's browser storage.

### 3.3 Contract compliance checklist (per module)

For every Phase 1 module (P1-02 … P1-10), before calling it done:

- [ ] Every endpoint in the module doc exists with the same method + path (prefix `/api/v1`) — cross-check with §4.1.
- [ ] Query params: absent = no filter; arrays as repeated keys; booleans as `"true"`.
- [ ] Response is the raw resource (no envelope); list endpoints return exactly the documented shape (`Paginated<T>`, plain array, or custom).
- [ ] Field names and nesting match the TS types in the doc (camelCase, `Money` objects, ISO timestamps, optional fields omitted rather than `undefined`/`null` unless typed `| null`).
- [ ] Errors use the envelope with the exact `code` and HTTP status, and the documented `details.reason` / `details.fieldErrors` keys (i18n keys).
- [ ] Feature + permission guards per endpoint; cross-tenant access returns 404.
- [ ] Sensitive actions consume a verification inside the write transaction; audit records employee + reason.
- [ ] Every write is audited; stock movements are posted through `StockService` / the ledger service (P1-07).
- [ ] Every acceptance test in the doc is an automated e2e test.

### 3.4 Contract-test strategy

The mock handlers come with ~4,000 lines of vitest tests (`fe-reference/mocks/handlers/*.test.ts`) that call the **typed FE API client** (`api.*` from `apps/web/src/lib/api.ts`). They are the best regression suite for the backend:

1. Seed the backend database with P1-12 (same ids, emails, PINs).
2. Run the backend e2e suite (Jest + Supertest) that implements each Phase 1 doc's **Acceptance tests**.
3. _(Recommended)_ Re-use the FE tests directly: create a vitest config in the FE repo that runs `fe-reference/mocks/handlers/*.test.ts` with MSW **disabled** and `VITE_API_BASE_URL` pointing at a freshly seeded backend (reset DB between files). Tests that rely on mock-only helpers (`db.update`, `mockConfig`) need small adaptations or a test-only reset endpoint guarded by `NODE_ENV=test`.
4. Run the Playwright e2e suite (`apps/web/e2e`) against the FE built in `real` mode.

> **Phase 1:** run only the Phase 1 handler test files: `identity`, `access` / `audit` (if separate), `catalog`, `pos` / adjustments, `orders`, `restaurant`, `delivery`, `customers`, `inventory`, `staff`, `reports`, `dashboard`, `settings`. Exclude `purchasing.test.ts`, `recipes.test.ts`, `production.test.ts`, `wholesale.test.ts`, and inside the remaining files skip the transfer cases (`inventory` T9, T10), attendance / roster / allowance (`staff` 1, 6, 7, 11–13), staff report (`reports` 7–9). Expect the figure changes of P1-12 §12 (van, transfer, ingredients, limits).

### 3.5 Go-live smoke test (manual)

Using the seeded demo logins (password `demo1234`, see P1-12):

| #   | Login                                           | Flow                                                                                                        | Expect                                                                                       |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | cashier@pilot.demo                              | Login → select Main Restaurant + Counter POS 1                                                              | `/me` has location + device                                                                  |
| 2   | cashier                                         | Ring a retail sale, pay cash                                                                                | Invoice `MAIN-0000xx`, change shown, stock reduced                                           |
| 3   | cashier                                         | Apply 10 % discount with manager PIN 2222 + reason                                                          | Totals updated; audit shows Suresh Kumar + reason                                            |
| 4   | waiter@pilot.demo                               | Dine-in on a table → send to kitchen                                                                        | KOT per station on kitchen board within 5 s                                                  |
| 5   | kitchen@pilot.demo                              | Start → ready → complete KOT                                                                                | Status moves forward only                                                                    |
| 6   | manager@pilot.demo                              | Void today's invoice with PIN                                                                               | Order VOIDED, stock back, refund recorded                                                    |
| 7   | manager                                         | Return one item from an older invoice                                                                       | `RTN-MAIN-…`, refund amount matches doc formula                                              |
| 8   | manager                                         | Inventory adjustment (wastage with PIN + reason) at Main                                                    | `ADJ-…` document; `WASTAGE` movement in the ledger; on hand reduced                          |
| 10  | owner@pilot.demo                                | Settings: create user, role, device; change service rate                                                    | Next order uses the new rate                                                                 |
| 11  | any                                             | Wrong PIN 5×                                                                                                | `EMPLOYEE_LOCKED`, device not signed out                                                     |
| 12  | any                                             | Wait > access TTL, keep using app                                                                           | Silent refresh, no sign-out                                                                  |
| 13  | owner → deactivate cashier                      | Cashier's next request                                                                                      | Signed out (401)                                                                             |
| 14  | owner@grocery.demo                              | Try T001 location id                                                                                        | 403 `LOCATION_NOT_ALLOWED`                                                                   |
| 15  | owner → turn on Shared tables; waiter           | Two dine-in bills on one table, move one with manager PIN                                                   | Table lists both bills; moved bill on the new table; BILLING only when every bill is printed |
| 16  | owner → Classic screen style + palette; cashier | Reload the till                                                                                             | Classic layout in the chosen colours; personal choice only when "staff may choose" is on     |
| 17  | cashier                                         | Delivery phone order → confirm → kitchen → ready → assign rider; rider@pilot.demo marks delivered with cash | Order PAID by the rider; delivery DELIVERED; stock reduced                                   |
| 18  | cashier on Counter POS 1                        | Cash out Rs 500, close the shift with a count                                                               | Expected cash = float + cash sales − refunds − cash out; variance shown                      |
| 19  | manager                                         | Staff meal for Arun with PIN, then same-day void                                                            | Stock down then back; meal VOIDED                                                            |
| 20  | owner                                           | Dashboard + sales report for today                                                                          | Figures match the day's sales above (net, orders); low-stock count matches inventory         |

> **Phase 1:** row 8 no longer includes the transfer MAIN → BAK and receive at BAK (stock transfers out); row 9 (`rep@pilot.demo` van invoice and collection) is removed (wholesale out; numbering kept so ids match the full doc). Rows 17–20 are added so every Phase 1 flow is exercised once.

---

## 4. (d) Endpoint inventory

### 4.1 Phase 1 endpoints (123)

Derived from `fe-reference/api-client/endpoints.ts` (199 calls) restricted to the Phase 1 scope, plus `POST /auth/refresh` (new, FE change #3). All paths are under `/api/v1`. Section numbers are the module docs' (`§4.n`), preserved in the Phase 1 files.

**P1-02 — Identity, access, audit (11)**

| Method | Path                      | Section       |
| ------ | ------------------------- | ------------- |
| POST   | `/auth/login`             | 02 §5.1       |
| POST   | `/auth/refresh`           | 02 §5.2 (new) |
| POST   | `/auth/logout`            | 02 §5.3       |
| GET    | `/me`                     | 02 §5.4       |
| PUT    | `/me/preferences`         | 02 §5.5       |
| GET    | `/locations`              | 02 §5.6       |
| GET    | `/devices`                | 02 §5.7       |
| POST   | `/employee-verifications` | 02 §5.8       |
| GET    | `/employees`              | 02 §5.9       |
| GET    | `/reasons`                | 04 §5.1       |
| GET    | `/audit-events`           | 04 §5.2       |

**P1-03 — Catalog and POS config (22)**

| Method | Path                                  | Section  |
| ------ | ------------------------------------- | -------- |
| GET    | `/categories` (list and `?tree=true`) | 05 §4.1  |
| POST   | `/categories`                         | 05 §4.2  |
| PATCH  | `/categories/:id`                     | 05 §4.3  |
| GET    | `/products`                           | 05 §4.4  |
| GET    | `/products/:id`                       | 05 §4.5  |
| POST   | `/products`                           | 05 §4.6  |
| PATCH  | `/products/:id`                       | 05 §4.7  |
| GET    | `/location-products`                  | 05 §4.8  |
| PUT    | `/location-products/:productId`       | 05 §4.9  |
| GET    | `/price-matrix`                       | 05 §4.10 |
| PUT    | `/price-matrix`                       | 05 §4.11 |
| GET    | `/quick-pad-layout`                   | 05 §4.12 |
| PUT    | `/quick-pad-layout`                   | 05 §4.13 |
| DELETE | `/quick-pad-layout`                   | 05 §4.14 |
| GET    | `/kitchen-stations`                   | 05 §4.15 |
| GET    | `/pos-settings`                       | 06 §4.1  |
| GET    | `/charge-types`                       | 06 §4.2  |
| GET    | `/payment-methods`                    | 06 §4.3  |
| GET    | `/promotions`                         | 06 §4.4  |
| POST   | `/pos/adjustments`                    | 06 §4.5  |
| POST   | `/pos/adjustments/:id/void`           | 06 §4.6  |
| POST   | `/pos/drawer-events`                  | 06 §4.7  |

**P1-04 — Orders and sales (13)**

| Method | Path                                    | Section  |
| ------ | --------------------------------------- | -------- |
| GET    | `/orders`                               | 07 §4.1  |
| GET    | `/orders/:id`                           | 07 §4.2  |
| POST   | `/orders`                               | 07 §4.3  |
| PUT    | `/orders/:id/lines`                     | 07 §4.4  |
| POST   | `/orders/:id/resume`                    | 07 §4.5  |
| POST   | `/orders/:id/payments`                  | 07 §4.6  |
| POST   | `/orders/:id/items/:lineId/cancel`      | 07 §4.7  |
| POST   | `/orders/:id/cancel`                    | 07 §4.8  |
| POST   | `/orders/:id/void`                      | 07 §4.9  |
| POST   | `/orders/:id/returns`                   | 07 §4.10 |
| GET    | `/orders/:id/receipt`                   | 07 §4.11 |
| GET    | `/orders/:id/returns/:returnId/receipt` | 07 §4.12 |
| POST   | `/orders/:id/receipt/print`             | 07 §4.13 |

**P1-05 — Restaurant, KOT, delivery (15)**

| Method | Path                          | Section  |
| ------ | ----------------------------- | -------- |
| GET    | `/tables`                     | 08 §4.1  |
| POST   | `/tables/:id/transfer`        | 08 §4.2  |
| POST   | `/orders/:id/send-kitchen`    | 08 §4.3  |
| POST   | `/orders/:id/bill`            | 08 §4.4  |
| POST   | `/orders/:id/release`         | 08 §4.5  |
| GET    | `/kots`                       | 08 §4.6  |
| GET    | `/kots/:id`                   | 08 §4.7  |
| POST   | `/kots/:id/start`             | 08 §4.8  |
| POST   | `/kots/:id/ready`             | 08 §4.9  |
| POST   | `/kots/:id/complete`          | 08 §4.10 |
| GET    | `/deliveries`                 | 09 §4.1  |
| GET    | `/deliveries/:id`             | 09 §4.2  |
| GET    | `/delivery-riders`            | 09 §4.3  |
| POST   | `/orders/:id/delivery-assign` | 09 §4.4  |
| POST   | `/orders/:id/delivery-status` | 09 §4.5  |

**P1-06 — Customers and credit (7)**

| Method | Path                      | Section |
| ------ | ------------------------- | ------- |
| GET    | `/customers`              | 10 §4.1 |
| GET    | `/customers/:id`          | 10 §4.2 |
| GET    | `/customers/:id/orders`   | 10 §4.3 |
| GET    | `/customers/:id/ledger`   | 10 §4.4 |
| POST   | `/customers`              | 10 §4.5 |
| PATCH  | `/customers/:id`          | 10 §4.6 |
| POST   | `/customers/:id/payments` | 10 §4.7 |

**P1-07 — Stock ledger (7)**

| Method | Path                                       | Section |
| ------ | ------------------------------------------ | ------- |
| GET    | `/inventory`                               | 11 §4.1 |
| GET    | `/inventory/low-stock`                     | 11 §4.2 |
| GET    | `/inventory/:productId`                    | 11 §4.3 |
| PATCH  | `/inventory/:productId/levels/:locationId` | 11 §4.4 |
| GET    | `/stock-movements`                         | 11 §4.5 |
| GET    | `/stock-adjustments`                       | 11 §4.6 |
| POST   | `/stock-adjustments`                       | 11 §4.7 |

Route order note: register `/inventory/low-stock` before `/inventory/:productId`.

**P1-08 — Staff: employees, cash shifts, meals (12)**

| Method | Path                            | Section  |
| ------ | ------------------------------- | -------- |
| GET    | `/staff/employees`              | 16 §4.1  |
| GET    | `/staff/employees/:id`          | 16 §4.2  |
| POST   | `/staff/employees`              | 16 §4.3  |
| PUT    | `/staff/employees/:id`          | 16 §4.4  |
| GET    | `/staff/cash-shifts`            | 16 §4.10 |
| GET    | `/staff/cash-shifts/current`    | 16 §4.11 |
| POST   | `/staff/cash-shifts`            | 16 §4.12 |
| POST   | `/staff/cash-shifts/:id/events` | 16 §4.13 |
| POST   | `/staff/cash-shifts/:id/close`  | 16 §4.14 |
| GET    | `/staff/meals`                  | 16 §4.15 |
| POST   | `/staff/meals`                  | 16 §4.16 |
| POST   | `/staff/meals/:id/void`         | 16 §4.17 |

Route order note: register `/staff/cash-shifts/current` before any `/:id` route.

**P1-09 — Reports and dashboard (7)**

| Method | Path                   | Section |
| ------ | ---------------------- | ------- |
| GET    | `/reports/sales`       | 17 §4.1 |
| GET    | `/reports/products`    | 17 §4.2 |
| GET    | `/reports/locations`   | 17 §4.3 |
| GET    | `/reports/stock`       | 17 §4.4 |
| GET    | `/reports/voids`       | 17 §4.5 |
| GET    | `/dashboard/summary`   | 17 §4.7 |
| GET    | `/dashboard/locations` | 17 §4.8 |

**P1-10 — Settings (29)**

| Method | Path                             | Section  |
| ------ | -------------------------------- | -------- |
| GET    | `/settings/business`             | 18 §4.1  |
| PUT    | `/settings/business`             | 18 §4.2  |
| GET    | `/settings/locations`            | 18 §4.3  |
| POST   | `/settings/locations`            | 18 §4.4  |
| PUT    | `/settings/locations/:id`        | 18 §4.5  |
| GET    | `/settings/users`                | 18 §4.6  |
| POST   | `/settings/users`                | 18 §4.7  |
| PUT    | `/settings/users/:id`            | 18 §4.8  |
| POST   | `/settings/users/:id/password`   | 18 §4.9  |
| GET    | `/settings/roles`                | 18 §4.10 |
| POST   | `/settings/roles`                | 18 §4.11 |
| PUT    | `/settings/roles/:id`            | 18 §4.12 |
| DELETE | `/settings/roles/:id`            | 18 §4.13 |
| GET    | `/settings/devices`              | 18 §4.14 |
| POST   | `/settings/devices`              | 18 §4.15 |
| PUT    | `/settings/devices/:id`          | 18 §4.16 |
| POST   | `/settings/devices/:id/code`     | 18 §4.17 |
| GET    | `/settings/payments`             | 18 §4.18 |
| PUT    | `/settings/payments`             | 18 §4.19 |
| GET    | `/settings/charges`              | 18 §4.20 |
| PUT    | `/settings/charges/:locationId`  | 18 §4.21 |
| GET    | `/settings/printers`             | 18 §4.22 |
| PUT    | `/settings/printers/:locationId` | 18 §4.23 |
| POST   | `/settings/stations`             | 18 §4.24 |
| PUT    | `/settings/stations/:id`         | 18 §4.25 |
| DELETE | `/settings/stations/:id`         | 18 §4.26 |
| GET    | `/settings/languages`            | 18 §4.27 |
| PUT    | `/settings/languages`            | 18 §4.28 |
| GET    | `/settings/features`             | 18 §4.29 |

**Total:** P1-02 11 + P1-03 22 + P1-04 13 + P1-05 15 + P1-06 7 + P1-07 7 + P1-08 12 + P1-09 7 + P1-10 29 = **123** distinct method + path pairs (the FE client has two calls to `GET /categories` — list and tree — which are one endpoint; `POST /auth/refresh` is included in P1-02's 11).

### 4.2 Not built in Phase 1

These calls exist in `fe-reference/api-client/endpoints.ts` but are **not** built; the route is absent (404). Their screens are hidden because the feature is off (`403 FEATURE_NOT_ENABLED` would only apply if a gated route existed).

| Module (full doc)                                  | Feature                    | Endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stock transfers (11 §4.8–4.12)                     | `INVENTORY` (sub-feature)  | `GET /stock-transfers`, `GET /stock-transfers/:id`, `POST /stock-transfers`, `POST /stock-transfers/:id/receive`, `POST /stock-transfers/:id/cancel`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Purchasing (12)                                    | `PURCHASING`               | `GET /suppliers`, `GET /suppliers/:id`, `POST /suppliers`, `PATCH /suppliers/:id`, `POST /suppliers/:id/activate`, `POST /suppliers/:id/deactivate`, `GET /purchase-orders`, `GET /purchase-orders/:id`, `POST /purchase-orders`, `PUT /purchase-orders/:id`, `POST /purchase-orders/:id/place`, `POST /purchase-orders/:id/cancel`, `POST /purchase-orders/:id/receipts`, `GET /goods-receipts`, `GET /goods-receipts/:id`                                                                                                                                                                                                                              |
| Recipes & ingredients (13)                         | `RECIPES`                  | `GET /ingredients`, `GET /ingredients/:id`, `POST /ingredients`, `PATCH /ingredients/:id`, `GET /recipes`, `GET /recipes/:productId`, `PUT /recipes/:productId`, `GET /recipe-planning`, `GET /prepared-items`, `POST /prepared-items`, `POST /prepared-items/:id/dispose`                                                                                                                                                                                                                                                                                                                                                                               |
| Bakery production (14)                             | `BAKERY_PRODUCTION`        | `GET /production/summary`, `GET /production/formulas`, `PUT /production/formulas/:productId`, `GET /production/materials`, `GET /production/plans`, `GET /production/plans/:id`, `POST /production/plans`, `PUT /production/plans/:id`, `POST /production/plans/:id/confirm`, `POST /production/plans/:id/cancel`, `GET /production/batches`, `GET /production/batches/:id`, `POST /production/batches/:id/start`, `POST /production/batches/:id/complete`, `POST /production/batches/:id/cancel`, `GET /production/finished-goods`, `GET /production/wastage`, `POST /production/wastage`                                                               |
| Wholesale & field sales (15)                       | `WHOLESALE`, `FIELD_SALES` | `GET /wholesale/routes`, `GET /wholesale/routes/:id/overview`, `GET /wholesale/shops`, `GET /wholesale/shops/:id`, `POST /wholesale/shops`, `PUT /wholesale/shops/:id`, `GET /wholesale/shops/:id/ledger`, `GET /wholesale/products`, `GET /wholesale/invoices`, `GET /wholesale/invoices/:id`, `POST /wholesale/invoices`, `POST /wholesale/invoices/:id/share`, `POST /wholesale/invoices/:id/print`, `POST /wholesale/invoices/:id/void`, `GET /wholesale/prices`, `PUT /wholesale/prices/:productId`, `GET /wholesale/collections`, `POST /wholesale/collections`, `GET /wholesale/returns`, `GET /wholesale/returns/:id`, `POST /wholesale/returns` |
| Attendance, roster, allowance (16 §4.5–4.9, §4.18) | `ATTENDANCE` / `HR`        | `GET /staff/attendance`, `GET /staff/attendance/history`, `POST /staff/attendance/clock`, `GET /staff/roster`, `PUT /staff/roster`, `GET /staff/allowance`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Staff report (17 §4.6)                             | `HR` + `ATTENDANCE`        | `GET /reports/staff`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Mock-only tooling                                  | —                          | every `/dev/*` route (tenants, members, impersonate, reset)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Count: 5 + 14 + 11 + 18 + 21 + 6 + 1 = **76** client calls not built (purchasing's `POST /suppliers/:id/{activate|deactivate}` is one client call for two routes, so 77 routes).

> Note on counts: the FE client (`endpoints.ts`) has 199 calls. 199 − 76 out-of-scope calls = 123 calls built; minus the duplicate `GET /categories` call = 122 endpoints; plus `POST /auth/refresh` (not yet in the client, FE change #3) = **123** (§4.1).

---

## Open questions

1. ~~Allowance menu entry~~ — **resolved:** hidden in the FE for Phase 1 (§3.2 row 8).
2. ~~Prepared-items screen~~ — **resolved:** stays hidden; flow §1.10 is verified through the API (and by the "N ready" chip on POS tiles).
3. `rol_T1_FIELD_SALES` is seeded without members (P1-12 §2.5); remove it if it confuses pilot users.
