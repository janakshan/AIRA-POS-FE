# Backend ticket OFFLINE-18: accept existing records' ids in uploads (not only `prefix_` + ULID)

> **Status 2026-12-10:** **Done** (`pos_backend` f4a3408). Checked live: a payment for `cus_NOTEXIST` → REJECTED `CUSTOMER_NOT_FOUND`, `retry: false`. Frontend: shown as final, no "Send again" (A-435 (2)).
> `apps/web/e2e/offline/42-returns-customers.offline.ts`.

|                |                                                               |
| -------------- | ------------------------------------------------------------- |
| Frontend ref   | FRONTEND_TICKET_OFFLINE_06 (customer payments offline)        |
| Priority       | High where customers have non-ULID ids (seed / imported data) |
| Raised         | 2026-12-09                                                    |
| Server checked | Local `pos_backend` 21199ea (code read only, no edits)        |

## What happens (live)

A payment on account taken offline for **ABC Company** (`cus_CORP`, a seed customer) is refused on upload:
`REJECTED INVALID_DATA` ("customerId is not a valid id"). The till keeps it as refused; the customer's balance on the
server never goes down. The record itself is right (customerId, number, method, amount, occurredAt, shiftId).

Cause: `idOf()` (`src/modules/sync/upload/record-run.ts:128`) requires `^cus_[ULID]{26}$` for **references** to
records that already exist on the server, not only for the ids the till makes:

- `record-writers.ts:263` customer payment → `customerId`
- `order-writers.ts:221` order → `customerId` (an offline sale to such a customer, credit or not, is refused too)
- `record-writers.ts:92` shift ids, `order-writers.ts:837` return → `orderId`, merge / split order ids: same check,
  for records the till may have taken from the snapshot.

Ids the server made itself (seed data, imports, anything older than ULIDs) don't match, so any offline record that
points at them fails, though the record they point at exists.

## Requested change

Keep the ULID format check for the **new** record's own id (`rec.id`, line ids, payment ids, KOT ids: the till makes
them). For ids that **refer to existing records** (customerId, orderId of a return, shiftId, merged / split order ids),
check only the prefix and that the record exists in this tenant (the writers already look them up; "not found" is the
existing `CUSTOMER_NOT_FOUND` / retry path).

## Acceptance

- [ ] An offline payment on account for `cus_CORP` uploads: the balance goes down once, statement row at `occurredAt`.
- [ ] An offline credit sale to `cus_CORP` uploads with the customer on it.
- [ ] A made-up `customerId` (`cus_NOPE`) is still refused (not found), and a till-made id with a bad format still
      gets `INVALID_DATA`.
