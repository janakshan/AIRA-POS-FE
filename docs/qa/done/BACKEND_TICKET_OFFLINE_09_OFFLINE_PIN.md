# Backend ticket OFFLINE-09: offline PIN check for manager approvals

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 3bb0315; approver rule accepted (see below).

## Verified 2026-12-11 (read the code and tests at `pos_backend` 3bb0315; tests read, not run here)

**Code and tests done; one point to confirm.** PIN check never leaves `/sync` (`off09.mjs:82-84`,
`off08.mjs:81`, `off14.mjs:25-30`); backfill (`off09.mjs:49-68`, `off14.mjs:43-62`); U9 (`off17.mjs:63-66`).

- **To confirm:** the handoff says "if the role changed in between, `APPROVED_OFFLINE` is HIGH", but the server keeps
  no role history (`record-run.ts:220-260`; 93a821f changed only the backend's CLAUDE.md). The real rule is: HIGH when
  the approver **lacks** the permission at upload time (tested, `off11a.mjs:76`, `off16.mjs:45`). An approver who
  **gained** the permission after approving offline (for example made manager before the upload) is LOW and not
  flagged. Accept this rule, or ask for role-change tracking.
- **Accepted by the user on 2026-12-11** (A-437 (6)): the rare case of an approver promoted before the upload is
  not flagged; the approval is still saved and audited. No role history needed. **Done.**

## Re-check 2026-12-10 (read the code at `pos_backend` a988368; supersedes the older "Remaining" lists below)

**Code done; one decision and tests open.** Done since 12-09: PIN check for existing staff (OFFLINE-14,
`offlinePinReady`, `POST /employee-verifications/offline-pin`); U9 (the server derives the action, a different till
action is kept as `tillAction` and flagged HIGH).

- **Decision:** the approver's permissions are checked when the upload arrives, not as they were at the offline
  approval time (`record-run.ts:220-223`, no role history). Accept?
- **Tests:** the PIN check never leaves `/sync`; the backfill; U9.

|              |                                                           |
| ------------ | --------------------------------------------------------- |
| Frontend ref | `features/auth/hooks/use-sensitive-action.ts`; plan §8    |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §8, D5, D18, D19; phase 4   |
| Priority     | High (no approvals or staff switch-in offline without it) |
| Raised       | 2026-12-08                                                |
| Depends on   | none (delivered to the till by OFFLINE-08)                |
| Size         | 1–2 days                                                  |

## Background

- PINs are stored as an argon2 `pinHash` and a peppered HMAC `pinLookup` (`src/modules/identity/identity.service.ts:198-210`,
  `schema.prisma:500-526`), unique per tenant. The server never keeps the PIN itself.
- PINs are set at `src/modules/staff/staff.service.ts:180` (create employee), `src/modules/admin/admin-users.service.ts:89`
  and `:222` (admin set / reset), and checked at `identity.service.ts:158-240` (`POST /employee-verifications`).
- Offline, the till must check a PIN (manager approvals D5, staff switching in D18) without the server. The server
  can't compute a per-device code, because it never has the PIN later. So the check must be prepared **at a moment
  the server sees the PIN**.

## Ask

### Schema

`Employee.offlinePinCheck String?` and `Employee.offlinePinCheckAt DateTime? @db.Timestamptz(3)`.

### When it is written

Whenever the server has the plain PIN in hand:

1. an employee is created with a PIN, or a PIN is set / reset / changed (every place that writes `pinHash`);
2. **a PIN is verified successfully** (`verifyPin`), when `offlinePinCheck` is null or uses older parameters
   (backfill for existing staff, at their next approval online).

Value: an **argon2id encoded hash of the PIN with its own random salt** (separate from `pinHash`, not peppered, so the
till can verify it): `argon2.hash(pin, { type: argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 })` →
`"$argon2id$v=19$m=65536,t=3,p=1$<salt>$<hash>"`. These parameters take roughly 0.3–0.6 s to verify in the till's
browser (WASM), which is acceptable for an approval and slows down guessing.

### Where it goes

- **Only** in `GET /sync/snapshot` `employees[].offlinePinCheck` and the `employee` upserts of `GET /sync/changes`
  (OFFLINE-08), and only to offline tills of the employee's locations.
- A changed PIN writes a new check, which the changes feed sends at once (the old one stops working at the till's
  next sync).
- An employee made inactive or removed from the location is sent as `isActive: false` / removed; the till then refuses
  their PIN.
- Never returned by any other endpoint, never logged.

### Records approved offline

Uploads (OFFLINE-11) carry `verifiedOffline: { employeeId, action, at, reasonCode, reasonComment? }`. The server:

- checks the employee was active, had access to the location and held the action's permission (the same
  `approverMustHold` rule as online) at `at`;
- writes the audit event with the approver (`approvedById` / `AuditEvent.employeeId`) exactly as for an online
  approval, plus `details.offline = true`;
- raises `APPROVED_OFFLINE` for the owner's review list (and a higher severity for refunds / voids above the tenant's
  threshold, new `Tenant.offlineReviewThresholdMinor Int?`).

## Acceptance

- Creating an employee with PIN 1234 stores an `offlinePinCheck` that verifies with 1234 and not 1235
  (`argon2.verify`).
- An existing employee without one gets it after their next successful online PIN check.
- `GET /staff/employees`, `GET /me` and `GET /employees` never include it; the snapshot does, for offline tills only.
- Changing a PIN changes the check and emits an `employee` change.
- An uploaded void approved offline by an employee without `pos.invoice.void` is still saved (it happened) and flagged
  `APPROVED_OFFLINE` with severity high and `details.missingPermission`.

## Example (local backend, Dev tenant only)

```bash
# after setting PIN 2222 on a Dev employee, the snapshot shows its check (offline till only)
curl -s --compressed "http://localhost:3000/api/v1/sync/snapshot?locationId=$DEV_LOCATION" \
  -H "X-Device-Key: $DEV_DEVICE_KEY" | jq '.employees[] | {code, hasCheck: (.offlinePinCheck != null)}'
```

## Frontend side

`useSensitiveAction()` checks the PIN against `offlinePinCheck` with argon2id (WASM) when the till is offline, locks
that employee for 5 minutes after 5 wrong tries, and returns `verifiedOffline` instead of a `verificationId`. The
"Offline ready" indicator lists staff without a check. The risk (a 4-digit PIN can be worked out from a copied till)
is accepted and written down in the plan (D19, §8).

## Re-check 2026-12-09 (offline E2E run on local `pos_backend` 21199ea, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Live: owner / manager PIN works offline, a wrong PIN is refused. Remaining: **staff without a recent online PIN use have no offline PIN check** (5 of 7 employees on the local seed) → BACKEND_TICKET_OFFLINE_14; U9 (client-set `verifiedOffline.action` trusted).
