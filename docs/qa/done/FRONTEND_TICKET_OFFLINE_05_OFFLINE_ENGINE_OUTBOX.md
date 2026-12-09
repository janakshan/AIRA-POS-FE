# Frontend ticket OFFLINE-05: offline selling: local engine, outbox and upload

> **Status:** Done (2026-12-09). Was: Open (2026-12-08).

|            |                                                                                                                                                                                                                               |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side       | **Frontend**                                                                                                                                                                                                                  |
| Priority   | **P1 of the release**: this is offline selling                                                                                                                                                                                |
| Raised     | 2026-12-08                                                                                                                                                                                                                    |
| Plan       | `docs/OFFLINE_MASTER_PLAN.md` §5.0 (B4, B6), §5.1, §5.2, §5.4, §5.5, §7.2, §7.3, §10.6                                                                                                                                        |
| Depends on | BACKEND_TICKET_OFFLINE_11_SYNC_UPLOAD (plus 01, 08, 10); FRONTEND_TICKET_OFFLINE_01, \_02, \_04                                                                                                                               |
| Code       | `packages/api-client/src/real/`; `features/pos/components/receipt-dialog.tsx:123-136`; `features/kitchen/components/use-kot-printer.tsx:30-45`; `features/pos/hooks/use-cart.ts`; `real/orders.ts:224, 652-673` (adjustments) |

## What the customer sees

With the internet down (or too slow), the offline till keeps selling: cart, tables, cash and card, receipt and kitchen
tickets print, numbers continue from its own series. When the connection is back, everything uploads by itself; a
badge shows "3 sales waiting to upload", and a Sync status screen lists anything the server refused.

## Current code

- Receipt print calls `POST /orders/{id}/receipt` before `window.print()` (`receipt-dialog.tsx:123-136`); receipt data
  from `useReceipt`, KOTs from `GET /kots`.
- `printAtTill` prints nothing when the kitchen screen is on (`use-kot-printer.tsx:43-45`).
- Discounts / charges / price overrides are created with `POST /pos-config/adjustments` and referenced by
  `adjustmentIds` (`real/orders.ts:224, 652-673`).
- The till already works out totals with `computeTotals` (`features/pos/hooks/use-cart.ts`).

## Change

1. **Offline api group** `packages/api-client/src/offline/` (beside `real/`): implements the order, payment, KOT,
   receipt, adjustment and table calls of `RbpApi` against the local db; `apps/web/src/lib/api.ts` picks real or
   offline per call from the connection monitor (OFFLINE-04). Screens and hooks don't change.
2. **Local engine** `features/offline/engine/`:
   - order create / update / lines / hold / cancel / void / move table on the copy of open orders, with till-made ids
     and numbers (OFFLINE-01), totals with `computeTotals`, `version` +1 per change;
   - adjustments with till-made ids **inside the order** (B6), with `verifiedOffline` from the offline PIN;
   - payments (cash, card with optional reference, split) with till-made payment ids, `occurredAt`, `shiftId`;
   - KOTs: lines split by `LocationProduct.stationId`, numbers from the KOT series, kept as printed.
3. **Local receipt and KOT (B4)**: build `Receipt` / `Kot` view models from the local order (same shape as the server
   answer) so `receipt-view.tsx` and `KotTicket` print unchanged; skip `POST /orders/{id}/receipt` offline (print count
   uploaded with the order). `printAtTill` also prints when the till is offline, with the cashier note "Kitchen screen
   unreachable: tickets printed here" (D1, D11).
4. **Mid-sale takeover**: a request that times out or fails during a sale moves that order to the engine with the same
   order id and `baseVersion`; a payment that hung is recorded with its till-made payment id (no double payment).
5. **Outbox** (Dexie `outbox` store): one record per finished thing `{ kind, id, data, deps, createdAt, appVersion,
schemaVersion, status: pending | sending | rejected, attempts, lastError }`; `sales` store keeps this till's sales for
   7 days (reprint, returns).
6. **Sync worker** `features/offline/sync/push.ts`: runs in **one tab only** (`navigator.locks.request('rbp-till')`;
   a second tab shows "The till is open in another tab"); when the monitor goes online: refresh the token or use the
   device key, upload in creation and dependency order, 50 per call, `POST /sync/upload`; `CREATED` / `DUPLICATE` /
   `MERGED` / `NEEDS_ATTENTION` → remove (move to `sales`), `REJECTED` → keep with the reason; backoff on errors;
   updates the last numbers from server answers.
