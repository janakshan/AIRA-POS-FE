# 21 — Frontend Integration Checklist

How to point the FE at the NestJS backend, the FE changes still needed, and how to prove the backend matches the mock contract.

---

## 1. Switching the FE to the real API

FE env (`apps/web/.env`, see `apps/web/.env.example` and `apps/web/src/lib/env.ts`):

```env
VITE_API_MODE=real                      # mock = MSW in the browser; real = NestJS
VITE_API_BASE_URL=https://api.example.com   # origin only; the client adds /api/v1/...
VITE_ENABLE_DEVTOOLS=false              # devtools are mock-only anyway
```

Effects of `real` mode:

- MSW is not started; the PWA service worker is registered (`apps/web/src/main.tsx`) — make sure the backend sends correct `Cache-Control: no-store` on API responses so the SW never caches them.
- The dev tools panel (tenant switcher, impersonation, scenario/latency injection) is hidden. The `/dev/*` endpoints are **not** needed.

Backend requirements for the browser:

- CORS for the FE origin incl. headers `Authorization, Content-Type, X-Location-Id, X-Device-Id, Accept-Language`, `exposedHeaders: ['X-Request-Id']`, `credentials: true` (refresh cookie).
- If FE and API are on different sites, the refresh cookie needs `SameSite=None; Secure`. Prefer serving the API on a sub-domain of the same site (`api.example.com` + `pos.example.com`) so `SameSite=Strict/Lax` works.
- Alternative: deploy the API behind the same origin (`/api/v1` reverse-proxied) and leave `VITE_API_BASE_URL` empty.

---

## 2. FE changes required

| #   | Change                                                                                                                                                                                                                                                                                     | Where (FE repo)                                                                                        | Why                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| 1   | **Done (2026-10-19).** **Refresh-token flow**: on `UNAUTHENTICATED` from a non-auth route, call `POST /api/v1/auth/refresh` once (single-flight shared by concurrent requests), store the new access token, retry the original request once; on refresh failure call `onUnauthenticated()` | `packages/api-client/src/client.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/stores/session-store.ts` | Decision: access + refresh tokens (02 §4) |
| 2   | **Done (2026-10-19).** Send cookies: `fetch(..., { credentials: 'include' })`                                                                                                                                                                                                              | `packages/api-client/src/client.ts`                                                                    | refresh cookie                            |
| 3   | **Done (2026-10-19).** Add `auth.refresh()` to the API surface; `logout` stays the same                                                                                                                                                                                                    | `packages/api-client/src/endpoints.ts`                                                                 |                                           |
| 4   | **Done (2026-10-19).** Mock parity: add `/auth/refresh` to `apps/web/src/mocks/handlers/auth.ts` so mock mode keeps working                                                                                                                                                                | mocks                                                                                                  |                                           |
| 5   | Product/category images: the mock stores `imageUrl` as a data URL. If the backend stores uploads elsewhere (see 05), accept data URLs in the JSON body and return an `https://` URL — no FE change needed. A separate upload endpoint would need FE work.                                  | —                                                                                                      | A-110                                     |
| 6   | _(Optional)_ send `Idempotency-Key` on payment/return/invoice posts                                                                                                                                                                                                                        | `packages/api-client/src/endpoints.ts`                                                                 | 01 §12                                    |

No other FE changes are planned — **all other endpoints must match the docs exactly.**

**Contract changes since the first edition (2026-10-19)** — the FE already depends on these:

- `GET /tables` returns `orders: TableOrder[]` instead of `order | null`; `POST /tables/:id/transfer` takes optional `orderId` and can answer `ORDER_REQUIRED` / `SAME_TABLE` (08 §4.1–4.2).
- `GET/PUT /settings/business` carry `palette`, `modernTheme`, `sharedTables`, `customerDisplay`; `/me.tenant` returns them (18 §4.1–4.2, 02 §5).
- Customer display: a second browser window on the same till (BroadcastChannel); it needs nothing from the backend except `/me.tenant.customerDisplay`. Slides and QR stay in the till's browser storage.

---

## 3. Contract compliance checklist (per module)

For every module, before calling it done:

