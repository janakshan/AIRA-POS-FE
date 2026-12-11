# Frontend ticket OFFLINE-21: offline bugs found in code review, not yet reproduced live

> **Status:** Done (2026-12-11). Raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`.

|          |                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------- |
| Side     | **Frontend**                                                                                    |
| Priority | P2 (each item says its own)                                                                     |
| Raised   | 2026-12-09                                                                                      |
| Found by | Code review of the working tree on 2026-12-09 (frontend + backend audits); live run where noted |
| Code     | see each item                                                                                   |

Each item needs a live repro (spec named) before it is fixed; mark them off here.

| #   | Bug                                                                                                                                                                                                                                                                        | Where                                            | Confidence                | Live status 2026-12-09                                                                                                                                                                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Merge / split skip the offline switch**: `wrap.ts:118-138` spreads `...o.orders` without wrapping `merge` / `split`. With "Work offline" on and the line up, Split on a bill made offline goes to the server (404); on a taken-over bill the server splits a stale copy. | `offline/wrap.ts`                                | High                      | Not run                                                                                                                                                                                                                                                                                       |
| 2   | **Writes to orders still only on the till go to the server once online** (pay / add item / reprint before the upload lands → "Order not found").                                                                                                                           | `offline/wrap.ts:73-83`                          | High logic, medium impact | Check Bills listed it while uploads were blocked (`20-risks` bug-4 step); reprint not proven (the duplicate number F-05 confused the check)                                                                                                                                                   |
| 3   | **Shifts upload sorted by kind, not time**: close S1 + open S2 offline → open S1, open S2, …, close S1 → server `SHIFT_OVERLAP`.                                                                                                                                           | `offline/push.ts:40-44`, `real/sync.ts:134`      | High                      | Blocked by OFFLINE-11 (close offline failed)                                                                                                                                                                                                                                                  |
| 4   | **Two tabs number at the same time**: `nextNumber` reads then writes `numbers` without a transaction; no "open in another tab" block.                                                                                                                                      | `offline/engine.ts:178-188`                      | Medium                    | Not run                                                                                                                                                                                                                                                                                       |
| 5   | **Snapshot wipes unsent customers / shift**: `pull.ts:47-59` replaces `customer` rows and `currentShift` while outbox records are pending.                                                                                                                                 | `offline/pull.ts`                                | Medium                    | Not run                                                                                                                                                                                                                                                                                       |
| 6   | **False CONFLICT HIGH**: the till sends `baseVersion: 0` for every taken-over order; the FE `Order` has no `version`.                                                                                                                                                      | `offline/engine.ts:346`, `real/sync.ts:355-359`  | Medium-high               | Table opened online + KOT + one more item offline + pay: **no** CONFLICT (`20-risks`). But POS Terminal 1 has 4 open CONFLICT HIGH issues from 04:37–04:39 today (orders cancelled on the till: MAIN-001440, MAIN-000004, MAIN-001437, MAIN-11-000001), so it happens on cancel / held orders |
| 7   | **Provisional day-end compare is always empty**: shift close sends `tillTotals: {expectedCash}`, the server compares `net` and `cash`.                                                                                                                                     | `real/sync-upload.ts:362`, `real/day-end.ts:112` | High                      | Not run (close offline blocked)                                                                                                                                                                                                                                                               |
| 8   | **No `totals` on uploaded orders** → `PRICE_DIFFERS` never fires; server total replaces the till's.                                                                                                                                                                        | `real/sync-upload.ts:130-223`                    | High                      | Not run                                                                                                                                                                                                                                                                                       |
| 9   | **`X-Device-Key` never sent**: sync runs on the login token; after it expires offline-made sales wait for a sign-in.                                                                                                                                                       | `runtime.ts:184`                                 | High                      | Not run (needs > 15 min token expiry)                                                                                                                                                                                                                                                         |
| 10  | `monitor.hold()` exists but nothing calls it during a payment.                                                                                                                                                                                                             | `connection.ts:204`                              | High                      | —                                                                                                                                                                                                                                                                                             |
| 11  | `olderThan` compares the build's hour with the `-N` of `minAppVersion` (a 00:30 build counts as older than `2026.12.08-1`).                                                                                                                                                | `runtime.ts:427-437`                             | Medium                    | —                                                                                                                                                                                                                                                                                             |
| 12  | Offline cash out has no "more than the drawer" check (online: `CASH_OUT_EXCEEDS_DRAWER`).                                                                                                                                                                                  | `offline/engine.ts`                              | Medium                    | —                                                                                                                                                                                                                                                                                             |

## Status 2026-12-09

Fixed and tested: 1 (merge / split online only), 2 (till-only orders read and written locally; listed in Check
Bills), 3 (shift records upload in time order), 4 (numbers under a lock shared by tabs), 5 (snapshot keeps unsent
customers and the till's shift), 7 (shift close sends `tillTotals.cash`), 10 (`monitor.hold()` around a payment),
11 (`olderThan` compares dates when the two version forms differ), 12 (offline cash out above the drawer refused,
`CASH_OUT_EXCEEDS_DRAWER`). Unit: `e2e-fixes.test.ts`, `version.test.ts`, `sync-upload.test.ts`; e2e `20-risks`,
`30-day`.

## Status 2026-12-10

Fixed and tested (A-436):

- **6** `baseVersion`: `Order.version` from `GET /orders/:id`, the feed and the snapshot's open orders; a bill
  taken over sends the version the till saw (0 when the copy has none). Unit: `e2e-fixes.test.ts`,
  `real/sync.test.ts`; live: `sync.live.test.ts` (bill changed online to version 1, paid offline → no CONFLICT).
- **9** `X-Device-Key`: uploads and heartbeats go with the till's key, signed in or not; a refused key never signs
  out. Unit: `client.test.ts`, `engine.test.ts`, `real/sync.test.ts`, `runtime.test.ts`; live: `sync.live.test.ts`
  (signed out: every record uploaded and a heartbeat with the key alone; a wrong key → 401 `DEVICE_KEY_INVALID`).

Still open (needs the backend first):

- **8** `totals` on uploaded orders: waits for the shared totals cases (BACKEND_TICKET_OFFLINE_02).

## Status 2026-12-11

Fixed and tested (A-437 (7)):

- **8** `totals` on uploaded orders: the order record carries the till's totals in the server's `OrderTotals` layout
  (plain minor units: subtotal, item and bill discounts, service and its rate, charges with `code` and
  `adjustmentId`, tax, total, item count; the packing row has no `adjustmentId`). The server recomputes; a
  different total raises `PRICE_DIFFERS` and keeps the till's. Lines and paid / due stay the server's. Unit:
  `real/sync-upload.test.ts` "till totals on an uploaded order"; live (local `pos_backend` 877adcb, till 92):
  `sync.live.test.ts` cash, discounted and credit sales upload with totals, the server's total equals the till's,
  no `PRICE_DIFFERS`.

All 12 items are done.
