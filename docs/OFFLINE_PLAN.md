# Offline selling: discussion and plan

## 1. Context

The client is worried that an internet outage stops sales. Today the app is **online only** (ADR-013). The service worker caches only the app files, never data. Every price, total, order id, order number, timestamp and PIN check comes from the server. If the network drops mid-sale, the till shows "You are offline" and can't save anything.

Goal: **a till keeps selling, taking payment and printing receipts and kitchen tickets during an outage, then sends everything to the server without anyone retyping it, without duplicate sales and without lost sales.**

## 2. Short answers to the client's questions

**Can we do _full_ offline, with everything working?**
Not sensibly, and he doesn't need it. Back-office work (purchasing, recipes, wholesale, reports, staff, settings) needs the shared database and other users' changes. Doing that offline would mean merge conflicts between several people's edits, and that is a big project. What protects the business is the **till**. So the recommendation is:

| Area                                                                                   | Offline behaviour                                            |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| POS selling: cart, held/table orders, payment (cash/card/other), receipt, KOT print    | **Works fully**                                              |
| Customer display (same machine)                                                        | Already works (BroadcastChannel, no API)                     |
| Viewing the catalogue, prices, tables, customers, today's sales on this till           | **Read-only from the local copy**                            |
| Discounts, voids, cancels with manager PIN                                             | Works, with a PIN check on the device. Audited when it syncs |
| Kitchen display screen on another device                                               | See §5. It needs a decision                                  |
| Back office (catalogue edits, stock, purchasing, reports, settings, staff)             | **Online only.** Shown as "Needs connection"                 |
| Online-only payments (QR / payment links), loyalty balance checks, credit-limit checks | Disabled offline, or allowed with a warning                  |

**Can we sync at specific times?**
Two directions, two answers:

- **Sales going up (till → server): as soon as the connection is back, not on a timetable.** A sale that sits on one device is at risk if that device breaks or is cleared. Reports, stock and other tills stay wrong until it uploads. While online, sales go straight to the server as they do now. The outbox is used only during an outage.
- **Data coming down (server → till): yes, on a schedule plus on change.** A full refresh of catalogue, prices, tables, employees and settings runs at opening time or overnight. Small updates arrive every few minutes while online (we already poll every 45 s). There is also a "Sync now" button and a forced sync before the day-end / shift-close report.

**Will offline handle all the data?**
The till keeps only what selling needs: active products and prices for its location, modifiers, tables, order types, payment methods, adjustments, receipt settings, employees with an offline PIN check, and customers (all of them or recent ones; see §8). It also keeps its own unsynced sales and today's sales. It does **not** keep full history, other locations' data or reports.

## 3. What has to change (findings from the code)

| Blocker today                                                                                                    | Where                                                       | Change needed                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Order id is made by the server; the client can't send one                                                        | `pos_backend/src/modules/orders/dto`, `generateId('Order')` | The client generates a ULID. The server accepts `id` on create, and the same id twice means the same order                                                        |
| `Idempotency-Key` is sent but **ignored by the backend** (the `IdempotencyKey` model exists but nothing uses it) | `packages/api-client/src/client.ts`, `schema.prisma:306`    | Build an idempotency interceptor on the backend. **Needed even without offline**, because a retried payment can be recorded twice today                           |
| Order number comes from one counter per location (`{LOC}-000001`)                                                | `DocumentSequence`, `documentNumberService`                 | Each device gets its own offline number series, e.g. `{LOC}-T2-000123` (see §6)                                                                                   |
| Totals, tax and discounts are calculated only on the server (`computeTotals`)                                    | backend orders service                                      | Share the pricing logic as a package (`packages/utils` or a new `@rbp/pricing`). The server checks it on sync and flags differences instead of rejecting          |
| `createdAt` and `paidAt` = server `now()`                                                                        | schema, payment SQL                                         | Accept the client's `soldAt` / `paidAt` for synced orders, and also record `syncedAt`                                                                             |
| PIN checked on the server; a verification lasts 2 minutes                                                        | `identity.service.ts`, `use-sensitive-action.ts`            | Check the PIN on the device against a downloaded hash. The sync payload carries `verifiedOffline: {employeeId, at, reason}` and the server writes the audit entry |
| Access token lasts 15 min and can't be refreshed offline                                                         | `auth.service.ts:370`, `lib/api.ts`                         | Offline, the till keeps working under the last signed-in user and device. On reconnect it refreshes via the 30-day cookie before uploading                        |
| Nothing stored on the device except carts in localStorage                                                        | `stores/*`, `lib/storage.ts`                                | Add an IndexedDB store (Dexie) for reference data and the outbox                                                                                                  |
| Kitchen board gets orders only by polling the server every 5 s                                                   | `features/kitchen/pages/kitchen-board-page.tsx`             | §5                                                                                                                                                                |
| Stock deduction                                                                                                  | `stock.service.ts` (no `assertCanSell` check)               | Fine as it is. Stock may go negative, and synced sales deduct when they arrive                                                                                    |

Things we can keep using:

- `cart-store.ts`: draft carts are already saved locally with product snapshots.
- The service worker already caches the app files, so the app opens offline after its first load.
- `use-pos-live-sync.ts` already handles going offline and coming back online.
- The offline banner in `packages/ui/src/primitives/states.tsx`.
- Customer display over BroadcastChannel.
- Order `version` locking.

## 4. Proposed design: offline-capable till in the browser

