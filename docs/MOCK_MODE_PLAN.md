# Mock mode: what to keep, what to replace, what to delete

Status: proposal, 2026-12-03.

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

What it does that is hard to replace today:

1. **Unit and screen tests.** All 70 test files run against the mock API through MSW. A real backend
   per test run would be slow and flaky.
2. **Demo data for modules the server lacks**, also in real mode (`withDemoModules` in
   `packages/api-client/src/real/index.ts`, served by `src/mocks/demo-worker.ts`).
3. **Platform admin console** while `VITE_ADMIN_API=mock`.
4. **Playwright** (a11y, responsive, touch targets, shell, double submit), **user-guide screenshots**
   (`guide:shots`) and the **dev tools** panel all run in mock mode.

## 2. Where we want to end up

- The app runs against a real server only. `VITE_API_MODE=mock`, the browser mock worker and the
  dev tools panel are gone.
- MSW stays **only inside unit tests**, as simple fixtures: canned answers good enough for a screen
  to render and react, not a copy of the server's rules.
- Server behaviour is checked against the server: adapter tests (`real-api.test.ts`) for the
  request/response translation, and the live suite (`e2e:live`, Dev tenant T003) for the rules.
- Demos, guide screenshots and Playwright run against the Dev tenant with seeded data.

## 3. Module by module

**A. On the server.** Mocks are kept only for tests. No new rules go into them.

| Module (mock handler)                                                                                    | Real adapter                          | Mock still needed for                    | Action                                      |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------- | ------------------------------------------- |
| Auth, identity (`auth`, `identity`)                                                                      | `real/identity.ts`                    | Tests: signing in as demo roles          | Keep as fixtures                            |
| Catalog (`catalog`), except the price matrix                                                             | `real/catalog.ts`                     | Tests                                    | Freeze; thin when it drifts                 |
| Orders, POS, restaurant, KOT, prepared items (`orders`, `pos`, `restaurant`, `recipes.ts` prepared part) | `real/orders.ts`                      | Tests (most screen tests are till flows) | Freeze; thin when it drifts                 |
| Delivery (`delivery`)                                                                                    | `real/orders.ts`                      | Tests                                    | Freeze; fix the failing seed test (step 2)  |
| Customers (`customers`)                                                                                  | `real/customers.ts`                   | Tests                                    | Freeze                                      |
| Inventory, except transfers (`inventory`)                                                                | `real/inventory.ts`                   | Tests                                    | Freeze                                      |
| Staff: employees, cash shifts, meals (`staff`)                                                           | `real/staff.ts`                       | Tests                                    | Freeze                                      |
| Settings (`settings`, `settings-system`)                                                                 | `real/settings.ts`                    | Tests                                    | Freeze                                      |
| Reports, except staff; dashboard; audit                                                                  | `real/reports.ts`, `real/identity.ts` | Tests                                    | Freeze; fix the failing seed tests (step 2) |

"Freeze" means: when the server changes, the real adapter and its test change; the mock changes only
if a screen test needs the new field. "Thin when it drifts" means: when a mock rule turns out to
differ from the server, delete the rule (return a fixed answer) instead of copying the server again.

**B. Not on the server yet.** Demo data in real mode. Delete each one the day the server ships it, as
prepared items were (2026-12-03).

| Module                                           | Mock handler + seed                                    | Server status                   |
| ------------------------------------------------ | ------------------------------------------------------ | ------------------------------- |
| Suppliers, purchase orders, goods receipts       | `purchasing`, `purchasing-seed`                        | Not built                       |
| Ingredients, recipes, recipe planning            | `recipes`, `recipe-seed`, `mocks/recipes.ts`           | KITCHEN_FOOD_STOCK part 6, open |
| Bakery production                                | `production`, `production-seed`, `mocks/production.ts` | Not built                       |
| Wholesale                                        | `wholesale`, `wholesale-seed`, `mocks/wholesale.ts`    | Not built                       |
| Stock transfers                                  | part of `inventory`                                    | Not built                       |
| Price matrix                                     | part of `catalog`                                      | Not built                       |
| Attendance, roster, food allowance, staff report | part of `staff`, `reports`                             | Not built                       |

**C. Platform admin console** (`handlers/admin`, ~2,000 lines). Delete when the admin API is
complete and `VITE_ADMIN_API=real` is the default (capabilities `admin*` in `src/lib/integration.ts`).

**D. Dev tools** (`handlers/dev`, `features/dev-tools`). Delete together with mock mode (step 5).

## 4. Steps

1. **Stop the growth (now, no code).** Add to CLAUDE.md: for modules on the server, a backend change
   goes into the `real/` adapter and its test; the mock changes only if a test needs it. No new
   business rules in `src/mocks` for group A.
2. **Fix what is flaky (small).** Find why the four tests above fail; if it is the seeded "today",
   make the delivery, orders and report seeds follow the test clock.
3. **Grow the real-side checks (ongoing).**
   - Every `real/` group has adapter tests for its translations (check which groups lack them).
   - The live suite covers the money and stock flows the mocks prove today: sale, cancel with each
     food choice, void, return, staff meal, stock adjustment, Track stock.
4. **Delete the mocks' own rule tests for group A.** The 18 `src/mocks/handlers/*.test.ts` files test the
   fake server. For group A modules they duplicate server tests and only keep the fake alive. Delete
   them module by module, after step 3 covers the same flow live. Keep the group B ones until the
   module ships.
5. **Move demos, the guide and Playwright to the Dev tenant.** Needs seeded demo data on the server
   (a backend seed script, ticket to write: `BACKEND_TICKET_DEMO_SEED.md`; the backend repo is
   read-only for us). Then:
   - `guide:shots` and the Playwright projects point at the Dev tenant instead of a mock server.
   - Remove `VITE_API_MODE=mock`, `src/mocks/browser.ts`, the dev tools panel and the mock-only
     login hints.
6. **Delete group B and C** as the server ships each module (table above). When the last one goes,
   `withDemoModules`, `demo-worker.ts`, `sw-demo.js` and `VITE_DEMO_DATA` go too. Keep the
   `sw-demo.js` URL rule in mind until then.

At the end, `src/mocks` holds only test fixtures and the seed data the tests need.

## 5. Decisions needed

1. **Offline sales demos.** Mock mode lets the app run on a laptop with no server and no internet.
   Do we still need that (sales meetings, trade shows)? If yes, keep a small "demo build" instead of
   a full mock backend, or run a local backend in Docker.
2. **Who writes the Dev tenant seed** (step 5): the backend team, or us as a ticket.
3. **Thin the group A mocks now, or only when they drift.** Thinning now is a few days of work and
   risks losing screen-test coverage; "when they drift" costs nothing up front. Recommended: when
   they drift.
