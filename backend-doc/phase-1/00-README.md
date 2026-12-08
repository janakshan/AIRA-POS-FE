# AIRA POS — Phase 1 Backend Spec (Core POS go-live)

> Phase 1 subset of `../00-README.md` … `../21-frontend-integration-checklist.md` (edition 2026-10-19). The full doc wins on any contradiction until Phase 1 is frozen.

This folder is **everything the backend team needs to build Phase 1** — the backend that lets a customer go live and sell with AIRA POS. It is self-contained: hand these files (and only these) to Claude Code. The full spec in `../` stays the long-term reference for later phases.

---

## 1. Goal

A shop or restaurant can run a full trading day on the real backend:

- sign in on a registered till, pick a location, verify staff by PIN;
- sell at the counter (retail), dine-in on tables (shared tables too), takeaway and delivery;
- send food to the kitchen and run the KOT board;
- take cash / card / bank transfer / customer credit, print receipts and bills;
- cancel items, cancel or void orders, take returns — with manager PIN + reason and a full audit trail;
- keep stock correct on every sale, void, return, staff meal and adjustment;
- open and close cash shifts, record drawer events and staff meals;
- see the day in the dashboard and sales reports;
- manage the business, locations, users, roles, devices, payments, charges, printers, stations and languages.

The FE already does all of this against its in-browser mock. Phase 1 is done when it does the same against the backend (see `13-acceptance-and-golive.md`).

---

## 2. Scope

### In Phase 1

| Area                                                                                                         | Phase 1 file                    | From full doc                         |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------- | ------------------------------------- |
| Architecture, conventions, errors, money, numbering, polling                                                 | `01-foundation.md`              | 01                                    |
| Auth, `/me` (incl. preferences), devices, employee PIN, roles/permissions, sensitive actions, audit, reasons | `02-identity-access-audit.md`   | 02, 03, 04                            |
| Catalog, Quick Pad, stations, POS settings, charges, payment methods, promotions, adjustments, drawer events | `03-catalog-and-pos-config.md`  | 05, 06                                |
| Orders, totals, payments, held sales, cancel / void, returns, receipts                                       | `04-orders-and-sales.md`        | 07                                    |
| Tables (incl. shared tables), transfer, send to kitchen, KOT board, bill, delivery                           | `05-restaurant-kot-delivery.md` | 08, 09                                |
| Customers, credit sales, ledger, customer payments                                                           | `06-customers-credit.md`        | 10                                    |
| Stock ledger, stock levels, adjustments, `StockService`, prepared-items resale queue                         | `07-stock-ledger.md`            | 11 (subset), 13 (prepared items only) |
| Employees, cash shifts, staff meals                                                                          | `08-staff-shifts-meals.md`      | 16 (subset)                           |
| Dashboard, sales / product / void / location / stock reports                                                 | `09-reports-dashboard.md`       | 17 (subset)                           |
| Settings (all groups) incl. screen style, palette, theme, shared tables, customer display                    | `10-settings.md`                | 18                                    |
| Phase 1 `schema.prisma`                                                                                      | `11-prisma-schema.md`           | 20 (subset)                           |
| Seed data                                                                                                    | `12-seed-data.md`               | 19 (subset)                           |
| Acceptance checklist, definition of done, FE switch-over, endpoint inventory                                 | `13-acceptance-and-golive.md`   | 21 + all acceptance tests             |
| FE source the docs cite: types, validation, utils, API client, mocks, assumptions                            | `fe-reference/`                 | FE repo snapshot (2026-10-19)         |

### Not in Phase 1

| Not built                                                           | Why it is safe                                             |
| ------------------------------------------------------------------- | ---------------------------------------------------------- |
| Purchasing (suppliers, POs, goods receipts) — 12                    | `PURCHASING` off; stock comes in via OPENING / adjustments |
| Recipes & ingredients — 13 (except the prepared-items resale queue) | `RECIPES` off; every product is sold from its own stock    |
| Bakery production — 14                                              | `BAKERY_PRODUCTION` off                                    |
| Wholesale / field sales / vans — 15                                 | `WHOLESALE`, `FIELD_SALES` off                             |
| Attendance, roster, food allowance — 16                             | `ATTENDANCE` off; HR screens for these are not built       |
| Stock transfers — 11                                                | Only one-location stock moves in Phase 1                   |
| Staff report — 17                                                   | Deferred with HR reporting                                 |
| Mock-only `/dev/*` routes                                           | Never built (replaced by the seed)                         |

The FE hides these screens because their features are off. Their endpoints are simply not built.

---

## 3. Decisions for Phase 1

