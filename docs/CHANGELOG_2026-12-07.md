# What's new since the last live release (live-2026-11-30)

From tag `live-2026-11-30` (`944c18e`) to today: 27 commits (up to `0be7660`, 2026-12-07) **plus work not committed yet**
on branch `perf/frontend-fixes` (marked _uncommitted_ below). Numbers in brackets (A-xxx) point to `docs/ASSUMPTIONS.md`.

> **Ship with the backend.** This release needs backend `2c0b5e5`. The kitchen screen switch (below, under Fixes) only
> saves on that backend, and once that backend is live the old app can't save it. Deploy the two together, or the
> frontend right after the backend.

## Till: dine-in, kitchen tickets and parcels

- **Kitchen ticket (KOT) prints at Add to Table**: new items go to the kitchen the moment they are added to a table
  (A-314, A-407, A-408).
- **Table and Parcel on one bill**: a table eating in can take some food away on the same bill. Each line says Table or
  Parcel, and so do the KOT, the bill and the Remove screen (A-407).
- **A paid order's KOT always prints**: a cashier can't leave a paid takeaway without its kitchen ticket. A **KOT**
  button prints it again (marked COPY) (A-408).
- **Printed KOT**: item lines at the ticket's normal size, easier to read.
- **Removing food the kitchen already has** asks what happened to it: not prepared yet, **Resell**, wastage, or **staff
  meal** with **who ate it**. Resold food waits in the prepared-items queue for 4 hours and is used before cooking more.
  It can be corrected later on the sale's page (A-398, A-403, A-404, A-409).
- **Empty order**: removing every item keeps the order. Leaving it offers **Cancel Order** without a second PIN (A-384).
- **A saved order paid unchanged** is charged the server's totals, so the till and the server always agree (A-411).

## Till: kitchen screen (for shops with a screen in the kitchen)

- **Settings → Business → Kitchen screen** on / off (default off: KOTs print at the till) (A-389).
- With it on, **Current Sales tiles show where the food is**: In kitchen → Preparing → Food ready. Late strips say who
  is late, "Kitchen slow" or "customer not here" (A-390, A-391, A-393).
- **Current Sales alerts** in settings: one table with every situation and its Warning / Act now minutes (A-392).

## Till: Current Sales and Check Bills

- **Late bills**: the waiting time turns into a red pill with white text, readable on every tile colour (A-385). Late
  tiles keep their order number on short screens (A-387).
- **Phone orders** are held under the number without spaces, and search finds them with or without spaces (A-386, and
  F5 below).
- The "All tables" filter is gone (search does the same). Check Bills has an **Open** chip (A-388).
- **Void** explains why a bill can't be voided (for example, items were already returned), with **Return the rest** one
  tap away. The void receipt says what was given back.

## Till: paying, charges, receipts

- **Receipts** carry a **PAID · CASH** (or CARD …) stamp (A-394).
- **Charges** work like Discount: what's already on the sale is at the top with Remove. **Waive** shows only when a
  service charge is automatic (A-395, A-396).
- **Promotions** can be added in Settings → Charges (A-400).
- **Calculator** on Classic Tools (A-397).
- **Out of stock**: each location chooses to **block** or **warn** (A-405). The menu never blocks the till if part of
  it fails to load (A-406).
- **Quick Pad colours**: Soft / Bright / Colourful, and a shorter category rail (A-415).

## Back office

- **Tables page**: add and edit tables (name, area, seats) (A-399).
- **Reports → Drawer opens**: every cash-drawer opening outside a sale, who approved it and why (A-401).
- **Audit log** pages of 100.
- **Error messages** carry a short reference (Ref) that support can look up; every request says which app version sent
  it (A-402).
- **No demo data on the live server**: screens the server doesn't have yet show "Needs API" instead of made-up data
  (A-410).

## Speed (_uncommitted_, branch `perf/frontend-fixes`)

Measured on the local backend (docs/qa/PERF_REPORT_2026-12-06.md, PERF_REPORT_2026-12-07.md):

- **Pay makes 2 server requests instead of 21.** The till no longer reloads the whole menu and order lists during the
  payment, and the receipt uses the bill the server sends back. Pay on Slow 4G: about 0.45 s; on 3G: about 0.8 s.
- **The menu isn't downloaded again and again**: the till asks "anything changed?" and gets a 1 KB "no" instead of the
  whole menu (~229 KB). Stock counts still update after every sale.
- **Less background traffic** on an idle till (6 requests in 100 s instead of 22).
- **App download** after an update: 2.95 MB instead of 4.26 MB.
- **Fewer screen redraws**: closed dialogs aren't kept in memory, about 30–50% fewer redraws during a sale.
- **No duplicate orders** if the connection drops at the moment of paying.
- **Sign-in renewed a minute early**, so a request never fails on an expired sign-in first.
- Memory stays flat over 100 sales in a row.

## Fixes (_uncommitted_)

From the release test of 2026-12-06:

- **F1** "Payment didn't go through" after a dropped connection although it was paid: the retry is now the same request,
  and the server answers with the saved payment.
- **F2** Removing a sent item, or cancelling a sale, now prints the **CANCEL** ticket for the kitchen.
- **F3** A Delivery or Packaging charge already on the sale can't be added a second time.
- **F4** Sales report **All locations** shows the sum of every location (it showed zero).
- **F5** Phone-order search finds the number with or without spaces.
- **F6** A device set back to "Same as the shop" screen style is saved.

From the release test of 2026-12-07:

- **Kitchen screen switch and wait times save again** (they stopped saving with the new backend).
- **A bill already paid on another till** says "This bill is already paid… Nothing more was taken on this till" instead
  of showing a cash success.
- **A cashier can void or return with the manager's PIN.** The manager no longer has to sign in on the till.
- **"No station"** on a product is saved. New products go to the location's default kitchen station.

## Not in this release

- New server modules with no screens yet: recipes and ingredients, the admin console, announcements to the tills, staff
  meals from prepared plates (FRONTEND_TICKET_SERVER_MODULES_2026-12-07).
- Optional: a "default station for new products" switch; showing the "image link too long" error on the product form.

## Tested

Release test on the local backend 2026-12-07 (`qa/release-2026-12-07/report.html`, §10 for the evening fixes):
restaurant day end to end, the backend handover checked item by item (76/76), the performance matrix (26 scenarios,
0 failed sales), unit tests, typecheck, lint and build. Not tested on the live (Vinmeen) server.
