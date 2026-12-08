# Till performance — final re-test with the frontend fixes and backend 2c0b5e5 (2026-12-07)

|                 |                                                                                                                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Question        | After the frontend perf fixes (FRONTEND_TICKET_PERF_01–07) and the backend release that fixed BACKEND_TICKET_PERF_02/03/05/06/07: is the till still fast, and did anything get slower? |
| Frontend tested | branch `perf/frontend-fixes` @ `0be7660` + uncommitted working tree (A-414), production build in real mode, `vite preview` :5186                                                       |
| Backend tested  | Local `pos_backend` `2c0b5e5` on `localhost:3000`, Postgres on the same machine                                                                                                        |
| Tenant          | Local seed `ten_01PILOT` "Pilot Foods & Bakery" (local database only). **Nothing on the production server or the live Vinmeen tenant was touched.**                                    |
| Data            | Same 296-product menu as 2026-12-06                                                                                                                                                    |
| Harness         | `qa/perf/run-final.sh` (same 26 scenarios as `run-all.sh`, names `final-*`), `offline-keys.mjs`, `api-timing.mjs`; compare: `qa/release-2026-12-07/perf-compare.mjs`                   |
| Raw results     | `qa/perf/results/2026-12-07/final-*.json`; logs in `qa/release-2026-12-07/logs/perf-*.log`                                                                                             |
| Earlier reports | [PERF_REPORT_2026-12-06.md](PERF_REPORT_2026-12-06.md) (before, and §11 after the frontend fixes)                                                                                      |

## 1. Summary

**The fixes hold with the new backend, and the backend made it a little faster again.**

- **Pay** makes **3 API calls** (was 19–23) in every scenario. Slow 4G: **1.85 s → 0.82 s**, 3G: **3.4 s → 1.34 s**,
  400 ms latency: **3.9 s → 1.34 s**. On the shop network Pay is 0.14–0.22 s, as before.
- **0 failed sales** in 26 scenarios (2026-12-06: 2 on the flaky line). A dropped connection at Pay leaves **one PAID
  order, no duplicate** (modern MAIN-001253, classic MAIN-001254).
- **Memory** is flat: 100 sales modern 10 → 15.2 MB heap, page elements 1 005 from sale 20 on; 60 sales classic
  13.5 → 14.8 MB, 396 elements throughout. No leak.
- **Backend alone**: small reads about 3× faster (settings 2.3 → 0.6 ms), one order 3.2 → 2.1 ms, a full sale
  25.8 → 18.6 ms, **10 tills at once p50 73 → 52 ms, p95 113 → 95 ms, no errors**.
- **One read got slower**: the menu with stock, p50 11.9 → 17.3 ms (p95 12.8 → 21.6). Not felt (it is not on the
  Pay path), and once the till uses the new menu ETag (304 in ~3 ms, FRONTEND_TICKET_PERF_09) it goes away.
- **Not yet used by the till** (so no gain yet): payment answer with the order (would make Pay 2 calls,
  FRONTEND_TICKET_PERF_08), menu ETag / deltas (FRONTEND_TICKET_PERF_09).

## 2. Till, before → after frontend fixes → final

Before = 2026-12-06 (no fixes, backend 4139e43); FE = 2026-12-07 morning (frontend fixes, backend 4139e43);
final = frontend fixes + backend 2c0b5e5. Medians. "Failed sales" is before / FE / final.

