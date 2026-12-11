# Backend ticket OFFLINE-05: open item (name and price typed at the till)

> **Status 2026-12-11:** **Done.** Verified in `pos_backend` 3bb0315 (see below).

## Verified 2026-12-11 (read the code and tests at `pos_backend` 3bb0315; tests read, not run here)

**Done.** All seven cases tested in `test/api/off05.mjs` (39 checks): both line kinds (`:51-53`), 403 (`:33`,
`:105`), `OPEN_ITEM_DISABLED` (`:25`), no stock (`:57`, `:83-85`, `:115`), KOT only with a station (`:58`, `:76`),
"Open items" report row (`:124`), `OPEN_ITEM_DISPOSITION` (`:80`). Owner decision: tax mode stays INCLUSIVE
(`open-items.ts:71`, tested `:52`). Frontend message for `OPEN_ITEM_DISPOSITION` added 2026-12-10.

## Re-check 2026-12-10 (read the code at `pos_backend` a988368; supersedes the older "Remaining" lists below)

**Still open: tests and one decision.** The feature itself is in (`open-items.ts`, setting, permission, audit,
report row).

- **Tests:** product line and open item together; 403 without `pos.open_item`; 409 `OPEN_ITEM_DISABLED`; no stock
  movement; KOT only with `stationId`; "Open items" report row; 409 `OPEN_ITEM_DISPOSITION`.
- **Decision:** an open item without `taxMode` is always INCLUSIVE (`open-items.ts:71`); there is no location default
  tax mode. Keep INCLUSIVE, or add a location setting?
- Frontend: the `OPEN_ITEM_DISPOSITION` message was added on 2026-12-10 (en / ta / si).

|              |                                             |
| ------------ | ------------------------------------------- |
| Frontend ref | POS cart, product search; plan §4.3, §4.4   |
| Plan section | `docs/OFFLINE_MASTER_PLAN.md` §4.4; phase 3 |
| Priority     | Medium                                      |
| Raised       | 2026-12-08                                  |
| Depends on   | OFFLINE-01 (line ids)                       |
| Size         | 2–3 days                                    |

## Background

- `CreateOrderLineDto.productId` is required (`src/modules/orders/dto/create-order.dto.ts:17-20`), and
  `OrderLine.productId` is a non-null foreign key (`schema.prisma:1060`, `:1080`).
- So the till can't sell something that isn't in the catalogue (a one-off cake, a new item not yet set up), online or
  offline.

## Ask

### Schema

- `OrderLine.productId String?` (nullable, relation optional), new `OrderLine.openItem Boolean @default(false)`.
- `KotItem.productId` nullable as well if it is a foreign key.

### Line input

Wherever a line is accepted (`POST /orders`, `PUT /orders/:id/lines`, `/sync/upload`), a line has **either**
`productId` **or** `openItem`:

```jsonc
{
  "id": "ln_…", // optional, OFFLINE-01
  "openItem": {
    "name": "Birthday cake 1 kg", // 1–60 characters
    "unitPrice": 450000, // minor units, > 0
    "taxMode": "INCLUSIVE", // optional; default the location's default tax mode
    "serviceCharge": false, // optional; default false
    "stationId": "stn_…", // optional; kitchen station for the KOT. Absent = no KOT (e.g. a cake to order)
  },
  "quantity": 1,
  "note": "Write 'Happy birthday'",
}
```

- Both or neither → `422 VALIDATION_FAILED` on the line.
- Permission `pos.open_item` (new). Without it → `403 FORBIDDEN_PERMISSION`.
- Location setting `PosSettings.openItemEnabled Boolean @default(false)`; off → `409 OPEN_ITEM_DISABLED`.
- Audit event `order.open_item` with name and price.

### Behaviour

- Stored with `productId = null`, `openItem = true`, `code = "OPEN"`, the given name, `nameTranslations = {}`.
- Totals as any other line (OFFLINE-02 has a case).
- **No stock movement**, no stock check.
- KOT: printed under the chosen station with the name as typed; without a station the line never goes to the
  kitchen. The saved line returns `stationId` (open items only), so the till knows the line is sent to the kitchen
  (decided 2026-12-08, as built on the till).
- Reports: product reports group them as one row "Open items" (count and amount); sales totals include them.
- Order responses return the line with `productId: null` and `openItem: true`.

## Acceptance

- A sale with one catalogue line and one open item is created, paid and printed; stock moves only for the catalogue
  line.
- An open item without the permission → `403`; with the setting off → `409 OPEN_ITEM_DISABLED`.
- The product sales report shows an "Open items" row.

## Example (local backend, Dev tenant only)

```bash
curl -s -X POST http://localhost:3000/api/v1/orders \
  -H "Authorization: Bearer $DEV_TOKEN" -H "X-Location-Id: $DEV_LOCATION" -H "X-Device-Id: $DEV_DEVICE" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" \
  -d '{"lines":[{"openItem":{"name":"Cake 1 kg","unitPrice":450000},"quantity":1}],"adjustmentIds":[],"status":"OPEN"}'
```

## Frontend side

An "Open item" key in the cart (name, price, optional station). `OrderLine.productId` becomes `string | null` with
`openItem?: true` in `@rbp/types`. Until this ships, the key is hidden in real mode (Capability `orders.openItem`).
Offline, open items are uploaded inside the order (OFFLINE-11) and accepted the same way.

## Re-check 2026-12-09 (offline E2E run on local `pos_backend` 21199ea, `docs/qa/OFFLINE_E2E_REPORT_2026-12-09.md`)

**Not done yet.** Not reached live (the till's copy didn't have `openItemEnabled` in time). Remaining: `taxMode` hard-coded INCLUSIVE (`open-items.ts:71`) — decide; `OPEN_ITEM_DISPOSITION` has no frontend message; no tests.
