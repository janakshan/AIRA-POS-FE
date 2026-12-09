# Frontend ticket OFFLINE-06: the rest of the day offline: returns, cash, shifts, customers, delivery

> **Status:** Done (2026-12-10; was Open 2026-12-08). Customer payments for seed / imported customers wait on BACKEND_TICKET_OFFLINE_18.

|            |                                                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Side       | **Frontend**                                                                                                                                                                                           |
| Priority   | P2: needed for a whole day offline (D2)                                                                                                                                                                |
| Raised     | 2026-12-08                                                                                                                                                                                             |
| Plan       | `docs/OFFLINE_MASTER_PLAN.md` §4.2, §4.3, §5.0 (B7), §9; decisions D6, D7, D8, D14                                                                                                                     |
| Depends on | BACKEND_TICKET_OFFLINE_11_SYNC_UPLOAD, BACKEND_TICKET_OFFLINE_06_X_REPORT_DAY_END; FRONTEND_TICKET_OFFLINE_03, \_05                                                                                    |
| Code       | `packages/api-client/src/real/staff.ts:205-248` (shifts, `:222, 241` PIN); `real/orders.ts:394` (returns), `:445-549` (delivery); `real/customers.ts:171`; `features/pos/components/return-dialog.tsx` |

## Why

A whole-day outage means the till also has to take returns, cash in / out, open and close shifts, add customers, take
credit payments and phone / delivery orders, and print a provisional close.

## Current code

- Shifts: `GET/POST /staff/cash-shifts`, events, close (`real/staff.ts:205-248`); open / close need a server PIN
  (`:222, 241`).
- Returns: `POST /orders/{id}/returns` (`real/orders.ts:394`).
- Customer payments: `POST /customers/{id}/payments` (`real/customers.ts:171`).
- Delivery: `/deliveries`, `/deliveries/{id}/status|assign`, riders (`real/orders.ts:445-549`).

## Change

All in the offline api group and engine from OFFLINE-05, each with its outbox `kind`:

1. **Returns / refunds** (`kind: return`, ids `rtn_` / `rtl_`, number `RTN-{LOC}-{TILL}-…`): against sales in the
   till's `sales` store (7 days, D14) or not yet uploaded; refund by cash or card; return receipt (OFFLINE-03) printed
   from the local data.
2. **Cash in / out** (`kind: cashEvent`, id `sfe_`): PIN through the offline check; drawer open.
3. **Shift open / close (B7)** (`kind: shiftOpen`, `shiftClose`, id `sft_`): offline PIN; close prints a
   **provisional** report marked "Not yet uploaded" from the till's own data (X report from OFFLINE-03 computed
   locally); every payment carries its `shiftId`.
4. **Customers** (`kind: customer`, `cus_`): new customer offline, searchable at once; credit sales add to the local
   `outstanding` copy (D6, no limit).
5. **Customer payments** (`kind: customerPayment`, `cpay_`, number `PAY-{LOC}-{TILL}-…`): balance in the copy goes
   down at once.
6. **Phone / delivery orders**: taken, sent to the kitchen and paid offline; rider assign / status disabled offline
   with "Needs connection".
7. **Group 3 while offline**: back-office routes and buttons show "Needs connection" (styled like `NeedsApiNotice` /
   `NeedsApiBadge`, `apps/web/src/components/needs-api.tsx`).
8. Contract + MSW for each `kind` in `/sync/upload` (mock writes into its db); i18n en / ta / si; both UI modes.

## Tests

- Unit: each kind's outbox record shape; dependencies (return after its order, shift events after shift open, payment
  after customer); provisional report totals = sum of the till's sales and cash events.
- Playwright (mock mode, offline): open shift with PIN → 5 sales → cash out → return one item → new customer on credit
  → credit payment → close shift (provisional report prints) → online → all records on the mock server once, shift
  totals match.

## How to verify

Mock mode end to end; real mode on the Dev tenant once the upload endpoint ships.

## Status

Built on `feat/offline-selling` (2026-12-08) in the offline engine: returns (RTN series, 7-day window), cash in /
out, drawer open, shift open / close with expected cash, customers and credit sales, customer payments (PAY series),
phone / delivery orders. Back-office screens offline show the `NEEDS_CONNECTION` error text from the engine or their
normal error state.

- Open: a dedicated "Needs connection" notice on back-office routes while offline; provisional till close print (D7).

## Re-check 2026-12-09 (offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: Shifts page opens offline. Remaining: **cash in / out and close shift fail offline when the shift was opened online after the snapshot; offline sales upload with no shift** (FRONTEND_TICKET_OFFLINE_11); X report offline shows "Something went wrong" (FRONTEND_TICKET_OFFLINE_19); provisional close print; "Needs connection" notice on back-office routes; returns / customers / customer payments offline not yet run live.

## Fixed 2026-12-10 (verified)

- **Shift items** (cash in / out, close, sales' shift) and **X report offline**: fixed in FRONTEND_TICKET_OFFLINE_11 and
  _19 (done).
- **Provisional close (D7)**: closing a shift offline prints "TILL CLOSE (PROVISIONAL)", marked "NOT YET UPLOADED"
  (float, cash sales, refunds, cash in / out, expected, counted, over / short; en / ta / si). Found on the way: staff
  actions waited for every list to refetch, and offline that took ~10 s (spinner, late print, "closed" message shown
  late): they now finish at once. Live: `30-day` "Closing offline prints a provisional till close" passes.
- **"Needs connection" on back-office screens**: offline, a screen the till can't serve shows "Needs the internet" +
  Try again instead of "Something went wrong" (`QueryError`). Unit: `components/query-error.test.tsx`; live: Stock,
  Sales report and Users offline show it.
- **Returns, customers, customer payments run live** (`e2e/offline/42-returns-customers.offline.ts`, 4/4 pass on
  the local server): a sale made offline returned with a manager PIN (RTN-MAIN-94-000003 printed); a new customer
  found by phone at once; Rs 100.00 received on account (balance down at once); back online all upload once (server:
  returned 1, the customer once, balance 1,090 → 990).
- Bugs this run found and fixed:
  - a customer payment taken offline had no `occurredAt`: the server refused every one (`INVALID_DATA`). Now sent
    (and the note). Unit: `engine.test.ts` checks the record.
  - customer search on the till didn't find a number typed as 077… (kept as +94…). Unit: `engine.test.ts`
    "found by the number as typed".
  - a refund slip printed the whole refund as "Rounding Off" (online too). Unit: `receipt-view.test.tsx`.
- **Backend**: a payment or sale for a customer whose id isn't `cus_` + ULID (seed `cus_CORP`) is refused on upload →
  BACKEND_TICKET_OFFLINE_18.