| #   | Decision                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **Features on for Phase 1 tenants:** `POS_RETAIL`, `POS_RESTAURANT`, `KOT`, `TABLE_MANAGEMENT`, `DELIVERY`, `INVENTORY`, `HR`. Off: `PURCHASING`, `RECIPES`, `BAKERY_PRODUCTION`, `WHOLESALE`, `FIELD_SALES`, `ATTENDANCE`, `ADVANCED_REPORTING`.                                                 |
| D2  | `HR` stays on so employees and staff meals keep their existing `HR` gate (no FE change). Only employees, cash shifts and staff meals are built from the staff module.                                                                                                                             |
| D3  | **Stock without recipes.** Orders and staff meals use `StockService` (`assertCanSell`, `postSaleStock`, `postPreparedDisposition`, `reverseSaleStock`). There is never an active recipe: each sold line posts `SALE −qty` of the product itself. Recipes plug in later behind the same interface. |
| D4  | **Every sellable product needs stock.** On-hand 0 means it can't be sold, so the seed (and each new customer's onboarding) posts OPENING stock.                                                                                                                                                   |
| D5  | **RESALE stays.** Cancelling sent kitchen items as `RESALE` creates a `PreparedItem` (4-hour shelf life); the sale stock check uses available prepared plates first. Only `PreparedItem` / `PreparedItemUse` are built, not recipes.                                                              |
| D6  | Cash shifts never block selling. `Payment.deviceId` is stored for the expected-cash figure. A device with an open shift can't be moved or deactivated.                                                                                                                                            |
| D7  | **Shared tables** (business setting): several bills may be open on one dine-in table. No unique open-order-per-table index; when sharing is off, the one-bill rule is enforced with a table row lock.                                                                                             |
| D8  | Customer display: only the six on/off options are stored (business settings). Slides and the payment QR stay in each till's browser storage for now.                                                                                                                                              |
| D9  | **Cash shifts are reachable without attendance**: small FE change — the Shifts page is gated on `HR` and its Roster tab shows only with `ATTENDANCE` (P1-13 §3.2 row 7).                                                                                                                          |
| D10 | Screens whose feature is on but whose backend is not in Phase 1 — Inventory Transfers, Food Allowance, Staff Report — are **hidden in the FE** for Phase 1 (P1-13 §3.2 row 8). The prepared-items queue screen stays hidden (`RECIPES` off).                                                      |
| D11 | The demo seed has no Van location / rep login (wholesale is out). Acceptance figures that change because of that are listed in P1-12 §12 and win over the copied tests.                                                                                                                           |

All the decisions in `../00-README.md` (NestJS, PostgreSQL + Prisma, shared-DB multi-tenancy, JWT + rotating refresh cookie, raw JSON + fixed error envelope, integer minor units) apply unchanged.

---

## 4. Build order

1. **Foundation** — `01` (skeleton, error filter, pagination, money, numbering, Prisma), `11` (schema), `12` (seed).
2. **Identity & access** — `02`.
3. **Catalog, config & settings** — `03`, `10`.
4. **Stock core** — `07` (`StockService`, ledger, prepared items).
5. **Selling** — `06` (customers), `04` (orders), `05` (restaurant, KOT, delivery).
6. **Counter operations** — `08` (employees, cash shifts, staff meals).
7. **Insight** — `09`.
8. **Go-live** — `13` (acceptance run, FE switch-over, smoke test).

---

## 5. How to use these docs with Claude Code

1. Put this folder in the NestJS repo as `docs/backend-spec/` (optionally keep the full spec next to it as `docs/backend-spec-full/` for later phases). It includes **`fe-reference/`** — FE types, validation schemas, money/totals/phone utils, API client and the mock backend that the docs cite by path (see `fe-reference/README.md`). Nothing else from the FE repo is needed.
2. Backend `CLAUDE.md`:
   ```md
   - Spec lives in docs/backend-spec (Phase 1). 01-foundation.md is binding for every module.
   - Response shapes, paths, status codes and error codes must match the spec exactly — the FE depends on them.
   - Shared services: AuditService, SensitiveActionService, StockService, DocumentNumberService, TotalsService.
   - fe-reference/types and fe-reference/validation are the binding API types and request rules; port fe-reference/utils (money, pos-totals, phone) verbatim with their tests.
   - fe-reference/mocks is the behaviour reference when a doc is unclear (docs win on conflict).
   - Every write runs in one Prisma transaction including audit + stock movements.
   - Each module ships e2e tests covering the doc's "Acceptance tests" section.
   - Do not build anything listed under "Not in Phase 1".
   ```
3. Prompt per module, e.g.:
   > "Read docs/backend-spec/01, 02, 07 and 04-orders-and-sales.md. Implement the orders module exactly as specified, including DTOs, guards, services, and e2e tests for every acceptance test. Do not change the API shapes."
4. After each module, run its e2e tests, then point the FE at the backend (`VITE_API_MODE=real`) and exercise the screens.

---

## 6. Definition of done (summary — detail in `13`)

- Every endpoint in the `13` inventory is built and matches its doc (paths, shapes, status codes, error codes).
- Every acceptance test in files `02`–`10` passes as an e2e test against a seeded database.
- The FE runs the go-live smoke test in `13` against the backend with no mock and no FE change other than those listed in `13`.
- Stock, cash-shift totals and the day's sales report agree with each other after the smoke test.
