# RBP Platform: project status report

_Snapshot 2026-12-01. Frontend `feat/api-integration` @ `7dd459d` plus 67 uncommitted files. Backend `pos_backend` @ `f866801` (2026-11-29). Live server: EC2 ap-southeast-1 (Dev tenant tests only; Pilot is production)._

## 1. Summary

- **Frontend.** Every planned screen is built: 62 nav screens, 102 pages, about 59k lines, and all of it works in mock mode in three languages (en/ta/si) and both UI modes (modern and classic).
- **Backend Phase 1 (POS core).** The 124 backend routes cover almost all of the Phase-1 spec, and all 11 tickets raised up to 2026-11-28 are fixed. 38 screens run on the real API.
- **Release 2 (24 screens).** Purchasing, recipes, bakery production, wholesale, transfers, price matrix, attendance/roster/allowance and the staff report have **no backend**. They run on demo data under a "Needs API" badge.
- **POS** is usable end to end on the real API. These money and stock correctness issues should **block calling POS "finished"**, especially because the Pilot tenant is live production:
  1. The `Idempotency-Key` header is ignored, so a retried request can create a second payment.
  2. Overpayment is accepted, change is not stored, and `amountPaid`/`amountDue` are stale.
  3. A void doesn't reverse cash or card payments, so the cash-up is short after every cash void (VOID ticket).
  4. Cash-shift expected cash is matched on `Order.deviceId`; `Payment.deviceId` is never set.
  5. A void is allowed after a return, so stock goes back twice.
  6. The stock check on sale (`assertCanSell`) is never called, so stock goes negative silently (spec D4).
  7. There is no HTTPS (plain :8080 behind the Cloudflare proxy).
- **Offline selling:** plan only (`docs/OFFLINE_PLAN.md`); nothing built.
- **Recommendation:** two short POS sprints before any Release-2 backend work. The backend fixes money integrity while the frontend closes its POS gaps. Then automate the 19 go-live acceptance flows against the live API.

## 2. Full planned feature set

Source: `SOURCES/07_Source` customer requirements §34–35, `backend-doc/phase-1/00-README.md` and `13-acceptance-and-golive.md`.

| Area                      | Planned features                                                                                                                                                           | Phase                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Foundation                | Multi-tenant SaaS, multi-location, devices, users, employee PIN, roles/permissions, feature entitlements, audit log, responsive PWA, 3 languages                           | Phase 1                                                    |
| Catalog                   | Products, multi-level categories, per-location availability/price, per-order-type prices, Quick Pad designer, kitchen stations                                             | Phase 1 (price matrix listed in P1)                        |
| Retail and restaurant POS | Sale, search/scan, customer, discounts/charges/price change with PIN, payment methods, receipts, hold/resume, phone orders, returns, cancel/void with reasons, cash drawer | Phase 1                                                    |
| Restaurant                | Tables and areas, shared tables, transfer, dine-in/takeaway/delivery, KOT and kitchen printing, kitchen board, resale queue                                                | Phase 1                                                    |
| Delivery                  | Delivery board, rider assignment, collect on delivery                                                                                                                      | Phase 1 (tracking and notifications later)                 |
| Customers                 | Customers, credit sales, ledger, receive payment                                                                                                                           | Phase 1                                                    |
| Inventory                 | Stock ledger, adjustments, low stock, movements                                                                                                                            | Phase 1; transfers later                                   |
| Staff                     | Employees, cash shifts, staff meals                                                                                                                                        | Phase 1; attendance, roster, food allowance, payroll later |
| Reports                   | Dashboard, sales, product, location, stock, voids, audit, drawer                                                                                                           | Phase 1; staff report and advanced reporting later         |
| Settings                  | Business, locations, users, roles, devices, payments, charges, printers, languages, features                                                                               | Phase 1                                                    |
| Purchasing                | Suppliers, purchase orders, goods receiving                                                                                                                                | Release 2                                                  |
| Recipes                   | Ingredients, recipes, portions, prepared items                                                                                                                             | Release 2                                                  |
| Bakery production         | Plans, batches, finished goods, wastage, formulas                                                                                                                          | Release 2                                                  |
| Wholesale / field sales   | External shops, routes, field invoices, collections, returns, wholesale prices                                                                                             | Release 2                                                  |
| Platform admin / SaaS     | Tenant provisioning, plans/limits, support sessions, announcements, billing, admin accounts                                                                                | SaaS stage (frontend built on mock)                        |
| Offline till              | Offline sale, outbox sync, offline PIN                                                                                                                                     | Planned (OFFLINE_PLAN)                                     |
| Future (no build)         | Payroll, fingerprint attendance, forecasting, accounting integration, SSO, white label                                                                                     | Later                                                      |

