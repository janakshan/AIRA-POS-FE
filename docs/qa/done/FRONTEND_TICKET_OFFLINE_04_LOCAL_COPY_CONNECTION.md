# Frontend ticket OFFLINE-04: local copy, app opens offline, connection monitor, offline PIN

> **Status:** Done on the frontend (2026-12-09); offline PINs for all staff wait on BACKEND_TICKET_OFFLINE_14. Was: Open (2026-12-08).

|            |                                                                                                                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side       | **Frontend**                                                                                                                                                                                                                 |
| Priority   | P2: read-only offline, and the base for offline selling                                                                                                                                                                      |
| Raised     | 2026-12-08                                                                                                                                                                                                                   |
| Plan       | `docs/OFFLINE_MASTER_PLAN.md` §5.0 (B1, B3), §5.2, §5.3, §5.5, §7.1, §8; decisions D3, D15, D18, D19                                                                                                                         |
| Depends on | BACKEND_TICKET_OFFLINE_08_SNAPSHOT_CHANGES, BACKEND_TICKET_OFFLINE_09_OFFLINE_PIN, BACKEND_TICKET_OFFLINE_10_DEVICE_PAIRING_KEY; FRONTEND_TICKET_OFFLINE_00, \_01                                                            |
| Code       | `features/auth/components/guards.tsx:29-46`; `app/query-client.ts:8`; `features/pos/hooks/use-pos-live-sync.ts:5, 35, 58-61`; `packages/ui/src/primitives/states.tsx:228-255`; `features/auth/hooks/use-sensitive-action.ts` |

## What the customer sees

Today, with no internet: the app stays on the loading screen after a reload; on a slow line the till just waits; a
Pay tapped offline hangs as "paused". After this ticket the offline till opens and browses from its own copy, notices
slow or missing internet by itself, and lets staff switch in with their PIN.

## Current code

- `RequireAuth` waits for `/me` and shows `BootLoader` (`guards.tsx:29-46`); nothing persists the query cache.
- `onlineManager.setOnline(navigator.onLine)` (`query-client.ts:8`): writes pause when the browser says offline.
- Live sync skips when `!navigator.onLine` (`use-pos-live-sync.ts:35`), polls every 45 s (`:5`), config every 5 min.
- `OfflineBanner` follows `navigator.onLine` only (`states.tsx:228-255`).
- Every PIN check is `POST /employee-verifications` (`real/identity.ts:95`).
- No IndexedDB anywhere.

## Change

1. **Local database** `apps/web/src/features/offline/db.ts` (Dexie, new dependency): stores `reference` (entity →
   rows), `meta` (cursor, catalogVersion, `/me`, till code, last numbers, clock skew, lastSyncAt), `outbox`, `sales`
   (OFFLINE-05). Versioned schema with migrations. Opened only on offline tills (device `offlineTill`, tenant
   `offlineSelling`).
2. **Sync contract** in `packages/api-client/src/endpoints.ts`: `GET /sync/snapshot`, `GET /sync/changes`, plus types
   in `packages/types/src/sync.ts`; **MSW handlers** in `apps/web/src/mocks/handlers/sync.ts` built from the mock db
   (allowed: the server lacks this module); real adapter `packages/api-client/src/real/sync.ts` when the backend ships.
3. **Pull**: `features/offline/sync/pull.ts`: snapshot on first use and at opening / overnight; changes every 45 s with
   the live sync (`use-pos-live-sync.ts`), upserts / deletes into `reference`; `410 RESNAPSHOT` → full snapshot. "Sync
   now" button.
4. **Read from the copy**: query hooks used by the POS (products, categories, quick pad, tables, order types, payment
   methods, charges, reasons, settings, employees, customers, open orders, stock) get their data from the copy when the
   connection monitor says offline (an `offline` source in the api layer, not in components).
5. **App opens offline (B1)**: `useMe` returns `/me` from `meta` when offline; `RequireAuth` renders the app from it.
6. **Connection monitor** `features/offline/connection.ts` (Zustand store): states `online | slow | offline`;
   `navigator.onLine` + timing of every api call (hook in `createApiClient` via a new `onRequestDone(ms, ok)` option);
   3 failures or answers over 5 s in a row → `offline` with reason `slow`; back to `online` after 1 minute of good
   probes (`GET /health`-style cheap call to our own API); never switches during a payment; manual "Work offline".
   Thresholds in one settings object. It drives `onlineManager` (B3) so writes are never "paused" — they go online or
   to the offline engine.
7. **Banner**: `OfflineBanner` takes the monitor state: "Slow connection: working offline" / "Offline: sales are saved
   on this till" / "No internet: use the main till" on devices that aren't offline tills.
