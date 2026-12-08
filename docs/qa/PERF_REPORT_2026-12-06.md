# Till performance report: "the app is slow sometimes, mostly in sale" (2026-12-06)

|                 |                                                                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Question        | Customer: the app is slow sometimes, mostly during a sale. Where, why, and what to fix?                                                                                                            |
| Frontend tested | `fdc6025` (branch `feat/api-integration`), production build (`vite build`, real mode), `vite preview` :5186                                                                                        |
| Backend tested  | Local `pos_backend` `4139e43` on `localhost:3000`, Postgres on the same machine                                                                                                                    |
| Tenant          | Local seed data `ten_01PILOT` (local database only, OK'd for testing), Main Restaurant `loc_MAIN`                                                                                                  |
| Data            | 16 seed products + 280 `PERF-` test products = **296** (the real menu has ~274); later **2 016** for the large-menu check. `PERF-` products don't track stock; every 3rd goes to the kitchen (KIT) |
| Machine         | MacBook (Apple silicon), headless Chromium (Playwright), CPU / network throttled through Chrome DevTools Protocol                                                                                  |
| Harness         | `qa/perf/` (README there): `sale-perf.mjs`, `api-timing.mjs`, `offline-keys.mjs`, `seed-products.mjs`, `run-all.sh`, `run-big-menu.sh`, `summarize.mjs`                                            |
| Raw results     | `qa/perf/results/2026-12-06/*.json` (one file per scenario), `SUMMARY.md`, screenshots, logs                                                                                                       |
| App code        | **Not changed.** Every fix is a ticket (Frontend / Backend), listed in §7                                                                                                                          |

## 1. Summary

**On the shop's local network the till is fast everywhere**: open 0.2 s, tap 16–32 ms, Pay 0.2 s, on a normal
computer and on a 6× slower "cheap tablet". It doesn't slow down over 100 sales in a row (no memory leak).

**The slowness is the network.** Pay grows with every millisecond of network delay: Slow 4G **1.85 s**, 3G
**3.4 s**, 400 ms latency **3.9 s** (modern till). The till makes **6 server round trips one after another** for
one cash sale and sends **21 requests** in total, because it reloads the whole menu, stock and order lists
**twice during the payment**. A mobile hotspot, a weak shop Wi-Fi or a far-away server turns each round trip
into 150–400 ms, and "sometimes" is when the connection is having a bad minute.

**Top 5 causes of "slow sometimes", by user impact:**

| #   | Cause                                                                                                                   | Side                   | When the cashier feels it                                                            | Ticket                            |
| --- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------ | --------------------------------- |
| 1   | 6 round trips one after another per payment (read-backs before/after every write)                                       | **Backend + Frontend** | Every Pay on a weak connection: 1.8–3.9 s instead of 0.4–0.9 s                       | BE-01, FE-02                      |
| 2   | Every sale reloads the whole menu, stock and lists **twice**, in the middle of the payment (21 requests per sale)       | **Frontend**           | Pay ~0.4 s slower on Slow 4G; the payment's own read waited 385 ms instead of 173 ms | FE-01                             |
| 3   | Login token is renewed only after a request fails: one tap every 15 min pays 2 extra round trips                        | **Frontend**           | "That one tap was slow" about every 15 min                                           | FE-05                             |
| 4   | Background sync every 45 s re-downloads the menu + 10 lists (2.5–8.4 MB/hour), and fires all at once on reconnect       | **Frontend + Backend** | A tap or a payment retry that lands on a sync; mobile data use                       | FE-03, BE-06                      |
| 5   | Server: order/KOT reads have no usable index (slower every day), ~9 auth queries per request, long locking transactions | **Backend**            | Busy minutes with several tills; months of history; database far from the API        | BE-02, BE-03, BE-04, BE-05, BE-08 |

**Also found (not speed, but found by this test):** a connection drop during Pay leaves a **second, unpaid copy
of the sale** (phantom OPEN order in Current Sales / sign-out warning). Money is right: one payment. Cause:
frontend loses the order id between `POST /orders` and its read-back. **FE-07, P1.**

**Expected result after the fixes** (estimate from the measured waterfalls; re-run the harness to confirm):

| Connection             | Pay today (modern) | After FE-01 + FE-02 (frontend only) | After + BE-01 (2 round trips) | After + one-request counter sale |
| ---------------------- | ------------------ | ----------------------------------- | ----------------------------- | -------------------------------- |
| Local network          | 0.21 s             | ~0.18 s                             | ~0.13 s                       | ~0.10 s                          |
| Fast 4G                | 0.83 s             | ~0.5 s                              | ~0.25 s                       | ~0.16 s                          |
| **Slow 4G**            | **1.85 s**         | ~0.9–1.1 s                          | **~0.43 s**                   | ~0.25 s                          |
| **3G**                 | **3.36 s**         | ~1.9 s                              | **~0.76 s**                   | ~0.42 s                          |
| **400 ms RTT**         | **3.87 s**         | ~2.2 s                              | **~0.93 s**                   | ~0.50 s                          |
| Requests per cash sale | 21                 | ~6                                  | 4                             | 3                                |

## 2. Budgets and verdict

| Budget                                        | Result                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Till open (warm) < 2 s                        | **PASS** on every profile at 296 items (worst 1.82 s, classic on 3G). 2 016 items on Slow 4G: 1.84 s (just inside)       |
| Add item tap-to-paint < 100 ms                | **PASS**: 16–32 ms normal CPU; 40–88 ms on 6× CPU (2 016 items: 72–88 ms, close to the limit)                            |
| Search results < 200 ms                       | **PASS**: the measured 190–260 ms includes ~160 ms of typing 4 keys at 40 ms; results show ~30–100 ms after the last key |
| Charge → receipt < 1.5 s on good Wi-Fi        | **PASS**: 0.33 s                                                                                                         |
| Charge → receipt < 4 s on Slow 4G             | **PASS** (1.85 s). But 3G 3.36 s and 400 ms RTT 3.87 s are close to failing, and far above what's possible (~0.4–0.9 s)  |
| No long task > 200 ms during a sale           | **PASS**: worst 144 ms (classic, 60-sale shift), 130 ms (6× CPU, 2 016 items, 30-line cart)                              |
| No duplicate / lost sale on a connection drop | **FAIL**: duplicate OPEN order each time (FE-07)                                                                         |

## 3. Test setup

- Scenarios: 25 in `run-all.sh` + 7 in `run-big-menu.sh` + phone re-run + backend timing + offline key check.
  Each measurement ≥ 3 runs (most 5); tables show **median / p95**.
- Network profiles (`lib.mjs`, latency added per request): Wi-Fi 20 ms / 30 Mbit; Fast 4G 60 ms / 9 Mbit; Slow 4G
  150 ms / 1.6 Mbit; 3G 300 ms / 750 kbit; high latency 400 ms / 10 Mbit; offline 10 s right after Take; flaky =
  1 s drop every 3 s.
- CPU: 1×, 4×, 6× (`Emulation.setCPUThrottlingRate`). Viewports 1366×768, 1024×768, 390×844.
- Modern vs classic: the till is told its style by rewriting `uiMode` in the `/me` answer inside the test
  browser only (no server setting changed). Locally the shop default is classic.
- Sale under test: Takeaway, PERF Item 0001 (×2, no station) + PERF Item 0003 (kitchen station), Pay → Exact → Take
  (classic: CASH → Exact). Paid takeaway with a kitchen item makes a KOT on the server (A-234), like the real shop.
- Tap latency = Event Timing API (input → next paint, the INP metric). Step time = tap → visible result.
- Known harness effects: classic "add first item" ~257 ms includes the 200 ms tile zoom-in animation after a
  category change (Playwright waits for it; a cashier can tap during it). Its INP is 16–24 ms.

## 4. Results

### A. Load (bundle, till open)

Build: main chunk `index-*.js` 707 KB (209 KB gz) holds React + the till (eager, fine for a till); i18n en 187 KB;
ta/si lazy. **Service worker precache: 231 files, 4.26 MB, ~1.34 MB never used in real mode** (MSW 726 KB, user
guide ~575 KB, design system / dev tools) → FE-04.

Till open, ms median / p95 (296 items; cold = HTTP + SW caches cleared, warm = reload):

| Run                        | Cold                          | Warm                          | Requests | Cold KB | Warm KB | API calls |
| -------------------------- | ----------------------------- | ----------------------------- | -------- | ------- | ------- | --------- |
| modern, local              | 202 / 222                     | 211 / 228                     | 42       | 568     | 87      | 13        |
| classic, local             | 195 / 201                     | 216 / 222                     | 42       | 568     | 87      | 13        |
| Wi-Fi                      | 825 / 828                     | 217 / 219                     | 42       | 568     | 87      | 13        |
| Fast 4G                    | 874 / 880                     | 323 / 323                     | 42       | 568     | 87      | 13        |
| Slow 4G (modern / classic) | 3 516 / 3 994 · 3 997 / 4 005 | 834 / 840 · 837 / 839         | 42       | 568     | 87      | 13        |
| 3G (modern / classic)      | 7 695 / 7 698 · 7 653 / 7 662 | 1 337 / 1 342 · 1 821 / 1 825 | 42       | 568     | 87      | 13        |
| 400 ms RTT                 | 3 779 / 3 783                 | 1 338 / 1 342                 | 42       | 568     | 87      | 13        |
| CPU 4× (modern / classic)  | 396 / 399 · 396 / 425         | 370 / 371 · 378 / 402         | 42       | 568     | 87      | 13        |
| CPU 6× (modern / classic)  | 575 / 631 · 532 / 594         | 480 / 488 · 495 / 502         | 42       | 568     | 87      | 13        |
| CPU 6× + Slow 4G (modern)  | 4 016 / 4 021                 | 955 / 961                     | 42       | 568     | 87      | 13        |

Open makes 13 API calls, including `/pos-config/charge-types` twice (FE-03).

### B. Interaction speed (296 items)

| Run                                     | Add item INP                   | +1 INP  | Category INP | Open payment                     | Longest task |
| --------------------------------------- | ------------------------------ | ------- | ------------ | -------------------------------- | ------------ |
| modern, local                           | 16 / 32                        | 32 / 32 | 16 / 40      | 52 / 62 ms                       | 0            |
| classic, local                          | 24 / 24                        | 16 / 16 | 16 / 32      | 54 / 56 ms                       | 0            |
| modern, CPU 4×                          | 32 / 40                        | 32 / 32 | 16 / 32      | 81 / 84 ms                       | 0            |
| classic, CPU 4×                         | 40 / 48                        | 32 / 32 | 24 / 32      | 79 / 99 ms                       | 51           |
| modern, CPU 6×                          | 40 / 56                        | 40 / 40 | 24 / 40      | 118 / 138 ms                     | 78           |
| classic, CPU 6×                         | 72 / 80                        | 32 / 48 | 48 / 48      | 119 / 135 ms                     | 78           |
| 30-line cart, CPU 4× (modern / classic) | 32 / 48 (30th line = 1st line) | –       | –            | 106 / 104 ms                     | 61 / 60      |
| 1024×768 modern                         | 16 / 32                        | 32 / 32 | 16 / 32      | 58 / 60 ms                       | 0            |
| 390×844 modern (phone)                  | 24 / 24                        | –       | 24 / 32      | 397 / 412 ms (incl. "View sale") | 0            |

Rapid taps (8 taps on +, no waiting): 575 ms for 8 taps, INP 32 ms, no long task, all counted.

React components rendered per action (modern, 296 → 2 016 items): add item 339 → 511 (all 200 tiles of the category +
22 closed dialogs), +1 1 042 → 1 386, open payment 2 150 → 2 783, **charge → receipt 6 418 → 10 781** (19 commits).
Classic (296): add 762, charge 3 826, next customer 5 044. Fine today; the reason the 6× CPU / 2 016-item numbers
get close to the budget → FE-06.

### C. Network / API

**One modern cash sale, Slow 4G** (`net-slow4g-modern.json`, sale 3). Requests the cashier waits for are marked ★;
the rest are the two reload bursts (FE-01):

```
★ POST /orders                                   196 ms
★ GET  /orders/:id        (read back)            173 ms
  GET  /catalog/quick-pad, /orders?HELD ×2, /orders?OPEN, /catalog/categories,
       /catalog/locations/loc_MAIN/products?include=stock (14 KB gz), /orders/:id   ← burst 1 (after create)
★ GET  /orders/:id        (pay() reads amountDue) 385 ms   ← queued behind burst 1 (normally ~173)
★ POST /orders/:id/payments                      187 ms
★ GET  /orders/:id        (read back)            172 ms
  GET  quick-pad, HELD ×2, OPEN, categories, products?include=stock               ← burst 2 (after pay)
★ GET  /orders/:id + /pos-config/settings (receipt)  371–386 ms
= 1 849 ms, 21 API calls
```

Classic shows "Paid" from the payment answer (no receipt read): 19 calls, ~0.5 s faster on Slow 4G.

**Server time per endpoint** (local, 20 runs, `api-timing-296.json`): all reads 2–12 ms p50 (`/me` 5.9, menu
with stock 11.9, `/orders/:id` 3.2, order lists 2.4–3.2). The server-side chain of one sale (create + 3 reads +
pay) is **25 ms p50**. Locally, nearly all of the 1.85 s on Slow 4G is network waiting.

Token refresh: access token 15 min, refreshed only after a 401 → FE-05 (from code; the 100-sale run took < 15 min).

### D. Internet conditions: charge → receipt (ms, median / p95)

| Connection       | Modern            | Classic           | API calls (modern / classic) |
| ---------------- | ----------------- | ----------------- | ---------------------------- |
| none (localhost) | 207 / 210         | 241 / 252         | 21 / 19                      |
| Wi-Fi            | 326 / 332         | –                 | 21                           |
| Fast 4G          | 830 / 835         | –                 | 21                           |
| Slow 4G          | **1 847 / 1 849** | **1 355 / 1 359** | 21 / 19                      |
| 3G               | **3 361 / 3 869** | **2 356 / 2 373** | 21 / 13                      |
| 400 ms RTT       | **3 866 / 3 880** | –                 | 21                           |
| CPU 6× + Slow 4G | 1 848 / 1 854     | see json          | 21                           |

**Connection drop / bad line** (what the till did):

| Test                                                  | Behaviour                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Offline 10 s right after Take (modern ×3, classic ×3) | Till shows "You're offline. Changes can't be saved…" / "Can't reach the server. Check your connection." No freeze; the cart is kept. Take again after the line is back → paid, **1 payment** (no double charge). **But a duplicate OPEN order is left each time** (MAIN-000189/191/193, 196/198) → **FE-07** |
| Flaky (1 s drop every 3 s)                            | Sale 1 paid (1.8 s). Sale 2: "Can't reach the server… Payment didn't go through. The sale is saved as MAIN-000201 — try again." Correct message, nothing charged; the server agrees (MAIN-000201 OPEN, 0 payments). Reconnect fires the 45 s sync burst at once, during the retry (FE-03)                    |
| Key check (`offline-keys.mjs`)                        | `POST /orders` → **201 MAIN-000364 arrived**, then the read-back failed → till dropped the order → retry with a **new** key → MAIN-000365 paid, 364 left OPEN. Frontend bug, not idempotency (FE-07)                                                                                                         |

### E. Device conditions

See §A / §B. At 296 items a 6× slower CPU stays within every budget (tap ≤ 80 ms, longest task 78 ms, Pay
0.33–0.40 s; one p95 of 875 ms). CPU 6× + Slow 4G gives the same Pay time as Slow 4G alone → the network, not
the device, decides Pay time.

### F. Data size (2 016 items, `big-*.json`)

|                                         | 296 items              | 2 016 items                       |
| --------------------------------------- | ---------------------- | --------------------------------- |
| Menu answer (gz / raw)                  | 14 KB / 251 KB, 1 page | 88 KB / ~1.7 MB, **3 pages**      |
| Server time (menu with stock)           | 11.9 ms p50            | 32.2 ms p50                       |
| Warm open local / CPU 6× / Slow 4G      | 0.21 / 0.48 / 0.83 s   | 0.33 / **0.97** / **1.84** s      |
| Cold open Slow 4G                       | 3.5 s                  | 4.5 s                             |
| Add item INP, CPU 6× (modern / classic) | 40 / 72 ms             | 72 / 72–88 ms                     |
| Longest task, CPU 6×                    | 78 ms                  | 111 ms (130 ms with 30-line cart) |
| Pay, local / CPU 6× / Slow 4G           | 207 / 398 / 1 847 ms   | 231 / 514 / 1 848 ms              |
| Data per sale (2 reloads)               | ~30 KB                 | ~180 KB                           |
| Background sync per hour                | ~2.5 MB                | ~8.4 MB                           |

### G. Backend: several tills at once (`api-timing-296.json`, 5 sales per till, all at once)

| Tills | Sale (server chain) p50 / p95 | `POST /orders` p95 | `POST /payments` p95 | Errors |
| ----- | ----------------------------- | ------------------ | -------------------- | ------ |
| 1     | 26 / 37 ms                    | 14 ms              | 12 ms                | 0      |
| 3     | 31 / 46 ms                    | 18 ms              | 16 ms                | 0      |
| 5     | 42 / 59 ms                    | 27 ms              | 15 ms                | 0      |
| 10    | 73 / 113 ms                   | **66 ms (4.7×)**   | 26 ms                | 0      |

Creating orders queues on the per-location order-number row (BE-05). Small with a local database and light sales
(no tracked stock, no KOT in this API test); grows with bill size, stations and database distance (BE-04, BE-08).

**Code review of the server** (read-only, `pos_backend` `4139e43`): verified in the schema that `OrderLine`,
`KotItem`, `SaleAdjustment` have no index starting with `orderId` / `kotId` while Prisma 5 loads them with
`WHERE "orderId" IN (…)` (BE-02); the auth guard runs ~9 queries one after another per request (BE-03); payment
posts stock with 4 statements per line and creates KOTs inside the same locking transaction (BE-04); create holds
the order-number lock for the whole transaction and reads the order twice (BE-05); kitchen board returns every
non-completed KOT with no window (BE-07); no DB pool settings (BE-08). Stock reads use the `StockLevel` balance
table (fine, doesn't grow with history). Gzip is on.

### H. Memory / long shift

|                                  | 100 sales, modern | 60 sales, classic |
| -------------------------------- | ----------------- | ----------------- |
| JS heap after 10 → end           | 14.8 → 16.8 MB    | 14.9 → 16.5 MB    |
| DOM nodes                        | 1 005 → 1 005     | 393 → 393         |
| Event listeners                  | 497 → 497         | 418 → 418         |
| Pay, first 10 / last 10 sales    | 221 / 221 ms      | 242 / 245 ms      |
| Add item INP, first 10 / last 10 | 16 / 16 ms        | 16 / 24 ms        |

**No leak and no slowdown over a shift.** "It gets slow later in the day" would not come from the till itself.

## 5. Modern vs classic

Same speed for taps and opening. Classic is ~0.5 s faster to "Paid" on slow connections (it shows the payment
answer; modern loads a receipt first, 2 more requests). Classic re-renders more per tap (762 vs 339 components)
but less per payment. All tickets apply to both.

## 6. Root cause by side

| Finding                                      | Frontend |  Backend   |   Network    |
| -------------------------------------------- | :------: | :--------: | :----------: |
| F1 Two reload bursts per sale (21 requests)  |    ●     |            |              |
| F2 6 round trips per payment                 |    ●     |     ●      | (multiplies) |
| F3 45 s sync re-downloads everything         |    ●     |     ●      |              |
| F4 Missing indexes (reads grow with history) |          |     ●      |              |
| F5 ~9 auth queries per request               |          |     ●      |              |
| F6 Long locking transactions (create, pay)   |          |     ●      |              |
| F7 Token renewed only after a 401            |    ●     |            |              |
| F8 4.3 MB precache after each deploy         |    ●     |            |              |
| F9 DB pool / database distance               |          | ● (deploy) |              |
| F10 Kitchen board unbounded                  |          |     ●      |              |
| F11 Duplicate order on connection drop       |    ●     |            |              |
| F12 Re-renders (all tiles, closed dialogs)   |    ●     |            |              |

## 7. Ticket index

### Frontend (`docs/qa/FRONTEND_TICKET_PERF_*`)

| #     | Ticket                                                                                                                        | Priority            | Needs backend?                                     |
| ----- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------- |
| FE-01 | [Refetch storm: whole menu + lists reloaded twice per sale](done/FRONTEND_TICKET_PERF_01_REFETCH_STORM.md)                    | **P1**              | No                                                 |
| FE-02 | [Payment round trips: drop read-backs, receipt from the paid order](done/FRONTEND_TICKET_PERF_02_PAYMENT_ROUND_TRIPS.md)      | **P1**              | Part 1 no (3 of 4 read-backs); last one with BE-01 |
| FE-07 | [Duplicate OPEN order after a connection drop during Pay](done/FRONTEND_TICKET_PERF_07_DUPLICATE_ORDER_ON_DROP.md)            | **P1**              | No (create already answers the full order)         |
| FE-05 | [Renew the token before it expires](done/FRONTEND_TICKET_PERF_05_TOKEN_REFRESH.md)                                            | P2                  | No                                                 |
| FE-03 | [Background sync: less often for settings, no duplicate calls, changes only](done/FRONTEND_TICKET_PERF_03_BACKGROUND_SYNC.md) | P2                  | Part 2 with BE-06                                  |
| FE-06 | [Re-renders: memo tiles, unmount closed dialogs](done/FRONTEND_TICKET_PERF_06_RERENDERS.md)                                   | P2 (big menus) / P3 | No                                                 |
| FE-04 | [Service-worker precache: drop 1.3 MB unused](done/FRONTEND_TICKET_PERF_04_SW_PRECACHE.md)                                    | P3                  | No                                                 |

### Backend (`docs/qa/BACKEND_TICKET_PERF_*`)

| #     | Ticket                                                                                                                                            | Priority                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| BE-01 | [Payment / hold / resume answer the whole order; pay "what's due"; optional create+pay in one](done/BACKEND_TICKET_PERF_01_FULL_ORDER_ANSWERS.md) | **P1**                      |
| BE-02 | [Missing indexes: OrderLine(orderId), KotItem(kotId), SaleAdjustment(orderId), Order list](done/BACKEND_TICKET_PERF_02_MISSING_INDEXES.md)        | **P1**                      |
| BE-03 | [Auth guard: ~9 serial queries per request; parallel + cache](done/BACKEND_TICKET_PERF_03_AUTH_GUARD.md)                                          | P2 (P1 if the DB is remote) |
| BE-04 | [Payment transaction: batch stock, KOTs outside the lock](todo/backend/BACKEND_TICKET_PERF_04_PAYMENT_TRANSACTION.md)                             | P2                          |
| BE-05 | [Order create: parallel reads, order number last](done/BACKEND_TICKET_PERF_05_ORDER_CREATE.md)                                                    | P2                          |
| BE-08 | [DB pool settings and database location](todo/backend/BACKEND_TICKET_PERF_08_DB_POOL.md)                                                          | P2                          |
| BE-06 | [Menu: changes only (incl. stock), ETag, lean rows](done/BACKEND_TICKET_PERF_06_MENU_CHANGES_ONLY.md)                                             | P3 (P2 for 1 000+ items)    |
| BE-07 | [Kitchen board: window / limit / auto-complete old KOTs](done/BACKEND_TICKET_PERF_07_KOT_BOARD.md)                                                | P3                          |

**Checked against the code (2026-12-06, after the first version of this report):** every ticket's code claims
were re-read in `pos_backend` `4139e43` and in the frontend working tree. Corrections made: `POST /orders`
**already** answers the full order, so the read-back after create (and the duplicate-order bug FE-07) is a
frontend-only fix; BE-01 now asks only for the order in the payment / hold / resume answers and "pay what's due".
Smaller fixes in BE-02 (where the adjustments query runs), BE-04 / BE-05 (2 extra statements per transaction; the
order-number lock is taken after the stock check, not first), BE-08 (local `.env` uses localhost) and line numbers
in FE-01 / FE-02 / FE-07. The "frontend only" estimates above include the extra read-back.

### Suggested order

1. **FE-07** (correctness) and **FE-01 + FE-02 part 1** (frontend only): Slow 4G Pay ~1.85 → ~0.9–1.1 s.
2. **BE-01**, then FE-02 part 2: → ~0.4 s.
3. **BE-02 + BE-03** (cheap, protect the future), **BE-08** (check production's database location / pool).
4. **FE-05**, **FE-03 + BE-06**, then BE-04, BE-05, FE-06, FE-04, BE-07.

## 8. Not covered / limits

- Production server, its database and its network path were **not** tested (no access by rule). The local database
  is on the same machine, so server-side numbers are best case. BE-02 asks the backend team for `EXPLAIN ANALYZE` on
  production-sized data; BE-08 for the production pool and database location.
- Real devices (the shop's tablet / PC) and the shop's real connection were emulated (CPU / network throttling),
  not measured on site. A 5-minute ping / speed test at the shop at a "slow" moment would show which profile
  matches them.
- Printing (receipt / KOT printers), the customer display and the kitchen screen were not measured.
- Token expiry mid-sale was analysed from code, not triggered.
- Dine-in tables, send to kitchen, hold/resume, void with PIN were not timed separately (they use the same
  write + read-back + reload pattern, so FE-01 / FE-02 / BE-01 apply).

## 9. Re-run after fixes

```bash
# setup: see qa/perf/README.md (build in real mode, vite preview :5186, local backend, seed-products.mjs 280)
bash qa/perf/run-all.sh && node qa/perf/summarize.mjs     # before/after tables in results/<date>/SUMMARY.md
node qa/perf/api-timing.mjs --tills 1,3,5,10              # backend
node qa/perf/offline-keys.mjs --mode modern               # FE-07: must create one order
```

## 10. Test data left on the local backend

- ~560 test orders (MAIN-000104 … MAIN-000555 and the `api-timing` sales), all at `loc_MAIN` in the local seed
  tenant; 7 duplicate OPEN orders from the offline tests (MAIN-000189, 191, 193, 196, 198, 201, 364).
- PERF test products: 2 000 `PERF-` products in 10 `PERF Cat` categories. `PERF-0281`…`PERF-2000` were
  deactivated after the large-menu run (nothing deleted); `PERF-0001`…`0280` stay active for re-runs.
  `node qa/perf/seed-products.mjs off` deactivates all of them.

## 11. After the frontend fixes (re-test 2026-12-07)

All 7 frontend tickets were fixed on branch `perf/frontend-fixes` (not committed or merged yet; choices recorded
as A-414). The same harness was run again against the same local backend and data (296 items), results saved
as `after-*.json` next to the "before" ones (`qa/perf/results/2026-12-06/`, re-runs in `2026-12-07/`). No backend
change yet.

**Headline (modern till, Pay = charge → receipt, median of 5 sales):**

| Connection           | Before | After (frontend only) | Estimate in §1 for frontend only |
| -------------------- | ------ | --------------------- | -------------------------------- |
| Local network        | 0.21 s | 0.22 s                | ~0.18 s                          |
| Wi-Fi                | 0.33 s | **0.22 s**            | –                                |
| Fast 4G              | 0.83 s | **0.33 s**            | ~0.5 s                           |
| Slow 4G              | 1.85 s | **0.83 s**            | ~0.9–1.1 s                       |
| 3G                   | 3.36 s | **1.34 s**            | ~1.9 s                           |
| 400 ms latency       | 3.87 s | **1.34 s**            | ~2.2 s                           |
| API calls during Pay | 21     | **3**                 | ~6                               |

Better than estimated: the reload bursts that used to run in the middle of the payment are gone, so the three
remaining calls no longer queue behind them. The remaining 3 are `POST /orders`, `POST /payments` and one read of
the paid order (the payment answer has no order: BACKEND_TICKET_PERF_01). The receipt now comes from that read.

**All scenarios** (before → after; "Requests after sale" = the reload that now runs once, after the receipt is
on screen):

| Scenario            | Pay ms (median)   | API calls in Pay | Requests after sale | Warm open ms | Cold open ms | Add-item INP/longest task | failed sales b/a |
| ------------------- | ----------------- | ---------------- | ------------------- | ------------ | ------------ | ------------------------- | ---------------- |
| base-modern         | 207 → **222**     | 21 → 3           | 0 → 3               | 211 → 216    | 202 → 196    | 16/0 → 16/0               | 0/0              |
| base-classic        | 241 → **143**     | 19 → 3           | 0 → 3               | 216 → 214    | 195 → 199    | 24/0 → 24/0               | 0/0              |
| net-wifi-modern     | 326 → **223**     | 21 → 3           | 0 → 3               | 217 → 224    | 825 → 326    | 24/0 → 24/0               | 0/0              |
| net-fast4g-modern   | 830 → **333**     | 21 → 3           | 0 → 3               | 323 → 316    | 874 → 870    | 16/0 → 24/0               | 0/0              |
| net-slow4g-modern   | 1847 → **828**    | 21 → 3           | 0 → 3               | 834 → 834    | 3516 → 3498  | 32/0 → 32/0               | 0/0              |
| net-3g-modern       | 3361 → **1344**   | 21 → 3           | 0 → 3               | 1337 → 1335  | 7695 → 7684  | 24/0 → 24/0               | 0/0              |
| net-highlat-modern  | 3866 → **1344**   | 21 → 3           | 0 → 3               | 1338 → 1338  | 3779 → 3758  | 16/0 → 16/0               | 0/0              |
| net-slow4g-classic  | 1355 → **858**    | 19 → 3           | 11 → 3              | 837 → 826    | 3997 → 3996  | 24/0 → 24/0               | 0/0              |
| net-3g-classic      | 2356 → **1364**   | 13 → 3           | 11 → 3              | 1821 → 1832  | 7653 → 7691  | 24/0 → 24/0               | 0/0              |
| cpu4-modern         | 341 → **223**     | 21 → 3           | 0 → 3               | 370 → 367    | 396 → 415    | 32/0 → 32/0               | 0/0              |
| cpu4-classic        | 278 → **234**     | 19 → 3           | 0 → 3               | 378 → 382    | 396 → 498    | 40/0 → 40/0               | 0/0              |
| cpu6-modern         | 398 → **249**     | 21 → 3           | 0 → 3               | 480 → 466    | 575 → 511    | 40/0 → 40/0               | 0/0              |
| cpu6-classic        | 328 → **255**     | 19 → 3           | 0 → 3               | 495 → 470    | 532 → 489    | 72/71 → 56/54             | 0/0              |
| cpu6-slow4g-modern  | 1848 → **866**    | 21 → 3           | 0 → 3               | 955 → 944    | 4016 → 4055  | 40/0 → 32/0               | 0/0              |
| cpu6-slow4g-classic | 1352 → **870**    | 19 → 3           | 11 → 6              | 963 → 941    | 4013 → 4016  | 64/67 → 48/53             | 0/0              |
| vw1024-modern       | 206 → **228**     | 21 → 3           | 0 → 3               | – → –        | – → –        | 16/0 → 32/0               | 0/0              |
| vw390-modern        | 208 → **219**     | 23 → 4           | 2 → 3               | – → –        | – → –        | 24/0 → 24/0               | 0/0              |
| offline10-modern    | 11587 → **11082** | 34 → 6           | 0 → 8               | – → –        | – → –        | 16/0 → 24/0               | 0/0              |
| offline10-classic   | 11371 → **11097** | 32 → 6           | 0 → 3               | – → –        | – → –        | 16/0 → 16/0               | 0/0              |
| flaky-modern        | 1825 → **1338**   | 32 → 8           | 13 → 0              | – → –        | – → –        | 16/0 → 16/0               | 2/0              |
| shift100-modern     | 221 → **219**     | 21 → 3           | 0 → 3               | – → –        | – → –        | 16/0 → 16/0               | 0/0              |
| shift60-classic     | 242 → **146**     | 19 → 3           | 0 → 3               | – → –        | – → –        | 24/0 → 16/0               | 0/0              |
| longcart-modern     | 407 → **419**     | 21 → 4           | 0 → 3               | – → –        | – → –        | 32/0 → 32/0               | 0/0              |
| longcart-classic    | 372 → **275**     | 19 → 3           | 0 → 3               | – → –        | – → –        | 48/0 → 40/0               | 0/0              |

**Other results**

- **Duplicate order on a dropped connection (FE-07): fixed.** `offline-keys.mjs`, modern and classic: one order
  each, PAID (MAIN-000694, MAIN-000695). Before: a paid copy plus an OPEN duplicate every time. The flaky-line run
  had 2 failed sales before and 0 after.
- **Idle till (FE-03)**, 100 s: **6 requests / 39 KB** (before 22 / 64 KB). Stock and the two sale lists every
  45 s; settings, charges, promotions, quick pad and categories every 5 min. The menu with stock is still sent
  whole each time (needs BACKEND_TICKET_PERF_06 for "changes only").
- **Warm open** makes 10 API calls instead of 13 (charge types once, held list once, promotions only when the
  Discount box opens).
- **Renders (FE-06)**: about 30–50% fewer React renders per action, for example charge → receipt 6 418 → 4 334
  (modern) and 3 826 → 1 803 (classic), add item 339 → 235 (modern). Less than the ticket hoped for (~20–40 per
  tap): the tiles are memoised, but the bill and the screen around them still re-render. Taps were already fast
  (16–56 ms INP on 6× CPU), so this is left as is.
- **Precache (FE-04)**: 231 files / 4.26 MB → 224 files / 2.95 MB.
- **Long shift**: 100 modern sales: heap 15.2 MB at the end (before 16.8 MB), DOM nodes and listeners flat, Pay
  the same at sale 1 and sale 100. No leak.
- **Token renewal (FE-05)**: covered by unit tests (renewed 60 s before `exp`, no 401 on the way); the local
  token was checked to carry `exp` (15 min). Not seen in a browser run (each run is shorter than 15 min).

**Test caveat.** The first after-run ran overnight and 6 of its 26 scenarios crashed with Playwright "element is
not stable" / "till not ready" time-outs (also one location-picker page that the fixes don't touch). Every one of
them passed when re-run during the day, one at a time (`run-after-retry.sh`, 0 failed sales), and a dedicated
check (8 sales at 6× CPU) found the receipt's buttons settle normally. The numbers above use the re-runs.

**What's left** is the backend: BACKEND_TICKET_PERF_01 (order in the payment answer, pay "what's due") would take
Pay to 2 round trips: about 0.45–0.6 s on Slow 4G and ~0.9 s at 400 ms latency. Then re-run this harness.
