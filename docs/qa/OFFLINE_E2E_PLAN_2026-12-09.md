# Offline selling: E2E test plan (2026-12-09)

Goal: test the offline module end to end on the real local backend, prove which offline tickets are done, and raise a
ticket for every new bug. Results: `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`.

## Rules

- Backend: **local** `pos_backend` on `localhost:3000` only (Postgres in Docker `aira-pos-db`). Tenant `ten_01PILOT`
  is the **local seed copy** (checked: the DB host is localhost). No EC2, no workers.dev, no production tenant.
- `../pos_backend` is read only. Database: read-only queries for evidence.
- The user's own tills are not touched: the run creates its own QA tills (codes 93, 94, 96–99) and uses them only.
- No bug fixes in this pass; no commit.

## Harness

- Production build of the working tree (`qa/offline-2026-12-09/dist`), served by `vite preview` on :5176 with the
  service worker on (`apps/web/playwright.offline.config.ts`).
- Cable pulled = `context.setOffline(true)`; server down = `page.route` 503 / abort; snapshot limit = faked 429.
- In-app moves use `history.pushState` (a reload costs a snapshot: 12 an hour per till).
- Each check writes a line to `qa/offline-2026-12-09/steps.jsonl` with a screenshot in `evidence/`.

## Scenarios

| Spec                            | Scenarios                                                                                                                                                                                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `00-setup`                      | Add device with till code + Offline till; pairing code, wrong code, pair, ready list                                                                                                                                                                     |
| `10-sell`                       | Shift open; cable cut → sale → receipt → badge → auto upload; server 503 → offline → recover; Work offline + reload with no network (service worker) → sale → upload; heartbeat                                                                          |
| `20-risks`                      | No complete copy + offline (F-04); table opened online paid offline (CONFLICT X2); till-only order reprinted / listed before upload; offline selling turned off with sales waiting (D2); modern till + drawer offline; till switched off as offline till |
| `30-day`                        | Shift opened online then cash in / out / close / reopen offline; X report offline + online; wrong PIN; staff switch by PIN offline; sign-out warning                                                                                                     |
| `35-split-open-item`            | Split payment cash + card offline; open item offline                                                                                                                                                                                                     |
| `40-two-tills`                  | Two tills offline at once, separate series, upload together; Offline sync page; resolve an issue; Day end preview (no close)                                                                                                                             |
| `45-pages`                      | 390 / 1024 px, axe on Offline sync + Day end; Tamil / Sinhala keys                                                                                                                                                                                       |
| `50-perf`                       | 40 offline sales, Pay time, memory, outbox size, reload with no network, upload time                                                                                                                                                                     |
| scripts `probe-be`, `probe-07`  | Backend tickets 03 / 04 / 07 / 10 checked on the API                                                                                                                                                                                                     |
| mock `e2e/offline-till.spec.ts` | Existing mock-mode offline spec                                                                                                                                                                                                                          |

Not in this pass (left for the next): token expiry while offline (> 15 min), offline returns / void with manager PIN,
customers + credit offline, closing the day for real.
