# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

RBP Platform frontend: a multi-tenant POS / restaurant / inventory / wholesale / staff SPA. **Not Next.js** —
React 19 + Vite 8 + React Router 7 + TanStack Query 5 + Zustand + Tailwind v4, in a pnpm + Turborepo monorepo
(Node 24 via `.nvmrc`, pnpm 11). The backend is a separate NestJS + Prisma repo at `../pos_backend`.

## Commands

```bash
pnpm dev                    # apps/web on :5173 (mode from apps/web/.env, default mock)
pnpm build                  # tsc + vite build (+ PWA service worker)
pnpm lint                   # eslint . (shared config in packages/config)
pnpm typecheck              # turbo, every workspace
pnpm test                   # turbo → vitest in every workspace
pnpm format:check

# single test / file / name
pnpm --filter @rbp/web exec vitest run src/app/locale-parity.test.ts
pnpm --filter @rbp/web exec vitest run -t "checkAccess"
pnpm --filter @rbp/api-client exec vitest run src/real/real-api.test.ts

# Playwright (mock mode, own server on :5174; 1366×768 / 1024×768 / 390×844 projects)
pnpm e2e:install && pnpm e2e
pnpm --filter @rbp/web exec playwright test e2e/a11y.spec.ts --project=desktop

# Live suite against the real backend (needs VITE_API_PROXY_TARGET; serial, port 5175, output in qa/e2e/)
pnpm --filter @rbp/web e2e:live
```

Workspace packages have no build step — `apps/web` consumes them as TypeScript source.

## Environment (`apps/web/.env`, see `.env.example`, parsed in `src/lib/env.ts`)

- `VITE_API_MODE=mock|real`. Unit tests always force `mock` and an empty `VITE_RELEASE` (vite.config.ts `test.env`),
  whatever `.env` says.
- `VITE_API_PROXY_TARGET` — in real mode the Vite dev/preview server proxies `/api` there (shell overrides `.env`), so
  leave `VITE_API_BASE_URL` empty. The proxy rewrites the cookie domain so the httpOnly refresh cookie
  (`SameSite=Strict`, path `/api/v1/auth`) works without CORS.
- `VITE_RELEASE` — go-live release number. Nav items with a later `release` become "pending". Real mode defaults to 1.
- `VITE_ENABLE_DEVTOOLS` — dev tools panel, mock mode only.

## Architecture

**One API surface, two backends.** Components → TanStack Query hooks in `features/<module>/api` → `api`
(`src/lib/api.ts`, type `RbpApi` from `@rbp/api-client`). `main.tsx` decides what serves it:

1. **mock** — MSW browser worker (`src/mocks/browser.ts`) answers everything. Handlers in `src/mocks/handlers`,
   seed data only in `src/mocks/db`. No mock arrays in components.
2. **real** — `createRealApi` (`packages/api-client/src/real/`) translates the frontend contract to the actual
   `pos_backend` paths and shapes per group (catalog, orders, identity, …). Backend gaps are worked around in place and
   tagged `BE-GAP Bn`; errors are normalised by `withNormalizedErrors`.

Real mode has no demo data (removed 2026-12-03, A-410): screens the backend doesn't serve show the Needs API page, and
panels inside connected screens that need such a module are hidden with `isScreenLive(key)` (nav-config).
`public/sw-demo.js` is a retired worker that removes itself; never delete or rename that file.

The contract the mocks implement is the frontend's own (`packages/api-client/src/endpoints.ts`); when the real backend
differs, change the `real/` adapter, not the screens.

**No new server rules in the mocks for modules the server already has** (every screen without a
later `release` in nav-config). A backend change goes into the `real/` adapter and its test
(`real-api.test.ts`), checked against the server (live suite, Dev tenant). Touch the mock only when
a screen test needs a new field, and then with a plain answer, not a copy of the server's logic. When
a mock rule turns out to differ from the server, delete the rule rather than copying the server
again. Modules the server lacks (purchasing, recipes, production, wholesale, …) keep their mocks
for their own tests until the server ships them. Plan: `docs/MOCK_MODE_PLAN.md`.

The PWA service worker registers only in real mode, so it never conflicts with MSW.

**Backend coverage is explicit** (`src/lib/integration.ts`):

- Whole screens: `release` on nav items + `isPendingRelease` → shown with a "Needs API" badge and an info page.
  `SCREEN_ENDPOINTS` lists what each pending screen needs.
- Single actions inside connected screens: `Capability` + wrap the button in `<NeedsApi capability=…>`
  (`src/components/needs-api.tsx`), which disables it with a tooltip naming `CAPABILITY_ENDPOINTS`, or hides it when
  the user enabled "only connected" (ui-store).
- `BACKEND_ISSUES` lists connected endpoints known to fail, cross-referenced to `docs/qa/BACKEND_ISSUES.md`.
  When the backend adds an endpoint, update these lists alongside the `real/` adapter.

**Navigation, routing, access.** `src/navigation/nav-config.ts` is the IA tree: each item has a stable `key` (also its
i18n key under `nav:items`), `path`, `screenId` (e.g. `CAT-003`, from the screen catalog), `phase`, optional
`fullscreen` (POS/kitchen layouts instead of the admin shell), `release`, and an access requirement. Access is
tenant `feature` entitlement AND role `permission` (`checkAccess` in `features/auth/access.ts`, ADR-011); routes render
a 403 state rather than hiding. Feature modules export lazy routes keyed by nav item (see
`features/catalog/routes.tsx`) that are registered in `PAGE_ROUTES` in `src/app/router.tsx`; nav items without a route
show `PlaceholderPage`. Wrap pages in `<Screen id="…">`.

