# Offline selling: E2E report (2026-12-09)

Plan: `docs/qa/OFFLINE_E2E_PLAN_2026-12-09.md`. Raw results: `qa/offline-2026-12-09/` (`steps.jsonl`, `evidence/*.png`,
`logs/`, `results/`). Specs: `apps/web/e2e/offline/*.offline.ts`, `apps/web/playwright.offline.config.ts`.

## 1. Verdict

**Not ready for go-live.** Basic offline selling works well: a cable cut or a dead server is noticed by itself, sales
go on with the till's own numbers, receipts print, the app opens with no network, 40 sales upload with nothing lost
or doubled, and two tills sell side by side. But four things would hurt a real shop on day one:

1. **Duplicate receipt numbers** when an offline till also sells online (F-05): two customers get the same number.
2. **Shift and cash-up wrong offline** when the shift was opened online (F-07): cash in / out / close fail, offline
   sales upload with no shift.
3. **Pay silently does nothing** on a till without a complete copy (F-04), and normal reloads use up the 12 snapshots
   an hour that a complete copy needs (F-06).
4. **Most staff can't switch in offline** (F-08), and **turning offline selling off strands pending sales** (D2).

## 2. Environment

|          |                                                                                                                               |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Frontend | working tree of `feat/offline-selling` (on top of f6aedb8), production build + service worker, `vite preview` :5176           |
| Backend  | local `pos_backend` 21199ea (2026-12-08 23:09), `localhost:3000`, Postgres in Docker (`aira-pos-db`)                          |
| Tenant   | `ten_01PILOT` **local seed copy**, owner `owner@pilot.demo`, location `loc_MAIN`                                              |
| QA tills | created for this run: 93 Till A, 94 Till B, 96 Till C, 97 Till D, 98 Till E, 99 Till F (`qa/offline-2026-12-09/devices.json`) |
| Browser  | Playwright Chromium, 1366×768 (plus 390×844 and 1024×768 for the page checks)                                                 |

## 3. Baseline checks

| Check                           | Result                                                                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| typecheck                       | 0 errors                                                                                                                                |
| lint                            | 0 errors                                                                                                                                |
| unit tests (`pnpm test`)        | **exit 1**: 2 tests time out under turbo load (`customer-pages`, `classic-sale-page`); both pass alone (74/74). Flaky, not offline bugs |
| build                           | OK (PWA worker built)                                                                                                                   |
| mock e2e `offline-till.spec.ts` | 1 / 1 pass                                                                                                                              |

## 4. Results

68 distinct live scenarios (the last run of each): **46 pass, 22 fail**. Plus 14 / 14 backend API probes pass. The
per-test "no console errors" check failed on every run (32 / 32), mostly from errors the tests caused on purpose (429,
503, offline); the real ones are in F-02, F-03 and the heartbeat 429.

| Area                                          | Pass | Fail | Notes                                                                                               |
| --------------------------------------------- | ---- | ---- | --------------------------------------------------------------------------------------------------- |
| Pairing and ready checks                      | 4    | 0    | wrong code gives a clear message; a browser tab is never "installed" (F-12)                         |
| Add device with till code                     | 0    | 1    | F-01                                                                                                |
| Cable cut / server 503 / Work offline         | 9    | 0    | numbers MAIN-93-…, receipt PAID · CASH, badge, upload, no duplicate                                 |
| App opens with no network (service worker)    | 2    | 0    | 138 ms with 40 sales waiting                                                                        |
| Heartbeat seen by the server                  | 0    | 1    | F-02, F-03                                                                                          |
| Table opened online, paid offline             | 4    | 0    | no false CONFLICT in this path (X2 not reproduced here; see §6)                                     |
| Duplicate numbers after an online sale        | —    | ✗    | F-05, found while checking the above                                                                |
| No complete copy + offline                    | 0    | 2    | F-04                                                                                                |
| Offline selling turned off with sales waiting | 1    | 1    | D2: upload 403 until turned back on                                                                 |
| Modern till offline sale + upload             | 2    | 0    |                                                                                                     |
| Drawer opened offline                         | 0    | 1    | refused for ever (F-13)                                                                             |
| Till switched off as an offline till          | 2    | 0    | copy cleared, pairing kept                                                                          |
| Shift: cash in / out / close / reopen offline | 2    | 3    | F-07                                                                                                |
| X report offline                              | 0    | 1    | "Something went wrong" (F-14). First marked pass by mistake; corrected after a screenshot review    |
| X report online after upload                  | 1    | 0    |                                                                                                     |
| PIN offline (wrong PIN / cashier switch)      | 1    | 2    | F-08                                                                                                |
| Sign-out warning                              | 0    | 1    | F-09                                                                                                |
| Split payment offline                         | 1    | 1    | card part uploaded right, order OPEN with the rest due; full 2-part run not finished in the harness |
| Open item offline                             | 0    | 1    | not reached: the till's copy didn't have the setting yet (harness), not a product verdict           |
| Two tills offline at once                     | 2    | 0    | 6 sales uploaded in 2.0 s. First marked fail because an older issue was counted; corrected          |
| Offline sync page, resolve an issue           | 3    | 0    | every till shows "Not ready" (F-12)                                                                 |
| Day end preview                               | ✓    |      | lists tills, shifts, waiting uploads; the day was **not** closed                                    |
| Pages at 390 / 1024 px, axe                   | 0    | 4    | no sideways scroll; axe findings (F-16)                                                             |
| Tamil / Sinhala                               | 1    | 0    | no raw keys                                                                                         |
| Performance (40 sales)                        | 3    | 0    | §5                                                                                                  |

