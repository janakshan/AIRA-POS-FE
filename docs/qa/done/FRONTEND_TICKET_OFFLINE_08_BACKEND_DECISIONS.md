# OFFLINE-08: follow the backend's decisions for offline selling

**Status:** Done (2026-12-10). `X-Device-Key` sync with nobody signed in moved to FRONTEND_TICKET_OFFLINE_21 #9.

**Raised:** 2026-12-08. **Source:** the backend team's `OFFLINE_DECISIONS_AND_SETTINGS_FOR_FE.md` (dated 2026-12-09):
the owner's answers to OFFLINE-04, 10, 11 and 12, plus the settings, permissions, PIN actions and limits the offline
work added. Server tickets OFFLINE-01 … 12 are done but **not deployed yet**. They go live after Vinmeen (T001) closes
for the night, and after that every till must be paired again.

Checked against `feat/offline-selling` at `f6aedb8`. Already in place: the 50-record upload batch, `verifiedOffline`,
the `pos.day_end` PIN action, `reports.day_end` / `pos.open_item` mapping, `SHIFTS_OPEN` on day-end, the cash-shift
close endpoint, `offlineSelling` in Business settings, and `tillCode` / `offlineTill` on devices.

## Gaps

### A. Merge (OFFLINE-04)

1. **`409 MERGE_DISCOUNT_CLASH`**: add the error code and an i18n message (en/ta/si) using `details.productName`:
   "Remove the discount on {{productName}}, merge, then apply it again". `mergeTable` in
   `features/pos/hooks/use-sale-actions.ts` shows it via `errorMessage`. Nothing changes on the server.
2. **`voidedAdjustments`**: the server now refuses the clash and no longer voids discounts. Check whether
   `real/orders.ts` still gets `voidedAdjustments` from the server. If it doesn't, remove the `tables.mergeRemoved`
   toast and the mock rule (`mocks/handlers/restaurant.ts`) rather than copying the new server rule.
3. **Offline merge**: the offline engine has no merge today. The server accepts one (`verifiedOffline` →
   `APPROVED_OFFLINE`, and `MERGE_SOURCE_PENDING` until the merged-away bill is uploaded). If we add it, the till must
   run the same discount-clash check first and upload the source bill before the bill that stays. Until then, leave it
   out of scope.

### B. Permissions (role editor)

The backend added `pos.order.merge`, `pos.order.split`, `sync.issues.view`, `sync.issues.resolve` and
`settings.device.view`. None of these is in `PERMISSIONS` (`packages/types/src/saas.ts`). `toFrontendPermissions`
drops them; saving keeps them through `previous`, but nobody can grant them.

- Add them to `PERMISSIONS` and `PERMISSION_GROUPS`, with i18n labels.
- Gate merge with `pos.order.merge` and split with `pos.order.split` (today both use `restaurant.table.manage`).
- Offline sync screen (`offlineSync` in nav-config) is gated by `report.audit.view`. Change it to `sync.issues.view`,
  and gate the till list (`GET /sync/tills`) with `settings.device.view` and "resolve" with `sync.issues.resolve`.
- Decide whether to rename the frontend's own `pos.dayEnd.close` / `pos.openItem` to the backend names
  (`reports.day_end` / `pos.open_item`) or keep the mapping in `real/permissions.ts`. Keeping the mapping is the
  smaller change.

### C. Settings

