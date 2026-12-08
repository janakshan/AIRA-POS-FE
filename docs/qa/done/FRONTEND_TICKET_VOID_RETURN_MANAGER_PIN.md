# Frontend ticket: let a cashier void / return with the manager's PIN (the server allows it now)

|          |                                                                                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side     | **Frontend**. Server done: ../../done/BACKEND_TICKET_VOID_RETURN_APPROVER.md (`pos_backend` `66244c3`).                                                             |
| Priority | **P1**: every void and return still needs the manager to sign in on the till; the PIN flow the restaurant asked for works on the server but the till blocks it      |
| Raised   | 2026-12-07, handover item 1; release test `40-mistakes` "Void a paid bill with PIN + reason" and `80-fix-retest` "B1 (frontend side)"                               |
| Code     | `apps/web/src/lib/integration.ts:150-165` (`SIGNED_IN_MUST_HOLD`, BE-GAP B22), `features/auth/hooks/use-sensitive-action.ts:44`, `use-sensitive-action.test.tsx:59` |

> **Status 2026-12-07 (evening):** **Fixed; merged into `feat/api-integration` 2026-12-08.** The B22 block (`SIGNED_IN_MUST_HOLD`, `pin.signedInMustHold`) was removed; a cashier gets the PIN pad for void / return like any sensitive action. `EMPLOYEE_NOT_AUTHORIZED` was already shown on the PIN pad. Test: `use-sensitive-action.test.tsx` (cashier gets the PIN pad for void and return). Live on localhost: cashier voided MAIN-000882 and MAIN-000890 with the manager's PIN (201, audited as Suresh Perera); `80-fix-retest` B1 now checks the PIN pad opens. Not done: a dedicated message for a 403 FORBIDDEN after the PIN (manager lost the permission meanwhile); the generic forbidden text shows.

## Today

A cashier presses Void (or Return) in Check Bills: the till says a manager must sign in, with no PIN pad
(the 2026-12-06 B1 workaround). The release test's void step fails on that (`40-mistakes`, cashier, PIN pad never
shown).

## Server (checked live on the local backend 2026-12-07, `api/handover-results.json` item 1, 4/4 pass)

- `POST /orders/{id}/void`: a signed-in cashier (`pos.sale.create`) + the manager's `verificationId` → **201**,
  order VOIDED. Same for `POST /orders/{id}/returns`.
- Audit: user = the cashier (Fathima Nizar), employee/approver = the manager (Suresh Perera).
- A cashier's own PIN is refused at `POST /employee-verifications` with `EMPLOYEE_NOT_AUTHORIZED`.
- The PIN's employee must have an **active linked login** whose role holds the permission; a PIN-only employee is
  refused. A manager who lost the permission between PIN and void gets 403 `FORBIDDEN` with
  `details.permission` (the PIN stays valid).

## Fix

- Empty `SIGNED_IN_MUST_HOLD` (or remove its void / return / refund entries) and delete the B22 test.
- Show `EMPLOYEE_NOT_AUTHORIZED` on the PIN pad ("That employee can't approve this. Ask a manager."; the locale
  key exists).
- On 403 `FORBIDDEN` after the PIN: keep the verification and say the approver no longer has the permission.
- Update the release tests: `40-mistakes` void step should pass as the cashier; `80-fix-retest` B1 (frontend side)
  should change to "cashier voids with the manager's PIN".
