# Backend ticket: a demo tenant with made-up data; keep real customer data out of dev and demos

> **Status 2026-12-07:** **Fixed in code** (`f41fe47` `demo:fill`, `b8dff29` customer masking, seed refuses non-test tenants). The DEMO1 tenant lives on Neon (logins `@demo.aira.lk`, PINs 1111–8888), which we don't access; not checked. Move to done once someone signs in to DEMO1. Note: `demo:fill` refuses a database that holds any real (`isTest = false`) tenant, so it won't run on the local copy (the seed tenants are `isTest = false`).

|                |                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------- |
| Frontend ref   | `docs/MOCK_MODE_PLAN.md` (mock mode is being removed from the app)                           |
| Priority       | High for 1 (demos, guide and tests depend on it), High for 2–3 (safety, privacy)             |
| Raised         | 2026-12-03                                                                                   |
| Status         | Open: sent to the backend team 2026-12-03                                                    |
| Server checked | Code at `pos_backend` 88bb13f: `prisma/seed.ts`, `prisma/*.ts`, `dev-sanitize.sql`, SETUP.md |

## Background

Until now the frontend had a built-in pretend server ("mock mode") with made-up data. Sales demos,
the user guide's screenshots and the browser tests all ran on it. We are removing it: it duplicates
the server's rules and drifts from them (`docs/MOCK_MODE_PLAN.md`).

From now on that made-up data has to come from the real server, in a tenant of its own. Nothing in
`pos_backend` provides that today.

### What exists today

| Tool                                          | What it does                                                              | Problem for demos                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/seed.ts` (`npx prisma db seed`)       | Settings, roles, `*@pilot.demo` logins, catalog, customers, opening stock | Writes to **`ten_01PILOT`**, which is now the live client tenant. No sales, KOTs, shifts, meals or deliveries.                   |
| Neon dev database + `prisma/dev-sanitize.sql` | Copy of production; passwords become `demo1234`, all tenants `isTest`     | **Real customer names and phone numbers** ("customer data is kept as is", 2026-12-01). Can't be shown to prospects or published. |
| `tenant:copy` (`prisma/copy-tenant.ts`)       | Copies a tenant with its whole history into a TEST tenant                 | Copies real customers as they are.                                                                                               |
| `tenant:create` (`prisma/create-tenant.ts`)   | Creates a new, empty tenant from a JSON file (`tenant-provisioning.ts`)   | Good start: no catalog, staff or history.                                                                                        |
| `sales:clear` (`prisma/clear-sales.ts`)       | Removes one tenant's sales before a cut-off and resets stock              | Useful to reset a demo tenant; doesn't create anything.                                                                          |

## Requested changes

### 1. `demo:fill`: a demo tenant with made-up data (medium)

One script that creates or refills a demo tenant:

```bash
npm run demo:fill -- --tenant DEMO1                 # dry run: what would be created
npm run demo:fill -- --tenant DEMO1 --days 30 --confirm
```

- **Only test tenants.** Created through `tenant-provisioning.ts` with `isTest = true`. An existing
  tenant is wiped and refilled only if `isTest = true` (as `tenant:copy` does); otherwise refuse.
- **Setup, all invented:**
  - features as the live restaurant (POS_RETAIL, POS_RESTAURANT, KOT, TABLE_MANAGEMENT, DELIVERY,
    INVENTORY, HR); 2 locations (a restaurant with tables and a bakery/shop);
  - one login per role (owner, manager, cashier, waiter, kitchen, rider) with password `demo1234`,
    on a domain of its own (not `@pilot.demo`, which belongs to the live tenant's seed users), and
    employees with known PINs;
  - categories and products with prices, kitchen stations and routing, tables, payment methods,
    charges, promotions, reasons, opening stock, a few dishes with `trackStock = false`;
  - customers with invented names and numbers, some with credit balances.

  The frontend's old demo data can be the source of names and menu, so the guide's wording keeps
  matching: `apps/web/src/mocks/db/seed.ts`, `catalog-seed.ts`, `customer-seed.ts`, `staff-seed.ts`,
  `delivery-seed.ts` in the frontend repo.

- **History through the real services, not raw inserts**, so stock, numbers, audit and reports agree.
  Over `--days` days ending today (Asia/Colombo):
  - sales of every type (retail, dine-in, takeaway, delivery), cash, card and credit payments;
  - KOTs, items removed after sending with each food choice (Not prepared, Resell, Wastage, Staff
    meal), a prepared item resold, one disposed of;
  - a void, a return, staff meals, cash shifts opened and closed (one left open today), drawer opens,
    stock adjustments;
  - a few open orders and occupied tables right now, so the till and kitchen screens aren't empty.
- **Re-runnable**: same command, same result (fixed random seed), so guide screenshots don't change
  between runs. Run it again after every Neon refresh.
- **Where:** on the dev database (Neon) or another non-production server, never on the live one.
  Please say which server and tenant code to use.

### 2. `prisma/seed.ts` must not touch the live tenant (small, safety)

`seed.ts` upserts `ten_01PILOT` (name, status, settings, users, …), and CLAUDE.md says "the seed is
re-run against live data". Running it against production changes the client's tenant.

- Either retire it (`demo:fill` replaces it for demo data), or make it refuse to run when
  `ten_01PILOT` exists with `isTest = false`, or point it at a test tenant id.
- Same guard as `dev-sanitize.sql`: refuse the live database name.

### 3. No real customer data outside production (small, privacy)

`dev-sanitize.sql` keeps customers as they are, and `tenant:copy` copies them as they are. Under Sri
Lanka's Personal Data Protection Act (2022), as under GDPR, a test copy should not carry real personal
data.

- In `dev-sanitize.sql`: replace customer names, phone numbers, emails and addresses (and the same
  fields on orders, deliveries and the customer ledger) with invented values, keeping ids and
  amounts so reports still add up.
- In `tenant:copy`: the same masking, at least as an option (`--mask-customers`), default on.
- Staff names may stay if the team is fine with it; logins are already reset.

## Acceptance checklist

- [ ] `demo:fill --tenant DEMO1 --confirm` on Neon creates the tenant; sign-in as each role works with
      `demo1234`; each PIN works.
- [ ] The till shows open tables and orders; the kitchen board has tickets; Orders lists 30 days of
      sales; reports (sales, voids, staff meals, cash-up) are not empty.
- [ ] Running it twice gives the same data (same products, customers, totals).
- [ ] `demo:fill` against a tenant with `isTest = false` refuses and changes nothing.
- [ ] `seed.ts` can no longer change `ten_01PILOT` on the live database.
- [ ] After a Neon refresh, no real customer name or phone number is left in `Customer`, `Order`,
      `Delivery` or the customer ledger.

## Frontend status

Waiting on change 1. Then the user-guide screenshots (`pnpm --filter @rbp/web guide:shots`) and the
Playwright projects switch from the mock server to this tenant, and mock mode is removed from the app
(`docs/MOCK_MODE_PLAN.md` steps 6–7).
