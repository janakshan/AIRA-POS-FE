# Frontend ticket OFFLINE-17: sign-out hides "not uploaded yet" when there are unpaid sales

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                     |
| -------- | ------------------------------------------------------------------- |
| Side     | **Frontend**                                                        |
| Priority | P2 (in a restaurant there are almost always unpaid tables)          |
| Raised   | 2026-12-09                                                          |
| Found by | `30-day.offline.ts` sign-out step (`evidence/30-signout-guard.png`) |
| Code     | `layouts/components/use-sign-out.tsx:44-82`                         |

## What happens

With 1 offline sale waiting and 22 unpaid sales at the location, Sign out shows only "22 sales are not paid …"; the
`offline.signOutWaiting` line is in the `else` branch (`count > 0 ? … : waiting > 0 ? …`), so it never shows when
anything is unpaid.

## Change

Show both: the offline line above the unpaid list when `waiting > 0`.

## Acceptance

- [x] Unit test in `use-sign-out` with unpaid > 0 and waiting > 0 shows both texts.

## Fixed 2026-12-09 (verified)

Sign-out shows "N items made offline haven't uploaded yet…" above the unpaid list. Unit `use-sign-out.test.tsx`; e2e `30-day` sign-out step shows both.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
