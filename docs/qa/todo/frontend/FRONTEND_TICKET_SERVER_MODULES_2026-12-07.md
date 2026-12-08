# Frontend ticket: switch the new server modules on (recipes, admin console, announcements, staff-meal plates)

|          |                                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**. Server done (`pos_backend` `2c0b5e5`): BACKEND_TICKET_ADMIN (phases 1–5), KITCHEN_FOOD_STOCK part 6, A-257. |
| Priority | **P3** (new features; nothing breaks today, the screens show Needs API in real mode)                                      |
| Raised   | 2026-12-07, handover items 7, 8, 9, 10                                                                                    |

Each part is independent; split it when work starts.

## 1. Recipes and ingredients (handover 7)

- `recipes`, `ingredients`, `recipe-planning` in nav-config: release 1 in real mode; real adapter per
  `endpoints.ts` (same contract as the mock). `PUT /recipes/{productId}` answers 201 the first time, 200 after.
- Units: add `g` and `ml` to `StockUnit` (`packages/types/src/inventory.ts:5`) and the unit picker; whole numbers in
  that unit (2.5 kg = 2500 g).
- Errors: `fieldErrors.code: ["validation.codeTaken"]`, `fieldErrors.name: ["validation.ingredientTaken"]`;
  409 `OUT_OF_STOCK` names the ingredient.
- Menu: a recipe dish has `madeToOrder: true`, `onHand` = can make, `limitedBy`; the stock list hides those dishes.
- Needs the RECIPES feature + `production.manage` (Owner / Manager by migration).
- **Not tested live**: RECIPES is off for the local Pilot tenant and turning it on needs the admin API (off locally,
  no `ADMIN_API_KEY`). Endpoints exist and answer 403 `FEATURE_NOT_ENABLED` (checked).

## 2. Admin console (handover 9)

- Admin login (`POST /admin/auth/login` → `{ token: "adms_…", expiresAt, admin }`, 12 h; send as `X-Admin-Key`);
  `GET /admin/me` for permissions; logout. 403 `ADMIN_PERMISSION`, 401 for a bad / expired token.
- Switch every "Needs API" screen in `/admin` to the server: tenants (detail, status, features, limits, usage,
  locations), users / sessions / devices, admin accounts and audit, announcements, billing (plans, subscriptions,
  invoices, summary, run). Codes: `LIMIT_BELOW_USAGE`, `LIMIT_REACHED`, `LAST_LOCATION`, `EMAIL_IN_USE`,
  `PIN_IN_USE`, `OWNER_REQUIRED`, `NO_EMPLOYEE`, `LAST_SUPER_ADMIN`, `CODE_TAKEN`, `PLAN_TOO_SMALL`,
  `NO_SUBSCRIPTION`, `FREE_PLAN`, `ALREADY_PAID`, `INVOICE_VOID`. Money in minor units.
- Tills: 403 `details.reason: TENANT_SUSPENDED` (login, refresh, every request), 401 `SESSION_REVOKED` → login,
  403 `DEVICE_BLOCKED` for that device. Messages exist in the locales (from the mock); check the real error mapper
  reads them where the server puts them (`code` vs `details.reason`).
- **Not tested live**: the local backend has no `ADMIN_API_KEY`, so `/admin/*` answers 404.

## 3. Announcements on the tills (handover 10)

- `GET /me/announcements` (any user): `[{ id, title, body, level: INFO|WARNING|CRITICAL, createdAt, expiresAt }]`,
  newest first, ≤ 50. Fetch at login and every few minutes; CRITICAL as a banner that stays; dismiss remembered
  locally by id. Checked live: 200, `[]` (none can be created without the admin API).

## 4. Staff meals: plates from the prepared shelf (handover 8, optional)

- `POST /staff/meals` answers `fromPrepared: [{ preparedItemId, productId, productName, quantity }]` (checked live:
  present, empty when no plate was used). Show "1 × Egg Kottu Roti from the prepared shelf" after saving, as the
  till does for sales.