| Scenario            | Pay ms (before → FE → final) | API calls in Pay | Requests after sale | Warm open ms | Cold open ms | Add-item INP | Longest task | Failed sales |
| ------------------- | ---------------------------- | ---------------- | ------------------- | ------------ | ------------ | ------------ | ------------ | ------------ |
| base-modern         | 207 → 222 → **219**          | 21 → 3 → **3**   | 0 → 3 → 3           | 211 → 308    | 202 → 296    | 16 → 16      | 0 → 0        | 0/0/0        |
| base-classic        | 241 → 143 → **139**          | 19 → 3 → **3**   | 0 → 3 → 3           | 216 → 229    | 195 → 203    | 24 → 16      | 0 → 0        | 0/0/0        |
| net-wifi-modern     | 326 → 223 → **220**          | 21 → 3 → **3**   | 0 → 3 → 3           | 217 → 214    | 825 → 321    | 24 → 16      | 0 → 0        | 0/0/0        |
| net-fast4g-modern   | 830 → 333 → **331**          | 21 → 3 → **3**   | 0 → 3 → 3           | 323 → 316    | 874 → 863    | 16 → 16      | 0 → 0        | 0/0/0        |
| net-slow4g-modern   | 1847 → 828 → **817**         | 21 → 3 → **3**   | 0 → 3 → 3           | 834 → 832    | 3516 → 3483  | 32 → 32      | 0 → 0        | 0/0/0        |
| net-3g-modern       | 3361 → 1344 → **1340**       | 21 → 3 → **3**   | 0 → 3 → 3           | 1337 → 1331  | 7695 → 7674  | 24 → 24      | 0 → 0        | 0/0/0        |
| net-highlat-modern  | 3866 → 1344 → **1339**       | 21 → 3 → **3**   | 0 → 3 → 3           | 1338 → 1337  | 3779 → 3746  | 16 → 24      | 0 → 0        | 0/0/0        |
| net-slow4g-classic  | 1355 → 858 → **849**         | 19 → 3 → **3**   | 11 → 3 → 3          | 837 → 823    | 3997 → 3983  | 24 → 16      | 0 → 0        | 0/0/0        |
| net-3g-classic      | 2356 → 1364 → **1353**       | 13 → 3 → **3**   | 11 → 3 → 6          | 1821 → 1820  | 7653 → 7656  | 24 → 24      | 0 → 0        | 0/0/0        |
| cpu4-modern         | 341 → 223 → **254**          | 21 → 3 → **3**   | 0 → 3 → 3           | 370 → 371    | 396 → 405    | 32 → 32      | 0 → 0        | 0/0/0        |
| cpu4-classic        | 278 → 234 → **171**          | 19 → 3 → **3**   | 0 → 3 → 3           | 378 → 854    | 396 → 424    | 40 → 32      | 51 → 54      | 0/0/0        |
| cpu6-modern         | 398 → 249 → **286**          | 21 → 3 → **3**   | 0 → 3 → 3           | 480 → 473    | 575 → 539    | 40 → 40      | 78 → 67      | 0/0/0        |
| cpu6-classic        | 328 → 255 → **247**          | 19 → 3 → **3**   | 0 → 3 → 3           | 495 → 486    | 532 → 591    | 72 → 48      | 78 → 71      | 0/0/0        |
| cpu6-slow4g-modern  | 1848 → 866 → **849**         | 21 → 3 → **3**   | 0 → 3 → 3           | 955 → 952    | 4016 → 4015  | 40 → 32      | 75 → 65      | 0/0/0        |
| cpu6-slow4g-classic | 1352 → 870 → **866**         | 19 → 3 → **3**   | 11 → 6 → 6          | 963 → 936    | 4013 → 4013  | 64 → 48      | 88 → 71      | 0/0/0        |
| vw1024-modern       | 206 → 228 → **228**          | 21 → 3 → **3**   | 0 → 3 → 3           | – → –        | – → –        | 16 → 16      | 0 → 0        | 0/0/0        |
| vw390-modern        | 208 → 219 → **213**          | 23 → 4 → **3**   | 2 → 3 → 3           | – → –        | – → –        | 24 → 24      | 0 → 0        | 0/0/0        |
| offline10-modern    | 11587 → 11082 → **11072**    | 34 → 6 → **7**   | 0 → 8 → 4           | – → –        | – → –        | 16 → 24      | 0 → 0        | 0/0/0        |
| offline10-classic   | 11371 → 11097 → **11097**    | 32 → 6 → **6**   | 0 → 3 → 3           | – → –        | – → –        | 16 → 24      | 0 → 0        | 0/0/0        |
| flaky-modern        | 1825 → 1338 → **1338**       | 32 → 8 → **6**   | 13 → 0 → 3          | – → –        | – → –        | 16 → 24      | 0 → 0        | 2/0/0        |
| longcart-modern     | 407 → 419 → **250**          | 21 → 4 → **4**   | 0 → 3 → 3           | – → –        | – → –        | 32 → 32      | 61 → 53      | 0/0/0        |
| longcart-classic    | 372 → 275 → **257**          | 19 → 3 → **3**   | 0 → 3 → 3           | – → –        | – → –        | 48 → 48      | 60 → 57      | 0/0/0        |
| shift100-modern     | 221 → 219 → **221**          | 21 → 3 → **3**   | 0 → 3 → 3           | – → –        | – → –        | 16 → 16      | 0 → 0        | 0/0/0        |
| shift60-classic     | 242 → 146 → **139**          | 19 → 3 → **3**   | 0 → 3 → 3           | – → –        | – → –        | 24 → 16      | 144 → 0      | 0/0/0        |
| renders-modern      | 202 → 220 → **222**          | 21 → 4 → **3**   | 0 → 3 → 3           | – → –        | – → –        | 16 → 16      | 0 → 0        | 0/0/0        |
| renders-classic     | 235 → 140 → **143**          | 19 → 3 → **3**   | 0 → 3 → 3           | – → –        | – → –        | 24 → 16      | 0 → 0        | 0/0/0        |

