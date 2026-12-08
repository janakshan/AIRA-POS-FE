# FE reference files

A copy of the frontend source the backend spec is written from, so the spec works **without the FE repo**.
The docs cite these files by path (e.g. `fe-reference/types/order.ts`, `fe-reference/mocks/handlers/orders.ts`).

> Snapshot — do not edit here. The FE team refreshes it with `backend-doc/sync-fe-reference.sh`, which
> rewrites both `backend-doc/fe-reference/` and `backend-doc/phase-1/fe-reference/`.

## What's inside

| Folder           | FE source                                                      | What it is                                                                                                                                                               | How the backend uses it                                                                                                                                                                                  |
| ---------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types/`         | `packages/types/src` (`@rbp/types`)                            | Every API request/response type, enums, error codes, permissions, sensitive actions                                                                                      | **Binding contract.** DTOs and response mappers must produce exactly these shapes. Copy into the backend as a shared types module, or generate DTO classes from them.                                    |
| `validation/`    | `packages/validation/src` (`@rbp/validation`, zod 4)           | Request body schemas with limits, defaults and error keys (`validation.*`)                                                                                               | **Binding rules.** Port to class-validator/zod pipes with the same limits, defaults and `fieldErrors` keys. The schemas can also be reused as-is in a NestJS zod pipe.                                   |
| `utils/`         | `packages/utils/src` (`@rbp/utils`, minus the UI-only `cn.ts`) | `money.ts` (minor units, half-up rounding, bps), `pos-totals.ts` (order totals algorithm), `phone.ts` (`normalizePhone` → E.164), `ids.ts`, `dates.ts`, with their tests | **Port verbatim** (or import). Totals and rounding must match the FE to the cent; the `*.test.ts` files are ready-made unit tests.                                                                       |
| `api-client/`    | `packages/api-client/src`                                      | `endpoints.ts` = every call the FE makes (method, path, query, body type); `client.ts` / `errors.ts` = headers sent and how errors are read                              | Endpoint inventory and header/error contract (`Authorization`, `X-Location-Id`, `X-Device-Id`, error envelope).                                                                                          |
| `mocks/`         | `apps/web/src/mocks` (MSW)                                     | The in-browser mock backend: handlers per module, seed (`db/`), shared rules (`audit.ts`, `context.ts`, `inventory.ts`, `recipes.ts`, …) and `*.test.ts` API tests       | **Behaviour reference** when a doc is unclear: processing order, edge cases, exact error details. The `handlers/*.test.ts` files are the source of each doc's acceptance tests — port them as e2e tests. |
| `ASSUMPTIONS.md` | `docs/ASSUMPTIONS.md`                                          | Numbered business decisions `A-xxx` cited throughout the spec                                                                                                            | Look up the why behind a rule.                                                                                                                                                                           |

Priority when sources disagree: **spec docs > `types/` + `validation/` > `mocks/`** (the docs record
deliberate backend decisions that differ from the mock).

## Notes for using the code

- Imports between packages use the FE aliases `@rbp/types` and `@rbp/utils`. To compile the copies, map them:
  ```jsonc
  // tsconfig.json
  "paths": { "@rbp/types": ["fe-reference/types/index.ts"], "@rbp/utils": ["fe-reference/utils/index.ts"] }
  ```
  `validation/` needs `zod@^4`; `utils/ids.ts` needs `ulid`. `types/`, `validation/`, `utils/` and
  `api-client/` type-check standalone with those mappings (checked 2026-10-19).
- `mocks/` is reference only: it imports `msw` and FE app aliases (`@/lib/api`, `@/stores/…`) and is not meant to compile in the backend.
- Out-of-scope modules (purchasing, recipes, production, wholesale, attendance/roster) are included
  because the files cross-reference each other; Phase 1 builds only what `phase-1/` specifies.
- `types/dev.ts` and `mocks/handlers/dev.ts` are mock-only dev tools (tenant switcher, DB reset) — never built.