```
┌──────────── Till (browser / PWA) ────────────┐
│  POS screens                                  │
│     │ (same hooks as now)                     │
│  Offline-aware API layer (new, in real/)      │
│     ├─ online  → server as today              │
│     └─ offline → local engine:                │
│          • price with shared pricing package  │
│          • write order + payments to outbox   │
│          • print receipt / KOT locally        │
│  IndexedDB: reference data | outbox | today   │
│  Sync worker: pull (schedule + delta),        │
│               push outbox in order on reconnect│
└───────────────────────────────────────────────┘
                     │ HTTPS when available
              pos_backend (cloud)
         + idempotency, client ids, /sync endpoints
```

Key points:

1. **Screens don't change.** As with the mock/real/demo split, the offline switch sits in the API layer (`packages/api-client/src/real/` plus a new `offline/` group), not in components.
2. **Outbox**: one record per order with the whole final state (lines, adjustments, payments, verifications, timestamps), not a replay of every click. This is simpler and safer. Uploads go in creation order. Each upload is idempotent by order id. Results are `synced` / `needs attention` (e.g. product deleted, price differs) and appear on a "Sync status" screen for the manager.
3. **Mid-sale drop**: if a sale started online (server order exists) and the network drops before payment, the till takes it over as an offline order using the same id. The server merges it on sync using `version`.
4. **Pull**: `GET /sync/snapshot?locationId` gives a full copy. `GET /sync/changes?since=` gives updates. Both are versioned so the till knows how fresh its data is ("Prices last updated 08:02").
5. **Safety limits** (client to choose): how long to allow offline (e.g. 24 h) before forcing a sync; a warning when the outbox is large; card payments recorded with a reference from a stand-alone card terminal.
6. **Device protection**: warn on logout or browser-data clear while the outbox isn't empty, and use `navigator.storage.persist()` to request persistent storage.

## 5. The big decision: kitchen and multiple tills

A browser-only design keeps **each till** working on its own. During an outage:

- Two tills can't see each other's open table orders.
- The **kitchen display on another screen gets nothing**, because it reads from the cloud.
- Printed KOTs from the till still work, because printing uses the OS printer driver (`window.print`, USB/LAN printer).

Options:

- **A. Browser-only (recommended first step).** Kitchen relies on printed KOTs while offline. Each table stays on the till that opened it. Cheapest, and covers takeaway and counter shops fully.
- **B. Local in-store hub (later, if the client runs several tills plus a KDS).** A small always-on box in the shop (mini PC / Raspberry Pi running a slim Node service) on the LAN. Tills and KDS talk to it when the internet is down, and it syncs to the cloud. Everything in the shop keeps working together. Cost: hardware per shop, install and support, and a second backend to maintain.

Design A so B can be added later: the same sync protocol, with the hub acting as a "super-till".

## 6. Rules to agree with the client

- **Receipt numbers offline**: a separate series per till, e.g. `COL1-T2-000045`, printed on the receipt and kept as-is after sync. Check that this is acceptable for tax/IRD (Sri Lanka VAT invoices may need one continuous series per location).
- **Prices**: the till charges what it had cached. If the server's price changed in the meantime, the sale keeps the till's price and is flagged, not rejected.
- **Stock**: may go negative during an outage, and is corrected when sales upload.
- **Shift / cash drawer**: a shift open before the outage stays open. Opening or closing a shift offline is allowed, but the day-end Z report waits until everything has synced.
- **Customer credit / loyalty**: offline, credit sales are allowed up to the last known balance or blocked. The client chooses.
- **Who can use offline mode**: only devices registered as POS_TERMINAL, and only employees who signed in on that device before the outage.

## 7. Phases

| #            | Work                                                                                      | Repo                     | Value on its own                            |
| ------------ | ----------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------- |
| 0            | Backend idempotency interceptor; client keeps idempotency keys across a reload            | BE + FE                  | Fixes possible duplicate payments **today** |
| 1            | Client ULIDs for orders/payments; `soldAt`/`paidAt` accepted; per-device number series    | BE + FE                  | Groundwork                                  |
| 2            | Shared pricing package used by server and till; parity tests                              | both                     | Totals on the till match the server         |
| 3            | IndexedDB reference data + snapshot/delta endpoints; app opens and browses offline        | BE + FE                  | Read-only offline                           |
| 4            | Offline sale engine + outbox + sync worker + Sync status screen; local receipt/KOT print  | FE (+ `/sync/orders` BE) | **Offline selling**                         |
| 5            | Offline PIN check + audit on sync; offline time limits; guard against clearing the outbox | BE + FE                  | Sensitive actions offline                   |
| 6 (optional) | Local in-store hub for multiple tills + KDS                                               | new service              | Whole shop offline                          |

Each phase adds entries to `src/lib/integration.ts` (Capability / BACKEND_ISSUES), i18n strings in en/ta/si, and records to `docs/ASSUMPTIONS.md`.

## 8. Open questions for the client

1. How many tills per shop, and does any shop use a **kitchen display screen** (not just a printer)? This decides option A or B.
2. How long are typical outages: minutes, hours, or a full day? This sets the offline time limit.
3. Is a separate receipt number series per till acceptable for their tax invoices?
4. Which payments are taken? Cash plus a stand-alone card machine is fine offline. QR or online payments are not.
5. Should managers be able to void or discount offline (PIN checked on the device)?
6. Should credit-customer sales be allowed offline?
7. Do they need all customers on the till, or only the recent or regular ones?

## 9. Verification (when built)

- Unit tests: pricing parity between server and package; outbox order and idempotency (same order uploaded twice = one order); id and number generation.
- Playwright: use `context.setOffline(true)` during a sale → pay → print → reload the page (outbox survives) → back online → order appears on the server once, with the till's number and time.
- Live backend test **only in the dev tenant**, with Wi-Fi off on a real till during a sale, two tills at once, and the token expiring during a long outage.