Phase-1 go-live definition (`13-acceptance-and-golive.md`):

- 123 endpoints;
- 19 automated acceptance flows;
- one transaction per write, with audit and stock entries;
- the frontend in real mode passes smoke and Playwright;
- day-end reconciliation: cash shift = sales report = stock ledger.

Note: `SOURCES/02_Prototype/10_CLIENT_APPROVAL_LOG.md` is still blank, so no module sign-off is recorded.

## 3. Status by module

"FE" = frontend built; "BE" = backend connection in real mode.

| Module                                           | FE           | BE                             | Main gaps                                                                                                                                  |
| ------------------------------------------------ | ------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **POS (sale, payment, hold, returns, voids)**    | ✅ ~95%      | ✅ real, with workarounds      | See §4 (the priority)                                                                                                                      |
| **Restaurant (tables, KOT, kitchen board)**      | ✅           | ✅ real                        | Resale queue, kitchen-food-stock ticket, table delete                                                                                      |
| **Delivery**                                     | ✅           | ✅ real (B17 two-step collect) | Recheck riders (B8)                                                                                                                        |
| **Customers / credit**                           | ✅           | ✅ real                        | Ledger and totals worked out client-side; no credit-limit check                                                                            |
| Catalog                                          | ✅           | Partial                        | Price matrix missing; order-type price write not wired; category deactivate; Quick Pad reset                                               |
| Inventory                                        | ✅           | Partial                        | Transfers on demo data; stock report has only in/out; no stock check on sale                                                               |
| Staff                                            | ✅           | Partial                        | Employees, cash shifts and meals are real. Attendance, roster and allowance are on demo data. Employee deactivate is unsupported           |
| Reports / dashboard                              | ✅           | Partial                        | Refunds/discounts show 0; no cashier breakdown; voids report shape wrong; dashboard KOT/hourly/low-stock show 0; staff report on demo data |
| Settings                                         | ✅           | ✅ real                        | Role delete, device new code, station delete                                                                                               |
| Purchasing                                       | ✅ ~90%      | ❌ demo                        | 15 endpoints; no schema                                                                                                                    |
| Recipes                                          | ✅ ~90%      | ❌ demo                        | about 9 endpoints, plus prepared items                                                                                                     |
| Bakery production                                | ✅ ~90%      | ❌ demo                        | 18 endpoints                                                                                                                               |
| Wholesale                                        | ✅ ~90%      | ❌ demo                        | 21 endpoints                                                                                                                               |
| Stock transfers                                  | ✅           | ❌ demo                        | 5 endpoints                                                                                                                                |
| Platform admin                                   | ✅ ~80%      | ❌ mostly mock                 | Backend has only list/create/copy tenant; about 40 endpoints (BACKEND_TICKET_ADMIN)                                                        |
| Offline                                          | ❌ plan only | ❌                             | Idempotency, client ids, sync endpoints                                                                                                    |
| Guide, design system, UI modes, customer display | ✅           | n/a / real settings            | none                                                                                                                                       |

## 4. POS and POS-related modules (priority)

### 4.1 Done

Real backend, verified on the Dev tenant:

- Sale screen in both modes, Quick Pad, search/barcode, touch keyboard, local draft cart.
- Order types (dine-in, takeaway, delivery, phone orders) and per-order-type prices (read only).
- Discounts, charges, price change and promotions (create only), with manager PIN. Approval, reason and PIN are on one screen.
- Payment (cash/card/bank transfer/credit) with a double-tap guard. Takeaway/delivery KOT is created on payment. The kitchen-before-pay rule applies.
- Receipt (80 mm browser print, PAID stamp, header tagline/location), bill print, KOT print prompt.
- Hold/resume with the held time kept. Unpaid/saved orders. Classic Current Sales with wait times and kitchen status.
- Cancel item/order with food disposition. Return (refund to original method, worked out on the frontend).
- Void with PIN and reason. Voids are blocked after returns and on earlier days (frontend check).
- Tables: grid, shared tables, transfer, add/edit tables (uncommitted). Kitchen board with 5 s polling, start/ready/complete, disposition change.
- Delivery board, assign rider, collect on delivery.
- Customer at POS, credit sale, receive payment on account.
- Cash drawer open; cash shifts (open, in/out, close); staff meals; drawer report (uncommitted).
- Customer display (second window, same machine).
- Classic Tools (bills, returns, orders, meals, reports, calculator) and Classic Reports.

