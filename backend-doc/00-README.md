# AIRA POS — Backend Integration Spec (NestJS)

This folder is the **complete contract** between the AIRA POS frontend (this repo) and the NestJS backend. It is written so the backend team can hand each file to **Claude Code** and generate the backend module by module.

The frontend already runs end-to-end against an in-browser mock API (MSW). Every endpoint, rule and error in these docs is taken from that mock (`fe-reference/mocks/`), the shared types (`fe-reference/types`), the validation schemas (`fe-reference/validation`) and the business decisions in `fe-reference/ASSUMPTIONS.md`. **When the real backend matches these docs, the FE switches over by changing two env vars** — see `21-frontend-integration-checklist.md`.

---

## Decisions

| Topic                     | Decision                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Framework                 | NestJS (TypeScript)                                                                                                                  |
| Database / ORM            | PostgreSQL + Prisma                                                                                                                  |
| Multi-tenancy             | Shared database, `tenantId` column on every tenant-owned table; tenant taken from the JWT only                                       |
| Auth                      | Short-lived JWT access token + rotating refresh token (httpOnly cookie). **The FE needs a small change for refresh** (see 02 and 21) |
| Response format           | Raw JSON resources (no success envelope); fixed error envelope `{ error: { code, message, requestId, details } }`                    |
| Money                     | Integer minor units + currency; rates in basis points; half-up rounding                                                              |
| Mock-only `/dev/*` routes | **Not implemented** by the backend (tenant switcher, impersonation, DB reset are mock dev tools). Replaced by `19-seed-data.md`      |

---

## Changelog

| Date       | Change                                                                                                                                                                         | Docs               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| 2026-10-15 | First edition                                                                                                                                                                  | all                |
| 2026-10-19 | **Shared tables** (several bills per dine-in table; `GET /tables` → `orders[]`; transfer `orderId`, `ORDER_REQUIRED`, `SAME_TABLE`; unique open-order-per-table index removed) | 01, 07, 08, 18, 20 |
| 2026-10-19 | **Business settings**: `palette`, `modernTheme`, `sharedTables`, `customerDisplay` (also on `/me.tenant`)                                                                      | 02, 18, 19, 20, 21 |
| 2026-10-19 | Staff-meal reason auto-picked (`STAFF_MEAL`); POS live-sync triggers                                                                                                           | 16, 01             |
| 2026-10-19 | **Phase 1 go-live spec** — the subset needed to start selling: see [`phase-1/`](phase-1/00-README.md)                                                                          | phase-1            |

---

## Files

| #   | File                                   | Contents                                                                                                                                                                                         |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 00  | `00-README.md`                         | This index                                                                                                                                                                                       |
| 01  | `01-architecture-and-conventions.md`   | Stack, project layout, headers & request context, tenancy, **error envelope + all error codes / conflict reasons**, pagination, money, IDs, numbering, transactions, polling, security, env vars |
| 02  | `02-auth-and-identity.md`              | Login / refresh / logout, `/me`, locations, devices, employees, **employee PIN verification + lockout**                                                                                          |
| 03  | `03-access-control.md`                 | Features, permissions, roles, guards, **sensitive actions (PIN + reason) and `SensitiveActionService`**                                                                                          |
| 04  | `04-audit-and-reasons.md`              | Append-only audit log, `AuditService`, reasons list                                                                                                                                              |
| 05  | `05-catalog.md`                        | Categories, products, location products, price matrix, Quick Pad layouts, kitchen stations                                                                                                       |
| 06  | `06-pos-config-and-adjustments.md`     | POS settings, charge types, payment methods, promotions, discount/charge/price adjustments, cash-drawer events                                                                                   |
| 07  | `07-orders-and-sales.md`               | Orders lifecycle, **totals algorithm**, payments, cancel item / cancel / void, returns, receipts & printing                                                                                      |
| 08  | `08-restaurant-and-kitchen.md`         | Tables, table transfer, send to kitchen, KOT lifecycle, bill, release                                                                                                                            |
| 09  | `09-delivery.md`                       | Deliveries, riders, assignment, delivery status flow                                                                                                                                             |
| 10  | `10-customers.md`                      | Customers, phones, credit ledger, customer payments                                                                                                                                              |
| 11  | `11-inventory.md`                      | **Stock ledger (used by every module)**, levels, adjustments, transfers                                                                                                                          |
| 12  | `12-purchasing.md`                     | Suppliers, purchase orders, goods receipts                                                                                                                                                       |
| 13  | `13-recipes.md`                        | Ingredients, recipes, availability, prepared items                                                                                                                                               |
| 14  | `14-bakery-production.md`              | Formulas, plans, batches, finished goods, wastage                                                                                                                                                |
| 15  | `15-wholesale.md`                      | Routes, shops, van stock, invoices, prices, collections, returns                                                                                                                                 |
| 16  | `16-staff-and-hr.md`                   | Employees, attendance, roster, cash shifts, staff meals, food allowance                                                                                                                          |
| 17  | `17-reports-and-dashboard.md`          | Sales/product/location/stock/void/staff reports, dashboards                                                                                                                                      |
| 18  | `18-settings.md`                       | Business, locations, users, roles, devices, payments, printers, stations, languages, features, charges                                                                                           |
| 19  | `19-seed-data.md`                      | Demo tenants, users, PINs, catalog, … for `prisma/seed.ts`                                                                                                                                       |
| 20  | `20-prisma-schema.md`                  | Consolidated `schema.prisma` (all modules)                                                                                                                                                       |
| 21  | `21-frontend-integration-checklist.md` | Switching the FE to the real API, FE changes, contract-test plan                                                                                                                                 |
| —   | `fe-reference/`                        | FE source snapshot: `types/`, `validation/`, `utils/`, `api-client/`, `mocks/`, `ASSUMPTIONS.md` (refresh with `sync-fe-reference.sh`)                                                           |