8. **Offline PIN (D19)**: snapshot carries `offlinePinCheck` per employee (argon2id params + salt + hash). A
   `verifyPinOffline(employeeId?, pin)` in `features/offline/pin.ts` using `hash-wasm` argon2id (new dependency) in a
   Web Worker; 5 wrong tries → that employee locked 5 minutes on this till. `useSensitiveAction` returns
   `{ verifiedOffline: { employeeId, action, at, reasonCode } }` when offline instead of a `verificationId`.
9. **Staff switch-in (D18)**: on the offline till, "Switch staff" asks for a PIN and sets the current employee from
   the copy; the shop's account session stays.
10. **Offline ready**: `features/offline/readiness.ts` checks copy fresh (< 24 h), till code set, PIN checks present
    for the location's managers, `navigator.storage.persisted()`, app installed (`display-mode: standalone`), Chrome /
    Edge desktop (D15). Shown as a badge on the till and a column in Settings → Devices.
11. `navigator.storage.persist()` requested when a device becomes an offline till.
12. i18n in en / ta / si (`offline.json` namespace); `integration.ts` capability `offlineSync`; ASSUMPTIONS.md entries
    for thresholds and the copy's contents.

## Tests

- Unit: Dexie with `fake-indexeddb` (dev dependency): snapshot then changes reproduce the expected rows, deletes
  applied, re-applying a change is harmless, `410` → resnapshot; connection monitor state machine with fake timers
  (no flapping, no switch during payment); offline PIN: right PIN ok, wrong 5× locks, lock expires.
- Component: `RequireAuth` renders with `/me` from the copy while offline.
- Playwright (mock mode): load the till, `context.setOffline(true)`, reload → POS opens, products searchable, tables
  listed; throttle to 3 s per request → banner "Slow connection" after three calls.

## How to verify

Mock mode: mark the device offline till, wait for "Offline ready", go offline in DevTools, reload: the till opens.
Real mode on the Dev tenant once the backend tickets ship.

## Status

Built on `feat/offline-selling` (2026-12-08), see A-423 / A-425:

- Done: Dexie copy, sync contract + MSW, pull (changes / snapshot / 410), reads from the copy via the `withOfflineTill`
  wrapper, app opens offline from the stored `/me`, connection monitor (browser / slow / unreachable / manual), banner,
  offline PIN (argon2id via hash-wasm, lock after 5 tries), staff switch-in, Offline ready checks,
  `navigator.storage.persist()`, en / ta / si.
- Done differently: the monitor and engine live in `packages/api-client/src/offline/`; strings are in `common.json`
  (`offline.*`), not a new namespace.
- Playwright `e2e/offline-till.spec.ts` (desktop, mock mode): offline till sells offline with `MAIN-01-…` numbers and
  uploads when back online. It found and fixed: the waiting count now updates right after each offline sale.
- Open: live check against the backend once BACKEND_TICKET_OFFLINE_08/09 ship.

## Re-check 2026-12-09 (offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: copy, app opens with no network (service worker, 138 ms after 40 sales), connection monitor (cable, 503, Work offline), pairing, wrong PIN refused, all pass. Remaining: **Pay silently does nothing without a complete copy** (FRONTEND_TICKET_OFFLINE_09); every start takes a snapshot and hits the 12/h limit (FRONTEND_TICKET_OFFLINE_12); `monitor.hold()` unused during Pay; non-till banner text; RequireAuth-offline test; most staff have no offline PIN (BACKEND_TICKET_OFFLINE_14).

## Fixed 2026-12-09 (verified)

Frontend side done:

- Pay without a complete copy: FRONTEND_TICKET_OFFLINE_09 (done). Snapshot on every start: _12 (done).
  `monitor.hold()` during Pay: _21 #10 (done). Upload ~80 s late after an offline reload: _18 (done).
- **Banner on a device that isn't an offline till**: in a shop with Offline selling on it now says "You're offline.
  This device can't save without the internet: sell on the offline till." (en / ta / si); shops without it keep
  "Changes can't be saved until the connection returns." Unit: `layouts/components/offline-notice.test.tsx`.
- **App opens from the copy**: unit `e2e-fixes.test.ts` "FRONTEND_TICKET_OFFLINE_04" (offline, and browser online but
  server unreachable: `/me` from the copy, the till goes offline); e2e `10-sell` "Reload with no network: the app
  opens … menu from the copy" passes on the fix build.
- Slow connection → offline: unit `connection.test.ts` (three slow answers → offline, reason slow).

Not frontend: most staff have no offline PIN yet, so a cashier can't switch in offline. That is
BACKEND_TICKET_OFFLINE_14 (the snapshot must carry `offlinePinCheck` for every employee with a PIN); the till side
works (PIN 1111 and 2222 checked offline, a wrong PIN refused).