**Tenant context.** Tenant and user come from the access token; the client only sends `X-Location-Id` /
`X-Device-Id` (from `stores/session-store`). Query keys (factory in `packages/api-client/src/query-keys.ts`) include
tenant/location. Access tokens are short-lived and refreshed via the cookie inside `apiClient`.

**UI modes.** Two screen styles, `modern` and `classic` (`features/ui-mode`, `layouts/classic*`), resolved per
user/tenant with palette and theme choices; the last resolved values are persisted in `stores/ui-store.ts` for use
before `/me` loads. Changes to POS or shell screens usually need checking in both modes. There is also a
customer-facing display (`features/customer-display`).

**Domain rules.**

- Money is integer minor units everywhere; format only at the edge (`formatMoney`, `@rbp/utils`). Dates are UTC; ids
  are ULIDs.
- Sensitive actions (void, adjustments, …) go through `useSensitiveAction()`: employee PIN → reason → returns the
  `verification` the API requires; the server re-checks and audits. Nothing is ever deleted.
- Forms use shared Zod schemas from `@rbp/validation` (messages are i18n keys); server `details.fieldErrors` are mapped
  onto fields with `applyServerErrors`. List pages keep filters in the URL (`useListParams`).

**i18n.** `src/locales/{en,ta,si}/*.json`, namespaced per area. Every user-facing string must exist in all three
locales with matching `{{placeholders}}` — `src/app/locale-parity.test.ts` enforces it. Dev-only screens (dev tools,
design system) stay English.

**Packages.** `ui` (Tailwind v4 tokens + shadcn/Radix components; rules in `packages/ui/README.md`, live at
`/design-system`), `types` (domain types, feature codes, permissions, error codes), `validation`, `api-client`,
`utils`, `config` (tsconfig + ESLint).

## Docs and references

- `docs/ASSUMPTIONS.md` — gaps in the source specs, numbered A-xxx; record new assumptions there.
- `docs/qa/` — `API_INTEGRATION_REPORT.md`, `BACKEND_ISSUES.md` (real-backend status).
- `backend-doc/phase-1/` — backend spec (Prisma schema, endpoints). `SOURCES/` (one level up) holds the prototype
  specs referenced by screen IDs, SCN-/FLOW-/ADR- numbers.
- Public user guide at `/guide`: structure in `features/guide/content/*.ts`, text in `locales/*/guide.json`,
  screenshots via `pnpm --filter @rbp/web guide:shots` (needs the app on :5175 in mock mode with dev tools off — see
  README).
- Mock-mode demo logins use password `demo1234`; employee PINs are listed in the README.

## Lessons learned

A living log of real mistakes made while working on this project, so they are not repeated.

**How to use it**

- Read the relevant entries before starting a similar task.
- After a meaningful mistake (wrong approach, wrong assumption about the architecture, broken behaviour, a failed fix
  that should not be tried again), add one short entry: Date, Problem, Root cause, Correct approach.
- Record real mistakes only, not hypothetical ones, and not typos or routine corrections.
- Check for a duplicate first; update an existing entry when a better approach is found.
- Never write secrets, passwords or production hostnames here (this file is committed).

### Mistakes to avoid

- **Date:** 2026-11-24
  **Problem:** A combined Workbox + MSW service worker (`sw-demo.js`) caused a reload loop on the live site.
  **Root cause:** Install-time behaviour was only tested locally, where precaching is instant; on the real edge it
  took ~65 s and MSW reloaded the page while its worker was not yet in control.
  **Correct approach:** Keep `sw-demo.js` MSW-free (it now only removes itself). Test any service-worker / PWA change
  on a Cloudflare preview version (`wrangler versions upload`) with a first visit and reloads before deploying.

- **Date:** 2026-11-28
  **Problem:** Ran backend ticket retests in the client's production tenant (Pilot), creating real orders and KOTs
  that had to be voided.
  **Root cause:** Used whatever login was at hand instead of checking which tenant it resolved to.
  **Correct approach:** Before any live call, confirm the target server and tenant. Only test where the user says
  (today: the local backend on localhost:3000). If credentials are missing, ask; never fall back to another tenant.

- **Date:** 2026-11-28
  **Problem:** Said the server creates KOTs on payment; in fact our own `real/` adapter sends to kitchen before paying.
  **Root cause:** Judged server behaviour from responses without checking the adapter's workarounds.
  **Correct approach:** Before saying "the server does X", grep `packages/api-client/src/real/` for a workaround
  (`BE-GAP`, A-xxx comments) and check the audit log for separate requests.

- **Date:** 2026-11-30
  **Problem:** Committed a fix in `../pos_backend`, which had to be removed.
  **Root cause:** Treated the backend repo as editable; it is owned by the backend team.
  **Correct approach:** `../pos_backend` is read-only reference. Read it, then write a ticket in
  `docs/qa/todo/backend/`.

- **Date:** 2026-11-30
  **Problem:** Added an item to the till in Chrome to check a layout, and it showed up in the user's own sale.
  **Root cause:** The till cart is persisted in localStorage per till, so tabs in the same browser share it.
  **Correct approach:** On the user's localhost till, only look (screenshots, reading). Ask before changing a sale.

- **Date:** 2026-12-03
  **Problem:** Probed the production backend and deployed site at night, got timeouts and raised a false outage alarm.
  **Root cause:** Assumed the hosted server was a test server that is always on; it is production and stops at night.
  **Correct approach:** Never send requests to production, not even health checks. Use only the test target the user
  names.

- **Date:** 2026-12-06
  **Problem:** Moved tickets to `docs/qa/done/` based only on each ticket's Status line.
  **Root cause:** Trusted the document instead of the code.
  **Correct approach:** Verify the fix in code (and its test) before moving a ticket; ask about borderline ones, and
  rewrite links to the new path afterwards.
