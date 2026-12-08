# Mock mode: remove it from the app, keep mocks only in tests

Status: agreed 2026-12-03 (offline demos given up, §5).

## 1. Why

Mock mode was the whole backend while the real one didn't exist. Now the real server runs the pilot
(production), and the mock layer is a second backend inside the frontend:

|                                                                    | Lines   |
| ------------------------------------------------------------------ | ------- |
| `apps/web/src/mocks` (handlers, rules, seed data)                  | ~20,100 |
| of which the platform admin console (`handlers/admin`)             | ~2,000  |
| Tests of the mocks themselves (`src/mocks/**/*.test.ts`, 18 files) | ~6,700  |

What it costs:

- **Every server rule is written twice.** Connecting BACKEND_TICKET_KITCHEN_FOOD_STOCK (2026-12-03)
  meant changing the mocks too: staff meals, Track stock, prepared-item rules.
- **The two copies drift.** In mock mode the prepared queue is used when a sale is paid; on the
  server, when it is sent to the kitchen. A food-choice correction moves stock on the server but not
  in mock mode. A test that passes on the mock proves nothing about the server; that is why the
  rule "check the server before saying it does X" exists.
- **Mock data breaks on its own.** Four tests fail on a clean checkout (Orders list, delivery
  board, two staff report tests; seen at 01:11 on 2026-12-03). They look tied to the time of day,
  through seed data built from the clock; not yet confirmed.

This is also the usual industry practice: mocks at the network level inside tests, the app itself
always against a real server, and demos on a demo tenant with made-up data.

## 2. Where we end up

- **The app runs against a real server only.** `VITE_API_MODE=mock`, the browser mock worker, demo
  data in real mode (`withDemoModules`, `VITE_DEMO_DATA`) and the dev tools panel are gone.
- **Screens the server doesn't serve yet** keep the "Needs API" page (pending release), and actions
  inside connected screens keep `<NeedsApi>`. No fake data is shown as if it were real. A read-only
  preview with sample data, clearly labelled, can be added later if the client asks.
- **Mocks live only inside unit tests (MSW in Node)**, as simple fixtures: answers good enough for a
  screen to render and react, not a copy of the server's rules (CLAUDE.md rule, 2026-12-03).
- **Server behaviour is checked against the server:** adapter tests (`real-api.test.ts`) for the
  request/response translation, and the live suite (`e2e:live`, Dev tenant T003) for the rules.
- **Demos, user-guide screenshots and Playwright** run against a demo tenant with made-up data on a
  non-production server (`docs/qa/todo/backend/BACKEND_TICKET_DEMO_SEED.md`). They need internet.
- **Offline demo, if ever needed:** run the backend locally (Docker) with the same demo data.

## 3. Module by module

**A. On the server.** Mocks stay only as test fixtures. No new rules go into them.

| Module (mock handler)                                                                                    | Real adapter                          | Action                                      |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------- |
| Auth, identity (`auth`, `identity`)                                                                      | `real/identity.ts`                    | Keep as fixtures (signing in as demo roles) |
| Catalog (`catalog`), except the price matrix                                                             | `real/catalog.ts`                     | Freeze; thin when it drifts                 |
| Orders, POS, restaurant, KOT, prepared items (`orders`, `pos`, `restaurant`, `recipes.ts` prepared part) | `real/orders.ts`                      | Freeze; thin when it drifts                 |
| Delivery (`delivery`)                                                                                    | `real/orders.ts`                      | Freeze; fix the failing seed test (step 2)  |
| Customers (`customers`)                                                                                  | `real/customers.ts`                   | Freeze                                      |
| Inventory, except transfers (`inventory`)                                                                | `real/inventory.ts`                   | Freeze                                      |
| Staff: employees, cash shifts, meals (`staff`)                                                           | `real/staff.ts`                       | Freeze                                      |
| Settings (`settings`, `settings-system`)                                                                 | `real/settings.ts`                    | Freeze                                      |
| Reports, except staff; dashboard; audit                                                                  | `real/reports.ts`, `real/identity.ts` | Freeze; fix the failing seed tests (step 2) |

"Freeze": when the server changes, the real adapter and its test change; the mock changes only if a
screen test needs the new field. "Thin when it drifts": when a mock rule turns out to differ from the
server, delete the rule (return a fixed answer) instead of copying the server again.

**B. Not on the server yet.** Their screens show "Needs API" in real mode. The mocks stay only for
those screens' own tests; when the server ships a module, its real adapter is written and the mock
shrinks to fixtures like group A.

