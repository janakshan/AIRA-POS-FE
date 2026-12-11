# Backend ticket OFFLINE-19: follow-ups from the 2026-12-11 re-check

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 877adcb (see below).

## Verified 2026-12-11 (local `pos_backend` pulled to 877adcb; code and tests read)

- **#1** `prisma/clear-sales.ts:180` and `prisma/order-cleanup.ts:198` call `requestResnapshot` inside the
  transaction; a dry run rolls back, so no till is asked. Test `test/api/off19.mjs` (7 checks: dry run → no flag,
  `--confirm` → every paired till of that tenant only, a snapshot clears it). Not run here: it runs `sales:clear
--confirm` on the local database.
- **#2** Decided: a price change covers every line (`money.utils.ts:163`). The backend added its own case 30 ("POS price
  change covers every line of its product, parcel included …"); the frontend took the backend's file byte for byte
  (our draft case 30 dropped, it tested the same rule). 30 / 30 pass on the till.
- **#3** `If-None-Match: *` and "304s don't count" (`off08.mjs`), D3 shift 1's X report (`off17.mjs`), D1 inactive
  till with a key (`off13.mjs`), comment date (`client-id.service.ts`): all in b015b49.
- OFFLINE-09 v2 (877adcb, docs only): the exact rule is HIGH when the approver lacks the permission at upload, the
  amount is over the threshold, or the till named another action; LOW otherwise. Our wording ("Approved with PIN while
  offline") makes no claim about role changes, so nothing changes.

|            |                                                     |
| ---------- | --------------------------------------------------- |
| Priority   | 1: medium (live data); 2: medium (decision); 3: low |
| Raised     | 2026-12-11                                          |
| Depends on | OFFLINE-02, OFFLINE-08                              |
| Size       | about half a day, plus one decision                 |

## 1. Live clean-up scripts can make tills miss changes (same gap as S1)

OFFLINE-08 S1 was fixed for the tenant copy and the demo fill: they call `requestResnapshot`. Two more scripts run
long transactions on **live** tenants and change data the tills keep a copy of (orders, including open ones, stock
levels, customer balances, KOTs):

- `prisma/clear-sales.ts:180` (timeout 300 s);
- `prisma/order-cleanup.ts:198` (timeout 120 s).

Rows count as final after 10 s (`sync-data.service.ts`), so a till's changes cursor can move past their rows before
they commit, and the till never gets them.

**Change:** call `requestResnapshot(tx, tenantId)` inside both transactions, as `tenant-copy.ts:403` does.
**Test:** after each script, every paired till of the tenant gets `resnapshot: true` on its next heartbeat.

## 2. Decision: a POS price change on a product that is both dine-in and parcel

The till applies a price change (`PRICE` adjustment) only to the product's **dine-in** line (A-407,
`packages/utils/src/pos-totals.ts`); the server applies it to **every** line of the product (`money.utils.ts`, PRICE
filter). An offline sale like that is flagged `PRICE_DIFFERS` on upload. No shared case covers it.

**Decided 2026-12-11: every line of the product**, as the server already does (the same rule as item discounts).
The till was changed to match. The frontend added case 30 to the shared `totals-cases.json` ("price change on a
product eaten in and as a parcel: the new price on every line of it (OFFLINE-19)"); it passes on the till and on the
server's `computeTotals` at 3bb0315 (30 / 30).

**Ask:** copy the frontend's `packages/utils/src/__fixtures__/totals-cases.json` (30 cases, attached) over
`test/fixtures/totals-cases.json` and run the spec. No server change needed.

## 3. Small

- `client-id.service.ts:110` comment says "decided 2026-12-10"; the owner answered on 2026-12-11.
- `off08.mjs`: `If-None-Match: *` is untested, and the `W/` / list checks don't show those requests are left out of
  the 30 / hour count.
- `off06`: D3 checks only the second shift's X report; D1 has no test for an `isActive: false` till.
