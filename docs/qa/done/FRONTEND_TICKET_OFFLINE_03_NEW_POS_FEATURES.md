# Frontend ticket OFFLINE-03: new till features needed by the release (online first)

> **Status:** Done (2026-12-09). Was: Open (2026-12-08).

|            |                                                                                                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side       | **Frontend**                                                                                                                                                                                                                                            |
| Priority   | P2: part of the one offline release (D17)                                                                                                                                                                                                               |
| Raised     | 2026-12-08                                                                                                                                                                                                                                              |
| Plan       | `docs/OFFLINE_MASTER_PLAN.md` §4.4, §9.2                                                                                                                                                                                                                |
| Depends on | BACKEND_TICKET_OFFLINE_03_SPLIT_PAYMENT, \_04_MERGE_SPLIT_TABLES, \_05_OPEN_ITEM, \_06_X_REPORT_DAY_END, \_07_RETURN_RECEIPT                                                                                                                            |
| Code       | `features/pos/components/payment-dialog.tsx:33`; `features/pos/hooks/use-sale-actions.ts:400-406`; `features/pos/components/receipt-dialog.tsx:123-136`; `packages/api-client/src/real/orders.ts:418, 451, 475`; `features/staff/pages/shifts-page.tsx` |

## Why

These don't exist even online today, but the offline release includes them (D17), and the offline engine
(OFFLINE-05) has to produce the same records. Building them online first gives one behaviour in both modes.

## Current code

| Feature               | Today                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| Split / mixed payment | "one method per sale (split payment is future)" (`payment-dialog.tsx:33`); server accepts part cash     |
| Merge tables          | Only transfer (`use-sale-actions.ts:400-406`, `POST /orders/{id}/transfer-table`, `real/orders.ts:475`) |
| Split bill            | Not present                                                                                             |
| Open item             | Not present; every line needs a `productId`                                                             |
| X report / day-end    | Shifts screen only (`features/staff/pages/shifts-page.tsx`); no report                                  |
| Return receipt        | `returnReceipt: unsupported` (`real/orders.ts:418`); printing a return unsupported (`:451`)             |

## Change

For each feature: contract in `packages/api-client/src/endpoints.ts`, types in `packages/types`, **MSW handler with a
plain answer** (the server lacks these; no copy of server rules), real adapter in `real/` when the backend ticket
ships, `Capability` entry in `src/lib/integration.ts` (button wrapped and disabled with the "Needs API" tooltip until
then), strings in `locales/{en,ta,si}/pos.json`, both UI modes (modern and classic).

1. **Split / mixed payment** (`payment-dialog.tsx`, classic payment screen): several tenders (cash, card, other
   enabled methods), running "left to pay", change only from cash, card reference optional (D13). Each tender is one
   `POST /orders/{id}/payments` with its own idempotency key (and payment id after OFFLINE-01). Receipt lists all
   tenders.
2. **Merge tables** (tables screen + POS table picker): pick a second open table → one bill; needs PIN
   (`restaurant.table.merge`, new sensitive action in `packages/types/src/sensitive-actions.ts`).
3. **Split bill**: by item (move lines to a new bill) or by equal parts; new bills get their own numbers.
4. **Open item**: "Open item" key on the quick pad / search; name, price, tax class; permission `pos.openItem`.
   Receipt and KOT print the typed name.
5. **X report**: on the till (POS menu) and the shifts page: sales by method, refunds, cash in / out, expected cash for
   the current shift; printable (80 mm, `receipt-view` print rules).
6. **Day-end**: new page under Sales (nav item with `screenId`, `release` until the backend ships): tills and their
   shifts, "waiting uploads" per till (OFFLINE-07 heartbeat), Close day / Force with reason (PIN), final report print.
7. **Return receipt**: view and print a return (`RTN-…`) from sales history and after a return.

## Tests

- Component tests per dialog (vitest + testing-library), as in `features/pos/pages/pos-home-page.test.tsx`.
- Mock handler tests in `apps/web/src/mocks/handlers/orders.test.ts`.
- `real-api.test.ts` for each new adapter call when the backend lands.
- Playwright (mock mode): cash + card split pays a bill; merge two tables and pay once; open item prints its name;
  X report totals equal the sales made.
- `locale-parity.test.ts`.

## How to verify

Mock mode on both UI modes, then real mode on the Dev tenant per feature as each backend ticket ships.

## Status

Built on `feat/offline-selling` (2026-12-08), online first, mock mode tested:

- Split / mixed payment (A-417): connected in real mode (server takes part payments).
- Merge tables and split bill by items (A-419), return receipts (A-420), X report (A-421), day-end (A-422),
  open item (A-418): behind Needs API / release 2 until the backend tickets ship.
- Split in equal parts (÷ 2…6 in the payment step, the next person's share filled in after each payment; the last
  share pays the rest) and the open item's kitchen station (KOT to that station; none = no ticket): built 2026-12-08.
- Done 2026-12-08: per-location `openItemEnabled` (A-428) and equal parts on the classic cash screen (÷ 2…6 under
  Split payment; the share goes in the entry and on the first quick-cash button).
- Note for the backend: the day-end screen needs `GET /reports/day-end/preview` (add to BACKEND_TICKET_OFFLINE_06).

## Re-check 2026-12-09 (offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: split payment offline took a card part and uploaded it right (MAIN-97-000006 OPEN, Rs 550 due); X report online shows the shift; return receipts, merge and split checked on the server (BACKEND 03/04/07 moved to done). Remaining: Playwright for split (both parts) / merge / split bill / open item (the open-item run didn't reach the button); merge button not hidden without `pos.order.merge`; merge / split skip the offline switch (FRONTEND_TICKET_OFFLINE_21 #1).

## Fixed 2026-12-09 (verified)

The remaining items from the re-check are closed:

- **Merge button hidden without `pos.order.merge`** (modern and classic, as Split already was): the server answers 403
  to a user without it whatever PIN is given. Unit: `restaurant-flow.test.tsx` "offers no Merge to a user without the
  merge permission".
- **Merge / split skip the offline switch**: FRONTEND_TICKET_OFFLINE_21 #1 (merge and split are online only on an
  offline till).
- **Playwright on the local server** (fix build, `qa/offline-2026-12-09-fix/logs/`):
  - `35-split-open-item.offline.ts` (classic): split payment offline in 2 equal parts, cash then card →
    `MAIN-94-000007` PAID with 2 payments on the server; open item "QA offline cake" Rs 12.34 offline →
    `MAIN-94-000008` PAID with the typed name and price. The spec was fixed for the classic cash screen (no "Exact"
    button; the price is typed on the dialog's keypad).
  - `38-merge-split.offline.ts` (new): merge B1 into O3 with a manager PIN (one bill with both items, B1 closed as
    merged), split bill (one item to a new bill on the same table), and split offline says "This needs the internet".

Return receipts, X report and day-end were checked live in the 2026-12-09 run and in FRONTEND_TICKET_OFFLINE_19.