### 4.2 Not done / partial

| #   | Item                                                                                                                                                                                            | Who           | Notes                                                                                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------- |
| P1  | Duplicate payments on retry (`Idempotency-Key` ignored)                                                                                                                                         | BE            | The `IdempotencyKey` model exists but nothing uses it                                     |
| P2  | Overpayment accepted; `changeAmount` not stored; `amountPaid`/`amountDue` stale                                                                                                                 | BE            | Seen on MAIN-000269                                                                       |
| P3  | A void doesn't reverse cash/card payments; void allowed after returns; same-day check in UTC                                                                                                    | BE            | BACKEND_TICKET_VOID (open). FE then shows reversed payments and maps `ORDER_HAS_RETURNS`  |
| P4  | Cash-shift expected cash is wrong: matched on `Order.deviceId`, `Payment.deviceId` never set, voided cash counted. No live figures while a shift is open (B15). Cash in/out has no audit or PIN | BE            | Cash shift must reconcile at day end (go-live definition)                                 |
| P5  | No X/Z (day-end) report; POS doesn't require an open shift                                                                                                                                      | BE + FE       | No endpoint, no screen                                                                    |
| P6  | Drawer open recorded as the logged-in user, not the approver                                                                                                                                    | FE            | Backend now accepts `verificationId` for `pos.drawer.open`; FE must send it (B7)          |
| P7  | Split / multi-tender payment screen                                                                                                                                                             | FE            | Backend already accepts several payments (A-221)                                          |
| P8  | Return receipt and return printing                                                                                                                                                              | BE + FE       | `GET /orders/:id/returns/:rid/receipt`; capability `returnReceipt`                        |
| P9  | Server receipt payload and audited reprint                                                                                                                                                      | BE            | Frontend builds the receipt (B13). `POST /receipt` only increments a counter              |
| P10 | Resale queue / food taken back from the kitchen                                                                                                                                                 | BE + FE       | BACKEND_TICKET_KITCHEN_FOOD_STOCK (open). FE: "Who ate it?" picker, Track-stock switch    |
| P11 | Empty order cancel without second PIN                                                                                                                                                           | BE            | Ticket open; FE fallback already shipped                                                  |
| P12 | Kitchen-screen switch and wait times as real tenant fields                                                                                                                                      | BE            | Ticket open (Low); FE stores them in the `customerDisplay` JSON                           |
| P13 | Order-type prices: write in real mode                                                                                                                                                           | FE            | Server is ready; adapter doesn't send `orderTypePricesMinor`; Pricing screen is release 2 |
| P14 | Price matrix `GET/PUT /price-matrix`                                                                                                                                                            | BE            | In the Phase-1 spec, not built                                                            |
| P15 | Reports: refunds/discounts show 0, no cashier breakdown, wrong `/reports/voids` shape, dashboard KOT/hourly/low-stock 0                                                                         | BE + FE       | FE voids report also uses UTC date bounds                                                 |
| P16 | Order search on the server (B18); returns in `GET /orders/:id`; change customer on a saved order; move an empty table                                                                           | BE            | FE reads the newest 500 orders and filters                                                |
| P17 | Stock check on sale (`assertCanSell` unused)                                                                                                                                                    | BE + decision | Client decision: block or warn on negative stock                                          |
| P18 | Duplicate `POST /orders/:id/bill` route; the winning one has no permission/audit; `printReceipt` has no permission                                                                              | BE            | Security / audit                                                                          |
| P19 | Tables: duplicate name → 500, no delete, no `sortOrder`; PATCH body unvalidated; location not checked                                                                                           | BE            |                                                                                           |
| P20 | `GET /kots?orderId=` (B21)                                                                                                                                                                      | BE            | FE filters every ticket at the location                                                   |
| P21 | HTTPS on 443                                                                                                                                                                                    | BE / infra    | Ticket open                                                                               |
| P22 | `stationId:null` dropped on location product (BUG-18)                                                                                                                                           | FE            | `real/catalog.ts:197`                                                                     |
| P23 | Credit-limit check on credit sales                                                                                                                                                              | FE (+BE rule) | Not found anywhere                                                                        |
| P24 | Promotion edit/delete; charge-type PUT needs the full row                                                                                                                                       | BE            |                                                                                           |
| P25 | Quick Pad layout fields (shade, columns, tap-adds-more, item colours)                                                                                                                           | BE            | Stored in the `categoryColors` JSON for now                                               |
| P26 | Offline till                                                                                                                                                                                    | BE + FE       | OFFLINE_PLAN phases 0–5; 7 client questions open                                          |