### Backend API probes (`qa/offline-2026-12-09/logs/probe-be.log`)

| Ticket            | Check                                        | Result                                                  |
| ----------------- | -------------------------------------------- | ------------------------------------------------------- |
| 03 split payment  | batch cash + card                            | 201 PAID, two payments                                  |
|                   | two CASH tenders                             | 422                                                     |
|                   | more than due                                | 409 `PAYMENT_EXCEEDS_DUE`                               |
| 04 merge / split  | merge without PIN                            | 428 `VERIFICATION_REQUIRED`                             |
|                   | merge with manager PIN                       | 200, both lines, source CANCELLED + `mergedIntoOrderId` |
|                   | split one line / split everything            | 201 / 422 `SPLIT_TAKES_EVERYTHING`                      |
| 07 return receipt | return → `returns[]`, receipt print, reprint | RTN-MAIN-93-000001, `receiptPrints` 1 → 2               |
| 10 pairing / key  | key ok / bad secret / revoked / re-pair      | 200 / 401 / 403 `DEVICE_REVOKED` / 200                  |

## 5. Performance (`50-perf.offline.ts`, Till F, 40 sales offline)

| Measure                                    | Result                                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| Pay (Exact → Paid screen), p50 / p95 / max | 333 / 339 / 339 ms                                                          |
| Add item, p50 / p95                        | 296 / 300 ms                                                                |
| JS heap before → after 40 sales            | 11.6 → 16.2 MB                                                              |
| Outbox size (40 sales)                     | 98 KB                                                                       |
| Reload with no network, till ready         | 138 ms, 40 waiting kept                                                     |
| Upload: requests / server time / total     | 1 request / 0.7 s on the server / **82 s** after the cable came back (F-15) |
| Server orders added                        | 40 / 40, no duplicates                                                      |
| Two tills, 3 sales each                    | 6 uploaded in 2.0 s                                                         |

## 6. Findings

Severity: **High** = wrong money / receipts or a cashier blocked; **Medium** = wrong status or a workaround needed;
**Low** = cosmetic or noisy.

