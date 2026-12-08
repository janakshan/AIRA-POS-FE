# API Integration QA Report — Phase 1 backend

|              |                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| **Backend**  | `http://ec2-54-235-158-156.compute-1.amazonaws.com:8080` (Swagger `/api/docs`, spec `/api/docs-json`, "AIRA POS Phase 1 v1.0") |
| **Frontend** | branch `feat/api-integration`, real mode (`VITE_API_MODE=real`) through the Vite `/api` proxy                                  |
| **Date**     | 2026-11-10                                                                                                                     |
| **Accounts** | seed `owner / manager / cashier / waiter / kitchen / rider @pilot.demo`, password `demo1234`, manager PIN `2222`               |
| **Data**     | Test server: the run created records tagged `QA-<run>-…` (orders, customers, products, roles, users, devices, a station)       |

## 1. Summary

| Layer                   | What ran                                                                                                           | Result                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Spec vs client (static) | 115 unique spec operations diffed against `packages/api-client/src/real/*`                                         | 100 called by the client, 0 client calls to missing paths, **15 spec operations not wired** (§5) |
| API through FE mappers  | `packages/api-client/live/live-api.live.ts`: 160 steps, 307 HTTP calls, 101 distinct endpoints, 6 logins           | **145 pass / 15 fail**                                                                           |
| Browser: screen sweep   | 45 owner screens plus allowed/denied screens for 5 roles                                                           | 52 pass / 17 flagged. Every flag traces to a bug below (plus 1 harness false positive)           |
| Browser: UI flows       | Retail sale → receipt, dine-in → kitchen, hold/resume, order detail, customer create, business settings, quick pad | Retail sale ✅, dine-in → KOT ✅, quick pad ✅; **hold/resume ❌, business settings ❌**         |

**What works end to end:**

- Login, refresh cookie, logout and PIN approvals (all 17 sensitive actions accepted).
- Catalog CRUD, POS settings, payment methods and opening the drawer.
- Create order, then part and full payment (cash, card, bank transfer and credit).
- Receipt and reprint, return, void, and cancelling a held order.
- Tables and transfer.
- Send to kitchen, then KOT start, ready and complete.
- Customers CRUD, credit sale and payments; the balance maths is verified.
- Inventory list, low stock, minimum stock, and adjustments; the stock delta is verified.
- Employees, cash shift open, in, out and close, staff meals and meal voids.
- Dashboard; sales, products and voids reports.
- Settings: business, locations, devices, payments, printers, stations, roles and users (a new user can sign in).
- Role permissions: 403s are enforced and the UI shows "Access denied".

## 2. Blockers (fix before go-live)

### BUG-01 · `PUT /orders/{id}/lines` returns 500 · **Critical · Backend**

- **Impact:** A held or saved sale can't be changed. After a cashier resumes a held sale and adds an item, **Pay → Take** does nothing: the dialog stays open and no error shows. Holding a resumed sale again also fails.
- **Repro:** `POST /orders {type:RETAIL, lines:[{productId:"prd_BEV_TEA",quantity:2}]}`, then `PUT /orders/{id}/lines {"lines":[{"lineId":"<line id>","quantity":3}]}` returns `500 INTERNAL_ERROR`. The body matches `UpdateOrderLinesDto`. Changing only `quantity` (with or without `note`) fails the same way.
- **Evidence:** `docs/qa/screenshots/resumed-sale-payment-stuck.png`, req `req_01M7287MMEZWVSZYBVAQ16TYZF`.
- **FE follow-up:** surface the payment-path error in the Payment dialog (BUG-16).

### BUG-02 · `POST /orders/{id}/cancel-item` returns 500 · **Critical · Backend**

- **Impact:** Items can't be removed from a saved order or a sent kitchen order (with PIN). Combined with BUG-01, a dine-in table's order can't be corrected at all.
- **Repro:** `{lineId, quantity:1, verificationId, reasonCode:"MANAGER_INSTRUCTION"}` (valid verification for `pos.item.quantity.decrease` or `pos.item.remove`) returns `500`.

### BUG-03 · `GET /delivery-riders` returns 500 · **High · Backend** (already known as BE-GAP B8)