### 4.3 Backend needs for POS (API list)

Fixes to existing endpoints:

- `POST /orders/:id/payments`: honour `Idempotency-Key`; reject or record overpayment as change; keep `totals.amountPaid/amountDue`; set `Payment.deviceId`.
- `POST /orders/:id/void`:
  - mark CASH/CARD payments REFUNDED or add REFUND rows;
  - return them in `payments[].status`;
  - 409 `ORDER_HAS_RETURNS`;
  - same-day check in the tenant time zone.
- `POST /orders/:id/cancel`: verification and reason optional for empty orders (`ALL_ITEMS_REMOVED`).
- `/staff/cash-shifts`: expected cash from payments (by payment device, excluding voided); events and live expected cash on an open shift; `GET /staff/cash-shifts/:id`; audit and PIN on cash in/out.
- `GET /orders`: `search` filter; tenant-TZ `from/to`. `GET /orders/:id`: include returns.
- `PUT /orders/:id/lines`: allow changing the customer.
- `POST /orders/:id/bill`: remove the duplicate route; permission and audit on bill/receipt.
- `POST /orders` and `PUT /orders/:id/lines`: call `assertCanSell` (or the agreed warn rule).
- `GET /kots`: add the `orderId` filter.
- `POST /tables/:loc`: 409 on duplicate name; validate PATCH; check the location belongs to the tenant.
- `/reports/sales|products|locations`: refunds, discounts, byCashier, channels. `/reports/voids`: spec shape (cancelled + voided orders, removed items, refunds).
- `/dashboard/summary`: pendingKots, lowStock, hourly.
- `PATCH /kots/:id/items/:itemId/disposition`: re-post stock, audit `kot.item.disposition`, 409 `PREPARED_ITEM_USED`. Cancel DTOs: `staffMealEmployeeId` that creates a real `StaffMeal`.
- `Tenant.kitchenScreen`, `Tenant.waitTimes` on `/settings/business` and `/me`.
- `Cache-Control: no-store` on all API responses; HTTPS.

New endpoints:

- `GET /orders/:id/receipt` (payload) and `GET /orders/:id/returns/:returnId/receipt`
- `GET /staff/cash-shifts/:id/report` (X report while open, Z on close), or a day-end summary
- `GET /prepared-items`, `POST /prepared-items`, `POST /prepared-items/:id/dispose`, used on send-to-kitchen and pay
- `GET /price-matrix`, `PUT /price-matrix`
- `PATCH` and `DELETE` on `/pos-config/promotions/:id`; `DELETE /tables/:loc/:id` (or deactivate)
- `DELETE /catalog/quick-pad/:loc?deviceId=`, `DELETE /settings/stations/:id`, `DELETE /settings/roles/:id`, `POST /settings/devices/:id/code`
- `ORIGINAL` refund method (B16); single-call collect-on-delivery (B17), optional
- Offline prerequisites: client-generated order ids, `soldAt/paidAt`, per-device number series, `/sync/snapshot`, `/sync/changes`

### 4.4 Frontend needs for POS

1. Review and commit the uncommitted work (67 files): calculator, removed food/dispositions, drawer report, table setup, promotions, charges rework, PAID stamp, error refs/version header/page size, two new tickets.
2. Send `verificationId` on drawer open (P6).
3. Write order-type prices in real mode (P13) from the Location products form, with PIN for price cuts.
4. Fix BUG-18 `stationId:null`; voids report date bounds in tenant time zone.
5. Retest the BE-GAP workarounds the local backend may already fix: B8 riders, B9 BigInt, B10 audit filters, B11 inventory filters, B20 Quick Pad read-back. Remove the ones that pass.
6. Split / multi-tender payment UI (P7).
7. Open-shift requirement on POS (per-tenant setting) and an X/Z report screen once the backend endpoint exists (P5).
8. Credit-limit check on credit sales (P23).
9. When backend tickets ship:
   - VOID: show reversed payments; message for `ORDER_HAS_RETURNS`.
   - KITCHEN_FOOD_STOCK: "Who ate it?" picker, Track-stock switch, drop the B21 filter, turn on `resaleQueue`, move `preparedItems` off demo data.
   - Return receipt: remove the gate.
   - Reports: remove the hard-coded zeros.