| #           | Finding                                                                                                                                                          | Severity | Side    | Ticket                                                | Evidence                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- | ----------------------------------------------------- | ----------------------------------------------------------- |
| F-05        | Offline sale reuses the number of an online sale on the same till → `-D1` + `NUMBER_DUPLICATE` (also on the user's till 11 this morning)                         | High     | FE + BE | FRONTEND_TICKET_OFFLINE_10, BACKEND_TICKET_OFFLINE_15 | MAIN-96-000001 / -D1, MAIN-98-000001 / -D1                  |
| F-07        | Shift opened online isn't in the copy: offline cash in / out / close fail ("changed by someone else"), sales upload with `shiftId` null, panel says all uploaded | High     | FE + BE | FRONTEND_TICKET_OFFLINE_11, BACKEND_TICKET_OFFLINE_15 | `30-cash-in-out-offline.png`, `30-shift-closed-offline.png` |
| F-04        | No complete copy + offline: banner says "sales go on", Pay does nothing, no message                                                                              | High     | FE      | FRONTEND_TICKET_OFFLINE_09                            | `20-F04-pay-no-copy.png`                                    |
| F-06        | Every app start takes a snapshot; 12 an hour per till hit by normal reloads (429, retry in ~59 min)                                                              | High     | FE + BE | FRONTEND_TICKET_OFFLINE_12, BACKEND_TICKET_OFFLINE_15 | `logs/20-risks*.log`                                        |
| F-08        | 5 of 7 staff have no offline PIN check; cashier PIN 3333 can't switch in offline                                                                                 | High     | BE      | BACKEND_TICKET_OFFLINE_14                             | `30-switch-staff-offline.png`                               |
| D2          | Offline selling turned off → `/sync/upload` 403 `OFFLINE_NOT_ALLOWED`, sales stuck                                                                               | High     | BE      | BACKEND_TICKET_OFFLINE_13                             | `20-offline-off-pending.png`                                |
| F-13        | Drawer opened offline → refused item for ever, red badge                                                                                                         | Medium   | FE + BE | FRONTEND_TICKET_OFFLINE_13, BACKEND_TICKET_OFFLINE_16 | `20-drawer-offline-panel.png`                               |
| F-01        | Add device drops till code / Offline till                                                                                                                        | Medium   | FE      | FRONTEND_TICKET_OFFLINE_14                            | `00-add-device-after.png`                                   |
| F-02 / F-03 | Heartbeat: empty `deviceId` on the first sync (400); no `lastUploadAt` / `rejectedRecords`; bursts hit 429                                                       | Medium   | FE      | FRONTEND_TICKET_OFFLINE_15                            | `logs/10-sell.log`                                          |
| F-12        | Every till "Not ready" (persisted / installed required); non-tills listed                                                                                        | Medium   | FE      | FRONTEND_TICKET_OFFLINE_16                            | `40-offline-sync-page.png`                                  |
| F-09        | Sign-out hides the "not uploaded" line when there are unpaid sales                                                                                               | Medium   | FE      | FRONTEND_TICKET_OFFLINE_17                            | `30-signout-guard.png`                                      |
| F-15        | After an offline reload the upload starts ~80 s after the connection returns                                                                                     | Low      | FE      | FRONTEND_TICKET_OFFLINE_18                            | `logs/50-perf.log`                                          |
| F-14        | X report offline: "Something went wrong · NETWORK_ERROR"                                                                                                         | Low      | FE      | FRONTEND_TICKET_OFFLINE_19                            | `30-x-report-offline.png`                                   |
| F-16        | axe: tab `aria-controls` to a missing panel; header button without a name at 390 px; Close day contrast 4.15:1                                                   | Low      | FE      | FRONTEND_TICKET_OFFLINE_20                            | `45-*.png`                                                  |
| X2          | CONFLICT HIGH on orders **cancelled** at a till (4 open on POS Terminal 1, 04:37–04:39)                                                                          | Medium   | FE + BE | FRONTEND_TICKET_OFFLINE_21 #6                         | server issues list                                          |
| CR          | 12 frontend and 18 backend code-review findings not yet reproduced live                                                                                          | —        | both    | FRONTEND_TICKET_OFFLINE_21, BACKEND_TICKET_OFFLINE_17 | —                                                           |

## 7. Tickets

**Moved to done** (`docs/qa/done/`), each with a "Status 2026-12-09" line saying how it was proven:
BACKEND_TICKET_OFFLINE_03 split payment, _04 merge / split, _07 return receipt, _10 pairing and key.

**Stay open**, each with a "Re-check 2026-12-09" section listing what still remains: FRONTEND_TICKET_OFFLINE_01–08,
BACKEND_TICKET_OFFLINE_01, 02, 05, 06, 08, 09, 11, 12.

**New:** FRONTEND_TICKET_OFFLINE_09–21, BACKEND_TICKET_OFFLINE_13–17.

## 8. Left for the next run

Token expiry while offline (sync after the login has expired: needs `X-Device-Key`); offline returns and void with a
manager PIN (`APPROVED_OFFLINE`); customers, credit and customer payments offline; a full 2-part split and open item;
closing the day for real (only on a throw-away database); two tabs on one till.

## 9. Data left on the local database

QA tills 93–99 (keep them for the next run; switch them off with Settings → Devices if not wanted); inactive "QA E2E
New Till" devices from the Add-device test; open order MAIN-97-000006 (Rs 550 card part paid); open shifts on the QA
tills (SFT-MAIN-97-000001). Business "Offline selling" is back on; `openItemEnabled` is back off.
