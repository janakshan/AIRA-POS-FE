# Frontend ticket OFFLINE-09: no complete copy → Pay does nothing and says nothing

> **Status:** Open (raised 2026-12-09 by the offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`).

|          |                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Side     | **Frontend**                                                                                                                         |
| Priority | **P1** (a cashier can't sell and isn't told)                                                                                         |
| Raised   | 2026-12-09                                                                                                                           |
| Found by | F-04, `e2e/offline/20-risks.offline.ts` "F-04 repro"                                                                                 |
| Code     | `features/offline/runtime.ts` start / checkReady; `offline/wrap.ts`; classic `classic-cash-payment.tsx`, modern `payment-dialog.tsx` |

## What happens

1. An offline till whose local copy isn't complete: a new browser, data cleared, a location switch, the copy cleared
   because the till was switched off and on, **or the snapshot refused with 429** (12 an hour, see
   FRONTEND_TICKET_OFFLINE_12).
2. The connection drops. The banner says **"Working offline: sales go on and are kept on this till"**, the menu
   still shows (from the online cache), the cashier builds a cart.
3. Pay → Exact (classic) / Take (modern): **nothing happens**. No Paid screen, no toast, no error, the dialog stays
   open. Reproduced in classic and modern (screenshots `evidence/20-F04-pay-no-copy.png`,
   `results/…bug-4…/test-failed-1.png`, `…modern…/test-failed-1.png`).

Repro (deterministic, no server budget used): `e2e/offline/20-risks.offline.ts` → "F-04 repro" fakes the 429 on
`/sync/snapshot`, cuts the cable, sells one Coca Cola: paid false, toasts `[]`.

## Change

- The engine's "needs connection" error (`needsConnection(...)` in `offline/engine.ts`) must reach the payment dialog
  as a visible message ("This till has no offline copy yet: reconnect to take payment"), never be swallowed.
- While the copy is not complete (`ready.fresh` false or no `generatedAt`), the banner must not say "sales go on":
  show "Offline and this till has no copy yet: sales can't be taken" and disable Pay / Hold.
- The ready list in the panel should name the missing part (no copy / copy older than 24 h).

## Acceptance

- [x] The F-04 repro shows a clear message on Pay, the cart is kept (e2e on classic; modern uses the same `use-payment` hook).
- [x] Banner text differs when there is no copy.
- [x] Unit test: engine `needsConnection` / `NO_OFFLINE_COPY` (`e2e-fixes.test.ts`). The dialog itself is covered by the e2e, not a unit test.

## Fixed 2026-12-09 (verified)

Pay offline with no complete copy now says so in the payment dialog ("This till has no offline copy yet…"), keeps the cart, and the banner turns red ("Offline, and this till has no offline copy yet: sales can't be taken…"). Engine gives `NEEDS_CONNECTION` / `NO_OFFLINE_COPY`; `use-payment` puts the error in the dialog. Tests: `e2e-fixes.test.ts` (no copy); e2e `20-risks` F-04, passed on tills 93, 94, 97.

Evidence: `qa/offline-2026-12-09-fix/` (logs, results). Not committed yet.
