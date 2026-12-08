# Backend ticket: store the business "Kitchen screen" switch and Current Sales wait times

> **Status 2026-12-07:** **Fixed** in `3d49fbc` (real `kitchenScreen` / `waitTimes`, data migrated); checked in code and live, release test 2026-12-07 (`qa/release-2026-12-07`, local backend `pos_backend` 2c0b5e5) (item 5, 6/6). The frontend still saves the old `__` keys, so the switch doesn't stick: ../done/FRONTEND_TICKET_KITCHEN_SCREEN_FIELDS.md.

|                |                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Frontend ref   | A-389, A-390, A-391 (`packages/api-client/src/real/mappers/business.ts` `KITCHEN_SCREEN_KEY`, `features/restaurant/hooks/use-kitchen-screen.ts`) |
| Priority       | **Low**: the frontend already stores it in `Tenant.customerDisplay` JSON. This ticket gives it a proper column                                   |
| Raised         | 2026-11-30                                                                                                                                       |
| Status         | **Fixed**: see the 2026-12-07 status above                                                                                                       |
| Server checked | `pos_backend` `f866801` (`settings.service.ts`, `update-business.dto.ts`)                                                                        |

## Background

Not every restaurant has a screen in the kitchen. The current customer prints kitchen tickets (KOT)
on the cashier's printer, next to the bill, and staff carry them to the kitchen. Other businesses run
the kitchen board (KOT-003) on a kitchen screen.

Since A-389, Settings → Business has a **Kitchen screen** switch (default **off**):

|                               | Off (no kitchen screen)                     | On                                  |
| ----------------------------- | ------------------------------------------- | ----------------------------------- |
| Kitchen board menu item       | Hidden. `/kitchen` says the screen is off   | Shown                               |
| Add to Table / Send (dine-in) | Print / Skip prompt, KOT prints at the till | No prompt, tickets go to the screen |
| Phone order                   | KOT prints at the till                      | Not printed                         |
| Paid takeaway / delivery      | Bill + KOT                                  | Bill only                           |

KOT creation on the server does not change: still one KOT per station, and only for products routed
to a station.

## Current workaround (frontend)

The backend has no field for it, so the frontend saves it inside the free `customerDisplay` JSON on
`PATCH /settings/business`, under the key `__kitchenScreen`. It reads it back from that JSON on
`GET /settings/business` and `GET /me`, and hides the key from the customer-display options. This
is the same approach used for the receipt header before `tagline` / `receiptShowsLocation` existed
(BACKEND_TICKET_RECEIPT_HEADER.md).

Since A-390 the business also sets the Current Sales wait strips (minutes before a bill turns amber,
then red) for phone orders, held sales and tables. They are stored the same way, under
`__waitTimes`:

```json
{
  "phone": { "amber": 15, "red": 30 },
  "held": { "amber": 15, "red": 30 },
  "tables": { "amber": 30, "red": 45 },
  "kitchen": { "amber": 15, "red": 25 },
  "collect": { "amber": 10, "red": 20 }
}
```

## Requested change

1. Prisma `Tenant`: `kitchenScreen Boolean @default(false)`.
2. `UpdateBusinessDto`: optional `kitchenScreen?: boolean`. Set it in `SettingsService` the same way as
   `sharedTables` (`if (dto.kitchenScreen !== undefined) data.kitchenScreen = dto.kitchenScreen`).
3. Return `kitchenScreen` from `GET /settings/business` and on `tenant` in `GET /me`.
4. Prisma `Tenant`: `waitTimes Json?` (shape above; whole minutes 1–600, `red > amber`), on the same DTO,
   `/settings/business` and `/me`. Null = the defaults above.
5. Optional data migration: copy `customerDisplay.__kitchenScreen` / `__waitTimes` into the new columns.

No other endpoint changes. The frontend reads the real field first when it is present, so this can be
deployed at any time. The JSON key is then ignored and dropped on the next save.

## Acceptance

- `PATCH /settings/business { "kitchenScreen": true }`, then `GET /settings/business` and `GET /me`
  both return `kitchenScreen: true`.
- Tenants that never set it return `false`.