Notes:

- `cpu4-classic` warm open 854 ms in the final run: two of three warm opens took ~855 ms, one 408 ms. Re-run
  (`final-cpu4-classic-rerun`): 357 / 368 / 375 ms. One-off, not a regression.
- `shift60-classic` ran twice: the first run stopped at sale 33 when the test Mac went to sleep (the till showed
  "You're offline" and the reload never finished). Re-run with the Mac kept awake: 60 sales, 0 failed. The stuck
  run's screenshots are in `qa/perf/results/2026-12-07/stuck-sleep/`.
- "Requests after sale" = background requests in the seconds after the receipt (one refresh of open / held orders
  and settings); it was 0 before because the refresh then ran _during_ Pay.
- Warm/cold open on `base-modern` was ~300 ms in the final run (was ~210). It was the first scenario after the API
  timing run; re-run (`final-base-modern-rerun`): cold 199–213, warm 209–226 ms, as before. Warm-up, not a regression.

## 3. Backend alone (`api-timing`, 20 runs each, 296 products)

| Request                                | p50 ms 12-06 → 12-07 | p95 ms                      |
| -------------------------------------- | -------------------- | --------------------------- |
| GET /me                                | 5.9 → **4.3**        | 9.5 → 7                     |
| GET location products (include=stock)  | 11.9 → **17.3**      | 12.8 → 21.6                 |
| GET location products (no stock)       | 10.5 → **9.7**       | 11.4 → 15                   |
| GET /catalog/categories                | 3.1 → **1.3**        | 3.3 → 1.6                   |
| GET /catalog/quick-pad/:loc            | 2.4 → **0.6**        | 2.5 → 0.8                   |
| GET /pos-config/settings/:loc          | 2.3 → **0.6**        | 2.5 → 0.6                   |
| GET /pos-config/charge-types/:loc      | 2.1 → **0.7**        | 2.4 → 1.3                   |
| GET /pos-config/promotions             | 2.1 → **0.6**        | 3.4 → 0.7                   |
| GET /pos-config/payment-methods        | 2 → **0.6**          | 3.2 → 1.5                   |
| GET /reasons                           | 2.4 → **0.8**        | 5.3 → 1                     |
| GET /orders?status=OPEN&pageSize=100   | 3.2 → **1.2**        | 3.7 → 1.4                   |
| GET /orders?status=HELD&pageSize=100   | 2.8 → **0.9**        | 2.9 → 1                     |
| GET /orders?status=HELD&pageSize=1     | 2.4 → **0.8**        | 2.5 → 1                     |
| GET /orders/:id                        | 3.2 → **2.1**        | 3.4 → 2.9                   |
| GET /kots?orderId                      | 2.2 → **1**          | 2.3 → 1.2                   |
| 1 till(s) selling at once (full sale)  | 25.8 → **18.6**      | 37.2 → 26.6 (errors 0 → 0)  |
| 3 till(s) selling at once (full sale)  | 31.2 → **29.4**      | 46 → 52 (errors 0 → 0)      |
| 5 till(s) selling at once (full sale)  | 42.3 → **33.4**      | 59 → 41 (errors 0 → 0)      |
| 10 till(s) selling at once (full sale) | 73.2 → **52.5**      | 112.8 → 95.2 (errors 0 → 0) |

