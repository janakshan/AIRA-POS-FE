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
- `VITE_DEMO_DATA` (real mode, default on) — modules the server lacks keep running on demo data (see below).
- `VITE_ENABLE_DEVTOOLS` — dev tools panel, mock mode only.

## Architecture

**One API surface, three backends.** Components → TanStack Query hooks in `features/<module>/api` → `api`
(`src/lib/api.ts`, type `RbpApi` from `@rbp/api-client`). `main.tsx` decides what serves it:

1. **mock** — MSW browser worker (`src/mocks/browser.ts`) answers everything. Handlers in `src/mocks/handlers`,
   seed data only in `src/mocks/db`. No mock arrays in components.
2. **real** — `createRealApi` (`packages/api-client/src/real/`) translates the frontend contract to the actual
   `pos_backend` paths and shapes per group (catalog, orders, identity, …). Backend gaps are worked around in place and
   tagged `BE-GAP Bn`; errors are normalised by `withNormalizedErrors`.
3. **real + demo data** — groups the backend doesn't have (purchasing, recipes, production, wholesale, transfers, …) are
   sent through a second client carrying a fake `mock.` bearer token; `src/mocks/demo-worker.ts` is an MSW worker that
   only answers requests with that token and passes everything else through to the server. Server location ids are
   mapped to demo location ids in `src/lib/api.ts`.

The contract the mocks implement is the frontend's own (`packages/api-client/src/endpoints.ts`); when the real backend
differs, change the `real/` adapter, not the screens.

**No new server rules in the mocks for modules the server already has** (everything not in
`withDemoModules`). A backend change goes into the `real/` adapter and its test
(`real-api.test.ts`), checked against the server (live suite, Dev tenant). Touch the mock only when
a screen test needs a new field, and then with a plain answer, not a copy of the server's logic. When
a mock rule turns out to differ from the server, delete the rule rather than copying the server
again. Modules still on demo data (purchasing, recipes, production, wholesale, …) keep their mocks
until the server ships them; then delete them. Plan: `docs/MOCK_MODE_PLAN.md`.

The PWA service worker registers only in real mode without demo
data, so it never conflicts with MSW.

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
