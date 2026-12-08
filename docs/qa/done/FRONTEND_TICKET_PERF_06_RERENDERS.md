# Frontend ticket PERF-06: every tap re-renders all product tiles of the open category and 22 closed dialogs

> **Status:** fixed (2026-12-07, A-414; merged into `feat/api-integration` 2026-12-08). Re-test: About 30–50% fewer renders (charge → receipt 6 418 → 4 334 modern, 3 826 → 1 803 classic); closed dialogs no longer mounted. Less than hoped; taps were already fast. See §11 of PERF_REPORT_2026-12-06.md.

> **Status 2026-12-07 (final, with backend 2c0b5e5):** re-tested on localhost: still holds — Pay 3 calls in all 26 scenarios, 0 failed sales, memory flat over 60 sales (see PERF_REPORT_2026-12-07.md). Stays here until `perf/frontend-fixes` is committed and merged.

|          |                                                                                                                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**. No backend change.                                                                                                                                                                                  |
| Priority | **P2** for large menus / cheap tablets (close to budget), **P3** at today's menu size                                                                                                                             |
| Raised   | 2026-12-06, till performance test (docs/qa/PERF_REPORT_2026-12-06.md, finding F12)                                                                                                                                |
| Code     | `pos/hooks/use-cart.ts` (new objects / functions every render), `catalog/components/quick-pad-view.tsx` (tiles), `pos/components/pos-dialogs.tsx` (dialogs mounted while closed), `classic/classic-sale-page.tsx` |

## What the customer sees

Today, nothing on a normal device: taps paint in 16–32 ms. On a **cheap tablet with a big menu** it gets close
to the limit: a tap takes 72–88 ms (budget 100 ms) and the till freezes for up to 111–130 ms after a sale.
"Sticky" taps on a slow device would show up here first.

## Measured (production build, React commit walk, `renders-*.json`, `big-renders-modern.json`, `big-cpu6-*.json`)

Components rendered per action (modern):

| Action           | 296-item menu | 2 016-item menu (200 tiles per category)          |
| ---------------- | ------------- | ------------------------------------------------- |
| Category switch  | 326           | 498                                               |
| Add first item   | 339           | 511 (**200 tiles**, 22 Dialog trees, 47 Presence) |
| +1 on a line     | 1 042         | 1 386 (3 commits, 400 tile renders)               |
| Open payment     | 2 150         | 2 783                                             |
| Charge → receipt | 6 418         | **10 781** (19 commits, **3 800 tile renders**)   |

Classic: add item 762, charge 3 826, next customer 5 044 (296 items).

6× CPU (cheap tablet), 2 016 items: add-item INP **72 ms** (modern) / **72–88 ms** (classic), category INP
64 ms, open payment 175 ms, longest task **111 ms** (130 ms with a 30-line cart). At 296 items: 40–80 ms, longest
task 78 ms. 100 sales in a row: **no growth** (memory flat at ~16.8 MB, 1 005 DOM nodes; INP 16 ms first and
last 10 sales). There is no leak.

## Cause

- **Tiles aren't memoised against cart changes.** Every cart change re-renders every tile of the open category
  (`gx` in the build = the tile). Tiles get `cart` / quantities as props, and `useCart()` returns a new
  `quantities` object, new `preview` and new action functions on every render (`use-cart.ts`: `quantities:
cart.lines.reduce(...)`, `preview: (extra) => ...`, `withKey(...)` per action).
- **22 dialog trees stay mounted while closed** (`Dialog`, `DialogProvider`, `DialogPortal`, `Presence` × 22
  per commit) and re-render with the page.
- During a payment the reload bursts (FRONTEND_TICKET_PERF_01) cause extra commits (19 per charge).

## Fix

1. `React.memo` the quick-pad / classic tile. Pass it only its own quantity (`quantities[productId]`), selected
   flag and a stable `onAdd`. Memoise `quantities` and the action functions in `useCart` (`useMemo` /
   `useCallback`, or move actions to the store so they're static).
2. Render dialogs only while open (`{open && <XDialog …/>}`), or `React.memo` them with stable props.
3. Fewer commits per payment come free with FRONTEND_TICKET_PERF_01.
4. Optional for very large categories: virtualise the tile grid (only visible tiles rendered).

## Expected gain

Add item: 339–511 → ~20–40 components. Charge: 6 400–10 800 → ~1 000. 6× CPU INP back to ~30–40 ms with a
2 000-item menu, longest task < 50 ms.

## How to verify

`node qa/perf/sale-perf.mjs --name verify --renders --sales 1` (component counts) and `--cpu 6 --sales 3` with
the 2 000-item seed (INP / longest task). React DevTools Profiler "Highlight updates" in a dev build: only the
tapped tile and the cart flash.

## Risk

Low. Watch the stock badge / "×n" count on tiles (they must still update), and dialog open animations.
