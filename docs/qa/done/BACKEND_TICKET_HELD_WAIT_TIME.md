# Backend ticket: a held sale's waiting time resets when it is opened and held again (`heldAt`)

|                |                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Frontend ref   | A-332 (`apps/web/src/features/pos/classic/current-sales-page.tsx`, `useHoldBack` in `features/pos/api/orders.ts`)            |
| Priority       | **High**: the restaurant uses the timer on Current Sales to see how long a phone order has waited                            |
| Raised         | 2026-11-29                                                                                                                   |
| Status         | **Fixed and verified** on the Dev tenant, 2026-11-30 (see Verification below)                                                |
| Server checked | EC2 test server (ap-southeast-1), Dev tenant, 2026-11-29; `pos_backend` `40e62b9` (`OrdersService.resumeOrder`, `holdOrder`) |

## Background

Held sales (the **Hold** button, and phone orders: takeaway sent to the kitchen, paid when the
customer arrives) are listed on **Current Sales**. Each tile shows how long the order has been
waiting, from `heldAt`. The client checks this time to see which customers are late and which
food has been sitting.

To look at or pay a held sale, the cashier opens it on the till (`POST /orders/{id}/resume`). Since
A-332, if the cashier changes nothing and goes back, the frontend puts it back on hold
(`POST /orders/{id}/hold`, no label, so the label is kept). Before A-332 the order was left `OPEN`
and disappeared from Current Sales (client order MAIN-000353, 2026-11-28).

## Problem

Opening a held sale and holding it again restarts its waiting time from zero:

1. `resumeOrder` sets `"heldAt" = NULL` (orders.service.ts, `RESUME ORDER`).
2. `holdOrder` sets `"heldAt" = now()` (orders.service.ts, `HOLD ORDER`).

So an order that has waited 45 minutes shows "0m" after the cashier only looked at it. While it is
open on a till, `heldAt` is null, so the frontend falls back to `createdAt`.

## Requested change

Keep the time of the **first** hold across resume and hold:

- `resumeOrder`: do **not** clear `heldAt`.
- `holdOrder`: `"heldAt" = COALESCE("heldAt", now())`. Only an order that was never held gets
  `now()`.

Nothing else changes: status, `openedByDeviceId`, `holdLabel` (`label ?? holdLabel`) and `version`
behave as today. A paid or cancelled order keeping its old `heldAt` is fine. The frontend shows it
only for held sales.

(Alternative, if `heldAt` must keep meaning "last held": add `firstHeldAt`, set once on the first
hold, and return it on `GET /orders` and `GET /orders/{id}`. Tell us and we'll read that instead.)

## Acceptance

1. Hold a sale (or create one with `status: "HELD"`). Note `heldAt`.
2. `POST /orders/{id}/resume` → `status: "OPEN"`, **`heldAt` unchanged**.
3. `POST /orders/{id}/hold` (no body) → `status: "HELD"`, **`heldAt` unchanged**, `holdLabel`
   unchanged.
4. A sale held for the first time still gets `heldAt` = now.

## Repro (curl, Dev tenant)

```bash
API=http://<test-server>:8080/api/v1
# Sign in as a Dev-tenant user (not Pilot) and keep the token in $T; Dev location id:
LOC=loc_01M8DSYM3SD0AQTZ6X2T5N2MGR
H=(-H "authorization: Bearer $T" -H "x-location-id: $LOC" -H 'content-type: application/json')

ID=<id of a HELD order>
curl -s "${H[@]}" $API/orders/$ID | jq '{status, heldAt, holdLabel}'
# → "HELD", "2026-11-29T00:00:10Z", "123654"
curl -s "${H[@]}" -X POST $API/orders/$ID/resume | jq '{status, heldAt}'
# → "OPEN", null                       ← expected: heldAt unchanged
curl -s "${H[@]}" -X POST $API/orders/$ID/hold -d '{}' | jq '{status, heldAt, holdLabel}'
# → "HELD", "<now>", "123654"           ← expected: the original heldAt
```

Seen in the Dev tenant on 2026-11-29 with MAIN-000049 ("123654"): opened and held again without
changes, the Current Sales tile went from "9m" to "0m".

## Frontend after the fix

No frontend change needed. The tile already shows `heldAt`, and the frontend's mock API
(`apps/web/src/mocks/handlers/orders.ts`) already keeps the first `heldAt` like this.

## Verification (2026-11-30, EC2 test server, Dev tenant)

Backend team reported it deployed (`pos_backend` `f866801`, "a held sale keeps its first heldAt across resume and
hold"). Checked against the acceptance list:

| #   | Step                                                            | Result                                                            |
| --- | --------------------------------------------------------------- | ----------------------------------------------------------------- |
| 1   | Held sale MAIN-000120 ("Hold 1"), `heldAt` 2026-11-29T19:50:50Z | `HELD`                                                            |
| 2   | `POST /orders/{id}/resume`                                      | `OPEN`, **`heldAt` unchanged** (19:50:50Z) ✅                     |
| 3   | `POST /orders/{id}/hold` (no body)                              | `HELD`, **`heldAt` unchanged**, `holdLabel` "Hold 1" unchanged ✅ |
| 4   | New sale MAIN-000139 held for the first time                    | `heldAt` before hold `null`, after hold = now (0 s) ✅            |

Also through the till: Current Sales → Hold 1 → Continue Sale → Next Customer (nothing changed). The tile still
shows **55m** and "HELD TOO LONG" (before the fix it dropped to 0m).