- **Impact:** Deliveries can't be assigned from the UI, so the delivery flow stops at "Assign a rider first" (409), and the rider's screen logs a 500.
- **Note:** `POST /deliveries/{id}/assign {"riderId":"emp_06"}` **works** when given an employee id, so only the list is broken.
- **Evidence:** `docs/qa/screenshots/deliveries-riders-500.png`.

### BUG-04 · `GET /inventory/movements` returns 500 (any filters) · **High · Backend**

- **Impact:** The Inventory → Movements screen fails, and so does the movements section on the stock item page.

### BUG-05 · `GET /inventory/{productId}` returns 500 · **High · Backend**

- **Note:** The frontend works around this by deriving the item from `/inventory`, so it isn't visible in the UI yet. It stays a backend bug.

### BUG-06 · `GET /reports/stock` returns 500 (with or without `from`, `to`, `locationId`) · **High · Backend**

- **Impact:** The Reports → Inventory screen fails.

### BUG-07 · `GET /customers/{id}/ledger` returns 500 · **High · Backend**

- **Impact:** The customer Balance screen (CUS-005) fails, so there's no statement for credit customers.

### BUG-08 · `GET /audit-events` returns 500 (with or without paging) · **High · Backend**

- **Impact:** The Reports → Audit screen fails. The history panels on the **product, customer, employee and order detail** pages also each log a 500.

### BUG-09 · No product is routed to a kitchen station in the seed · **High · Backend seed/data**

- **Impact:** On a fresh seed, `send-to-kitchen` creates **no KOT** for any product (`stationId: null` for all 16 products at `loc_MAIN`), so the kitchen screen stays empty.
- **Verified:** After `PUT /catalog/products/{id}/locations/loc_MAIN {stationId:"ks_KIT"}` (done through the frontend mapper), KOTs are created and the full start → ready → complete cycle works. **Note:** the test run left `prd_BEV_TEA` routed to `ks_KIT`.

### BUG-10 · Business settings can't be saved · **High · Frontend/Backend validation mismatch**

- **Impact:** **Save** on Settings → Business always fails with "Up to 3 letters". The seeded `branding.logoText` is `"PILOT"` (5 letters); the backend accepts it, but the frontend schema allows at most 3 (`packages/validation/src/settings.ts:119`). The owner must notice and shorten an unrelated field before any change saves.
- **Fix:** Agree one limit: either the frontend allows ≤ 5 (or whatever the backend allows), or the backend enforces 3 and fixes the seed.
- **Evidence:** `docs/qa/screenshots/business-settings-cannot-save.png`.

## 3. Other bugs

