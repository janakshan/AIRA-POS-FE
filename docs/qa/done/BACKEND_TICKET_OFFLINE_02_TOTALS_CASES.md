# Backend ticket OFFLINE-02: shared totals test cases

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 3bb0315 (see below).

## Verified 2026-12-11 (read the code and tests at `pos_backend` 3bb0315; tests read, not run here)

**Done.** `test/fixtures/totals-cases.json` is byte for byte the frontend's merged file (29 cases), run by
`src/common/utils/totals-cases.spec.ts` (now also compares each charge's `code`); a parcel line never gets service
(`money.utils.ts:206-207`). Frontend: 29 / 29 pass, item discount on every line of its product (A-437,
FRONTEND_TICKET_OFFLINE_02). Open point: price change on a dine-in + parcel product, BACKEND_TICKET_OFFLINE_19.

## Re-check 2026-12-10 (read the code at `pos_backend` a988368; supersedes the older "Remaining" lists below)

**Not done.** The backend fixture (`test/fixtures/totals-cases.json`, 15 cases) and the frontend one
(`packages/utils/src/__fixtures__/totals-cases.json`, 14 cases) share no case.

- Merge them into one file (29 cases), the same file in both repos; both test suites must pass on all of them. A case
  that fails on one side means the two totals calculations differ, and that difference needs fixing.

|              |                                                                                         |
| ------------ | --------------------------------------------------------------------------------------- |
| Frontend ref | `packages/utils/src/pos-totals.ts`; `packages/utils/src/__fixtures__/totals-cases.json` |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §10.4, D20; phase 2                                       |
| Priority     | Medium (needed before offline sales are uploaded)                                       |
| Raised       | 2026-12-08                                                                              |
| Depends on   | none                                                                                    |
| Size         | about 2 days                                                                            |

## Background

The till and the server each have their own totals code:

- Frontend: `computeTotals(lines, settings, currency, adjustments)` in `packages/utils/src/pos-totals.ts` (used by the
  till and the mock API).
- Backend: `computeTotals` in `src/common/utils/money.utils.ts:157` and `pricing.ts` (both pure), fed by
  `order-totals.sql.ts` (`totalsLines`, `totalsAdjustments`, `parcelChargeFor`, which read the database).

Offline, **the till's total is what the customer pays** (plan §2). On upload the server recalculates and flags any
difference as `PRICE_DIFFERS` (OFFLINE-11). The two sides must agree, or every offline sale gets flagged. A-411
already shows they can drift.

Decision D20: no shared code package. Instead, **one file of test cases that both repos run**.

## Ask

1. Copy `packages/utils/src/__fixtures__/totals-cases.json` from the frontend repo into the backend tests (for
   example `test/fixtures/totals-cases.json`), and add a jest test that, for every case, builds the backend input and
   checks `computeTotals` returns the `expected` figures.
2. When a totals rule changes on either side, add or change a case in **both** repos in the same release.

### File format

```jsonc
{
  "version": 1,
  "currency": "LKR",
  "cases": [
    {
      "name": "bill discount 10% spread over two lines, service 10%, tax exclusive 18%",
      "lines": [
        // same fields as TotalsLine in pos-totals.ts
        {
          "productId": "prd_A",
          "unitPrice": 45000,
          "quantity": 2,
          "taxMode": "EXCLUSIVE",
          "serviceCharge": true,
        },
        {
          "productId": "prd_B",
          "unitPrice": 15000,
          "quantity": 1,
          "taxMode": "INCLUSIVE",
          "serviceCharge": false,
          "serviceType": "TAKEAWAY",
        },
      ],
      "settings": {
        "serviceChargeBps": 1000,
        "taxRateBps": 1800,
        "parcelPacking": { "amount": 2000, "label": "Packaging" },
      },
      "adjustments": [
        // ACTIVE adjustments only, same fields as TotalsAdjustment
        {
          "id": "adj_1",
          "kind": "DISCOUNT",
          "scope": "ORDER",
          "mode": "PERCENT",
          "value": 1000,
          "label": "10% off",
        },
      ],
      "expected": {
        // the OrderTotals fields that are compared; amounts are minor units
        "subtotal": 105000,
        "lineDiscounts": 0,
        "discountTotal": 10500,
        "serviceCharge": 8100,
        "tax": 14580,
        "total": 117180,
        "itemCount": 3,
        "charges": [{ "id": "parcel-packing", "amount": 2000 }],
        "billDiscounts": [{ "id": "adj_1", "amount": 10500 }],
      },
    },
  ],
}
```

(The figures in this example are placeholders; the file in the frontend repo holds the real expected values.)

The cases cover at least:

- half-up rounding on odd amounts;
- percent and fixed item discounts (fixed capped at the line), several on one line, in order;
- percent and fixed bill discounts spread across lines (largest remainder, exact to the cent);
- POS price change (`PRICE`), last one wins;
- service charge by rate, waived by a `SERVICE` charge adjustment of 0, overridden by another rate;
- other charges, fixed and percent of the net after discounts;
- tax inclusive and exclusive lines on one bill;
- parcel items on a dine-in bill (no service charge, packing per item, A-407);
- order-type prices (the line already carries the order-type price);
- open items (OFFLINE-05: no `productId`, own tax mode).

## Acceptance

- The backend test runs every case in the file and passes.
- The frontend test (`packages/utils/src/pos-totals.cases.test.ts`) runs the same file and passes.
- A deliberate change to rounding on either side breaks that side's test.

## Example

Not an endpoint. Run with `npm test -- totals-cases`.

## Frontend side

The frontend adds the file and its test first; this ticket only asks the backend to run the same file. Until it does,
`PRICE_DIFFERS` on uploads is the safety net (the till's total is kept).

## Re-check 2026-12-09 (offline E2E run on local `pos_backend` 21199ea, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Remaining: the backend fixture (15 cases) and the frontend one (14) share no case; merge to one file in both repos.