> **Schema authority:** module docs show their own Prisma models for context; where they differ from `20-prisma-schema.md` (names, types, join tables), **20 is authoritative** — see its "Reconciliation notes".

Each module doc (05–18) has the same sections: **Purpose · Feature & permissions · Data model · Endpoints · Business rules · State machines · Sensitive actions · Acceptance tests · Implementation notes.**

---

## Build order (recommended)

Modules depend on each other; generate and test them in this order:

1. **Foundation** — 01 (project skeleton, error filter, pagination, money, numbering, Prisma), 20 (schema), 19 (seed)
2. **Identity & access** — 02, 03, 04
3. **Catalog & config** — 05, 18 (locations, devices, roles, users, charges, payments, stations — settings needed by POS), 06
4. **Stock core** — 11 (ledger: `InventoryService`)
5. **Selling** — 10 (customers), 07 (orders), 08 (restaurant/KOT), 09 (delivery)
6. **Back office** — 12, 13, 14, 15, 16
7. **Insight** — 17

---

## How to use these docs with Claude Code

1. Create the NestJS project and put this folder in it (e.g. `docs/backend-spec/`). It already contains **`fe-reference/`** — the FE types, validation schemas, money/totals/phone utils, API client and mock backend the docs cite (see `fe-reference/README.md`). No FE repo access is needed.
2. Add a `CLAUDE.md` in the backend repo along the lines of:
   ```md
   - Spec lives in docs/backend-spec. 01-architecture-and-conventions.md is binding for every module.
   - Response shapes, paths, status codes and error codes must match the spec exactly — the FE depends on them.
   - Use the shared services: AuditService, SensitiveActionService, InventoryService, DocumentNumberService, TotalsService.
   - Every write runs in one Prisma transaction including audit + stock movements.
   - Each module ships e2e tests covering the doc's "Acceptance tests" section.
   ```
3. Prompt per module, e.g.:
   > "Read docs/backend-spec/01, 03, 04, 11 and 07-orders-and-sales.md. Implement the orders module exactly as specified, including DTOs, guards, services, the Prisma models (already in schema.prisma), and e2e tests for every acceptance test. Do not change the API shapes."
4. After each module, run the e2e tests, then point the FE at the backend (`VITE_API_MODE=real`) and exercise the screens.

---

## Glossary

| Term             | Meaning                                                                                |
| ---------------- | -------------------------------------------------------------------------------------- |
| Tenant           | A business using AIRA POS (all data is partitioned by tenant)                          |
| Location         | A branch / outlet / bakery / warehouse / delivery van (`VAN`)                          |
| Device           | A registered till, tablet or kitchen display at one location                           |
| TenantUser       | A login's membership in a tenant (roles, allowed locations)                            |
| Employee         | A staff member with a 4-digit PIN used on shared devices                               |
| Sensitive action | A write that needs an employee PIN + reason (e.g. void, discount)                      |
| Verification     | The one-time, 2-minute token returned after a PIN check, sent with the sensitive write |
| KOT              | Kitchen Order Ticket — what the kitchen sees/prints per station                        |
| Quick Pad        | The POS product-button grid                                                            |
| Adjustment       | A discount, charge or price change approved before it applies to a sale                |
| Minor units      | Cents: Rs 800.00 is `80000`                                                            |
| bps              | Basis points: 10 % is `1000`                                                           |
| GRN              | Goods Received Note (purchasing)                                                       |
| A-xxx            | A numbered decision in `fe-reference/ASSUMPTIONS.md` of the FE repo                    |
