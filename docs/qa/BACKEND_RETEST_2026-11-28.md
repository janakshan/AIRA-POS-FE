# Backend retest, 28 Nov 2026 (backend summary of 27–28 Nov)

|           |                                                                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server    | EC2 test server (ap-southeast-1), `/api/v1`, plain HTTP                                                                                                                               |
| Tenant    | **Dev** `ten_01M8DSYM3S2JME9JRJ60XZG670`, location `loc_01M8DSYM3SD0AQTZ6X2T5N2MGR`                                                                                                   |
| How       | Raw HTTP probes (no frontend adapter), ~80 checks, all writes in the Dev tenant                                                                                                       |
| Test data | Vinmeen menu imported (`pnpm import:menu`): 40 categories, 274 products; stations KIT/BAR; tables T3–T5, "Table 1"; charge types PACKAGING (Rs 50), DELIVERY (Rs 200), SERVICE (10 %) |

## Result: backend

All 7 items in the backend summary work as described. Nothing is still open on the server for them.

| #   | Ticket             | Server              | What was checked                                                                                                                                                                                            |
| --- | ------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | KOT_ON_PAYMENT     | ✅ Fixed            | Takeaway and delivery: partial pay → `kots: []`; full pay → one `SEND` KOT per station, lines sent, delivery → `PREPARING`; counter-only items → `kots: []`; dine-in → `kots: []`                           |
| 2   | KITCHEN_BEFORE_PAY | ✅ Fixed            | GET/PUT `kitchenBeforePay`; unsent dine-in pay → `409 CONFLICT`, `reason: KITCHEN_NOT_SENT`, `items[{lineId,name,unsentQuantity}]`; switch off → pay OK; counter-only dine-in → pay OK; sent then paid → OK |
| 3   | REPORT_TIMEZONE    | ✅ Fixed            | Sale at 08:45 local (03:15 UTC) is in `byHour[].hour = 8`; `byDay` `2026-11-28T00:00:00.000Z`; ISO datetime or `DD-MM-YYYY` `from` → `400`; `/dashboard/summary` 200                                        |
| 4   | SALE_ADJUSTMENTS   | ✅ Fixed            | See table below                                                                                                                                                                                             |
| 5   | Cancel tickets     | ✅ Fixed            | Cancel 1 of 3 sent units (`WASTAGE`) and then the order (`RESALE`) → 2 `CANCEL` KOTs with each item's `disposition`; both complete straight from NEW; bad `disposition` → `400`                             |
| 6   | Error journal      | ✅ Fixed            | Error bodies carry `ref` = last 8 chars of `X-Request-Id`; CORS allows `X-App-Version`, exposes `X-Request-Id`, `Retry-After`                                                                               |
| 7   | Request protection | ✅ Live (warn mode) | Unknown `X-Device-Id` → 200 (warn mode); `/api/docs-json` → 401 without login; `X-RateLimit-*` headers (1200/min). `429` not forced (it would lock the login for 15 min)                                    |

Sale adjustments in detail:

| Check                                                                                    | Result                                                                                                                                                           |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discount 10 % with PIN                                                                   | 201                                                                                                                                                              |
| Discount 99 % (`maxDiscountBps` 5000)                                                    | 422 `discount_above_limit`, `max: 5000`                                                                                                                          |
| Discount without PIN                                                                     | 428 `VERIFICATION_REQUIRED`                                                                                                                                      |
| PACKAGING charge at its default, no PIN                                                  | 201                                                                                                                                                              |
| PACKAGING charge at another amount, no PIN                                               | 428                                                                                                                                                              |
| SERVICE charge: with PIN / without                                                       | 201 / 428                                                                                                                                                        |
| Price change (`mode: FIXED`)                                                             | 201, label "Price Rs 3,200.00", `previousValue` set                                                                                                              |
| `adjustmentIds` on POST /orders and PUT /orders/{id}/lines                               | Totals right: `lineDiscounts`, `billDiscounts`, `charges[].adjustmentId`, `lines[].unitPrice`                                                                    |
| SERVICE override                                                                         | Applies only to lines with the location's service-charge flag, same as `packages/utils/src/pos-totals.ts` (10 % of Rs 3,150 = Rs 315, `serviceOverridden: true`) |
| Re-use attached id / voided id / unknown id / item discount for an item not on the order | 409 `adjustment_already_attached` / 409 `adjustment_voided` / 404 / 422 `adjustment_product_missing`                                                             |
| Void discount without PIN                                                                | 200, total goes up                                                                                                                                               |
| Void price change back to the lower catalog price: no PIN / PIN                          | 428 / 200, unit price back to catalog                                                                                                                            |
| Void unattached with `system: SALE_CLEARED`                                              | 200                                                                                                                                                              |
| Void charge on a paid order                                                              | 409 `reason: ADJUSTMENT`                                                                                                                                         |
| Cancelling an order voids its discounts                                                  | Re-use → 409 `adjustment_voided`                                                                                                                                 |
| Charge type `offered: false`                                                             | Saved, GET shows it, approving it → 400 `chargeCode: "Charge not offered here"`                                                                                  |

