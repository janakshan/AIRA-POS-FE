# Backend ticket: a cashier can't void or return a bill even with the manager's PIN

> **Status 2026-12-07:** **Fixed** in `66244c3`; checked in code and live, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5): a cashier voids / returns with the manager's PIN (201), audit user = cashier, approver = manager, the cashier's own PIN → `EMPLOYEE_NOT_AUTHORIZED` (`api/handover-results.json` item 1, 4/4). Frontend still blocks it: ../done/FRONTEND_TICKET_VOID_RETURN_MANAGER_PIN.md.

|                |                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | POS-012, A-224, A-225, A-293; `sales-history-dialog.tsx` (Check Bills → Void / Return); `orders.void`, `orders.return`           |
| Priority       | High: every void and return at the till needs the manager to sign in on the till                                                 |
| Raised         | 2026-12-05 (release test for 2026-12-06)                                                                                         |
| Status         | **Fixed**: see the 2026-12-07 status above                                                                                       |
| Server checked | `pos_backend` 4139e43: `orders.controller.ts:189-190` (`@RequirePermission('pos.order.void')`), `:204-205` (`pos.return.create`) |
| Related        | BACKEND_TICKET_VOID.md (void rules), `cancel-item` / `cancel` (`orders.controller.ts:159-175`, only `pos.sale.create`)           |

## Background

The till offers Void and Return to everyone. The rule since A-224/A-225 is "a manager's PIN approves it": the
cashier presses Void, a manager types their PIN on the till, a reason is picked, and the sale is voided under the
manager's name. Removing a sent item and cancelling an order already work this way: those routes only need
`pos.sale.create` from the signed-in user, and the PIN verification says who approved it.

## Problem

`POST /orders/:id/void` and `POST /orders/:id/returns` check the **signed-in user's** own permission
(`pos.order.void`, `pos.return.create`) before they look at the verification. The seed Cashier role has neither, so:

1. Cashier Fathima Nizar is signed in on POS Terminal 1.
2. Check Bills → Void MAIN-000065 → manager Suresh Perera's PIN (2222) → "Verified as Suresh Perera" → reason
   "Customer request" → Confirm.
3. The server answers **403 FORBIDDEN**; the till says "You don't have permission to do that." Nothing is voided.

The same happens for Return. The verification was valid and was for `pos.invoice.void`; it was simply never read.
In a restaurant that means the manager must sign the cashier out and sign in themselves for every void or return.

Evidence: `qa/release-2026-12-06/evidence/40-void-cashier-with-manager-pin.png`,
`qa/release-2026-12-06/evidence/40-void-done.png`. The same void then worked with the owner signed in (MAIN-000065
VOIDED, audited).

## Requested change

On `void` and `returns`, accept the request when **either** the signed-in user has the permission **or** the
`verification` was issued for that action to an employee whose role has it (the same check `sensitiveActionService`
already does when it consumes the verification). Record the approver (from the verification) as today.

## Acceptance checklist

- [ ] Cashier signed in + manager PIN verification for `pos.invoice.void` → void succeeds, audit shows the cashier as
      actor and the manager as approver.
- [ ] Cashier signed in + cashier's own PIN → 403 (the cashier's role lacks the permission).
- [ ] Same two cases for `POST /orders/:id/returns` with `pos.return.create`.
- [ ] Owner / manager signed in → unchanged.

## Test on localhost only

```bash
B=http://localhost:3000/api/v1
TOK=$(curl -s -X POST $B/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"cashier@pilot.demo","password":"demo1234"}' | jq -r .accessToken)
VER=$(curl -s -X POST $B/employee-verifications -H "Authorization: Bearer $TOK" -H 'X-Location-Id: loc_MAIN' \
  -H 'Content-Type: application/json' -d '{"pin":"2222","action":"pos.invoice.void"}' | jq -r .id)
curl -s -X POST $B/orders/<orderId>/void -H "Authorization: Bearer $TOK" -H 'X-Location-Id: loc_MAIN' \
  -H 'Content-Type: application/json' \
  -d "{\"verificationId\":\"$VER\",\"reasonCode\":\"CUSTOMER_REQUEST\"}"
# today: 403 FORBIDDEN; expected: 200 and the order VOIDED
```

## Frontend status

- Nothing to change when this ships: the till already sends the manager's verification.
- Until then (frontend, **done 2026-12-06**, BE-GAP B22): when the signed-in user lacks the permission
  (`pos.order.void` for Void, `pos.refund` = server `pos.return.create` for Return / Refund), the till says before the
  PIN that a manager must sign in ("Void invoice needs a manager signed in on this till for now…") and sends nothing.
  Real mode only; the mocks keep the A-224 rule. Code: `SIGNED_IN_MUST_HOLD` in `apps/web/src/lib/integration.ts`,
  checked in `useSensitiveAction` (covers Check Bills, Order detail and the Return dialog). Test:
  `features/auth/hooks/use-sensitive-action.test.tsx`; live check on localhost:3000 in
  `apps/web/e2e/release/80-fix-retest.release.ts` (cashier → Void MAIN-000097: message, no PIN pad, no request).
- **When the backend ships this ticket:** empty `SIGNED_IN_MUST_HOLD` (or remove the entries it fixes) and delete the
  B22 test; nothing else changes.
- Not a regression: the guard dates from `46f0e5a` (2026-10-19) and the till's flow is the same at
  `live-2026-11-30`.
