# Offline selling: master plan

|              |                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status       | **Plan.** Client decisions taken 2026-12-08. Phase 0 (idempotency) is already live; nothing else built                                                                    |
| Replaces     | `OFFLINE_PLAN.md` (frontend, 2026-11-30) and `BACKEND_OFFLINE_PLAN.md` (backend, 2026-11-30)                                                                              |
| Code checked | Validated against the code 2026-12-08: frontend `feat/api-integration` fac2f1b; backend `pos_backend` 2c0b5e5 (2026-12-07). File references below are from those versions |
| Backend      | `pos_backend` is read-only for this repo: backend work goes out as `docs/qa/todo/backend/BACKEND_TICKET_OFFLINE_*.md`                                                     |

---

## 1. In one minute

- Today the till is **online only**. If the internet drops or is very slow, it can't save a sale.
- After this work, the **offline till** (the shop's main POS computer) **keeps selling through an outage of a whole day
  or more**: cart, tables, cash and card payments, receipts, kitchen tickets, refunds, cash drawer, credit customers.
- Every finished sale is saved on the till in an **outbox**. When the connection is back, the till **uploads it
  automatically**: no retyping, no duplicate, nothing lost.
- **Slow internet counts as offline**: the till notices and switches by itself.
- The server **accepts every uploaded sale** (the customer already paid). Anything unusual (price changed, stock
  short, refund approved offline) is **saved and flagged** for the owner to review.
- **Back office** (product edits, stock, purchasing, reports, settings) stays **online only**.
- It comes as **one release**, switched on per shop with the setting **"Offline selling"**.

---

## 2. The one rule that shapes everything

Today every API call is a **command**: the server checks it and may refuse it (`409`, `422`, `428`).
An uploaded offline sale is a **fact**: the customer paid and left. The server can't refuse it.

|                      | Online (today)           | Upload of offline work (new)                                                    |
| -------------------- | ------------------------ | ------------------------------------------------------------------------------- |
| Meaning              | "Please do this"         | "This already happened"                                                         |
| Business rule broken | Refuse                   | **Accept and flag** for a manager                                               |
| Refused only when    | any rule fails           | the data is invalid: wrong tenant, revoked device, bad shape, impossible values |
| Totals               | Calculated by the server | **The till's total counts**; the server recalculates and records any difference |

Both paths use **the same business code** on the server (§10.6), or online and offline sales slowly drift apart.

---

## 3. Decisions (2026-12-08)

| #   | Question                         | Decision                                                                                                                                                                                                                               |
| --- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Kitchen screen on another device | **Varies per tenant.** Browser-only design for everyone. Tenants with a kitchen screen get **automatic KOT printing at the till while offline**. An in-shop hub (§13) only later, on request                                           |
| D2  | How long are outages             | **Up to a whole day or more.** 24 h offline without a flag; older sales accepted but flagged; over 7 days rejected unless an admin allows it                                                                                           |
| D3  | Slow internet                    | **Detected automatically and treated as offline**, plus a manual "Work offline" switch (§5.2)                                                                                                                                          |
| D4  | Receipt numbers                  | **One series per till, used all the time** (online and offline), e.g. `MAIN-01-000045`: the common POS practice (§6). Only in shops with "Offline selling" on (D16). **Going ahead with this**; the accountant check is deferred (§16) |
| D5  | Manager actions offline          | **Every action needed for daily sales**, including void of a paid sale and refunds. Each is marked "approved offline", audited and listed for review                                                                                   |
| D6  | Credit customers offline         | **Allowed.** A credit sale adds to the customer's outstanding balance, as online. (The server has no credit limit today, so there is no limit to check)                                                                                |
| D7  | Closing the day offline          | **Yes**: the till closes with a **provisional** report; the official day-end completes automatically once every till has uploaded. A manager can force it with a reason                                                                |
| D8  | Customers on the till            | **All customers** (name, phones, outstanding balance). 50,000 customers is only a few MB                                                                                                                                               |
| D9  | Payments offline                 | **Cash and card.** Card through the shop's stand-alone card machine; the till records the method and an optional reference (D13). QR and online payments are off while offline                                                         |
| D10 | Offline features                 | **Group 1 and Group 2** (§4) are included; Group 3 stays online only                                                                                                                                                                   |
| D11 | Printing offline                 | **Everything prints on the offline till's default printer** (receipts and all KOTs, every station), automatically, with no print dialog (§7.2)                                                                                         |
| D12 | Which devices work offline       | **Chosen per device** in Settings → Devices ("Offline till"). By default one per location, the main POS computer; other devices say "No internet: use the main till" (§7.1)                                                            |
| D13 | Card reference                   | **Optional** on offline card payments                                                                                                                                                                                                  |
| D14 | Returns window                   | **7 days** of the till's own sales kept for offline returns                                                                                                                                                                            |
| D15 | Offline till hardware            | **Desktop computers only** (Windows, Mac or Linux) with **Chrome or Edge**, app installed. Tablets and phones stay online only. Safari is not supported (it can clear stored data)                                                     |
| D16 | Who gets it                      | **Per tenant**: one setting "Offline selling" turns on offline tills and per-till numbering together. Other shops keep today's numbering (`MAIN-000123`) and behaviour. Also the kill switch                                           |
| D17 | Release                          | **One release** with Group 1 and Group 2, including the small features that don't exist online yet (§4.4). **Staff clock-in and SMS / WhatsApp receipts follow later** (they need an attendance module and an SMS provider)            |
| D18 | Staff offline                    | **Any employee of the location** can switch in with their PIN on the offline till (which stays signed in to the shop's account). Covers shift changes during a long outage                                                             |
| D19 | Manager PIN offline              | **Slow offline PIN check + owner review** (§8). PINs stay 4 digits; the remaining risk is written down                                                                                                                                 |
| D20 | Keeping totals equal             | **Shared test cases** run in both repos (§10.4). No shared code package                                                                                                                                                                |

---

## 4. What works offline

### 4.1 Core selling (always)

- Cart, product search, barcode scan, quick pad, order types
- Cash and card payment, change, receipt print
- KOT print (automatic while offline for tenants with a kitchen screen, D1)
- Customer display on the same machine (already works: BroadcastChannel, no API)

### 4.2 Group 1: needed for a normal day (included)

| Feature                               | Offline behaviour                                                                                                                                                                                                                             |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tables: open, move, merge, split bill | **All the location's open tables**: the offline till keeps a copy of every open order (§7.1), so it can take over a table opened on any device before the outage. With more than one offline till, a table belongs to the till that opened it |
| Split / mixed payments                | Cash + card in any mix, several payments per bill, change                                                                                                                                                                                     |
| Held orders                           | Online, a held order is saved on the server (`POST /orders/{id}/hold`). Offline it is an outbox record with status `HELD`; the browser draft (one per device) stays as today                                                                  |
| Reprint receipts and KOTs             | From the sales kept on this till                                                                                                                                                                                                              |
| Returns / refunds                     | Against sales kept on this till (its own sales of the last 7 days, plus anything not yet uploaded). Older sales: online only                                                                                                                  |
| Cash in / cash out                    | Recorded as shift events with the till's id and time, uploaded with the shift                                                                                                                                                                 |
| Shift open / close                    | Works, with the offline PIN check; close prints a **provisional** report (D7)                                                                                                                                                                 |
| X report (this till, today so far)    | Calculated on the till from its own sales and cash events                                                                                                                                                                                     |

### 4.3 Group 2: useful extras (included)

| Feature                                  | Offline behaviour                                                                                  | Note                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| New customer                             | Created with a till-made id; usable at once                                                        | Duplicate phone found on upload → flagged `CUSTOMER_DUPLICATE` |
| Credit customer pays off their balance   | Recorded as a customer payment; the till's copy of the balance goes down at once                   | Ledger posted when uploaded                                    |
| Phone and delivery orders                | Taken, sent to the kitchen and paid offline. Rider assignment and tracking wait for the connection |                                                                |
| Open item (name and price typed in)      | Line with no product, name and price typed, needs a permission                                     | New online too (§4.4)                                          |
| Barcode / price lookup, last known stock | From the local copy; stock shows "as of 08:02" and is read-only                                    |                                                                |

### 4.4 New features this release needs (online and offline)

The code check found that these don't exist **even online** today. They are built for both modes in this release (D17).

| Feature               | Today                                                                                       | Backend work                                                         | Frontend work                                 |
| --------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------- |
| Split / mixed payment | One method per sale (`features/pos/components/payment-dialog.tsx:33`); server accepts parts | Check part payments of different methods add up; change on cash only | Payment dialog with several tenders           |
| Merge tables          | Only move (`POST /orders/{id}/transfer-table`)                                              | New merge operation (lines, payments, versions, KOT history)         | Merge action on the tables screen             |
| Split bill            | Not present                                                                                 | New split operation (new order ids and numbers)                      | Split dialog (by item / by amount)            |
| Open item             | `OrderLine.productId` is a required foreign key                                             | Nullable product on a line + name / price / tax, permission          | "Open item" key with name and price           |
| X report              | No report endpoint or screen                                                                | X report per till / shift                                            | X report screen and print                     |
| Location day-end      | No day-end; shifts close one by one                                                         | Day-end record, pending while tills have uploads waiting, force      | Day-end screen, provisional and final reports |
| Return receipt        | Unsupported in real mode (`packages/api-client/src/real/orders.ts:418,451`)                 | Return receipt data                                                  | Return receipt view and print                 |

### 4.5 Follows the release (D17)

| Feature                    | Why later                                                                         |
| -------------------------- | --------------------------------------------------------------------------------- |
| Staff clock-in / clock-out | No attendance model on the server (nav `release: 2`); a whole module to build     |
| SMS / WhatsApp receipts    | No sending service; needs a provider contract. Offline: queued, sent on reconnect |

### 4.6 Group 3: online only (shown as "Needs connection")

- Product, price and category edits (tills would disagree about prices)
- Stock counts, transfers, adjustments, purchasing, production, recipes
- Wholesale invoices and routes
- Reports beyond this till's own sales; dashboard
- Settings, staff and user management, devices
- Loyalty (doesn't exist yet)
- QR and online payments (D9)

---

## 5. How it works

### 5.0 Blockers found in the code (build first)

| #   | Blocker today                                                                                                                                                                                                                   | Fix                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| B1  | **The app doesn't open offline.** The service worker serves the app files, but `RequireAuth` waits for `/me` and shows `BootLoader` forever (`apps/web/src/features/auth/components/guards.tsx:29-46`)                          | Keep `/me` (user, tenant, `kitchenScreen`, permissions, features) in the offline copy and start from it          |
| B2  | **A network error during token refresh signs the cashier out.** `refreshOnce` turns any error into `false` (`packages/api-client/src/client.ts:205-207`), then `onUnauthenticated` → `signOut()` (`apps/web/src/lib/api.ts:24`) | Only a definite `401` from refresh signs out; a network error keeps the session. **Worth fixing now** (phase 0b) |
| B3  | **Offline writes pause silently.** TanStack's `onlineManager` follows `navigator.onLine` (`apps/web/src/app/query-client.ts:8`), so a Pay waits as "paused"                                                                     | The offline layer controls the network mode; a write is either sent or taken over offline, never paused          |
| B4  | **Receipts and KOTs come from the server.** `doPrint` calls `POST /orders/{id}/receipt` before `window.print()` (`features/pos/components/receipt-dialog.tsx:123-136`); tickets come from `GET /kots`                           | Build the receipt and KOTs locally from the order, KOTs split by `LocationProduct.stationId`                     |
| B5  | **30 s request timeout** (`DEFAULT_TIMEOUT_MS`, `client.ts:44`), too long at the counter                                                                                                                                        | Shorter timeout for till writes (phase 0b), then taken over offline by the connection monitor (§5.2)             |
| B6  | **Discounts / charges / price overrides are separate server records** (`POST /pos-config/adjustments`, which uses up the PIN approval); the order only carries `adjustmentIds`                                                  | Offline adjustments get till-made ids and travel inside the order record                                         |
| B7  | **Shift open / close and cash in / out need a PIN check on the server** (`packages/api-client/src/real/staff.ts:222,241`)                                                                                                       | Same offline PIN path as other approvals (§8)                                                                    |

### 5.1 Picture

```
┌──────────── Offline till (Chrome / Edge, installed app) ──┐
│  POS screens (unchanged: same hooks as now)               │
│     │                                                     │
│  Offline-aware API layer (real/ + new offline/)           │
│     ├─ online  → server as today                          │
│     └─ offline → local engine:                            │
│          • totals with computeTotals (@rbp/utils)         │
│          • write records to the outbox                    │
│          • build + print receipt / KOTs locally           │
│  IndexedDB: reference copy | outbox | sales | meta        │
│  Connection monitor (online / slow / offline)             │
│  Sync worker (one tab only): pull, push outbox in order   │
└───────────────────────────────────────────────────────────┘
                     │ HTTPS when available
              pos_backend (cloud)
   idempotency (live) + till-made ids + /sync/* endpoints
```

### 5.2 Online, slow, offline: the connection monitor

- The API layer times every request and watches `navigator.onLine`. (Today only `use-pos-live-sync.ts` skips a sync
  when `navigator.onLine` is false; there is no slow-connection detection.)
- **Switch to offline** when the browser reports offline, or requests keep failing or are slow (starting point:
  3 in a row with no answer within 5 s). Banner: "Slow connection: working offline".
- **Switch back** only after the connection has been good for a while (a small check succeeds for 1 minute), so the
  till doesn't flip back and forth during a sale. Never in the middle of a payment.
- **Manual switch**: the cashier can choose "Work offline", e.g. when they can see the Wi-Fi is bad.
- **Sale caught mid-way**: if the server already has the order and the network drops before payment, the till takes it
  over as an offline order with **the same order id**; the upload merges it using the order `version` (§10.6).
- **No double payment**: every payment has a **till-made id** (phase 1). If a payment request hangs and the till
  finishes the sale offline, the upload carries the same payment id, and the server keeps one. (The idempotency key
  can't do this job: the frontend reuses a key for only 10 minutes, `IDEMPOTENCY_KEY_TTL_MS`, and the server keeps it
  24 h, while an outbox can be days old.)
- **The numbers above (3 slow answers, 5 s, 1 minute) are starting values**, not a client decision. They are settings
  with these defaults, tried first with the network profiles in `qa/perf/` (A-413) and adjusted after the first shop
  uses it.

### 5.3 Data down (server → till)

- **Full copy** at opening time or overnight, and on first use: `GET /sync/snapshot`.
- **Small updates** every few minutes while online: `GET /sync/changes?since=` (the till already polls every 45 s, and
  settings / catalogue every 5 min, `use-pos-live-sync.ts`).
- **"Sync now"** button, and a forced refresh before a shift or day close.
- The till shows how fresh its copy is: "Prices last updated 08:02".
- The till keeps:
  - `/me` (user, tenant, features, permissions, kitchen-screen flag), so the app opens offline (B1)
  - active products and prices for its location (barcodes, order-type prices, stations, quick pad), categories
  - tables, order types, payment methods, charge types, reasons, receipt and location settings
  - employees of this location with their offline PIN checks (§8)
  - **all customers** with phones and outstanding balances
  - last known stock levels
  - **every open order of the location** (§7.1)
  - its own sales of the last 7 days and everything not yet uploaded

### 5.4 Data up (till → server)

- **While online, nothing changes**: sales go straight to the server as today. The outbox is used only offline.
- **One outbox record per finished thing** with its whole final state, not a replay of every tap: an order (with
  lines, adjustments, payments, KOTs and events), a return, a cash event, a shift open / close, a new customer, a
  customer payment.
- Uploaded **as soon as the connection is back**, oldest first, and in dependency order (a new customer before the
  order that uses it; a sale before its refund; a shift open before its sales).
- Each upload is idempotent by its id: uploading twice gives one record.
- Results per record: `CREATED` / `DUPLICATE` / `MERGED` / `NEEDS_ATTENTION` (saved, flagged) → removed from the
  outbox; `REJECTED` → stays on the till and shows on the **Sync status** screen.

### 5.5 Keeping the outbox safe

- Offline tills are desktop Chrome / Edge with the app **installed** (D15), and `navigator.storage.persist()` granted,
  so the browser doesn't clear the data.
- **One tab only**: a Web Locks lock makes one tab per device own the numbering and the sync worker; a second tab
  shows "The till is open in another tab".
- **App updates**: each outbox record carries `appVersion` and a schema version; local database changes go through
  Dexie migrations; the server accepts records from the last few app versions. The service worker waits to update
  while the outbox isn't empty.
- Warning on logout, on "clear data", and when the outbox is large or old.
- The till badge shows pending uploads: "3 sales waiting to upload".
- **"Offline ready" indicator** on the till, ticked when: the copy is fresh, the till code is set, the offline PIN
  checks are there, persistent storage is granted and the app is installed. The owner sees it per till in Settings →
  Devices, so a till that can't work offline is found before the outage, not during it.
- Offline mode only on devices marked **"Offline till"** (§7.1), in tenants with "Offline selling" on (D16).

### 5.6 Data on the device

- Customer names and phones are personal data. The copy lives only on offline tills (shop computers), never on
  tablets or phones.
- Uploaded records are removed from the till after 7 days (the returns window, D14).
- A device removed or blocked in Settings → Devices clears its copy the next time it starts online.

---

## 6. Receipt numbers: one series per till (D4, D16)

**Each till has its own continuous number series, used all the time**, online and offline, in shops with "Offline
selling" on. This is the common practice in retail and restaurant POS (bills show the counter / till number), and it
works offline by nature: a till never needs the server to get its next number. Other shops keep one series per
location (`MAIN-000123`), as today.

Format: **location code + till code + number**, e.g. `MAIN-01-000045`. The receipt shows it as one number, or as
"Till 01 · Bill No 000045".

Example: two tills at `MAIN`, the internet drops at 10:00.

| Time            | Till 01        | Till 02        |
| --------------- | -------------- | -------------- |
| 09:55 (online)  | MAIN-01-000120 | MAIN-02-000087 |
| 10:05 (offline) | MAIN-01-000121 | MAIN-02-000088 |
| 10:10 (offline) | MAIN-01-000122 | MAIN-02-000089 |
| 11:00 (online)  | MAIN-01-000123 | MAIN-02-000090 |

- Each till's numbers are **continuous (no gaps)** and **in time order**. Nothing changes when the internet drops.
- **Till code**: a short code per device and location (`01`, `02`, …), set in Settings → Devices. **Every device that
  creates orders has one** (waiter tablets too), so every order has a number in some device's series. A shop with one
  till sees one series.
- **Series per till** for every document the till makes:

| Document         | Today                                    | With "Offline selling" on |
| ---------------- | ---------------------------------------- | ------------------------- |
| Order / bill     | `MAIN-000123` (per location)             | `MAIN-01-000123`          |
| Kitchen ticket   | `KOT-MAIN-000301` (per location)         | `KOT-MAIN-01-000301`      |
| Return / refund  | `RTN-MAIN-000012` (per location)         | `RTN-MAIN-01-000012`      |
| Customer payment | `PAY-000045` (one series for the tenant) | `PAY-MAIN-01-000045`      |
| Cash shift       | one series for the tenant                | per till                  |

- **Online**: the server gives the next number of that device's series. The till remembers the last number it saw.
- **Offline**: the till continues from its last number (+1), kept in its local database so a reload never reuses one.
- **Upload**: the server checks the number is in that device's series and not used yet, and moves the device's counter
  past it. Numbers stay unique per location (`@@unique([tenantId, locationId, number])` on Order, Kot, OrderReturn).
- **Replaced till** (computer broken): the owner gives the old till code to the new device; it continues from the last
  number the server has. Sales recovered later from the broken device that clash with a used number are kept and
  flagged `NUMBER_DUPLICATE`.
- **Switch-over**: when a shop turns "Offline selling" on, new documents use the per-till format; existing ones keep
  their numbers. No yearly reset unless the accountant asks for one.
- **Only if the accountant later says one series per location is required:** fall back to number blocks (each till
  reserves a range of the location series while online and uses it offline; gaps and out-of-time-order numbers have to
  be accepted). Kept as the fallback, not planned.

---

## 7. Offline till, printing and kitchen (D1, D11, D12, D15, D18)

### 7.1 Which devices work offline: the "Offline till" setting

- New per-device setting in Settings → Devices: **"Offline till" (yes / no)**, available when the tenant has "Offline
  selling" on. Default: **one per location, the main POS computer** (the one with the receipt printer). An owner can
  mark more devices if a busy shop needs two tills offline.
- **Offline till** must be a desktop computer (Windows, Mac or Linux) with Chrome or Edge and the app installed (D15).
  It downloads the full copy (§5.3), numbers from its own series (§6), sells and prints when the internet is down.
- **Every other device** (second till, waiter tablet, phone, back-office PC, kitchen screen): downloads nothing extra
  and, when the internet is down, shows **"No internet: use the main till"** (read-only, no selling).
- Why one offline till is the best default:
  - **All open tables are in one place.** The offline till keeps a copy of **every open order of the location**, so it
    can continue a table a waiter opened on a tablet before the outage. Nobody else changes those orders while
    offline, so there are no conflicts.
  - **All printing goes to one printer** (§7.2).
  - Fewer devices holding unsynced sales, so less to lose.
- With two or more offline tills, each takes over only the tables it opened itself; the others show "on Till 02 (last
  known)", read-only.
- **Staff (D18)**: the offline till stays signed in to the shop's account. Any employee of the location switches in
  with their PIN, checked with the offline PIN check (§8), so a new shift's cashier can work during a long outage.

### 7.2 Printing offline: everything on the offline till's default printer

- Printing goes through Chrome / Edge started with the POS shortcut (silent printing, `--kiosk-printing`, to the
  computer's default printer, no print dialog). `docs/printer-setup.html` covers Windows; the same flag works on Mac
  and Linux. Printing doesn't need the internet.
- The frontend already sends every kitchen ticket to the default printer when the kitchen screen is off
  (`features/settings/pages/printers-page.tsx:50-51`), one print job per ticket with its own cut
  (`features/kitchen/components/use-kot-printer.tsx:30-36`), the station name in capitals on top
  (`kot-ticket.tsx:35`). Offline keeps exactly this, with the receipt and tickets built locally (B4).
- **While offline, everything prints automatically on the offline till's default printer**: the receipt and the KOT for
  **every** station (kitchen, bar, …), so staff can hand the bar slip to the bar. No extra hardware or set-up.

### 7.3 Kitchen screen

- The kitchen-screen flag exists per tenant (`Tenant.kitchenScreen` on the server, read by `useKitchenScreen`; the
  frontend still reads it from `customerDisplay.__kitchenScreen`, A-389, see §16). When it is on, the till doesn't
  print KOTs (`printAtTill`, `use-kot-printer.tsx:43-45`).
- **New:** while the till is offline, `printAtTill` prints anyway, so the kitchen works from paper. The cashier sees
  "Kitchen screen unreachable: tickets printed here".
- KOTs made offline are uploaded as **already completed** (origin `OFFLINE`), so they never pop up as new on the kitchen
  screen when the connection returns.
- A kitchen screen that stays live during an outage needs the in-shop hub (§13).

---

## 8. Manager approvals offline (D5, D19)

### How the PIN is checked today

- PINs are stored on the server as an argon2 `pinHash` plus a peppered HMAC `pinLookup`
  (`pos_backend` `identity.service.ts:199-204`); the server never keeps the PIN itself.
- A check (`POST /employee-verifications`) gives a verification that is valid 2 minutes, for one action, used once;
  wrong tries lock per device (`PinLock`).

### Offline PIN check

- When a PIN is **set, changed or entered online**, the server (which sees the PIN at that moment) also stores
  `Employee.offlinePinCheck`: a **slow salted hash** (argon2id with its own salt and parameters, separate from
  `pinHash` and `pinLookup`). Existing staff get one the next time they enter their PIN online; the "Offline ready"
  indicator (§5.5) shows staff still missing it.
- It is sent **only to offline tills** of the employee's locations, in the snapshot.
- The till checks the PIN against it; **5 wrong tries lock that employee on the till for 5 minutes**, like the server's
  `PinLock`.
- **Allowed offline:** every action needed for daily sales (the list in `packages/types/src/sensitive-actions.ts`):
  item decrease / remove, cancel, discount, price override, charges, drawer open, void, return, refund, table transfer,
  plus shift open / close and cash in / out.
- Each offline approval travels with its record (`verifiedOffline: {employeeId, action, at, reasonCode}`), is written to
  the audit log on upload with the approver (as `approvedById` / `AuditEvent.employeeId` today), and is **listed for
  the owner to review** (issue `APPROVED_OFFLINE`). Optional owner setting: offline refunds or voids above an amount
  get a higher-priority flag.

### Risk, written down plainly

Any PIN check that works without the server can be attacked by someone who copies the till's stored data: with time,
they can try all 10,000 four-digit PINs against the slow check and find a PIN. The slow hash makes this take much
longer, not impossible. Accepted (D19), with these limits:

- the checks are only on offline tills (shop computers, D15), never on tablets or phones;
- a device removed in Settings stops getting checks and clears its copy (§5.6);
- every offline approval is reviewed by the owner;
- changing a PIN replaces its check everywhere at the next sync.

6-digit PINs for managers remain an option for later.

---

## 9. Credit customers and day close

### 9.1 Credit (D6)

- There is no credit limit on the server today (`Customer.outstandingMinor` plus `CustomerLedgerEntry`, no limit
  field). Offline works the same as online: a credit sale adds to the outstanding balance.
- The till updates its copy of the balance with each credit sale and payment, so the cashier sees a sensible figure.
- Customer payments taken offline are posted to the customer ledger on upload.
- If a credit limit is added later, offline overruns are accepted and flagged.

### 9.2 Till close and day-end (D7)

The X report and the location day-end are new features (§4.4), built online and offline.

1. **X report**: this till's sales and cash so far, any time, online or offline.
2. **Till close offline**: cash count with PIN, then a **provisional** report printed and marked "Not yet uploaded". The
   close is an outbox record with the counted cash and the till's totals.
3. **Official day-end** for the location stays pending while any till reports waiting uploads
   (`409 SALES_PENDING_SYNC`, naming the tills) and **completes automatically** once they are uploaded, showing any
   difference from the provisional reports.
4. A till offline for days can't block the shop: a manager can **force** the day-end with a reason (audited); late sales
   then raise `SHIFT_CLOSED` ("arrived after day close").

- **Shift totals must use the shift id.** Today the shift view picks payments by `deviceId` and a `createdAt` time
  window (`pos_backend` `cash-shift-view.ts:42-44`). Uploaded offline payments carry their **`shiftId`**, and the shift
  view must use it; otherwise late uploads land in the wrong shift.

---

## 10. Backend design

### 10.1 Idempotency (phase 0): **live since 2026-12-03**

- `src/common/idempotency/idempotency.ts`: every POST / PUT / PATCH / DELETE with an `Idempotency-Key` (not `/auth/`,
  `/admin/`) is stored per (tenant, key) for **24 h**; a running copy gets `409 IDEMPOTENCY_IN_PROGRESS`, a finished one
  is replayed (`Idempotent-Replay: true`), a reused key with another body gets `422 IDEMPOTENCY_KEY_REUSED`.
- The frontend sends a key on every write and keeps sale / payment keys across a reload for 10 minutes (A-412).
- Offline uploads still send a key per call, but **duplicates are removed by record id and content hash** (§10.6),
  because an outbox can be older than 24 h.

### 10.2 Till-made ids, times, origin

- Creates accept an optional **`id`** made by the till with the server's own prefixes (`generateId`,
  `src/common/utils/ulid.factory.ts`): Order `ord`, OrderLine `ln`, Payment `pay`, SaleAdjustment `adj`, Customer `cus`,
  Kot `kot`, KotItem `ki`, OrderReturn `rtn` / lines `rtl`, CustomerPayment `cpay`, CashShift `sft`, CashShiftEvent
  `sfe` (cash in / out), OrderDelivery `del`. Checks: right prefix, valid ULID, time part not more than 5 min ahead and
  not older than the offline limit.
- **Every DTO must declare `id`**: the global `ValidationPipe` uses `forbidNonWhitelisted` (`src/app.setup.ts:24`), so
  today a client id returns `400`.
- Same id again in the same tenant → the same record. Same id with different content → merge rules (§10.6).
- New columns:

| Column                         | On                                   | Meaning                                                                                           |
| ------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `occurredAt`                   | Payment (has only `createdAt` today) | **When it was paid** (the till's time offline, `now()` online). Shift and reports use it          |
| `createdAt` / `paidAt` (Order) | Order (exist)                        | Set from the till for uploads, so sales land on the right day; reports already use `Order.paidAt` |
| `syncedAt`                     | Order, Payment, uploaded records     | When the server received it (null for online)                                                     |
| `origin`                       | Order, Payment, uploaded records     | `ONLINE` \| `OFFLINE`                                                                             |
| `clientClockSkewMs`            | Order                                | Till clock minus server clock, measured at upload                                                 |
| `catalogVersion`               | Order                                | Which catalogue copy the sale was priced with                                                     |
| `shiftId`                      | Payment                              | The shift it belongs to (§9.2)                                                                    |

- Clock check: every upload sends the till's current time. Off by more than 2 minutes → times corrected by the
  difference, flagged `CLOCK_CORRECTED`.

### 10.3 Devices and per-till number series

- New on `Device` (has `name`, `type`, `isActive`, `blockedAt` today): `tillCode` (short code, unique per location,
  movable to a replacement device) and `offlineTill` (boolean).
- New tenant setting `offlineSelling` (D16).
- `DocumentSequence` (keyed `tenantId, scope, key`) gets keys **per location + till code** for `ORDER`, `KOT`,
  `RETURN`, `CUSTOMER_PAYMENT`, `CASH_SHIFT` when the tenant has `offlineSelling`; format as in §6. Existing numbers
  stay as they are.
- Online: numbered by the server from the device's sequence (`DocumentNumberService.next()`, atomic). The answer
  carries the number so the till keeps its last one.
- Upload: the number must be in the uploading device's series and unused; the sequence moves past it. A clash keeps
  the record and flags `NUMBER_DUPLICATE`.

### 10.4 Keeping totals equal: shared test cases (D20)

- Both sides already have their own totals code: frontend `computeTotals` in `packages/utils/src/pos-totals.ts` (used
  by the till, `features/pos/hooks/use-cart.ts`, and the mocks); backend `computeTotals` in
  `src/common/utils/money.utils.ts` and `pricing.ts` (both pure). `sale-adjustments.ts` and `order-totals.sql.ts` read
  the database and turn stored lines / adjustments into totals input.
- **One `cases.json`** (orders → expected totals: rounding, percent and fixed discounts, line and order scope, price
  override, service charge, other charges, parcel packing, tax, order-type prices, offered items, split payments) is
  kept in this repo and copied to the backend ticket; **both repos run it in their tests**. Any change to totals rules
  adds a case first.
- On upload the server recalculates; a difference keeps the till's totals and flags `PRICE_DIFFERS` (§10.6).

### 10.5 Data down: snapshot and changes

- `GET /sync/snapshot?locationId=` → everything in §5.3 plus a **`cursor`**, gzip, `ETag`, read in one
  `REPEATABLE READ` transaction. Served only to offline tills of tenants with `offlineSelling`.
- `GET /sync/changes?locationId=&since=<cursor>&limit=500` → `{changes: [{entity, id, op: "upsert"|"delete", data}],
cursor, hasMore}`. `410 RESNAPSHOT` when the cursor is older than 14 days or the schema changed.
- **Change tracking with Postgres triggers**: table `SyncChange(seq bigserial, tenantId, locationId?, entity, entityId,
op, at)` filled by triggers on the reference tables. Triggers are needed because:
  - several tables have no `updatedAt` (KitchenStation, ChargeType, Promotion, PaymentMethodSetting, Reason,
    ProductBarcode, CustomerPhone);
  - some rows are hard-deleted (ProductBarcode, EmployeeLocation, role links), and RestaurantTable, Customer and
    KitchenStation have no `isActive`;
  - triggers also catch scripts and the seed.
    No triggers exist in the backend yet. (Products already have an `updatedSince` filter, `catalog.service.ts:318-324`,
    which is not enough on its own.)
- Only rows older than 2 s are returned and the till re-reads a little before its cursor; applying a change twice is
  harmless.
- Customer balances, stock levels, open orders and employees' offline PIN checks are included in the changes feed.

### 10.6 Data up: `POST /sync/upload`

```jsonc
POST /api/v1/sync/upload
{
  "deviceId": "dev_…", "deviceTime": "2026-12-08T09:12:03.120Z", "appVersion": "…", "schemaVersion": 1,
  "records": [
    { "kind": "shiftOpen", "id": "sft_01M…", "data": { "number": "…", "openingCashMinor": 500000, "verifiedOffline": {} } },
    { "kind": "customer", "id": "cus_01M…", "data": { "name": "…", "phone": "…" } },
    { "kind": "order", "id": "ord_01M…", "data": {
        "number": "MAIN-01-000121", "baseVersion": null, "catalogVersion": "…",
        "createdAt": "…", "paidAt": "…", "createdByUserId": "usr_…", "employeeId": "emp_…", "shiftId": "sft_01M…",
        "type": "DINE_IN", "tableId": "tbl_…", "customerId": "cus_01M…",
        "status": "PAID",              // final state: OPEN | HELD | PAID | CANCELLED | VOIDED
        "lines": [ { "id": "ln_…", "productId": "prd_…", "name": "Vegetable Kottu", "quantity": 2,
                     "unitPriceMinor": 45000, "cancelledQuantity": 0, "note": null },
                   { "id": "ln_…", "productId": null, "name": "Open item", "quantity": 1, "unitPriceMinor": 15000 } ],
        "adjustments": [ { "id": "adj_…", "kind": "DISCOUNT", "mode": "PERCENT", "value": 1000,
                           "verifiedOffline": { "employeeId": "emp_…", "action": "…", "at": "…", "reasonCode": "…" } } ],
        "totals": { "total": 81000 },  // what the customer saw and paid
        "payments": [ { "id": "pay_…", "method": "CASH", "amountMinor": 50000, "tenderedMinor": 50000, "occurredAt": "…" },
                      { "id": "pay_…", "method": "CARD", "amountMinor": 31000, "reference": null, "occurredAt": "…" } ],
        "kots": [ { "id": "kot_…", "number": "KOT-MAIN-01-000301", "printedAt": "…", "items": [] } ],
        "events": [ { "type": "MOVE_TABLE", "toTableId": "tbl_…", "at": "…" },
                    { "type": "CANCEL_ITEM", "lineId": "ln_…", "quantity": 1, "reasonCode": "…", "verifiedOffline": {}, "at": "…" } ] } },
    { "kind": "return", "id": "rtn_…", "data": { "orderId": "ord_01M…", "number": "RTN-MAIN-01-000012", "lines": [], "refunds": [] } },
    { "kind": "customerPayment", "id": "cpay_…", "data": { "customerId": "cus_…", "number": "PAY-MAIN-01-000045", "method": "CASH", "amountMinor": 50000 } },
    { "kind": "cashEvent", "id": "sfe_…", "data": { "shiftId": "sft_01M…", "type": "CASH_OUT", "amountMinor": 20000, "reasonCode": "…" } },
    { "kind": "shiftClose", "id": "sft_01M…", "data": { "countedCashMinor": 0, "tillTotals": {}, "verifiedOffline": {} } }
  ]
}
```

- At most 50 records per call, in the order the till made them. Authenticated by the device key (§10.8).
- **One result per record, never all-or-nothing**:
  `{ "serverTime": "…", "results": [ {"id": "…", "result": "CREATED" | "DUPLICATE" | "MERGED"},
{"id": "…", "result": "NEEDS_ATTENTION", "issues": [{"code": "PRICE_DIFFERS", "detail": {}}]},
{"id": "…", "result": "REJECTED", "error": {"code": "DEVICE_REVOKED"}} ] }`.

Processing each record (own transaction):

1. Device belongs to the tenant and location, is active and an offline till; ids, numbers and times valid.
2. Already have this id? Identical (content hash) → `DUPLICATE`. Started online and `baseVersion` = server version →
   apply the till's final state → `MERGED`. Server version moved on (changed on another till) → **payments win**, the
   till's lines are applied, both versions kept, flagged `CONFLICT`.
3. Recalculate totals (§10.4). Different → keep the till's totals, flag `PRICE_DIFFERS`.
4. Write order, lines, adjustments (inline, with till-made ids, B6), payments, KOTs (as **completed**, origin
   `OFFLINE`), delivery, audit events (with `verifiedOffline`).
5. **Stock and customer ledger are posted at upload time**, not back-dated. Stock is taken when an order becomes fully
   paid (`postSaleMovements`), and `StockMovement` keeps a running `balanceAfter` in `seq` order under a row lock, so
   inserting into the past would break every later balance. New column `StockMovement.occurredAt` keeps the real sale
   time for stock reports.
6. `events` run in order through the same code as the online move-table, cancel-item, cancel, void, merge and split.

**Shared apply functions (the biggest job).** `orders.service.ts` is 1,835 lines, and every public method mixes
HTTP-style checks (about 50 `Errors.*` throws, version checks, verification use) with the writes, and calls the
restaurant and stock services directly. Split it into `apply*` functions (create order, add lines, apply adjustment,
take payment, cancel item, cancel, void, return, move table) that take a transaction, the data and a **mode**:

- `STRICT` (online): throw, as today. The existing endpoints call this.
- `RECORD` (upload): collect issues instead of throwing. `/sync/upload` calls this. RECORD mode also **lets through**
  what is already done in the shop: `stockAtSale: BLOCK` (flag `OUT_OF_STOCK`), the same-day void window
  (`VOID_WINDOW_EXPIRED` → flag `LATE_VOID`), the return window (flag `RETURN_WINDOW`) and a PIN approval made offline
  instead of a server verification (flag `APPROVED_OFFLINE`).

Merge tables and split bill are **new** operations (§4.4), written as apply functions from the start. Existing jest and
live smoke tests guard the refactor.

### 10.7 Issue codes (saved and flagged)

| Code                                   | When                                                                 |
| -------------------------------------- | -------------------------------------------------------------------- |
| `PRICE_DIFFERS`                        | Server total ≠ till total                                            |
| `PRODUCT_INACTIVE` / `PRODUCT_DELETED` | Sold after it was switched off (lines keep name and price snapshots) |
| `EMPLOYEE_INACTIVE`                    | Staff removed during the outage                                      |
| `OUT_OF_STOCK`                         | Sold offline in a shop set to block sales without stock              |
| `LATE_VOID`                            | Void made offline, uploaded after the same-day void window           |
| `RETURN_WINDOW`                        | Return made offline outside the return window                        |
| `APPROVED_OFFLINE`                     | A manager action approved with the offline PIN check (review list)   |
| `SHIFT_CLOSED`                         | Arrived after the shift or day was closed                            |
| `CONFLICT`                             | Same order changed online and offline                                |
| `CLOCK_CORRECTED`                      | Till clock was off                                                   |
| `NUMBER_DUPLICATE`                     | Number already used in that till's series (e.g. replaced till)       |
| `CUSTOMER_DUPLICATE`                   | New offline customer has the phone of an existing one                |
| `STALE_SALE`                           | Sale older than 24 h                                                 |

Table `SyncIssue(id, tenantId, locationId, recordId, deviceId, code, severity, detail, status OPEN|RESOLVED,
resolvedBy, note)`; `GET /sync/issues`, `POST /sync/issues/{id}/resolve`, and a count on the dashboard.

### 10.8 Device pairing and key, till status, limits

- **Device pairing (new).** Today `DeviceActivation` has a 6-digit `code` stored in plain text, no endpoint pairs a
  device, and `paired` is never set; the device id is picked by hand ("Use here" in Settings → Devices). New: a real
  pairing step for offline tills (owner shows the code, the till enters it) that issues a **device key** (random
  secret, stored hashed), kept on the till.
- `/sync/*` accepts the device key (`X-Device-Key`) as well as a user token, so uploads don't depend on who is signed
  in. Each record still says who did it, and the server checks that person had access to that location at that time.
- **The device-key guard must set up the request context itself**: CLS `tenantId` (the Prisma tenant scope is skipped
  silently without it) and the full `appContext` (`tenantId`, `locationId`, `deviceId`, `userId`, `features`), because
  services use `prisma.raw` with an explicit tenant and check features (e.g. KOTs).
- Removing or blocking a device revokes the key (`REJECTED DEVICE_REVOKED`, kept for review). Natural next step for
  `DEVICE_CHECK` (now `warn` mode).
- Uploads from a device without `offlineTill`, or a tenant without `offlineSelling`, are `REJECTED
OFFLINE_NOT_ALLOWED` (kept for review).
- **Till status**: `POST /sync/heartbeat {deviceId, pendingRecords, oldestPendingAt, appVersion, catalogVersion,
offlineReady}` every minute while online; shown on the dashboard: "Till 02: 3 sales not uploaded, last seen 10:42".
- **Limits**: 24 h unflagged, flagged after, over 7 days rejected unless an admin allows it; no time in the future
  (beyond clock tolerance) or before the device was paired; 50 records per call. Rate limit **per device** for
  `/sync/*` (today one global limit per IP, 1,200 a minute, and a shop shares one IP).

---

## 11. Frontend design

- **Screens don't change.** The switch sits in the API layer: `packages/api-client/src/real/` plus a new `offline/`
  group, like the mock / real split. Hooks in `features/*/api` stay as they are.
- **Contract first**: the `/sync/*` contract goes into `packages/api-client/src/endpoints.ts` with **MSW handlers**, so
  the frontend is built and tested before the backend ships (allowed by the mock rules: the server lacks this module).
  `real/sync.ts` follows when the backend lands.
- **IndexedDB** (Dexie, new; nothing uses IndexedDB today): `reference` (snapshot + changes), `outbox`, `sales` (this
  till's last 7 days), `meta` (cursor, catalogVersion, till code and last numbers, clock skew, `/me`).
- **Connection monitor** (§5.2) replacing the `navigator.onLine` checks in `use-pos-live-sync.ts` and the
  `OfflineBanner` (`packages/ui/src/primitives/states.tsx`); it also drives TanStack's `onlineManager` (B3).
- **Local engine**:
  - totals with `computeTotals` (`@rbp/utils`, `packages/utils/src/pos-totals.ts`), as the till does today;
  - ids with `newId()` (`packages/utils/src/ids.ts`, already ULID) plus the server prefixes;
  - numbers from the till's own series;
  - receipt and KOTs built locally (B4) and printed with the existing `receipt-view.tsx` / `useKotPrinter`;
  - offline PIN check inside `useSensitiveAction()` (`features/auth/hooks/use-sensitive-action.ts`), returning a
    `verifiedOffline` instead of a `verificationId`.
- **Cart**: the draft cart stays in `features/pos/store/cart-store.ts` (localStorage `rbp.pos.carts`, one per tenant /
  location / device, with product snapshots).
- **Sync worker** (one tab, Web Locks): pull on schedule and on reconnect, push the outbox in order, upload with the
  device key; refresh the access token through the cookie when online (after B2 is fixed).
- **New screens**: Sync status (pending, rejected, last sync, "Sync now", "Offline ready") on the till; Sync issues
  review for the owner (back office); X report; provisional till-close report; day-end; device pairing and the
  "Offline till" / till code settings; plus the §4.4 features.
- Group 3 screens and buttons show "Needs connection" while offline, in the style of the existing `NeedsApiNotice` /
  `NeedsApiBadge` (`apps/web/src/components/needs-api.tsx`).
- Each phase updates `src/lib/integration.ts` (Capability, `BACKEND_ISSUES`), en / ta / si strings, and
  `docs/ASSUMPTIONS.md`; both UI modes (modern and classic) are checked.

---

## 12. Phases and release

| #   | Work                                                                                                                                               | Backend (ticket)    | Frontend                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------- |
| 0   | Idempotency on every write                                                                                                                         | **Done** 2026-12-03 | **Done** (A-412)                                                                        |
| 0b  | **Do now, useful today**: refresh must not sign out on a network error (B2); shorter timeout for till writes (B5)                                  | none                | 1–2 days                                                                                |
| 1   | Till-made ids (DTOs), times, origin, `Payment.occurredAt` / `shiftId`; device `tillCode` / `offlineTill`, tenant `offlineSelling`, per-till series | 1 week              | ids, till code, last numbers, settings screens                                          |
| 2   | Shared totals cases (`cases.json`) in both repos                                                                                                   | 2 days              | 2 days                                                                                  |
| 3   | New online features (§4.4): split payment, merge, split bill, open item, X report, day-end, return receipt                                         | 2–3 weeks           | 2–3 weeks                                                                               |
| 4   | Snapshot + changes (triggers, open orders, `/me`), offline PIN check, device pairing + key; connection monitor                                     | 1.5 weeks           | Dexie copy, app opens offline (B1, B3), slow-net switch, "Offline ready", PIN switch-in |
| 5   | **Offline selling**: `/sync/upload` (orders, payments, KOTs, events), shared apply functions (STRICT / RECORD), sync issues                        | 2–3 weeks           | Local engine, local receipt / KOT (B4), outbox, sync worker, Sync status, KOT fallback  |
| 6   | Rest of Group 1 and 2 offline: returns, cash events, shift open / close, customers, customer payments, delivery orders                             | 1 week              | Matching outbox kinds and screens                                                       |
| 7   | Heartbeat, limits, per-device rate limit, owner review list, data clean-up                                                                         | 1 week              | Till status, outbox guards, review screen, one-tab lock, update guard                   |
| (8) | In-shop hub for several tills + kitchen screen during an outage                                                                                    | separate project    | separate project                                                                        |

- **One release** (D17) behind the tenant setting "Offline selling" (D16): tried first on the local backend and the Dev
  tenant, then one client shop, then the rest. Switching the setting off is the kill switch.
- Order: 0b now. 1 and 2 can start now. 3 runs alongside 4. Then 5 → 6, with 7 alongside 5–6. The frontend builds
  against the MSW contract (§11) without waiting for each backend phase.
- **Rough size**: backend about 9–11 weeks, frontend about 8–10 weeks, largely in parallel. The biggest single items
  are the shared apply functions (5) and the new online features (3).
- After the release: staff clock-in, SMS / WhatsApp receipts (§4.5).

---

## 13. Later: in-shop hub (only on request)

A small always-on box in the shop (mini PC running a slim Node service) on the shop network. Tills and the kitchen
screen talk to it when the internet is down, and it uploads to the cloud. Then tables are shared between tills and the
kitchen screen keeps working. Cost: hardware per shop, install and support, a second backend to maintain. The sync
protocol above is designed so the hub can act as a "super-till".

---

## 14. Security

- Upload accepts times and "who did it" from the till only from **paired offline tills** of that location, for staff
  of that location, within the time limits. Every offline record is marked `origin OFFLINE` and visible in reports
  and audit.
- Offline PIN checks: slow salted hash, separate from the server's PIN hash, only on offline tills; the remaining risk
  and its limits are in §8. Every offline approval reviewed.
- Device keys hashed at rest and revocable; pairing codes should also be hashed (they are plain text today); HTTPS
  only.
- Customer data on the device: offline tills only, uploaded records removed after 7 days, cleared on device removal
  (§5.6).
- The error journal records refused uploads with the device's steps.

---

## 15. Testing

- **Unit**: totals cases (both repos); outbox order and dependencies; same record uploaded twice = one record; id and
  number generation; connection monitor (slow → offline → back online without flapping); offline PIN check and
  lock-out; refresh with a network error doesn't sign out (B2).
- **Backend** (in the tickets): same batch twice → identical database; each issue code produced by a test; order
  started online, finished offline, changed on another till → `CONFLICT`, payments kept; stock and customer balances
  right after late uploads; late payments land in the right shift (by `shiftId`); offline KOTs never new on the kitchen
  screen; snapshot + changes reproduce the database after random edits and hard deletes; device-key requests are scoped
  to their tenant.
- **Playwright**:
  - `context.setOffline(true)` and the slow network profiles during a sale → pay → print → reload (opens from the copy,
    outbox survives) → back online → the order is on the server once, with the till's number and time;
  - the same for a refund, cash out, a till close, a new customer, a split payment, a merged table;
  - the receipt and KOTs built offline match the online ones;
  - two tabs (one owns the till);
  - token expiring during an outage with a flaky refresh (no sign-out);
  - an app update with records waiting;
  - a tenant with "Offline selling" off keeps today's numbers and behaviour.
- **Live**: only on the local backend and the Dev tenant, never Pilot or any client tenant. Real till with Wi-Fi off,
  two tills at once, the login expiring during a long outage, a whole-day outage simulated with the clock.

---

## 16. Still open

Nothing blocks the work. To do later:

1. **Accountant / IRD** (Inland Revenue Department): confirm one receipt series per till (`MAIN-01-000045`,
   `MAIN-02-000045`) is fine for tax invoices, §6. **We build per-till series now** (2026-12-08), as the common POS
   practice. Only if the answer is no do we switch to the number-block fallback; that would change only the backend
   numbering (§10.3) and the till's next-number step.
2. **Kitchen-screen flag clean-up**: the server has `Tenant.kitchenScreen`; the frontend still reads
   `customerDisplay.__kitchenScreen` (A-389). Move to the server field before the offline copy includes it.
3. **Timing of the follow-ups**: staff clock-in (attendance module) and SMS / WhatsApp receipts (provider), §4.5.

Settled 2026-12-08: printing (D11, D12), card reference optional (D13), returns window 7 days (D14), hardware (D15),
per-tenant switch (D16), one release (D17), staff PIN switch-in (D18), offline PIN (D19), totals cases (D20). The
slow-connection numbers are defaults to adjust after the first shop, not a client decision (§5.2).