- [ ] Every endpoint in the module doc exists with the same method + path (prefix `/api/v1`).
- [ ] Query params: absent = no filter; arrays as repeated keys; booleans as `"true"`.
- [ ] Response is the raw resource (no envelope); list endpoints return exactly the documented shape (`Paginated<T>`, plain array, or custom).
- [ ] Field names and nesting match the TS types in the doc (camelCase, `Money` objects, ISO timestamps, optional fields omitted rather than `undefined`/`null` unless typed `| null`).
- [ ] Errors use the envelope with the exact `code` and HTTP status, and the documented `details.reason` / `details.fieldErrors` keys (i18n keys).
- [ ] Feature + permission guards per endpoint; cross-tenant access returns 404.
- [ ] Sensitive actions consume a verification inside the write transaction; audit records employee + reason.
- [ ] Every write is audited; stock movements posted through `InventoryService`.
- [ ] Every acceptance test in the doc is an automated e2e test.

---

## 4. Contract-test strategy

The mock handlers come with ~4,000 lines of vitest tests (`fe-reference/mocks/handlers/*.test.ts`) that call the **typed FE API client** (`api.*` from `apps/web/src/lib/api.ts`). They are the best regression suite for the backend:

1. Seed the backend database with `19-seed-data.md` (same ids, emails, PINs).
2. Run the backend e2e suite (Jest + Supertest) that implements each doc's **Acceptance tests**.
3. _(Recommended)_ Re-use the FE tests directly: create a vitest config in the FE repo that runs `fe-reference/mocks/handlers/*.test.ts` with MSW **disabled** and `VITE_API_BASE_URL` pointing at a freshly seeded backend (reset DB between files). Tests that rely on mock-only helpers (`db.update`, `mockConfig`) need small adaptations or a test-only reset endpoint guarded by `NODE_ENV=test`.
4. Run the Playwright e2e suite (`apps/web/e2e`) against the FE built in `real` mode.

---

## 5. Go-live smoke test (manual)

Using the seeded demo logins (password `demo1234`, see 19):

| #   | Login                                           | Flow                                                       | Expect                                                                                       |
| --- | ----------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | cashier@pilot.demo                              | Login → select Main Restaurant + Counter POS 1             | `/me` has location + device                                                                  |
| 2   | cashier                                         | Ring a retail sale, pay cash                               | Invoice `MAIN-0000xx`, change shown, stock reduced                                           |
| 3   | cashier                                         | Apply 10 % discount with manager PIN 2222 + reason         | Totals updated; audit shows Suresh Kumar + reason                                            |
| 4   | waiter@pilot.demo                               | Dine-in on a table → send to kitchen                       | KOT per station on kitchen board within 5 s                                                  |
| 5   | kitchen@pilot.demo                              | Start → ready → complete KOT                               | Status moves forward only                                                                    |
| 6   | manager@pilot.demo                              | Void today's invoice with PIN                              | Order VOIDED, stock back, refund recorded                                                    |
| 7   | manager                                         | Return one item from an older invoice                      | `RTN-MAIN-…`, refund amount matches doc formula                                              |
| 8   | manager                                         | Inventory adjustment + transfer MAIN → BAK, receive at BAK | Ledger movements both sides                                                                  |
| 9   | rep@pilot.demo                                  | Van invoice to a shop on credit, then collection           | Shop balance up then down (FIFO)                                                             |
| 10  | owner@pilot.demo                                | Settings: create user, role, device; change service rate   | Next order uses the new rate                                                                 |
| 11  | any                                             | Wrong PIN 5×                                               | `EMPLOYEE_LOCKED`, device not signed out                                                     |
| 12  | any                                             | Wait > access TTL, keep using app                          | Silent refresh, no sign-out                                                                  |
| 13  | owner → deactivate cashier                      | Cashier's next request                                     | Signed out (401)                                                                             |
| 14  | owner@grocery.demo                              | Try T001 location id                                       | 403 `LOCATION_NOT_ALLOWED`                                                                   |
| 15  | owner → turn on Shared tables; waiter           | Two dine-in bills on one table, move one with manager PIN  | Table lists both bills; moved bill on the new table; BILLING only when every bill is printed |
| 16  | owner → Classic screen style + palette; cashier | Reload the till                                            | Classic layout in the chosen colours; personal choice only when "staff may choose" is on     |

---

## 6. Endpoint inventory

All endpoints from `fe-reference/api-client/endpoints.ts` (excluding mock-only `/dev/*`) are covered by docs 02–18. The full per-module list is in each doc's "Endpoints" section; `00-README.md` maps modules to files.