7. **Sync status screen** (POS menu, both UI modes): pending count, rejected records with reason and "Retry", last sync
   time, copy freshness, Offline ready, "Sync now". Badge on the POS header.
8. **Contract + mocks**: `POST /sync/upload` in `endpoints.ts`, types in `packages/types/src/sync.ts`, MSW handler that
   writes uploaded records into the mock db (plain answer, per-record results), real adapter when the backend ships.
9. i18n (`offline.json`, `pos.json`), `integration.ts` capability `offlineUpload`, ASSUMPTIONS.md entries (takeover
   rule, outbox format).

## Tests

- Unit: engine builds the same totals as the cart; order → outbox record shape matches the contract; dependency order
  (customer before order, order before return, shift open before sales); uploading the same batch twice → mock db has
  one copy; `REJECTED` stays, others removed; Web Locks: second tab doesn't run the worker.
- Component: receipt built offline renders the same as the online receipt for the same order (snapshot test).
- Playwright (mock mode, `context.setOffline(true)`): sell takeaway → pay cash → receipt + KOT print → reload (outbox
  survives) → online → order on the mock server once, number `MAIN-01-…`; dine-in table opened online, finished
  offline; cash + card split offline; payment request aborted mid-way → one payment after upload.

## How to verify

Mock mode with the offline till set up (OFFLINE-04). Real mode on the local backend / Dev tenant once
BACKEND_TICKET_OFFLINE_11_SYNC_UPLOAD ships: Wi-Fi off on the till for a full lunch, then on; check every order once on
the server with the till's numbers and times.

## Status

Built on `feat/offline-selling` (2026-12-08), see A-424:

- Done: local engine (orders, payments incl. split, open items, KOTs, tables, adjustments, drawer), local receipt and
  KOT, outbox with actor / hash / app version, dependency-ordered upload in one tab (Web Lock), refused records kept and
  shown, sync panel in the header (both UI modes), MSW `/sync/upload` that applies records and raises issues,
  real sync adapter (`real/sync.ts`).
- Done differently: no replay of a write that failed online mid-request (it may have reached the server); the next tap
  runs locally instead.
- "Send again" per refused record (and "Send all again") in the sync panel: a fresh set of tries (2026-12-08).

## Re-check 2026-12-09 (offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: offline sales classic + modern, receipt + KOT print, outbox, upload, two tills at once (6 sales, 2.0 s), 40 sales (Pay p95 339 ms, 98 KB outbox, all uploaded), no duplicates on drop — pass. Remaining: drawer opening refused for ever (FRONTEND_TICKET_OFFLINE_13); upload starts ~80 s late after an offline reload (FRONTEND_TICKET_OFFLINE_18); "open in another tab" block / two-tab numbering (FRONTEND_TICKET_OFFLINE_21 #4); writes to till-only orders once online (#2); tests listed in the ticket.

## Fixed 2026-12-09 (verified)

- Bugs from the re-check: drawer opening refused (_13), upload ~80 s late after an offline reload (_18), two-tab
  numbering (_21 #4, numbers under a lock shared by tabs), writes to till-only orders once online (_21 #2): all done.
- **"Open in another tab"**: the first tab holds a lock while the till is open; a second tab shows "The till is also
  open in another tab. That tab uploads the sales; close one of them to avoid mix-ups." in the offline panel (en / ta /
  si) and takes over when the first closes. Only one tab uploads (Web Lock). Unit: `runtime.test.ts` "the till open in
  two tabs".
- **Tests from this ticket**, `engine.test.ts` "FRONTEND_TICKET_OFFLINE_05": order totals = the cart's `computeTotals`;
  one outbox record per sale with kind, id, time, actor, hash, app / schema version, order, baseVersion,
  catalogVersion, KOTs, approvals; CREATED / DUPLICATE / MERGED / NEEDS_ATTENTION leave the outbox and REJECTED stays;
  the receipt built offline equals the online adapter's receipt for the same order. Existing: dependency order,
  refused records kept, receipt + KOT built offline.
- Playwright on the local server (fix build): sell, receipt + KOT, reload with no network, upload once (`10-sell`);
  table opened online and finished offline (`20-risks`); split cash + card offline (`35-split-open-item`); no
  duplicate when the line drops mid-payment (2026-12-09 run).