### Other tickets in docs/qa

| Ticket                             | Server              | Note                                                                                                |
| ---------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------- |
| PAGE_SIZE                          | ✅ Fixed            | `pageSize=1000` returns 275 items in one page                                                       |
| COMPRESSION                        | ✅ Fixed            | `content-encoding: br`                                                                              |
| QUICK_PAD_SAVE (B20)               | ✅ Fixed            | Location-wide PUT keeps the same row id; GET returns the saved layout                               |
| ORDER_TYPE_PRICES                  | ✅ Fixed            | `orderTypePricesMinor` saved; delivery order priced at the delivery price, takeaway at standard     |
| REGION_MOVE                        | ✅ Done differently | Server moved to ap-southeast-1 (Singapore), not Mumbai (~70 ms vs ~80 ms in the ticket's own table) |
| HTTPS (BE-03)                      | ❌ Open             | Plain HTTP on :8080, nothing on 443. Deployed site still needs the Cloudflare proxy                 |
| ADMIN                              | ❌ Open             | Not in this summary, not tested                                                                     |
| CASHIER_TABLE_VIEW, RECEIPT_HEADER | ✅                  | Already fixed 27 Nov                                                                                |

### New backend issue

- **Duplicate table name → 500 instead of 409.** `POST /tables/{locationId}` with a name that already exists
  ("T1") returns `500 INTERNAL_ERROR` (refs `2F6ZT8NH`, `NZBVXEE0`). It should be `409`/`400` with a field error.
  Low priority.
- Minor: `PUT /pos-config/charge-types/{loc}/{code}` with only `{ offered: false }` → 400 (needs `code`, `name`,
  `mode` too). The summary says it "accepts `offered`". Fine if the frontend always sends the full row.

## Result: frontend (not integrated yet)

The server is ready, but the frontend still uses the old workarounds and hides the new features.

| #         | Status                  | What to do                                                                                                                                                                                                                                                                                                                                                                     | Where                                                                          |
| --------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 3         | ✅ Fixed 2026-11-28     | `localHour` removed (hours used as they come); default report day is today in the tenant's time zone, not UTC                                                                                                                                                                                                                                                                  | `packages/api-client/src/real/reports.ts`                                      |
| 1         | ✅ Fixed 2026-11-28     | `pay` no longer sends to the kitchen before paying; the server does it inside the payment. Checked on Dev: MAIN-000031 paid, KOT-MAIN-000012 created after `paidAt`, no separate send request. Kitchen tickets still print from GET /kots                                                                                                                                      | `real/orders.ts`                                                               |
| 2         | ✅ Fixed 2026-11-28     | Location dialog switch reads and saves `kitchenBeforePay`; no longer "Needs API". Checked on Dev: off → saved → reads off → back on. The till already follows it (`use-cart.ts:243`)                                                                                                                                                                                           | `real/settings.ts`, `integration.ts`                                           |
| 4         | ✅ Connected 2026-11-28 | Approve/remove on `/pos-config/adjustments`, `adjustmentIds` on order create/update, charge types and promotions from `/pos-config`, server totals (bill discounts, charges, changed prices) shown as-is, Charges settings screen on `/pos-config/charge-types` (no longer demo data). Checked in the browser on Dev: 10 % bill discount + Packaging → MAIN-000030 paid Rs 950 | `real/orders.ts`, `real/settings.ts`, `real/mappers/order.ts`, `real/index.ts` |
| 5         | ✅ Fixed 2026-11-30     | `cancel` (A-374) and `cancelItem` (A-398) send `disposition`; the kitchen board can correct it per item (`PATCH /kots/{id}/items/{itemId}/disposition`)                                                                                                                                                                                                                        | `real/orders.ts`                                                               |
| 6         | ✅ Done 2026-11-30      | `X-App-Version` sent; `ApiError.ref` kept; server errors show "(Ref … · time)" (A-402)                                                                                                                                                                                                                                                                                         | `client.ts`, `errors.ts`, `use-error-message.ts`                               |
| 7         | ✅ Done 2026-11-30      | Messages for `429 RATE_LIMITED` / `TOO_MANY_ATTEMPTS` (with the wait) and `403 DEVICE_NOT_REGISTERED` (A-402)                                                                                                                                                                                                                                                                  | `use-error-message.ts`                                                         |
| PAGE_SIZE | ✅ Done 2026-11-30      | `fetchAllPages` asks for up to 1000; falls back to the size a capped list returns (A-402)                                                                                                                                                                                                                                                                                      | `real/http.ts`                                                                 |
| QUICK_PAD | ⚪                      | B20 read-back check is harmless now; can be removed                                                                                                                                                                                                                                                                                                                            | `real/catalog.ts:265`                                                          |

## Parked (decided 2026-11-28: check later)

- **Pay-first dine-in gets no kitchen ticket.** With "Send dine-in to the kitchen before payment" switched off,
  paying a dine-in order does not send it to the kitchen (the server does that only for takeaway and delivery,
  and the mock matches). The cashier must still press Add to Table / Send to kitchen. Option if needed later:
  ask the backend to send unsent dine-in items on full payment when the switch is off.