| #      | Severity | Owner    | Where                                                       | Problem                                                                                                                                                                                                                                                                                                                    | Evidence / fix                                                           |
| ------ | -------- | -------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| BUG-11 | Medium   | FE       | `packages/api-client/src/real/settings.ts:168` `roleCode()` | Creating a role whose name contains digits (e.g. "Cashier 2") fails: `code must be UPPER-CASE letters and underscores only`. The mapper keeps `0-9`, but the backend pattern is `^[A-Z_]+$` with max length 20, and the length isn't capped either.                                                                        | Strip digits (or map them to letters), cap at 20, and handle duplicates. |
| BUG-12 | Medium   | BE (+FE) | `GET /reports/locations` → `dailySeries[].day`              | Days come back as a JS `Date.toString()` string (`"Tue Nov 10 2026 00:00:00 GMT+0000 (…)"`) instead of ISO. The mapper's `.slice(0,10)` (`real/reports.ts:182`) produces "Tue Nov 10", which renders as **Invalid Date** in the Location Sales report. `/reports/sales` correctly returns ISO.                             | BE: return ISO dates. FE: parse with `new Date()` defensively.           |
| BUG-13 | Medium   | BE       | `GET /tables` → `orders[].itemCount` / `unsent`             | Always `0`, even with lines and unsent items. The Tables screen and **Held sales** list show "0 items".                                                                                                                                                                                                                    | Screenshot from the hold flow (Held sales: "MAIN-000020 · 0 items").     |
| BUG-14 | Medium   | BE       | `GET /orders`, `GET /orders/{id}`                           | The denormalised report columns `subtotalAmount`, `taxAmount`, `serviceChargeAmount` and `discountTotalAmount` are `0` on new orders, while `totals.*` is correct. Any report that reads those columns will under-report tax and service.                                                                                  | Order `MAIN-000010`: `totals.tax=3020`, `taxAmount=0`.                   |
| BUG-15 | Low      | BE       | `POST /orders/{id}/release`                                 | Returns 201 for an **unpaid** order and leaves it OPEN. It should reject with a clear 409 so the UI can say why.                                                                                                                                                                                                           | —                                                                        |
| BUG-16 | Medium   | FE       | POS Payment dialog                                          | When the save before payment fails (BUG-01), the cashier sees **no error** and the dialog stays open. A failed write must show the API error.                                                                                                                                                                              | `resumed-sale-payment-stuck.png`                                         |
| BUG-17 | Low      | FE       | `real/catalog.ts:56` `stockLevels()` (used by the POS)      | Every POS load calls `GET /inventory` even for roles without `inventory.view` (waiter), which logs a 403 in the backend each time. The error is swallowed, so there's no visible effect.                                                                                                                                   | Skip the call unless the user has `inventory.view`.                      |
| BUG-18 | Low      | FE       | `real/catalog.ts:182`                                       | `locationProducts.update` turns `stationId: null` into `undefined`, so a product **can't be un-routed** from a kitchen station.                                                                                                                                                                                            | Send `null` (check that the backend DTO accepts it).                     |
| BUG-19 | Low      | FE       | `real/reports.ts:93, 178-179, 299-302`                      | Discounts and refunds are hard-coded to `0` in the sales, location and product reports. After real returns, the reports still show "Refunds LKR 0.00", which is misleading.                                                                                                                                                | Hide the columns in real mode, or ask the backend for the figures.       |
| BUG-20 | Low      | BE seed  | `/me` for `rider@pilot.demo`                                | The rider's tenant user has `employeeId: null`, but riders are assigned by **employee** id (`emp_06`). "My deliveries" can't match the logged-in rider to their deliveries.                                                                                                                                                | Link `usr_rider` → `emp_06` in the seed.                                 |
| BUG-22 | High     | FE       | `real/orders.ts` `orders.resume`                            | **Fixed.** Continue Sale and Cash Pay on a table order (classic Current Sales, and opening a table in the modern POS) called `POST /resume`, which the backend allows only for HELD orders, so every open table showed "This was changed by someone else" (409). Resume now reads an OPEN order without calling `/resume`. | Unit test in `real-api.test.ts`; checked live on MAIN-000021 (T3).       |
| BUG-23 | Low      | FE       | `locales/*/common.json` `errors.CONFLICT`                   | Every 409 shows "This was changed by someone else. Refresh and try again.", even for business-rule conflicts (`INVALID_STATUS`, `RIDER_REQUIRED`), which misleads the cashier.                                                                                                                                             | Show the backend message, or map `details.reason`.                       |
| BUG-21 | Low      | Docs     | `backend-doc/19-seed-data.md`                               | The doc doesn't match the deployed seed: ids `loc_01MAIN`, `usr_01` and `rol_T1_*` are actually `loc_MAIN`, `usr_owner` and `rol_*_T1`; names differ; `rep@pilot.demo` doesn't exist. The existing mock e2e fixtures hard-code the doc ids.                                                                                | Update the doc, or keep the e2e suites mock-only.                        |

To confirm: a **10% service charge is added to RETAIL/TAKEAWAY orders** at Main (`serviceChargeBps:1000`, and every product row has `serviceCharge:true`). The seed doc says this is intended ("true at Main even for takeaway"). Please confirm with the business owner.

## 4. Deployment / environment blockers

1. **CORS + mixed content.** The backend only allows the origin `https://aira-pos-fe.janaksan-jana.workers.dev` (`Access-Control-Allow-Credentials: true`). That page is **HTTPS** and the API is **HTTP**, so browsers block every call as mixed content. The deployed Cloudflare build can't reach this server. **Fix:** put the API behind HTTPS (domain + TLS on nginx), or proxy `/api` through the Worker.
2. **Refresh cookie `rbp_rt` is `SameSite=Strict; Path=/api/v1/auth`.** Cross-site (workers.dev → EC2), the browser will never send it, so the session ends when the 15-minute access token expires. **Fix:** serve the API from the same site as the FE (Worker proxy or a sub-domain of the same registrable domain), or use `SameSite=None; Secure` (needs HTTPS).
3. **Local dev works** through the Vite proxy (same origin; the cookie domain is rewritten). This is what all the tests above used.

