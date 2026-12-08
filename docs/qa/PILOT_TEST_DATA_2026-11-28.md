# Test data written to the Pilot tenant by mistake, 28 Nov 2026

|        |                                                                                            |
| ------ | ------------------------------------------------------------------------------------------ |
| Tenant | **Pilot** `ten_01PILOT` (Vinmeen, Main Restaurant `loc_MAIN`). Should have been Dev (T003) |
| Login  | `owner@pilot.demo` (user `usr_owner`, shown as "Vageesan")                                 |
| Till   | `X-Device-Id: dev_MAIN_POS1` on every request                                              |
| When   | 09:52–10:11 Asia/Colombo (04:22–04:41 UTC)                                                 |
| Why    | Live retests of KOT_ON_PAYMENT, KITCHEN_BEFORE_PAY, SALE_ADJUSTMENTS (raw HTTP)            |
| Status | **Cleaned up 10:20–10:25** (see the end of this file)                                      |

**Mine:** MAIN-000266 … MAIN-000278 only. **Not mine:** MAIN-000279 and later (created 10:16, no till id) and
anything before 000266.

## Orders (13)

| Order       | Id                               | Type                                        | Items                                            | Total                    | Status now                                                          | KOT             | Test                             |
| ----------- | -------------------------------- | ------------------------------------------- | ------------------------------------------------ | ------------------------ | ------------------------------------------------------------------- | --------------- | -------------------------------- |
| MAIN-000266 | `ord_01M8G674JXXE48YTBKCHBN2V3W` | Takeaway                                    | 1× Vegetable Kottu Roti                          | Rs 450                   | **Open**, unpaid                                                    | —               | First probe (abandoned)          |
| MAIN-000267 | `ord_01M8G67T8EZRW7ARVXVWANCP1X` | Takeaway                                    | 2× Vegetable Kottu Roti                          | Rs 900                   | Paid, cash 09:52                                                    | KOT-MAIN-000190 | KOT on payment                   |
| MAIN-000268 | `ord_01M8G67TYWDTYVADNR3DRPFPTS` | Takeaway                                    | 1× Vegetable Kottu Roti                          | Rs 450                   | Paid, cash 09:52                                                    | KOT-MAIN-000191 | KOT on payment: sent first       |
| MAIN-000269 | `ord_01M8G67VH1VB5YRKZKQ795NWPY` | Takeaway                                    | 1× Vegetable Kottu Roti                          | Rs 450                   | Paid, **two cash payments Rs 225 + Rs 450 (Rs 225 over)**           | KOT-MAIN-000192 | KOT on payment: split            |
| MAIN-000270 | `ord_01M8G67WAR67MVM48YYHHSRFXT` | Takeaway                                    | 1× Anchor Yoghurt 80g                            | Rs 80                    | Paid, cash 09:52                                                    | —               | KOT on payment: counter item     |
| MAIN-000271 | `ord_01M8G67WTP4DYRD2Q7CP64DN8B` | **Delivery**, "QA test address", 0770000000 | 1× Vegetable Kottu Roti                          | Rs 450                   | Paid; delivery **PREPARING**, no rider                              | KOT-MAIN-000193 | KOT on payment: delivery         |
| MAIN-000272 | `ord_01M8G67XCE1NR1N14YY4WCAVSM` | Dine-in, T1                                 | 1× Anchor Yoghurt 80g                            | Rs 80                    | Paid, cash 09:52                                                    | —               | KOT on payment: dine-in          |
| MAIN-000273 | `ord_01M8G6M8X12JAC6F0JHAVNP332` | Dine-in, T1                                 | 1× Vegetable Kottu Roti, 1× Anchor Yoghurt 80g   | Rs 530                   | Paid 09:59 (first attempt refused 409, as intended)                 | KOT-MAIN-000194 | Kitchen before pay               |
| MAIN-000274 | `ord_01M8G6M9YED996P8H6QTW0GDET` | Dine-in, T1                                 | 1× Anchor Yoghurt 80g                            | Rs 80                    | Paid, cash 09:59                                                    | —               | Kitchen before pay: counter item |
| MAIN-000275 | `ord_01M8G6MAJQC5KAEEDJ8BT4VDC4` | Dine-in, T1                                 | 1× Vegetable Kottu Roti                          | Rs 450                   | Paid, cash 09:59; **never sent to the kitchen** (switch was off)    | —               | Kitchen before pay: switch off   |
| MAIN-000276 | `ord_01M8G79X2RGEYMGV1QTJSDEB1P` | Takeaway, label "QA hold"                   | 2× Vegetable Kottu Roti                          | Rs 900                   | **Unpaid** (held by me; server now shows OPEN); 10% discount voided | —               | Discounts                        |
| MAIN-000277 | `ord_01M8G79YGMPV74NPNVJAF8FDK6` | Takeaway                                    | 1× Vegetable Kottu Roti, 1× Anchor Yoghurt 80g   | Rs 490 (50% off yoghurt) | **Open**, unpaid                                                    | —               | Discounts: item discount         |
| MAIN-000278 | `ord_01M8G79ZGVYJZ3FADT6WMFR0Y2` | Takeaway                                    | 1× Vegetable Kottu Roti + Rs 250 delivery charge | Rs 700                   | Paid, cash 10:11                                                    | KOT-MAIN-000195 | Charges                          |

