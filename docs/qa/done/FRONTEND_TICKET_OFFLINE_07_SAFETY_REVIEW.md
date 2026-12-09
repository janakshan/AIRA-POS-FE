# Frontend ticket OFFLINE-07: safety: till status, guards, update guard, review screen, clean-up

> **Status:** Done (2026-12-10; was Open 2026-12-08).

|            |                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Side       | **Frontend**                                                                                                                               |
| Priority   | P2: must ship with the release                                                                                                             |
| Raised     | 2026-12-08                                                                                                                                 |
| Plan       | `docs/OFFLINE_MASTER_PLAN.md` §5.5, §5.6, §8 (review), §10.7, §10.8, §14                                                                   |
| Depends on | BACKEND_TICKET_OFFLINE_12_HEARTBEAT_LIMITS, BACKEND_TICKET_OFFLINE_11_SYNC_UPLOAD (issues); FRONTEND_TICKET_OFFLINE_04, \_05               |
| Code       | `apps/web/src/main.tsx:18-23` (`registerSW`); `apps/web/vite.config.ts:52-71` (PWA `autoUpdate`); `stores/session-store.ts:37` (`signOut`) |

## Why

Sales that exist only on one computer must not be lost by a sign-out, a browser update, or a removed device, and the
owner must see what happened offline.

## Current code

- The service worker registers with `registerSW({ immediate: true })` (`main.tsx:22-23`) and `autoUpdate`
  (`vite.config.ts:52-71`): a new version takes over by itself.
- `signOut` clears the session at once (`session-store.ts:37`).
- Nothing reports a till's state to the server.

## Change

1. **Heartbeat**: `POST /sync/heartbeat {deviceId, pendingRecords, oldestPendingAt, appVersion, catalogVersion,
offlineReady}` every minute while online (in the sync worker). Contract + MSW + real adapter.
2. **Till status in the back office**: dashboard card and Settings → Devices column: "Till 02: 3 sales not uploaded,
   last seen 10:42", Offline ready.
3. **Guards**: sign-out, location switch, "clear data" in settings and device removal on this till ask for
   confirmation while the outbox isn't empty ("3 sales are not uploaded yet. Signing out keeps them on this till.");
   the outbox is never deleted by a sign-out.
4. **Update guard**: switch the PWA to `registerType: 'prompt'` for offline tills (keep `autoUpdate` elsewhere), and
   apply the update only when the outbox is empty; otherwise show "Update waiting until sales are uploaded". Records
   carry `appVersion` / `schemaVersion` (OFFLINE-05).
5. **Sync issues review** (back office, owner / manager): list of `SyncIssue`s (`GET /sync/issues`) with filters by
   code, till, date; detail (both versions for `CONFLICT`, price difference for `PRICE_DIFFERS`, approver for
   `APPROVED_OFFLINE`); Resolve with a note (`POST /sync/issues/{id}/resolve`); count on the dashboard. Nav item with
   `screenId` and `release` until the backend ships.
6. **Clean-up**: uploaded records leave the `sales` store after 7 days; the copy is cleared when the server answers
   `DEVICE_REVOKED` / the device is removed or blocked (on next start online); `OFFLINE_NOT_ALLOWED` turns offline
   mode off on this device.
7. **Limits on the till**: warning when the outbox holds sales older than 24 h ("Connect to upload"), and when it holds
   more than 500 records.
8. i18n en / ta / si; `integration.ts` capabilities `syncHeartbeat`, `syncIssues`; ASSUMPTIONS.md entries.

## Tests

- Unit: guard blocks sign-out with pending records; update waits while the outbox isn't empty; clean-up removes only
  uploaded records older than 7 days; revoked device clears the copy.
- Component: review list filters and resolve.
- Playwright (mock mode): pending sale + sign-out → warning, records kept; heartbeat shows on the dashboard;
  an uploaded sale with a price difference appears in the review list and can be resolved.

## How to verify

Mock mode; then on the Dev tenant with the backend tickets: two tills, one offline for an hour, the dashboard shows its
pending sales, they upload, the review list shows the flagged ones.

## Status

Built on `feat/offline-selling` (2026-12-08):

- Done: heartbeat from the runtime; Settings → Offline sync (SET-012, release 2) with tills and sync issues to mark as
  checked; sign-out guard while items wait; update guard (A-426: an offline till never reloads by itself, Reload waits
  for uploads); 7-day clean-up; copy cleared when the device stops being an offline till.
- Done 2026-12-08: location switch warns while items wait; "Use here" (another device) is disabled until they upload;
  the device dialog warns when this till is switched off or loses offline till while items wait; dashboard card for
  offline tills with items waiting or not ready; the "older than 24 h" warning (banner, panel, red badge).
- Done 2026-12-08: an "Offline till" column on Settings → Devices (shops with offline selling only): the till code,
  and for this location's tills the items waiting, "Offline ready" or not ready (`useTillStatuses`, the same query as
  the dashboard card).

## Re-check 2026-12-09 (offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: switching a device off as an offline till clears the copy and hides the button (pass); Offline sync page lists tills, "Checked" resolves an issue (pass); sign-out guard works only without unpaid sales (FRONTEND_TICKET_OFFLINE_17). Remaining: every till shows **Not ready** and non-tills are listed (FRONTEND_TICKET_OFFLINE_16); heartbeat fields / first-sync 400 / 429 (FRONTEND_TICKET_OFFLINE_15); 500-record warning; review filters; tests.

## Fixed 2026-12-10 (verified)

- Items from the re-check: tills Not ready / non-tills listed (_16), heartbeat fields / 400 / 429 (_15), sign-out with
  unpaid sales (_17): done earlier.
- **500-record warning**: over 500 items not uploaded → top banner (also online), offline panel alert, red badge
  (en / ta / si). Unit: `layouts/components/offline-notice.test.tsx` (501 shows it, 500 doesn't).
- **Review filters**: Settings → Offline sync filters by problem, by till (server `code` / `deviceId`) and from a day
  (in the browser: the server has no date filter, A-433). Live on the local server: `code=CONFLICT` → 5 of 36, all
  CONFLICT; `deviceId` → 2, all that till. Unit: `pages/offline-sync-page.test.tsx` (filter by problem, by day,
  "Checked" moves it out of the open list); `real-api.test.ts` (filters sent to the server).
- **Tests the ticket lists**: sign-out guard with pending records (`use-sign-out.test.tsx`); update waits while items
  wait to upload, Reload disabled until then (`components/new-version-banner.test.tsx`); clean-up removes only sales
  older than 7 days (`engine.test.ts` pruneOld); a till that stops being an offline till clears its copy only when
  nothing waits (`runtime.test.ts`).
