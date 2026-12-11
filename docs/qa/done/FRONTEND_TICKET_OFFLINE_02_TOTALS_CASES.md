# Frontend ticket OFFLINE-02: shared totals test cases

> **Status:** Done (2026-12-11).

|            |                                                                               |
| ---------- | ----------------------------------------------------------------------------- |
| Side       | **Frontend** (the same file is copied into the backend ticket)                |
| Priority   | P2: the offline till's totals must equal the server's                         |
| Raised     | 2026-12-08                                                                    |
| Plan       | `docs/OFFLINE_MASTER_PLAN.md` §10.4; decision D20                             |
| Depends on | BACKEND_TICKET_OFFLINE_02_TOTALS_CASES (the backend runs the same file)       |
| Code       | `packages/utils/src/pos-totals.ts:76` (`computeTotals`), `pos-totals.test.ts` |

## Why

Offline, the customer pays the till's total, and the server recalculates it on upload. Both sides have their own totals
code (`packages/utils/src/pos-totals.ts`, and `money.utils.ts` + `pricing.ts` on the server). One file of worked
examples, run by both repos, keeps them equal without sharing code (D20). A difference found later is flagged
`PRICE_DIFFERS`, but the cases should catch it before release.

## Current code

- `computeTotals(lines, settings, adjustments, …)` (`pos-totals.ts:76`) with `TotalsLine`, `TotalsSettings`,
  `TotalsAdjustment` (`:11-60`), integer minor units, half-up rounding, `allocate()` (`:193`).
- `pos-totals.test.ts` has hand-written tests, not a shared format.

## Change

1. `packages/utils/src/__fixtures__/totals-cases.json`: an array of cases
   `{ "name", "lines", "settings", "adjustments", "expected": { subtotal, discount, serviceCharge, charges, tax, total, perLine? } }`
   in a neutral shape (field names documented at the top of the file in a `"$schema"`-style `_doc` entry), covering at
   least: rounding (half-up at .5), item and bill percent discounts, fixed discounts spread across lines, price
   override, service charge on / off per order type, other charges, parcel packing per item, tax inclusive / exclusive,
   order-type prices, offered (free) items, cancelled quantities, a 0-total bill, large amounts (≥ Rs 10,000,000).
2. `packages/utils/src/totals-cases.test.ts`: maps each case to `computeTotals` inputs and checks `expected`.
3. A short `README` section in the fixture folder: how to add a case; rule "a change to totals adds a case first".
4. The file is attached to BACKEND_TICKET_OFFLINE_02_TOTALS_CASES; any later change is sent to the backend with the
   same name.

## Tests

The new test file itself, run with `pnpm --filter @rbp/utils exec vitest run src/totals-cases.test.ts`. At least 30
cases.

## How to verify

`pnpm test` green; changing one rounding rule in `pos-totals.ts` makes several cases fail.

## Status

Built on `feat/offline-selling` (commit 9c2e228): `packages/utils/src/__fixtures__/totals-cases.json` run against
`computeTotals`. Open: the backend running the same file (BACKEND_TICKET_OFFLINE_02). Can move to done once that lands.

## Re-check 2026-12-09 (offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Not live-testable. Remaining (code review): the backend's `test/fixtures/totals-cases.json` (15 cases) and ours (14) share **no** case; merge into one ≥ 30-case file in both repos, add the README.

## Fixed 2026-12-11 (verified)

- `packages/utils/src/__fixtures__/totals-cases.json` replaced with the backend's merged file (29 cases: our 14 + the
  backend's 15), byte for byte `pos_backend` 3bb0315 `test/fixtures/totals-cases.json`
  (`FE_HANDOFF_RECHECK_2026_12_11.md`).
- `totals-cases.test.ts` checks only the figures a case lists (the backend's cases list a few each), row by row in
  lines, charges and bill discounts; an extra or missing row still fails. Lines also give `unitPrice`.
- Owner's decision: an item discount covers **every line of its product**, parcel lines included, a fixed amount per
  line (`computeTotals`, `pos-totals.test.ts` "apply to every line of the product"). The cart shows it on both lines;
  the tooltip on the parcel line says so (en / ta / si). A-437.
- Result: **29 / 29 pass** on our side; no case of the backend's failed. Whole suite green (web 790, api-client 224,
  utils 76, ui 19, validation 9), typecheck and lint clean.
- Open question to the backend (no shared case yet): a POS price change applies to the dine-in line only on the till,
  but to every line of the product on the server (`money.utils.ts`, PRICE). A-437 (3).
