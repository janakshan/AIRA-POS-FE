# Frontend ticket OFFLINE-10: an offline sale reuses the number of an online sale made on the same till

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Side     | **Frontend**                                                                                                                   |
| Priority | **P1** (two customers hold receipts with the same number)                                                                      |
| Raised   | 2026-12-09                                                                                                                     |
| Found by | F-05, `20-risks.offline.ts` (MAIN-96-000001, MAIN-98-000001), also seen on the user's till 11 this morning (MAIN-11-000001-D1) |
| Code     | `offline/engine.ts:178-188` `nextNumber`; `offline/pull.ts` (`till.lastNumbers` only from the snapshot)                        |

## What happens

On an offline till (till code set) the **server** numbers the till's **online** orders from the same per-till series
(`MAIN-96-000001` for table B1 opened online). The till's own counter only learns the last number from a full
snapshot (`till.lastNumbers`), so the next sale made offline prints **the same number** (`MAIN-96-000001`). On upload
the server stores it as `MAIN-96-000001-D1` and raises `NUMBER_DUPLICATE` (MEDIUM). The paper receipt the customer
has does not match the server.

Server evidence (local seed): `MAIN-96-000001 PAID DINE_IN B1` and `MAIN-96-000001-D1 PAID TAKEAWAY`;
`MAIN-98-000001` / `MAIN-98-000001-D1` (second run); `MAIN-11-000001-D1` on POS Terminal 1 (2026-12-09 04:34).

## Change (one of, decide with the backend: BACKEND_TICKET_OFFLINE_15)

- After every online write that returns a number on an offline till (order, KOT, return, payment, shift), feed the
  number into the till's `numbers` meta (`mergeNumbers`), so the counter never goes back; and/or
- the changes feed / heartbeat answer carries `till.lastNumbers`, applied on every sync.

## Acceptance

- [x] Open a table online on an offline till, cut the cable, sell: the offline sale gets the **next** number.
- [x] No `NUMBER_DUPLICATE` issue in `20-risks.offline.ts` "table opened online … paid offline" followed by a sale.

## Fixed 2026-12-09 (verified)

Online answers feed the till's number counters (`till.noteNumbers`, `parseTillNumber`), and `nextNumber` runs under a lock shared by tabs (`navigator.locks`). e2e `20-risks`: table B1 `MAIN-93-000012` online, next offline sale `MAIN-93-000013`, no `NUMBER_DUPLICATE`. Unit: `e2e-fixes.test.ts` (numbers).

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