## 5. What the frontend is missing (backend ready, UI not wired)

| Backend endpoint (works)                                                          | Frontend today                                               | Effect                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /pos-config/charge-types/{loc}`, `PUT …/{code}` (returns SERVICE, DELIVERY…) | `pos.chargeTypes` returns `[]` (BE-GAP B3)                   | **Charges hidden** on the POS; Settings → Charges stays release 2                                                                                                                                             |
| `GET/POST /pos-config/promotions` (returns LOYALTY100, HAPPYHOUR…)                | `pos.promotions` returns `[]`                                | **Promotions/discounts hidden**                                                                                                                                                                               |
| `POST /pos-config/adjustments`, `…/{id}/void`                                     | `unsupported('Discounts and charges')`                       | No discounts or charges on orders. The create/update order DTOs still have no `adjustmentIds`, so the backend must say how adjustments attach to an order. Ticket: `done/BACKEND_TICKET_SALE_ADJUSTMENTS.md`. |
| `PATCH /kots/{id}/items/{itemId}/disposition`                                     | ✅ Wired 2026-11-30 (A-398)                                  | The kitchen corrects a cancelled item's disposition                                                                                                                                                           |
| `POST /tables/{locationId}`, `PATCH /tables/{loc}/{id}`                           | ✅ Wired 2026-11-30 (A-399)                                  | Tables → Add table / Edit tables                                                                                                                                                                              |
| `GET /pos-config/drawer-events`                                                   | ✅ Wired 2026-11-30 (A-401)                                  | Reports → Drawer opens (REP-008)                                                                                                                                                                              |
| `POST /pos-config/promotions`                                                     | ✅ Wired 2026-11-30 (A-400)                                  | Settings → Charges → Promotions                                                                                                                                                                               |
| `GET /inventory/{productId}`                                                      | Derived from the list (and the endpoint 500s anyway, BUG-05) | —                                                                                                                                                                                                             |

Still stubbed with **no backend endpoint**: return receipts and return printing, price matrix and bulk price edit, quick-pad per-device reset, device pairing codes, deleting stations and roles, reading a single user or shift, deactivating employees, attendance, roster, food allowance, the staff report, stock transfers, adding new products to a saved order, and changing the customer on a saved order. Phase-2 groups stay hidden (`VITE_RELEASE` defaults to 1): purchasing, recipes, production and wholesale.

## 6. Changes made in this branch

- `apps/web/.env`: real mode; proxies `/api` to the EC2 server.
- `apps/web/.env.example`: documents `VITE_API_PROXY_TARGET` with the EC2 URL.
- `apps/web/vite.config.ts`: the proxy target is read from `.env` (the shell still wins), with a cookie domain rewrite. Unit tests are pinned to mock mode, so `.env` can't switch `vitest` to real.
- `packages/api-client/live/*` + `vitest.live.config.ts`: the live API suite. `pnpm --filter @rbp/api-client test:live` with `LIVE_API_URL=…`; it skips when the variable is unset.
- `apps/web/playwright.live.config.ts` + `apps/web/e2e/live/*`: the live browser suite (`pnpm --filter @rbp/web e2e:live`).
- Output goes to `qa/` (gitignored): `live-results.json` (every step and HTTP call, with request/response bodies), `e2e/findings.jsonl`, `e2e/report/`, and `e2e/shots/`.

## 7. Re-running

```bash
# API layer (≈2 min) — creates QA-* data on the target
LIVE_API_URL=http://ec2-54-235-158-156.compute-1.amazonaws.com:8080 pnpm --filter @rbp/api-client test:live

# Browser layer (≈10 min) — uses apps/web/.env for the proxy target
pnpm --filter @rbp/web e2e:live
```

Overrides: `LIVE_PASSWORD`, `LIVE_LOCATION` (default `loc_MAIN`), `LIVE_DEVICE`, `LIVE_MANAGER_PIN` (2222).

Known suite caveats:

- The `kitchen → /pos` "denied" check is a false positive: the full-screen layout has no `<main>`, but the page correctly shows "Access denied".
- `pnpm --filter @rbp/web test` has one failure that also happens without these changes: `REP-007 staff` in `mocks/handlers/reports.test.ts` depends on the date.