| Module                                           | Mock handler + seed                                    | Server status                   |
| ------------------------------------------------ | ------------------------------------------------------ | ------------------------------- |
| Suppliers, purchase orders, goods receipts       | `purchasing`, `purchasing-seed`                        | Not built                       |
| Ingredients, recipes, recipe planning            | `recipes`, `recipe-seed`, `mocks/recipes.ts`           | KITCHEN_FOOD_STOCK part 6, open |
| Bakery production                                | `production`, `production-seed`, `mocks/production.ts` | Not built                       |
| Wholesale                                        | `wholesale`, `wholesale-seed`, `mocks/wholesale.ts`    | Not built                       |
| Stock transfers                                  | part of `inventory`                                    | Not built                       |
| Price matrix                                     | part of `catalog`                                      | Not built                       |
| Attendance, roster, food allowance, staff report | part of `staff`, `reports`                             | Not built                       |

**C. Platform admin console** (`handlers/admin`, ~2,000 lines). Runs on demo data while
`VITE_ADMIN_API=mock`. Switches to the real admin API; what the server lacks shows `<NeedsApi>`
(capabilities `admin*` in `src/lib/integration.ts`).

**D. Dev tools** (`handlers/dev`, `features/dev-tools`). Deleted with mock mode.

## 4. Steps

1. **Stop the growth.** Done 2026-12-03: CLAUDE.md rule, no new server rules in the mocks for
   modules the server already has.
2. **Fix what is flaky (small). Done 2026-12-03.** It was the clock: the seed builds "today" from it,
   so after midnight (Colombo and UTC dates differ) or on some weekdays the data changed. Unit tests
   now start at a fixed moment (`apps/web/src/test/clock.ts`, Monday 16 Nov 2026 12:00 Colombo).
3. **Ask for the demo tenant. Sent 2026-12-03.** Ticket `docs/qa/todo/backend/BACKEND_TICKET_DEMO_SEED.md`, written by us,
   built by the backend team. It takes the longest, so it goes first.
4. **Stop using demo data in real mode. Code done 2026-12-03 (A-410); not deployed: `/sw-demo.js`
   needs the Cloudflare preview test first.** Unconnected screens had also been opening on demo data
   for admins (`PendingRoute`, `withDemoAccess`); they now show the Needs API page. Panels inside
   connected screens that read demo data are hidden with `isScreenLive(key)`:
   - the price matrix panel on the product form (`usePriceMatrix`);
   - the roster on the Shifts page (`useRoster`);
   - attendance on the employee page (`useAttendanceHistory`, ATTENDANCE tenants only);
   - the "uses ingredients" hint in Prepared items → Made extra (`useRecipes`);
   - the platform admin console (group C).

   Then remove `withDemoModules`, `demoClient`, `VITE_DEMO_DATA` and `src/mocks/demo-worker.ts`.
   **`/sw-demo.js` must stay** (browsers that installed it check that URL): replace it with a worker
   that unregisters itself and clears its caches, and test it on a Cloudflare preview version first
   (`npx wrangler@4 versions upload`), as for any service-worker change.

5. **Grow the real-side checks (ongoing).**
   - Every `real/` group has adapter tests for its translations (check which groups lack them).
   - The live suite covers the money and stock flows the mocks prove today: sale, cancel with each
     food choice, void, return, staff meal, stock adjustment, Track stock.
6. **Move the guide and Playwright to the demo tenant** once it exists: `guide:shots` and the
   Playwright projects use the dev server proxy to it instead of a mock server.
7. **Remove mock mode from the app.** `VITE_API_MODE` goes (always real), with `src/mocks/browser.ts`,
   `public/mockServiceWorker.js` (only if nothing registered it; check first), the dev tools panel and the
   mock-only login hints. `pnpm dev` needs `VITE_API_PROXY_TARGET` (Dev server or a local backend).
8. **Delete the mocks' own rule tests for group A.** The 18 `src/mocks/handlers/*.test.ts` files test
   the fake server. Delete them module by module, after step 5 covers the same flow live.

At the end, `src/mocks` holds only what the unit tests need, kept plain.

## 5. Decisions

1. **Offline demos: given up** (2026-12-03). Demos need internet and the demo tenant; an offline demo,
   if ever needed, runs the backend locally.
2. **Server demo data: we write the ticket, the backend team builds it** (the backend repo is
   read-only for us). Nothing suitable exists yet: see the ticket's "What exists today".
3. **Thin the group A mocks now, or only when they drift.** Open. Thinning now is a few days of work
   and risks losing screen-test coverage; "when they drift" costs nothing up front. Recommended:
   when they drift.
