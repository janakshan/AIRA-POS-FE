# Frontend ticket OFFLINE-00: a network error during token refresh signs the cashier out; till writes wait 30 s

> **Status:** **Done** (2026-12-08, branch `feat/offline-selling` 719fde5, A-416). B2: a refresh that fails with no network / timeout / 5xx keeps the session and the request fails as `NETWORK_ERROR`; only a refused refresh signs out. B5 as built: **every write** (POST / PUT / PATCH / DELETE) uses `DEFAULT_WRITE_TIMEOUT_MS = 15_000` (client option `writeTimeoutMs`), reads keep 30 s; simpler than per-path timeouts in the adapter, same effect for the till. Tests: `packages/api-client/src/client.test.ts` ("keeps the session when the refresh could not reach the server", "gives writes their own, shorter timeout").
>
> Phase 0b of `docs/OFFLINE_MASTER_PLAN.md`: useful today, no backend change needed.

|            |                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------- |
| Side       | **Frontend** only                                                                               |
| Priority   | **P1**: a cashier on flaky Wi-Fi can be signed out mid-shift today                              |
| Raised     | 2026-12-08                                                                                      |
| Plan       | `docs/OFFLINE_MASTER_PLAN.md` §5.0 (B2, B5), §12 phase 0b                                       |
| Depends on | none                                                                                            |
| Code       | `packages/api-client/src/client.ts:44, 205-212, 340-362, 380-387`; `apps/web/src/lib/api.ts:24` |

## What the customer sees

1. **Signed out on bad Wi-Fi.** The access token lasts 15 minutes. When a request gets `401` and the refresh call then
   fails because of the network (no answer, timeout, DNS), the till signs the cashier out and shows the login page. They
   lose their place and have to type the password again, often in the middle of a sale.
2. **A long wait at the counter.** A till write (create order, add lines, pay) that gets no answer waits the full 30 s
   before the cashier sees an error.

## Current code

- `refreshOnce` (`client.ts:205-212`) turns **any** refresh error into `false`: `.catch(() => false)`.
- On `false` the client calls `options.onUnauthenticated?.()` (`client.ts:352-354`), which is
  `useSessionStore.getState().signOut()` (`apps/web/src/lib/api.ts:24`).
- `DEFAULT_TIMEOUT_MS = 30_000` (`client.ts:44`) for every request; a per-request `timeoutMs` exists
  (`client.ts:55-56, 380`) but nothing on the till uses it.

## Change

### B2: only a definite refusal signs out

- `refreshOnce` returns a tri-state: `'ok' | 'refused' | 'unreachable'`.
  - `'refused'`: the refresh call answered `401` / `403` (cookie expired or revoked).
  - `'unreachable'`: network error, timeout, `5xx`, `503 SERVER_BUSY`.
- On `'refused'`: `onUnauthenticated()` as today.
- On `'unreachable'`: **keep the session**, throw the original request's error as a network error
  (`ApiError('NETWORK')`, the same the till already shows as "No connection"), and try the refresh again on the next
  request, on `online` and on `visibilitychange` (the existing proactive refresh, `client.ts:218-243`).
- Unit tests cover all three answers.

### B5: shorter timeout for till writes

- New constant `TILL_WRITE_TIMEOUT_MS = 12_000` in `client.ts` (setting later, see OFFLINE-04's connection monitor).
- The real adapter passes `timeoutMs: TILL_WRITE_TIMEOUT_MS` on the POS writes: `POST /orders`, `PATCH /orders/{id}`,
  `POST /orders/{id}/lines`, `POST /orders/{id}/payments`, `POST /orders/{id}/hold`, `POST /orders/{id}/kot`
  (`packages/api-client/src/real/orders.ts`).
- The idempotency key is kept for the retry (unchanged behaviour, A-412), so a write that did reach the server isn't
  saved twice when the cashier taps again.
- Reads keep 30 s.
- Record the value and reason as a new entry in `docs/ASSUMPTIONS.md`.

## Tests

- `packages/api-client/src/client.test.ts`:
  - refresh rejects with a network error → no `onUnauthenticated`, the request throws `NETWORK`, the session token is
    unchanged;
  - refresh answers `401` → `onUnauthenticated` once;
  - refresh answers `503` → no sign-out;
  - a POS write uses 12 s, a read uses 30 s (fake timers).
- Playwright (`apps/web/e2e/double-submit.spec.ts` style, mock mode): route `/api/v1/auth/refresh` to abort, expire the
  token, tap Pay → the till stays on the POS screen with the "No connection" message.

## How to verify

Real mode on the local backend (Dev tenant): sign in, wait for the token to be close to expiry (or shorten it in dev
tools), switch Chrome's network to Offline, tap Add → message, no login page. Back online → the next tap works without
signing in again.