### Totals

- 10 paid orders: **Rs 4,170** in sales.
- Cash recorded: **Rs 4,395**. MAIN-000269 is overpaid by Rs 225 (my script read the order's `totals.amountDue`,
  which the server doesn't reduce after a payment, and the server accepted the overpayment without change).
- 3 unpaid orders: MAIN-000266, 000276, 000277 (Rs 1,840).
- Stock out: Vegetable Kottu Roti −9, Anchor Yoghurt 80g −4 (paid orders).
- Today's sales report and dashboard include all of the above.

## Kitchen tickets (6, all still NEW on the kitchen screen)

| KOT             | Order       | Station      | Items                   | Created |
| --------------- | ----------- | ------------ | ----------------------- | ------- |
| KOT-MAIN-000190 | MAIN-000267 | Main Kitchen | 2× Vegetable Kottu Roti | 09:52   |
| KOT-MAIN-000191 | MAIN-000268 | Main Kitchen | 1× Vegetable Kottu Roti | 09:52   |
| KOT-MAIN-000192 | MAIN-000269 | Main Kitchen | 1× Vegetable Kottu Roti | 09:52   |
| KOT-MAIN-000193 | MAIN-000271 | Main Kitchen | 1× Vegetable Kottu Roti | 09:52   |
| KOT-MAIN-000194 | MAIN-000273 | Main Kitchen | 1× Vegetable Kottu Roti | 09:59   |
| KOT-MAIN-000195 | MAIN-000278 | Main Kitchen | 1× Vegetable Kottu Roti | 10:11   |

## Approvals under the manager's name

Made with the manager PIN 2222, so the audit log shows **Suresh Perera (E002)** approving them:

| Adjustment                       | What                                         | Where                     | Status                           |
| -------------------------------- | -------------------------------------------- | ------------------------- | -------------------------------- |
| `adj_01M8G79WZ7F3V0AADRVY1MWAQA` | Discount 10% on the sale, "QA 10%"           | MAIN-000276               | VOIDED (reason Error correction) |
| (id not recorded)                | Discount 5%, "QA once"                       | not attached to any order | ACTIVE, unused                   |
| `adj_01M8G79YD2F74A8T6QNGS98893` | Discount 50% on Anchor Yoghurt, "QA yog 50%" | MAIN-000277               | ACTIVE                           |
| `adj_01M8G79ZD9BW7R08D4YD64X5YH` | Charge Delivery Rs 250                       | MAIN-000278               | ACTIVE                           |

Plus several other PIN verifications consumed by the tests.

Refused (may appear in the audit log):

- Discount PIN checks refused `403 EMPLOYEE_NOT_AUTHORIZED` at ~10:10 for Fathima Nizar (3333), Kasun Silva (4444)
  and Vageesan (1111).
- Discount requests refused: 99% (`422 discount_above_limit`) and one without a PIN (`428`).

## Settings changes (Main Restaurant)

- "Send dine-in to the kitchen before payment" (`kitchenBeforePay`) changed ~8 times between 09:59 and 10:01; off for
  about a minute in total. **It is back on (true), as before.**
- One `PUT` with `kitchenBeforePay: null` gave a `500`; `maxDiscountBps: "abc"` was refused (`400`). Nothing else
  changed.

## Server issues seen along the way

- `GET /orders/{id}` `totals.amountPaid` / `amountDue` don't reflect captured payments (paid orders show paid
  Rs 0, due = total).
- `POST /orders/{id}/payments` accepts more than the remaining balance (MAIN-000269) and records no change.

## Cleanup done (10:20–10:25, approved by the user)

Every step was approved with manager PIN 2222 (Suresh Perera), so it is audited under his name. Each one has
reason `TEST_ORDER` and the comment "QA test order created by mistake in Pilot (Claude)".

| What                                   | How                                                                                | Result                                                                       |
| -------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| MAIN-000266, 000276, 000277            | `POST /orders/{id}/cancel` (owner login, action `pos.order.cancel`)                | CANCELLED; their discounts go with them                                      |
| MAIN-000267 … 000275, 000278 (10 paid) | `POST /orders/{id}/void` (**manager@pilot.demo** login, action `pos.invoice.void`) | VOIDED; out of today's sales (report now 7 orders / Rs 5,040, all real)      |
| KOT-MAIN-000190 … 000195               | start → ready → complete (manager login)                                           | COMPLETED, off the kitchen screen                                            |
| Stock                                  | restocked by the voids                                                             | Anchor Yoghurt in 4 / out 4 (back to 1000); Vegetable Kottu Roti restocked 9 |

Notes:

- The owner login can't void or refund (its role is now "Cashier (copy)": no `pos.order.void`,
  `pos.return.create`), so voids were done with `manager@pilot.demo`.
- The payments stay as records with `CAPTURED` on voided orders (the order status takes them out of the reports).
  The Rs 225 overpayment on MAIN-000269 is on a voided order, so it is out of sales too.
- The delivery on MAIN-000271 moved to `READY` when its KOT was completed; the order itself is VOIDED.
- The unused 5% approval "QA once" stays ACTIVE and not attached to anything (there's no endpoint to list or find it).
- PIN verification was rate-limited (`429`, ~1 min) after many PIN checks in a row from this IP; the cancel of
  MAIN-000277 waited for it.