10. Tests:
    - Playwright for Classic mode, Current Sales, Orders (SAL-001), customer display, drawer report, table setup, promotions, removed food.
    - Extend `e2e/live/flows.live.ts` toward the 19 acceptance flows (Dev tenant T003 only).
11. Docs hygiene:
    - mark stale rows in `API_INTEGRATION_REPORT.md` (§5 rows 105–107, line 114);
    - A-332 duplicate id and stale text; missing A-383;
    - dead references to `BACKEND_ISSUES.md`, `BACKEND_BUGS_2026-11-18.md`, `BACKEND_TICKET_ADD_ORDER_LINES.md`;
    - unused `saleAdjustments` entries in `integration.ts`;
    - add a BE-GAP registry (B1–B21 with status).
12. Check E2E Chrome findings F-04/F-05 (Tamil/Sinhala overflow in classic, CASH below the fold at 1024×768).

### 4.5 Phase-1 acceptance flows: current state

| #   | Flow                             | State                                                                                    |
| --- | -------------------------------- | ---------------------------------------------------------------------------------------- |
| 1   | Sign-in and PIN                  | ✅                                                                                       |
| 2   | Retail sale                      | ⚠️ works; P1/P2 risks                                                                    |
| 3   | Discounts with manager PIN       | ✅ (2026-11-28)                                                                          |
| 4   | Held sale                        | ✅                                                                                       |
| 5   | Credit sale and customer payment | ⚠️ no credit-limit check                                                                 |
| 6   | Cancel and void                  | ⚠️ VOID and empty-cancel tickets                                                         |
| 7   | Return                           | ⚠️ no return receipt; refunds missing in reports                                         |
| 8   | Dine-in and shared tables        | ✅ (minor table gaps)                                                                    |
| 9   | KOT                              | ✅ (pay-first dine-in, kitchen-before-pay off: no KOT, parked)                           |
| 10  | Resale queue                     | ❌ backend missing                                                                       |
| 11  | Takeaway                         | ✅                                                                                       |
| 12  | Delivery                         | ✅ (recheck riders)                                                                      |
| 13  | Cash shift                       | ⚠️ P4/P5                                                                                 |
| 14  | Staff meal                       | ✅ (from kitchen cancel: ticket)                                                         |
| 15  | Stock adjustment                 | ✅                                                                                       |
| 16  | Reports                          | ⚠️ P15                                                                                   |
| 17  | Catalog                          | ⚠️ price matrix                                                                          |
| 18  | Settings                         | ⚠️ role/station delete, device code                                                      |
| 19  | Access gates                     | ⚠️ F-11: cashier can read `/employees`, `/inventory/adjustments`, `/dashboard/locations` |

Day-end reconciliation (cash shift = sales report = stock ledger) **cannot pass today** because of P3, P4, P15 and P17.

## 5. Non-POS: backend API needs (Release 2 and later)

- **Stock transfers (5):** `/stock-transfers` GET/POST, GET :id, POST :id/receive, POST :id/cancel
- **Purchasing (15):** `/suppliers` (CRUD + activate/deactivate), `/purchase-orders` (CRUD, place, cancel, receipts), `/goods-receipts`
- **Recipes (~9):** `/ingredients`, `/recipes` (GET, PUT :productId), `GET /recipe-planning`, plus prepared items (§4.3)
- **Production (18):** `/production/summary|formulas|materials|plans|batches|finished-goods|wastage`
- **Wholesale (21):** `/wholesale/routes|shops|products|invoices|prices|collections|returns`
- **Staff (6):** `/staff/attendance` (+history, clock), `/staff/roster` GET/PUT, `/staff/allowance`; `GET /reports/staff`; employee `isActive`
- **Catalog/settings:** category `isActive`; per-station product count
- **Platform admin (~40):** tenant detail/status/features/limits/usage/locations, tenant users and sessions, devices, support session, announcements (+`/me/announcements`), plans/subscriptions/invoices, admin auth/accounts/audit (BACKEND_TICKET_ADMIN)

