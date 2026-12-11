# AIRA POS: what's new (8 December 2026)

This update is now live on every till. A till that still shows the old screens picks it up after one reload.

---

## New features

### Table bills: eat in and take away on the same bill

- A table can order some food to take away on the **same bill**. While adding items, choose
  **Add items to: Table | Parcel**.
- Parcel items are marked **PARCEL** on the kitchen ticket and listed under **Parcel** on the bill.
- Parcel items are charged at the takeaway price. If you want, a **packaging charge** can be added per parcel item
  (see "Settings to check" below).

### Kitchen tickets (KOT)

- The kitchen ticket prints **as soon as items are added to a table**, so the kitchen starts cooking straight away.
- Once a takeaway or delivery order is paid, its kitchen ticket **always prints**. It can no longer be missed by
  closing the screen too early.
- A new **KOT** button prints a kitchen ticket again (marked COPY) if one is lost.
- When food is removed from an order or a sale is cancelled, a **CANCEL** ticket prints for the kitchen.
- The item lines on the printed ticket are easier to read.

### Food taken back from the kitchen

- Removing food the kitchen already has asks what happened to it: **not made yet**, **resell**, **wastage** or
  **staff meal**.
- For a staff meal, you can pick **who ate it**.
- Food marked **Resell** waits on the prepared shelf for 4 hours. The next order for that dish uses it first instead
  of cooking it again.
- A manager can correct the choice later on the sale's page.

### Kitchen screen (for shops with a screen in the kitchen)

- A new switch in **Settings → Business → Kitchen screen**. It is **off** by default, so tickets keep printing at the
  till.
- When it is on, the Current Sales tiles show where the food is: **In kitchen → Preparing → Food ready**. A late tile
  says who is late: the kitchen, or a customer who hasn't collected the order.

### Current Sales

- A late bill's waiting time turns into a **red label**, easy to see on any tile colour.
- You choose when tiles turn amber (warning) and red (act now) in **Settings → Business → Current Sales alerts**.
- Phone orders are saved under the number without spaces, and search finds them **with or without spaces**.

### Paying and receipts

- **Paying is faster.** The receipt appears sooner after you take the payment, especially on a slow internet
  connection.
- Paid receipts carry a stamp showing how they were paid, for example **PAID · CASH** or **PAID · CASH + CARD**.
- The **Charges** box works like Discount: charges already on the sale are at the top, each with **Remove**.
- **Promotions:** discount codes can be added in **Settings → Charges** and then appear in the till's Discount box.

### Quick Pad colours

- **Quick Pad Setup → Colours** has three choices: **Soft** (as before), **Bright** or **Colourful** (strong colours,
  like the old POS).
- You can set it per location or per till. Switching back to Soft restores the old look.

### Other new things

- **Calculator** in Classic **Tools**, for working out change and splitting bills. It doesn't affect the sale.
- **Tables page:** add tables, and change a table's name, area or seats.
- **Out of stock:** each location chooses to **block the sale** (as before) or **warn and still allow it**.
- **Track stock** switch on each product: turn it off for dishes cooked to order, so they never show as out of stock.
- New report **Reports → Drawer opens**: every time the cash drawer was opened without a sale, who approved it and why.

---

## Changes

- **Void and return with the manager's PIN.** A cashier can now void a bill or make a return when the manager types
  their PIN on the till. The manager no longer has to sign in on that till.
- **Void explains why** when a bill can't be voided (for example, some items were already returned) and offers
  **Return the rest** in one tap.
- **The void receipt** says what was given back.
- **Waive** for the service charge only shows when the service charge is added automatically.
- If a setting or price changes while a table is open, the bill is charged **exactly what was saved** for that table,
  so the till and the bill always match.
- **Removing every item** from a saved order keeps the order open. On leaving it, you can cancel it without a second PIN.
- The "All tables" filter on Current Sales is gone; the search box does the same job.
- The till works smoothly on a **slow or unstable internet connection**: less waiting and less data used.
- The till **downloads less** when it updates.
- If something goes wrong, the message shows a **short reference code**. Send it to us with your report so we can find
  the problem quickly.
- Screens that aren't ready yet are marked clearly instead of showing sample data.

---

## Fixes

- After a connection drop during payment, the till could say **"Payment didn't go through"** although the bill was paid.
  It now shows the payment correctly, and the customer is never charged twice.
- If the connection dropped at the moment of paying, a **second copy of the order** could appear. That no longer
  happens.
- Paying a bill that was **already paid on another till** now says "This bill is already paid" and takes nothing more.
- A **Delivery or Packaging charge** could be added twice to the same sale. Now it can be added only once.
- The **Sales report** for **All locations** showed zero. It now adds up every location.
- The **Kitchen screen** switch and the **alert times** were not saved. They now save correctly.
- Setting a product to **"No station"** (no kitchen slip) didn't stick. It is now saved.
- Setting a till back to the **shop's screen style** didn't save. It is now saved.
- On short screens, **late tiles hid the order number**. The number now always shows.
- The menu could fail to show on one till while the others worked. Now **the menu never blocks the till**: if part
  of it can't load, the till keeps selling with what it has.

---

## Settings to check after the update

| Where                | Setting                              | What we recommend                                                                                                                                                    |
| -------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Products → each dish | **Track stock**                      | Turn it **off** for dishes cooked to order (kottu, rice, curries). Keep it on for bottles and packets.                                                               |
| Quick Pad Setup      | **Colours**                          | Try **Colourful**. Use one colour per main ingredient: vegetarian green, egg yellow, chicken orange, beef red, mutton pink, prawns teal, seafood blue, mixed purple. |
| Settings → Business  | **Current Sales alerts**             | Set when a waiting bill should turn amber and red.                                                                                                                   |
| Settings → Locations | **When an item is out of stock**     | **Block** (as before) or **Warn and allow**.                                                                                                                         |
| Settings → Charges   | **Packaging charge per parcel item** | Turn it on if you charge for packing takeaway items on a table bill.                                                                                                 |
| Settings → Business  | **Kitchen screen**                   | Leave it **off** unless there is a screen in the kitchen.                                                                                                            |

If anything looks wrong, send us a photo of the screen and the reference code from the message, if there is one.
