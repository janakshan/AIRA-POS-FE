# Backend ticket: record kitchen ticket (KOT) prints

|                |                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------- |
| Frontend ref   | A-408 (`docs/ASSUMPTIONS.md`); FE done in mock mode                                           |
| Priority       | High: a paid takeaway's KOT went missing at the client                                        |
| Raised         | 2026-12-02                                                                                    |
| Status         | Done on the server 2026-12-03 (`pos_backend` 6ef8408); FE capability `kotPrints` on           |
| Server checked | `pos_backend` (`model Kot`, `RestaurantController` KOT routes, `toKotApi`, `tenant-defaults`) |
| Depends on     | —                                                                                             |

## Requirement (from the client)

When an order is paid, its kitchen ticket must print. At the restaurant, a cashier paid a takeaway
and closed the Paid screen without printing; the kitchen never got the ticket and the till had no way
to print it again. The till now always prints a paid order's unprinted KOTs, and has a **KOT**
button (Check Bills, the sale's page) to print a paid order's tickets again.

The paper has to tell the kitchen whether it is the ticket to cook from or a copy:

- the **first** print of a ticket, on any till, is the kitchen's ticket;
- every **later** print says `*** COPY ***`, so the kitchen doesn't cook the order twice.

Only the server can know this across tills (and after a till reloads), so it has to count prints.

## Today

- `model Kot` (`prisma/schema.prisma:1132`) has `createdAt`, `startedAt`, `readyAt` and
  `completedAt`, but nothing about printing.
- No route records a KOT print, and no audit event exists for one. `toKotApi`
  (`restaurant.service.ts:47`) returns no print fields.
- Bills already work this way: `Order.receiptPrints` is counted by `POST /orders/:id/receipt`
  (`orders.service.ts` `printReceipt`). The frontend has to work out ORIGINAL / REPRINT from the
  count it read first, which can race between two tills. The KOT route should answer `copy` itself.
- Permissions: every KOT route needs `kot.view`. The default **Cashier** role (`tenant-defaults.ts`,
  `ROLE_TEMPLATES`) doesn't have it, so a cashier-role login can't list the order's tickets and
  can't print a takeaway's KOT at the till. The till now shows "Your role can't print kitchen tickets
  (needs “KOT view”)" instead of skipping it silently.

## Requested changes

### 1. Schema

On `model Kot`:

```prisma
printCount    Int       @default(0)
printedAt     DateTime? @db.Timestamptz(3) // first print
lastPrintedAt DateTime? @db.Timestamptz(3)
```

### 2. Write: `POST /kots/:id/print`

- `@RequireFeature('KOT')`. Permission: `kot.view` **or** `pos.sale.create`, since tills print the
  tickets of the sales they take. Scoped to the tenant and the `X-Location-Id` location, as the other
  KOT routes are.
- No body. In one statement: `printCount = printCount + 1`, `printedAt = COALESCE(printedAt, now())`,
  `lastPrintedAt = now()`. Read the previous count from the same update (`RETURNING`), not from an
  earlier read.
- Response `200`:

  ```json
  { "kot": { "...": "the ticket as GET /kots/:id returns it" }, "copy": false }
  ```

  `copy` is `true` when `printCount` was already above 0 before this call.

- Audit (inside the transaction): `kot.print` on the first print, `kot.reprint` after that.
  `entity: 'order'`, `entityId: kot.orderId`, label `"<orderNumber> · <kotNumber> · <stationName>"`,
  `after: { copy }`, with the device from the request context.
- 404 `NOT_FOUND` for an unknown ticket or one at another location. CANCEL tickets can be printed
  too.

### 3. Read: return it

`toKotApi` adds `printCount` (number) and `printedAt` (ISO, omitted when never printed) to every KOT
response: `GET /kots`, `GET /kots/:id`, `POST /orders/:id/send-kitchen`, and the moves.

### 4. Reading a sale's tickets from the till

`GET /kots?orderId=…&includeCompleted=true` should also be allowed for `pos.sale.create`, so a
cashier can print a paid order's tickets. Alternatively, add `kot.view` to the default Cashier role
template (and to existing tenants' Cashier roles).

## Acceptance

- [ ] A new KOT returns `printCount: 0` and no `printedAt`.
- [ ] The first `POST /kots/{id}/print` returns `copy: false`, `printCount: 1` and `printedAt`. A
      second call, from another device, returns `copy: true`, `printCount: 2` and the same
      `printedAt`.
- [ ] Two calls at the same time return one `copy: false` and one `copy: true`.
- [ ] The audit log has `kot.print`, then `kot.reprint`, on the order with the KOT number and the
      device.
- [ ] A user with `pos.sale.create` but not `kot.view` can print, and can list one order's tickets.
- [ ] A KOT of another location returns 404.
- [ ] `/api/docs-json` documents the route and the new fields.

## Frontend status

Done in mock mode. Every way out of a paid sale prints the KOTs not printed yet: Classic Close,
X and Esc, Modern New sale. Bill only is gone from the Classic Paid screen. Check Bills and the
sale's page have a **KOT** button. Every KOT the till prints (Add to table, phone orders, pay-first
dine-in, after payment, the kitchen board's Print again) calls `POST /kots/{id}/print` and prints
COPY when `printCount > 0`.

In real mode the call is behind the capability `kotPrints` (`src/lib/integration.ts`). Until it's
on, each till keeps its own list of printed tickets in the browser, so a reprint from **another**
till prints without COPY. The real adapter's `kots.print` throws `NOT_SUPPORTED` today. To switch it
on, call the endpoint there and remove `kotPrints` from `CAPABILITIES`.

- **2026-12-03, after the server change:** `kotPrints` is removed (on), `kots.print` calls the route, and a role
  with `pos.sale.create` (Cashier) can list and print a sale's KOTs, as the server now allows.