None of these modules has database tables yet (`prisma/schema.prisma`).

## 6. Next implementation plan

**Sprint 1 (week 1): POS money integrity and frontend quick wins** (backend and frontend in parallel)

- BE:
  - idempotency on payments and order create;
  - overpayment/change; `amountPaid/amountDue`;
  - VOID ticket;
  - cash-shift expected cash by payment device;
  - void after return;
  - duplicate bill route and permissions;
  - HTTPS.
- FE:
  - commit the WIP;
  - drawer `verificationId`;
  - order-type price write;
  - BUG-18; voids-report time zone;
  - retest and remove stale BE-GAPs;
  - docs hygiene and BE-GAP registry.

**Sprint 2 (week 2–3): finish POS features**

- BE:
  - X/Z shift report;
  - return receipt + receipt payload;
  - EMPTY_ORDER_CANCEL;
  - `GET /kots?orderId=`;
  - report refunds/discounts/cashier, voids report shape, dashboard counts;
  - order search;
  - table fixes;
  - price matrix;
  - stock-on-sale rule (after the client decides).
- FE:
  - split payment;
  - open-shift requirement + X/Z screen;
  - credit-limit check;
  - return receipt;
  - wire each backend fix and remove its workaround.

**Sprint 3 (week 3–4): kitchen food stock and go-live hardening**

- BE: KITCHEN_FOOD_STOCK (disposition re-post, StaffMeal, trackStock, prepared-items); KITCHEN_SCREEN fields; `Cache-Control`; F-11 permission leaks.
- FE: resale queue on the real API; "Who ate it?"; Track-stock switch.
- Both:
  - automate the 19 acceptance flows in the live Playwright suite (Dev tenant);
  - day-end reconciliation test;
  - Classic-mode e2e;
  - client UAT and sign-off (fill the approval log).

**Then: offline till (after the client answers OFFLINE_PLAN §8)**

- Phase 0 (idempotency) is already done in Sprint 1.
- Then client ULIDs and times, shared pricing package, IndexedDB + sync endpoints, offline sale engine, offline PIN.

**Then: Release 2 backend, in this order**

1. Stock transfers + price matrix (small, POS-adjacent)
2. Attendance/roster/allowance + staff report
3. Purchasing
4. Recipes (builds on prepared items)
5. Bakery production
6. Wholesale
7. Platform admin and billing (SaaS stage)

The frontend for these is already built, so each one is mostly backend work plus a real/ adapter, then removing it from `withDemoModules` and `SCREEN_ENDPOINTS` and dropping `release: 2`.

## 7. Suggestions

1. **Treat money correctness as a go-live blocker.** The Pilot tenant is production, so P1–P4 affect real cash-ups now. Fix them before adding features.
2. **Freeze new POS features** (beyond §6) until day-end reconciliation passes automatically.
3. **One status registry.** BE-GAP tags (B1–B21) have no index, some tickets have no status, and QA docs reference files that don't exist. Keep one table: ticket, BE status, FE status, workaround to remove.
4. **Retest the deployed server against the local backend.** Several frontend workarounds (B8–B11) look unneeded given the local backend code. Confirm on the Dev tenant and delete them; this simplifies the adapter.
5. **Decisions the client must make:** negative stock (block or warn), whether an open shift is required to sell, split payment, credit limits, offline scope (§8 questions), and module sign-off (the approval log is blank).
6. **Backend testing.** The spec asks for every acceptance flow to be automated on the backend. Ask the backend team for the test report alongside each ticket fix.
7. **Keep Release-2 screens on demo data** with the badge, and don't spend more frontend time there until their APIs exist.

## 8. Numbers

- **Frontend:** 27 feature folders, 102 pages, about 59k lines of feature code, 3 locales, and about 38 feature unit-test files plus package and mock tests. POS is the largest folder (11.6k lines).
- **Backend:** 14 controllers and 124 routes, with no DELETE routes. Phase-1 spec: 123 endpoints.
- **QA:**
  - 2026-11-10: 145/160 API steps passed.
  - 2026-11-28 retest: all 11 tickets raised up to then fixed.
  - Open tickets: VOID, KITCHEN_FOOD_STOCK, EMPTY_ORDER_CANCEL, KITCHEN_SCREEN, HTTPS, ADMIN.