| Setting                       | Frontend today              | To do                                                                                                                                                                                                           |
| ----------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offlineSelling`              | Business settings switch    | Owner only (it is audited). Make sure only the owner sees the switch enabled.                                                                                                                                   |
| `offlineReviewThresholdMinor` | missing                     | Add a money field to Business settings (owner only; empty = null = never flag by amount). Add it to the type, the Zod schema, and the `real/settings.ts` mapping.                                               |
| `allowOldUploads`             | missing (never added, good) | **Never in Business settings** (`PATCH /settings/business` answers 400). Admin console: a switch on the tenant detail, `PATCH /admin/tenants/:id { allowOldUploads }`, shown next to `business.offlineSelling`. |
| `tillCode`                    | device dialog               | Handle `409 TILL_CODE_TAKEN` (error code + i18n, mapped onto the field).                                                                                                                                        |
| `openItemEnabled`             | in POS settings             | Check that the default is `false` and that `409 OPEN_ITEM_DISABLED` is shown (an i18n key exists).                                                                                                              |
| `stockAtSale`                 | in POS settings             | Nothing to do. Offline uploads are never refused for stock.                                                                                                                                                     |
| Resnapshot (admin)            | missing                     | Admin console, tenant → devices: a "New snapshot" action, `POST /admin/tenants/:id/devices/:deviceId/resnapshot`.                                                                                               |

### D. Pairing (OFFLINE-10)

- The pairing UI is still the simulated activation code. `real/settings.ts` `newCode` is `unsupported`.
- Wire **"Pair this till"**: `POST /settings/devices/:id/pairing-code` (lasts 10 min). Codes made with a new device
  and the admin's "new code" last 24 h.
- Show the server's `expiresAt`. Never work it out on the till. Codes are single-use; show the error for a used or
  expired code.
- Wrong codes: 5 in 10 min → 429. Show the `Retry-After` wait.
- After the deploy every till must pair again. The till should show a clear "pair again" state when `/sync/*` refuses
  its device key.

### E. Heartbeat (OFFLINE-12)

`runtime.ts` sends the heartbeat only at the end of `syncNow` and ignores the answer (`heartbeat` returns
`undefined`).

- Send it every **60 s** while online (limit is 4/min per till).
- Read the answer:
  - `offlineSelling: false` → upload what is left, then stop selling offline.
  - `resnapshot: true` → take `GET /sync/snapshot` next.
  - `minAppVersion` → if the app is older, block offline selling until it updates (use the update guard).
- Add a `SyncHeartbeatResponse` type, endpoint return type, real mapping and mock.

### F. Upload results (OFFLINE-11 / 12)

- `UploadResult` REJECTED has no `retry` flag. `push.ts` retries every refusal up to `MAX_ATTEMPTS`. Follow the
  server instead:
  - `retry: false` (`INVALID_DATA`, `ID_CONFLICT`, `TOO_OLD`) → mark rejected at once.
  - `retry: true` (`SHIFT_NOT_FOUND`, `ORDER_NOT_FOUND`, `CUSTOMER_NOT_FOUND`, `MERGE_SOURCE_PENDING`,
    `SERVER_ERROR`) → keep it pending. It should not count towards giving up while it waits for its parent record.
- `422 VALIDATION_FAILED` with `details.max` (over 50 records) and `413` (over 5 MB). Batches are 50 already. Add a
  size guard: split a batch that is over ~5 MB.
- `429 RATE_LIMITED` on `/sync/*` (now per till): wait `details.retryAfterSeconds` / `Retry-After` before the next
  push or pull. Don't show it as a sync error.
- `403 OFFLINE_NOT_ALLOWED` on `/sync/*`: turn offline mode off on the till.

### G. Review list (`GET /sync/issues`)

- `SyncIssueCode` is missing `BEFORE_PAIRING`, `SHIFT_OVERLAP`, `PAYMENT_SHORT`, `RETURN_EXCEEDS` and
  `TABLE_OCCUPIED`. Add them with i18n in all three locales.
- `severity` is `'LOW' | 'NORMAL'`. The server uses `LOW` / `MEDIUM` / `HIGH` (`APPROVED_OFFLINE` is HIGH above the
  threshold; `BEFORE_PAIRING` is MEDIUM). Map these in `real/sync.ts` and show HIGH first.
- Show the details:
  - `CLOCK_CORRECTED` with `reason: IN_FUTURE` (`field`, `tillTime`)
  - `BEFORE_PAIRING` (`createdAt`, `pairedAt`)
  - `SHIFT_CLOSED` with `dayEndId` / `businessDate` (link to the day-end)
- Dashboard: `syncIssuesOpen` (needs `sync.issues.view`) as a tile or badge.

### H. Day-end (OFFLINE-06)

- `force` never skips `SHIFTS_OPEN`. Check that the page doesn't offer "force" for open shifts. Instead it should
  point to closing the broken till's shift from another till (`POST /staff/cash-shifts/:id/close`).
- Show `lateRecords` (i18n exists) on the day-end detail.

## Order

1. B (permissions) and the 409/429 messages in A1 and C. These are small, and needed the day the server goes live.
2. D (pairing). Every till must pair again after the deploy, so this has to be ready before it.
3. E and F (heartbeat answer, refusal handling).
4. G, C (threshold, admin console), H.

Each change goes into the `real/` adapter with a test in `real-api.test.ts` and `sync.test.ts`. Mocks change only
where a screen test needs a field (CLAUDE.md rule).

## Checked against pos_backend `291fc7f` (2026-12-08)

That commit has OFFLINE-01…05 and 07…10. **Not pushed yet: 06, 11, 12** (day-end, upload / issues / tills, heartbeat).
Ask the backend team to push them.

Found in the code:

1. **Bug: staff permissions in the snapshot are the server's names.** `/sync/snapshot` `employees[].permissions`
   are backend codes (`pos.open_item`, `pos.return.create`, `reports.day_end`, …). `real/sync.ts` `toEmployee` passes
   them through unchanged. The offline engine checks frontend names (`pos.openItem`, `pos.refund`, …), so offline
   manager approvals would be refused. Fix: map them with `toFrontendPermissions` in `toEmployee`.
2. **Bug: the changes feed asks for a new snapshot on nearly every change.** The server sends `product`, `category`,
   `kitchenStation`, `table`, `paymentMethod`, `chargeType`, `promotion`, `reason`, `quickPad`, `posSettings`,
   `business`, `me`, `till`, `employee`, `customer`, `stock` and `openOrder`. `mapChange` handles only `openOrder`,
   `customer`, `employee` and `till`, and throws `RESNAPSHOT` for the rest. A table becoming occupied is enough to
   trigger a full snapshot. Fix: map each entity onto our row and whole entities. For the ones we can't map, reload
   only that collection with its own read instead of the whole snapshot.
3. **Error codes come as `details.reason`.** The server sends `409 CONFLICT` with `reason` set to
   `MERGE_DISCOUNT_CLASH`, `TILL_CODE_TAKEN`, `DEVICE_INACTIVE` or `DEVICE_OTHER_LOCATION`.
   `use-error-message` already words `errorReasons.<reason>`, so these need only i18n entries (en/ta/si).
   Pairing:
   - `422 PAIRING_CODE_INVALID` (wrong, used or expired)
   - `429 TOO_MANY_ATTEMPTS` with `details.retryAfterSeconds` (not `RATE_LIMITED`)
   - `403 DEVICE_REVOKED`
   - `401 DEVICE_KEY_INVALID`
   - `410 RESNAPSHOT` on changes
4. **Pairing code is shown only once.** `GET /settings/devices` no longer returns a code: only `paired`, `pairedAt`,
   `platform`. A code comes back from `POST /settings/devices` (create) and from
   `POST /settings/devices/:id/pairing-code` → `{ code, expiresAt }` (10 min). The Devices page's "show code" must call
   pairing-code instead of reading `activationCode` (empty in real mode now).
   - New: `POST /settings/devices/:id/revoke-key` → `{ deviceId, paired: false }`.
   - `POST /sync/pair` answers `{ deviceId, deviceKey, tillCode, offlineTill, pairedAt }`, and takes an optional
     `platform`.
5. **Till code format**: two digits, `01`–`99` (the server returns 400 `fieldErrors.tillCode` otherwise). Check that
   the Zod schema matches.
6. **Merge**: `voidedAdjustments` is still returned, for bill-level adjustments only. Keep the toast. Item discounts
   that clash get the 409 instead.

## Progress (2026-12-09, pos_backend `21199ea`: all 12 tickets pushed)

Done (unit tests only; not yet checked against the local backend):

- Snapshot staff permissions translated to the frontend's names (finding 1).
- The changes feed handles every entity. Server-shaped ones re-read their collection through the adapter instead of
  taking a new snapshot (finding 2).
- `errorReasons` wording in en/ta/si:
  - `MERGE_DISCOUNT_CLASH`
  - `TILL_CODE_TAKEN`
  - `DEVICE_INACTIVE`
  - `DEVICE_OTHER_LOCATION`
  - `PAIRING_CODE_INVALID`
  - `DEVICE_REVOKED`
  - `DEVICE_KEY_INVALID`
- Pairing:
  - **Settings → Devices:** "Get pairing code" calls `POST /settings/devices/:id/pairing-code` and shows "valid until".
    Capability `deviceNewCode` is connected.
  - **Till:** a "Paired" readiness check. "Pair this till" in the sync panel calls `POST /sync/pair`, keeps the key in
    the offline store (`deviceKey`), then takes a snapshot. A 403/401 `DEVICE_NOT_PAIRED` / `DEVICE_KEY_INVALID` /
    `DEVICE_REVOKED` marks the till unpaired.
  - Sync still uses the signed-in token: the server accepts it on a paired till. `X-Device-Key` for syncing with
    nobody signed in is a follow-up.

Still open: switch on the offline capabilities in real mode (merge, split, open item, X report, return receipt,
offline selling, day-end, Offline sync screen), then E–H above and the permissions in B.

### Live check on the local backend (2026-12-09, T001 seed data, device "QA Offline Till", till 91, loc_BAKERY)

- Works:
  - Business `offlineSelling` and device `tillCode` / `offlineTill` (now mapped in `real/settings.ts`).
  - Pairing code on create and from `pairing-code`.
  - `DEVICE_NOT_PAIRED` before pairing; wrong or reused code → `PAIRING_CODE_INVALID`.
  - Pair, snapshot, changes, device key on `/sync/device`, heartbeat.
- Capability `offlineSelling` is connected.
- Heartbeat: the server needs `deviceTime` and `offlineReady` as an object. The adapter now sends both. Its answer
  `{ serverTime, offlineSelling, offlineTill, resnapshot, minAppVersion }` is not acted on yet (E).
- **Upload not connected yet.** The server's record layout differs from the till's:
  - shift fields are flat (`openedAt`, `openingFloat`, `openedByEmployeeId`, `number`)
  - cash events need `at`
  - orders are flat with integer `unitPrice` and `lines` / `payments` / `adjustments` / `kots` / `events`
  - returns need `lines` / `refunds`
  - there is no `drawerOpen` kind (BE-GAP: ask the backend, or drop it from the upload)

  `real/sync.ts` `upload` sends only kinds in `UPLOADABLE` (none yet). The rest stay on the till as waiting. Next:
  translate each kind and add them one by one, each checked live.

- Snapshot staff have no `offlinePinCheck` until their PIN is set again (OFFLINE-09 writes it when a PIN is set), so
  "Manager PINs available offline" stays unticked until then.

## Done (2026-12-09, later the same day): every gap A–H, checked on the local backend

**Upload** (`real/sync-upload.ts`, upload in `real/sync.ts`)

- Each till record is translated to the server's layout. An order also carries the returns made on it, each sent as
  its own `return` record.
- Child ids (return lines, refunds) come from the parent's id, so sending the same record again counts as a
  duplicate.
- The answers for one record's parts are combined (`combine`):
  - a part refused "try again" → the record waits;
  - a part refused for good → REJECTED, with the server's code;
  - issues from all parts are merged.
- Batches hold at most 50 records and never split one record's parts. `retry:false` refusals are not tried again.
  `retry:true` refusals are tried up to 60 times.
- `drawerOpen` is refused on the till as `UNSUPPORTED_KIND`. **BE-GAP:** the server has no record kind for a drawer
  opened offline. Backend question: add a `drawerOpen` kind (or a cash event type), or should we stop recording it?
- Live (`real/sync.live.test.ts`, run with `RBP_LIVE_API=http://localhost:3000`, T001, device "QA Offline Till Main",
  till 92): a full offline day uploads.
  - The day: shift open, cash sale, discount + card, cancel item, cancel, void, return, new customer + credit sale +
    customer payment, dine-in + KOT, cash out, shift close.
  - Results: 12 saved, 4 flagged `APPROVED_OFFLINE`, drawerOpen refused. A second push sends nothing. Read back, the
    orders match.

**A Merge, split** (agent's work, live-checked)

- Merge, split, return receipts and X report are connected. Day-end is connected too (`release: 2` removed).
- Open items: the location switch is saved (`openItemEnabled` in `savePos`), so the `openItem` capability is
  connected.
- The merge PIN approver needs `pos.order.merge`. The split button shows only with `pos.order.split`.

**B Permissions**

- New permissions, with their place in the role editor and wording in en/ta/si:
  - merge and split are under Restaurant;
  - `sync.issues.view`, `sync.issues.resolve` and `settings.device.view` are under Settings.
- Mock seed: owner and manager get all of them; waiter gets merge and split.

**C Settings**

- The business setting has "Flag offline approvals above" (`offlineReviewThresholdMinor`, owner only on the server).
- In the admin console:
  - edit business has "Take offline sales older than 7 days" (`allowOldUploads`);
  - each paired device has "New offline copy" (`POST …/devices/:id/resnapshot`).
- Admin tenant detail now also reads the server's nested `business` object.

**E Heartbeat**

- The answer is typed (`SyncHeartbeatResponse`) and acted on every sync, which runs every 60 s:
  - `offlineSelling` / `offlineTill` false → the till stops selling offline. What waits still uploads.
  - `minAppVersion` newer than this build → same, until the app updates. The numbers are compared, so set
    `SYNC_MIN_APP_VERSION` like `2026.12.08`.
  - `resnapshot` → a new snapshot.
- The block is kept across reloads (`serverBlock` in the offline store). It shows as two readiness checks, "allowed"
  and "app up to date".
- 403 `OFFLINE_NOT_ALLOWED` sets the same block. A 429 from per-till limits is not shown as an error: the next sync in
  a minute retries.

**G Review list**

- `GET /sync/issues` and resolve are mapped. Severity is LOW, MEDIUM or HIGH (a column with a badge). New issue codes
  and their wording: BEFORE_PAIRING, SHIFT_OVERLAP, PAYMENT_SHORT, RETURN_EXCEEDS, TABLE_OCCUPIED.
- `GET /sync/tills` is mapped. The Offline sync screen is connected and needs `sync.issues.view`:
  - the tills table shows only with `settings.device.view`;
  - "Checked" shows only with `sync.issues.resolve`.
- Live: the issue from the discounted sale was listed with its till's name, then marked checked (resolvedBy is set).
  The till list showed till 92.

**Not done**

- `X-Device-Key` sync with nobody signed in. The signed-in token works on a paired till.
- The 5 MB size guard: batches of 50 stay far below it.
- A dashboard "sync issues open" count.

Tests: api-client and web unit tests, typecheck, eslint and prettier all pass. The live test passes.

### Checked in the browser (2026-12-09, own dev server on 127.0.0.1:5176, test till 92)

- Done in the browser:
  - "Get pairing code" gave a 10-minute code.
  - All readiness checks were green except "keeps data" and "installed app". Those two only warn.
  - "Work offline", then a cash sale: receipt MAIN-92-000022, with "1 waiting".
  - Back online: uploaded and PAID on the server.
- **Bug found and fixed** (`runtime.ts` `syncNow`):
  - What happened: the minute timer fired while the till was offline. `running` stayed set, so after going back online
    no sync ran until the page was reloaded. The sale stayed waiting with 0 attempts.
  - The fix: the offline check now happens before `running` is set.
  - Test: `runtime.test.ts`. It fails on the old code.
  - Checked again in the browser: sale MAIN-92-000023 waited over a minute offline, then uploaded within seconds of
    going online with no reload.

## Re-check 2026-12-09 (offline E2E run, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: pairing, `TILL_CODE_TAKEN`-free setup, `OFFLINE_NOT_ALLOWED` seen on upload. Remaining: owner-only switch, till-code field error, 5 MB guard, dashboard issues count, **`X-Device-Key` still unused** (FRONTEND_TICKET_OFFLINE_21 #9), unit tests for the new mappings.

## Fixed 2026-12-10 (verified)

- **Owner-only switch**: done with FRONTEND_TICKET_OFFLINE_01 (Offline selling and its threshold disabled for anyone
  but the owner).
- **Till code field error**: `409 TILL_CODE_TAKEN` shows under the till code field, naming the other device. Live on
  the local server: giving till 93 the code 94 → 409 `{ reason: TILL_CODE_TAKEN, deviceName: "QA E2E Till B" }`
  (nothing changed). Unit: `settings-pages.test.tsx` "shows a till code already in use under the field".
- **5 MB guard**: upload batches also stop before ~4.5 MB; a record never split, one over the limit alone. Unit:
  `real/sync-upload.test.ts` "upload batches".
- **Dashboard issue count**: "N offline sales to check" (+ how many important) with a Review link. Unit:
  `offline-sync-page.test.tsx` "dashboard: offline sales to check".
- **Unit tests for the new mappings**: tills list and review rows (`real-api.test.ts`), review filters (_07),
  admin "old uploads" and "new offline copy" (`admin.test.ts`); already there: changes feed (`sync.test.ts`), pairing
  code, heartbeat answer, business offline settings, devices' till code (`real-api.test.ts`).
- Left: `X-Device-Key` (sync with nobody signed in) → FRONTEND_TICKET_OFFLINE_21 #9.