## 4. Tickets

- Backend: BACKEND_TICKET_PERF_02, 03, 05, 06, 07 and PERF_01 (asks 1–3) are fixed and moved to `docs/qa/done/`.
  PERF_04 (partly) and PERF_08 (pool settings only visible on the live server) stay open.
- Frontend: FRONTEND_TICKET_PERF_01–07 re-tested and still hold; they stay in `docs/qa/todo/frontend/` until
  `perf/frontend-fixes` is committed and merged. **Fix FRONTEND_TICKET_PAID_ELSEWHERE.md first** (P1 regression from
  PERF_02).
- New: FRONTEND_TICKET_PERF_08_PAY_ANSWER.md, FRONTEND_TICKET_PERF_09_MENU_SYNC.md.

## 5. Test data

About 210 takeaway sales of `PERF-` items (MAIN-001001 … MAIN-001254 range, plus the re-runs), local database only.

## 6. Evening: payment answer, menu ETag, measurement fix

Changes (branch `perf/frontend-fixes`, not committed): FRONTEND_TICKET_PERF_08_PAY_ANSWER.md (Pay sends no amount,
reads nothing, the receipt comes from the payment answer), FRONTEND_TICKET_PERF_09_MENU_SYNC.md (menu re-checks with
`If-None-Match`, 304 = keep the copy; `fields=pos`), FRONTEND_TICKET_DEFAULT_STATION.md.

**Measurement fix.** The harness waited for the receipt with Playwright's `waitFor`, which re-checks at 0 / 20 / 100 /
100 / 500 ms intervals. On a slow line it saw the receipt up to ~0.5 s late, so the slow-network Pay times in §1–2 and
in PERF_REPORT_2026-12-06 are **too high** (e.g. Slow 4G "0.82 s" was really ~0.53 s: its three requests took 522 ms
and the receipt shows ~15 ms after the last one, checked with an in-page timeline, `PROBE=1`). The harness now checks
inside the page on every frame (`dialogNamed` in `sale-perf.mjs`). The fast-network numbers were barely affected. The
relative gains reported before still hold (fewer requests), but the absolute seconds were overstated.

**Pay, corrected harness** (median of 5 sales, local backend; "morning" = the three requests of this morning's runs
added up, which is what the till really waited for):

| Scenario               | Morning (3 requests) | Now (2 requests) | Every sale now              |
| ---------------------- | -------------------- | ---------------- | --------------------------- |
| Shop network, modern   | ~0.07 s              | **0.12 s**       | 176, 91, 124, 149, 123 ms   |
| Shop network, classic  | ~0.05 s              | **0.14 s**       | 153, 137, 145, 144, 141 ms  |
| Slow 4G, modern        | 0.52 s               | **0.45 s**       | 628, 445, 449, 434, 457 ms  |
| Slow 4G, classic       | 0.53 s               | **0.44 s**       | 438, 461, 442, 438, 425 ms  |
| 3G, modern             | 1.07 s               | **0.82 s**       | 1145, 808, 819, 821, 821 ms |
| 400 ms latency, modern | 1.22 s               | **0.91 s**       | 1327, 903, 902, 907, 905 ms |
| Flaky line, modern     | 0.23 s               | **0.14 s**       | 0 failed sales              |

The first sale after opening the till is slower by one round trip: it also loads the receipt settings once (kept 5
minutes). On the shop network the "morning" column is only the requests; the till adds ~60–90 ms of drawing, so those
two rows are not a slowdown.

**Menu:** every background re-check is now a 304 of ~1 KB (1–3 ms on the server) instead of the whole menu (~229 KB,
13–18 ms); after a sale of a stock item the next check brings the new count (checked live).
