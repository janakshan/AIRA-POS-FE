import { DEFAULT_WAIT_TIMES, type UiMode } from '@rbp/types';
import { render, screen, waitFor, within } from '@testing-library/react';
import { approveOnOneScreen } from '@/test/approve';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/app/query-client';
import { routes } from '@/app/router';
import { printedKots } from '@/features/kitchen/lib/printed-kots';
import { useCartStore } from '../store/cart-store';
import { useUiModeOverride } from '@/features/ui-mode/ui-mode-store';
import { api } from '@/lib/api';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';
import { useUiStore } from '@/stores/ui-store';
import { allowRepeatTaps } from '@/test/quick-pad';

/**
 * As the owner: set the shop's screen style and (optionally) one till's override. The kitchen
 * screen is off unless asked (A-389): KOTs print at the till, as for the live customer.
 */
async function configure(
  shop: UiMode,
  till?: { id: string; mode: UiMode | null },
  kitchenScreen = false,
) {
  const { accessToken } = await api.auth.login({ email: 'owner@pilot.demo', password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  const business = await api.settings.business.get();
  const { currency: _, ...body } = business;
  await api.settings.business.save({ ...body, uiMode: shop, kitchenScreen });
  if (till) {
    const device = (await api.settings.devices.list()).find((d) => d.id === till.id)!;
    await api.settings.devices.update(device.id, {
      name: device.name,
      type: device.type,
      locationId: device.locationId,
      uiMode: till.mode,
    });
  }
}

async function openPos(email: string, locationId: string, deviceId: string | null, path = '/pos') {
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation(locationId);
  useSessionStore.getState().setDevice(deviceId);
  queryClient.clear();
  render(
    <AppProviders>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </AppProviders>,
  );
}

/** Dine-in, then the table: Add to Table only shows for dine-in (A-336). */
async function seatAt(user: ReturnType<typeof userEvent.setup>, table: RegExp) {
  await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
  // Dine-in no longer opens the tables by itself (A-346): Choose table does.
  await user.click(screen.getByRole('button', { name: 'Choose table' }));
  const tables = await screen.findByRole('dialog');
  await user.click(within(tables).getAllByRole('button', { name: table })[0]!);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

/** Current Sales is showing (its search box is only there; the sale screen has a Next Customer too). */
const onCurrentSales = () => screen.findByRole('searchbox', { name: /Search customer/ });
/** A Current Sales tile found by search, as a cashier would (rows page, oldest first). */
async function findTile(user: ReturnType<typeof userEvent.setup>, name: string) {
  await onCurrentSales();
  const search = screen.getByRole('searchbox', { name: /Search customer/ });
  await user.clear(search);
  await user.type(search, name);
  // A tile that has waited long starts with its strip, e.g. "Call customer" (A-372).
  return screen.findByRole('button', {
    name: new RegExp(
      `^(?:(?:Check food ready\\?|Call customer|Check table|Long stay|Still on hold|Held too long|Food ready|Food waiting|Kitchen slow|Chase kitchen) )?${name}`,
    ),
  });
}

/** Current Sales' big Next Customer button. */
async function nextCustomerButton() {
  await onCurrentSales();
  return screen.getByRole('button', { name: /Next Customer/ });
}

afterEach(() => {
  useUiStore.setState({ lastUiMode: 'modern' });
  useUiModeOverride.setState({ override: null });
  delete document.documentElement.dataset.ui;
});

describe('Classic sale screen', () => {
  it('opens on a till when the shop is set to Classic', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');

    expect(await screen.findByRole('heading', { level: 1, name: 'Sales' })).toBeInTheDocument();
    const column = screen.getByRole('navigation', { name: 'Actions' });
    // An empty till shows only what's useful with nothing on it (A-341).
    for (const name of ['Tools', 'Find Item', 'Customer', 'Current Sales', 'CASH']) {
      expect(within(column).getByRole('button', { name: new RegExp(name) })).toBeInTheDocument();
    }
    for (const name of ['Next Customer', 'Clear Sale', 'Cancel Sale', 'Hold', 'Staff Meal']) {
      expect(
        within(column).queryByRole('button', { name: new RegExp(name) }),
      ).not.toBeInTheDocument();
    }
    expect(screen.getByText('TOTAL')).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.ui).toBe('classic'));
  });

  it('does not add an item again on a second tap by default (A-329)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));

    const items = screen.getByRole('region', { name: 'Items' });
    await user.click(within(items).getByRole('button', { name: /^Fish Bun/ }));
    await user.click(within(items).getByRole('button', { name: /^Fish Bun/ }));

    const bill = screen.getByRole('region', { name: 'Current sale' });
    expect(within(bill).getByText('1 item')).toBeInTheDocument();
    expect(await screen.findByText(/Fish Bun is already on the bill/)).toBeInTheDocument();
    // Not disabled (grey would read as unavailable): ringed as on the bill, and highlighted
    // as the selected line.
    const tile = within(items).getByRole('button', { name: /^Fish Bun/ });
    expect(tile).not.toHaveAttribute('aria-disabled');
    expect(tile).toHaveAttribute('data-on-bill');
    expect(tile).toHaveAttribute('data-selected');
    const others = within(items)
      .getAllByRole('button')
      .filter(
        (b) => b.hasAttribute('aria-label') && !/^Fish Bun/.test(b.getAttribute('aria-label')!),
      );
    expect(others.length).toBeGreaterThan(0);
    for (const other of others) expect(other).not.toHaveAttribute('data-on-bill');
  });

  it('adds one per tap when the Quick Pad allows it, newest on top', async () => {
    allowRepeatTaps();
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));

    const items = screen.getByRole('region', { name: 'Items' });
    await user.click(within(items).getByRole('button', { name: /^Fish Bun/ }));
    await user.click(within(items).getByRole('button', { name: /^Fish Bun/ }));

    const bill = screen.getByRole('region', { name: 'Current sale' });
    // Column headings, then the "New · not saved" heading of a new sale (A-339), then the line.
    const rows = within(bill).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(/New · not saved/i);
    expect(rows[1]).toHaveTextContent(/Fish Bun\s*2/);
    expect(within(bill).getByText('2 new items not saved')).toBeInTheDocument();
    expect(within(bill).getByText('2 items')).toBeInTheDocument();
    // Taps keep adding, so no "already on the bill" ring; the selected-line highlight stays.
    const tile = within(items).getByRole('button', { name: /^Fish Bun/ });
    expect(tile).not.toHaveAttribute('data-on-bill');
    expect(tile).toHaveAttribute('data-selected');
  });

  it('selects the item just added and steps its quantity with − / +', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    await user.click(
      within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
        name: /^Fish Bun/,
      }),
    );

    const bill = screen.getByRole('region', { name: 'Current sale' });
    const plus = await within(bill).findByRole('button', { name: 'Increase Fish Bun' });
    expect(within(bill).getByRole('button', { name: 'Decrease Fish Bun' })).toBeDisabled();
    await user.click(plus);
    await user.click(plus);
    await waitFor(() => expect(within(bill).getByText('3 items')).toBeInTheDocument());
    await user.click(within(bill).getByRole('button', { name: 'Decrease Fish Bun' }));
    await waitFor(() => expect(within(bill).getByText('2 items')).toBeInTheDocument());
  });

  it('takes cash with a quick-cash button and shows the balance', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    await user.click(
      within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
        name: /^Fish Bun/,
      }),
    );
    // The column's CASH (a tablet-only copy under the keypad is hidden by CSS on wide screens).
    await user.click(
      within(screen.getByRole('navigation', { name: 'Actions' })).getByRole('button', {
        name: 'CASH',
      }),
    );

    const dialog = await screen.findByRole('dialog', { name: 'Cash payment' });
    await user.click(within(dialog).getByRole('button', { name: /^Exact / }));
    const paid = await screen.findByRole('dialog', { name: 'Paid' });
    expect(within(paid).getByText('Balance')).toBeInTheDocument();
    // The big Close (not the dialog's corner ×) ends the sale and goes back to Current Sales.
    const close = within(paid)
      .getAllByRole('button', { name: 'Close' })
      .find((b) => b.textContent === 'Close')!;
    await user.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await onCurrentSales()).toBeInTheDocument();
  });

  it('A-417: splits a bill, card first then cash, with the balance from the cash', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    const fishBun = within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
      name: /^Fish Bun/,
    });
    await user.click(fishBun);
    await user.click(
      within(screen.getByRole('navigation', { name: 'Actions' })).getByRole('button', {
        name: 'CASH',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Cash payment' });
    const total = Number(
      within(dialog)
        .getByText('Net Total')
        .nextElementSibling!.textContent!.replace(/[^\d.]/g, ''),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Split payment' }));
    await user.click(within(dialog).getByRole('button', { name: 'Card' }));
    // 50.00 by card, entered on the numpad.
    for (const d of '50') await user.click(within(dialog).getByRole('button', { name: d }));
    await user.click(within(dialog).getByRole('button', { name: 'Enter' }));
    const left = (total - 50).toFixed(2);
    await waitFor(() => expect(within(dialog).getByTestId('payment-due')).toHaveTextContent(left));
    // The rest in cash: the exact amount left.
    await user.click(within(dialog).getByRole('button', { name: 'Cash' }));
    await user.click(within(dialog).getByRole('button', { name: /^Exact / }));
    const paid = await screen.findByRole('dialog', { name: 'Paid' });
    expect(within(paid).getByText('Card').nextElementSibling).toHaveTextContent('50.00');
    expect(within(paid).getByText('Cash').nextElementSibling).toHaveTextContent(left);
  });

  it('splits a bill in equal parts on the classic cash screen', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    const fishBun = within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
      name: /^Fish Bun/,
    });
    await user.click(fishBun);
    await user.click(fishBun);
    await user.click(
      within(screen.getByRole('navigation', { name: 'Actions' })).getByRole('button', {
        name: 'CASH',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Cash payment' });
    const total = Math.round(
      Number(
        within(dialog)
          .getByText('Net Total')
          .nextElementSibling!.textContent!.replace(/[^\d.]/g, ''),
      ) * 100,
    );
    await user.click(within(dialog).getByRole('button', { name: 'Split payment' }));
    await user.click(within(dialog).getByRole('button', { name: '÷ 2' }));
    const first = Math.floor(total / 2);
    const money = (minor: number) => (minor / 100).toFixed(2);
    expect(within(dialog).getByTestId('payment-share')).toHaveTextContent(
      `Person 1 of 2 pays LKR ${money(first)}`,
    );
    // The share is in the entry: the big CASH button takes it.
    const cashKey = () =>
      within(dialog)
        .getAllByRole('button', { name: 'CASH' })
        .find((b) => b.textContent === 'CASH')!;
    await user.click(cashKey());
    await waitFor(() =>
      expect(within(dialog).getByTestId('payment-share')).toHaveTextContent(
        `Person 2 of 2 pays LKR ${money(total - first)}`,
      ),
    );
    await user.click(cashKey());
    expect(await screen.findByRole('dialog', { name: 'Paid' })).toBeInTheDocument();
  });

  it('A-418: adds an open item from the column', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    await user.click(
      await within(await screen.findByRole('navigation', { name: 'Actions' })).findByRole(
        'button',
        { name: 'Open item' },
      ),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Open item' });
    await user.type(within(dialog).getByLabelText('Item name'), 'Cake to order');
    for (const d of '1200') await user.click(within(dialog).getByRole('button', { name: d }));
    await user.click(within(dialog).getByRole('button', { name: 'Add to sale' }));
    expect(await screen.findByText('Cake to order')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText('TOTAL').closest('div')).toHaveTextContent('1,200.00'),
    );
  });

  it('closes the Paid screen by itself once Print is pressed', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    await user.click(
      within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
        name: /^Fish Bun/,
      }),
    );
    await user.click(
      within(screen.getByRole('navigation', { name: 'Actions' })).getByRole('button', {
        name: 'CASH',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Cash payment' });
    await user.click(within(dialog).getByRole('button', { name: /^Exact / }));
    const paid = await screen.findByRole('dialog', { name: 'Paid' });
    await user.click(within(paid).getByRole('button', { name: 'Print' }));

    // Sent to the printer, then on to Current Sales with no Close press.
    expect(await screen.findByText(/Sent to/)).toBeInTheDocument();
    expect(await onCurrentSales()).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cancels an unsaved sale after a confirm', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Sales' });
    const column = screen.getByRole('navigation', { name: 'Actions' });
    expect(within(column).queryByRole('button', { name: 'Clear Sale' })).not.toBeInTheDocument();

    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    await user.click(
      within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
        name: /^Fish Bun/,
      }),
    );
    // A new sale: Clear Sale (nothing saved, no PIN) and Hold; no Next Customer (A-341). Current
    // Sales stays, and asks first (A-360).
    expect(within(column).getByRole('button', { name: 'Current Sales' })).toBeInTheDocument();
    expect(within(column).queryByRole('button', { name: 'Next Customer' })).not.toBeInTheDocument();
    expect(within(column).getByRole('button', { name: /Hold/ })).toBeInTheDocument();
    await user.click(within(column).getByRole('button', { name: 'Clear Sale' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Clear this sale?' });
    await user.click(within(confirm).getByRole('button', { name: 'Clear Sale' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('region', { name: 'Current sale' })).toHaveTextContent('0 items');
    expect(within(column).getByRole('button', { name: 'Current Sales' })).toBeInTheDocument();
  });

  it('shows the picked customer on the column button and can go back to walk-in', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const column = await screen.findByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Customer' }));

    const dialog = await screen.findByRole('dialog', { name: 'Customer' });
    await user.type(within(dialog).getByLabelText('Phone number'), '0771234567');
    await user.click(await within(dialog).findByRole('button', { name: 'Select Nimal Perera' }));

    expect(
      await within(column).findByRole('button', { name: /^Customer\s*Nimal Perera/ }),
    ).toBeInTheDocument();
    await user.click(within(column).getByRole('button', { name: 'Remove customer Nimal Perera' }));
    expect(within(column).getByRole('button', { name: 'Customer' })).toBeInTheDocument();
  });

  it('opens a parent category on its first subcategory, with a chip for its own items (A-318)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Rice & Curry' }));

    // No "All" chip: the first subcategory (Fried Rice) is open.
    const items = screen.getByRole('region', { name: 'Items' });
    const chips = screen.getByRole('group', { name: 'Rice & Curry groups' });
    expect(within(chips).queryByRole('button', { name: 'All' })).not.toBeInTheDocument();
    expect(within(chips).getByRole('button', { name: 'Fried Rice' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(items).getByRole('button', { name: /^Egg Fried Rice/ })).toBeInTheDocument();
    expect(
      within(items).queryByRole('button', { name: /^Chicken Rice & Curry/ }),
    ).not.toBeInTheDocument();
    await user.click(within(chips).getByRole('button', { name: 'Biriyani' }));
    expect(within(items).getByRole('button', { name: /^Chicken Biriyani/ })).toBeInTheDocument();

    // Rice & Curry's own items are behind its own chip.
    await user.click(within(chips).getByRole('button', { name: 'Rice & Curry' }));
    expect(
      within(items).getByRole('button', { name: /^Chicken Rice & Curry/ }),
    ).toBeInTheDocument();
    expect(
      within(items).queryByRole('button', { name: /^Chicken Biriyani/ }),
    ).not.toBeInTheDocument();
  });

  it('sends a new sale to a table and frees the till without a second order', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    // Takeaway shows no Add to Table (A-336). Dine-in doesn't ask for a table yet (A-346):
    // Add to Table does, then saves, sends the KOT and frees the till in one go.
    const column = screen.getByRole('navigation', { name: 'Actions' });
    expect(within(column).queryByRole('button', { name: 'Add to Table' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
    const tables = await screen.findByRole('dialog');
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    // The new kitchen ticket prints at once, with no Print / Skip question (A-314, A-408).
    expect((await screen.findAllByText('1 kitchen ticket printed')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('dialog', { name: 'Print kitchen tickets?' })).toBeNull();

    // Send-to-kitchen then leave both save: the second save must update the first order.
    // The till then goes back to Current Sales.
    expect(await onCurrentSales()).toBeInTheDocument();
    const onT1 = db.get().orders.filter((o) => o.table?.id === 'tbl_T1' && o.status === 'OPEN');
    expect(onT1).toHaveLength(1);
  });

  it('prints the KOT at Add to Table, and again as a copy from Current Sales (A-408)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await seatAt(user, /^Table T1 ·/);
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
    await onCurrentSales();
    const order = db.get().orders.find((o) => o.table?.id === 'tbl_T1' && o.status === 'OPEN')!;
    const kot = db.get().kots.find((k) => k.orderId === order.id && k.kind === 'SEND')!;
    // Printed at Add to Table: the kitchen's ticket; the server counts it.
    expect(printedKots.has(kot.id)).toBe(true);
    await waitFor(() => expect(db.get().kots.find((k) => k.id === kot.id)!.printCount).toBe(1));

    await user.click(await screen.findByRole('button', { name: /^T1(?!\d)/ }));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: 'Print KOT' }));
    // A second print (a COPY), e.g. when the paper jammed.
    await waitFor(() => expect(db.get().kots.find((k) => k.id === kot.id)!.printCount).toBe(2));
  });

  it('adds parcel items on a dine-in bill; the order type bar only sets the whole sale (A-407)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await seatAt(user, /^Table T1 ·/);
    const bar = screen.getByRole('radiogroup', { name: 'Order type' });
    // Dine-in shows "Add items to" at once, Table picked. No switch on the lines.
    const addTo = screen.getByRole('radiogroup', { name: 'Add items to' });
    expect(within(addTo).getByRole('radio', { name: 'Table' })).toBeChecked();
    expect(within(addTo).getByRole('radio', { name: 'Parcel' })).not.toBeChecked();
    expect(screen.queryByRole('button', { name: /^Parcel: / })).toBeNull();

    // Parcel under "Add items to": the next items go in as parcels.
    await user.click(within(addTo).getByRole('radio', { name: 'Parcel' }));
    await user.click(within(items).getByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(within(items).getByRole('button', { name: /^Chicken Fried Rice/ }));
    const parcelLines = () =>
      Object.values(useCartStore.getState().carts)
        .filter((c) => c.lines.some((l) => l.serviceType === 'TAKEAWAY'))
        .flatMap((c) => c.lines.map((l) => [l.quantity, l.serviceType]));
    await waitFor(() =>
      expect(parcelLines()).toEqual([
        [1, undefined],
        [1, 'TAKEAWAY'],
        [1, 'TAKEAWAY'],
      ]),
    );
    // Each item says where it goes: TABLE or PARCEL.
    const bill = screen.getByRole('table');
    expect(within(bill).getAllByText('Parcel')).toHaveLength(2);
    expect(within(bill).getAllByText('Table')).toHaveLength(1);
    // Only one order type is ever on: the sale is still Dine-in.
    expect(within(bar).getByRole('radio', { name: /Dine-in/ })).toBeChecked();
    expect(within(bar).getByRole('radio', { name: /Takeaway/ })).not.toBeChecked();

    // "No, all takeaway": one tap on the bar makes the whole sale a takeaway.
    await user.click(within(bar).getByRole('radio', { name: /Takeaway/ }));
    expect(within(bar).getByRole('radio', { name: /Takeaway/ })).toBeChecked();
    expect(within(bar).getByRole('radio', { name: /Dine-in/ })).not.toBeChecked();
    expect(screen.queryByRole('radiogroup', { name: 'Add items to' })).toBeNull();
    // A takeaway sale has no tags: every item is takeaway.
    expect(within(screen.getByRole('table')).queryByText('Parcel')).toBeNull();
  });

  it('keeps CASH off for dine-in until the order goes to the kitchen (A-328)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
    await user.click(screen.getByRole('button', { name: 'Choose table' }));
    const tables = await screen.findByRole('dialog');
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const column = screen.getByRole('navigation', { name: 'Actions' });
    const cash = within(column).getByRole('button', { name: /CASH/ });
    // Looks disabled but still takes the tap, so a touch till can say why.
    expect(cash).toHaveAttribute('aria-disabled', 'true');
    expect(cash).toHaveTextContent('Add to Table first');
    await user.click(cash);
    expect(await screen.findByText(/press Add to Table to send the order/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Cash payment' })).not.toBeInTheDocument();
  });

  it('with a kitchen screen, Add to Table sends the KOT there and prints nothing (A-389)', async () => {
    await configure('classic', undefined, true);
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await seatAt(user, /^Table T1 ·/);
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Table' }));

    // Straight back to Current Sales: no "Print kitchen tickets?" step.
    expect(await onCurrentSales()).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: 'Print kitchen tickets?' }),
    ).not.toBeInTheDocument();
    const order = db.get().orders.find((o) => o.table?.id === 'tbl_T1' && o.status === 'OPEN')!;
    const kots = db.get().kots.filter((k) => k.orderId === order.id && k.kind === 'SEND');
    expect(kots).toHaveLength(1);
    expect(printedKots.has(kots[0]!.id)).toBe(false);
  });

  it('with a kitchen screen, a phone order holds and sends without printing its KOT (A-389)', async () => {
    await configure('classic', undefined, true);
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Phone Order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Phone order' });
    await user.type(within(dialog).getByLabelText('Phone'), '0779998887');
    await user.click(within(dialog).getByRole('button', { name: /Send to kitchen/ }));

    expect(await onCurrentSales()).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === '0779998887')!;
    expect(order.status).toBe('HELD');
    const kots = db.get().kots.filter((k) => k.orderId === order.id && k.kind === 'SEND');
    expect(kots).toHaveLength(1);
    expect(printedKots.has(kots[0]!.id)).toBe(false);
  });

  it('sends a phoned-in takeaway to the kitchen unpaid and holds it under its label (A-330)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Phone Order' }));

    const dialog = await screen.findByRole('dialog', { name: 'Phone order' });
    // Phone and name in their own boxes; the order is read back beside them (A-354).
    expect(within(dialog).getByRole('region', { name: 'Order' })).toHaveTextContent(
      /Egg Fried Rice/,
    );
    await user.type(within(dialog).getByLabelText('Phone'), '0771234567');
    expect(within(dialog).getByLabelText('Phone')).toHaveValue('0771234567');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    // One press: held, sent to the kitchen and its KOT printed, with no "Print kitchen tickets?" step.
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    expect(
      screen.queryByRole('dialog', { name: 'Print kitchen tickets?' }),
    ).not.toBeInTheDocument();

    // Unpaid and held (so it's on Current Sales), with its KOT already made.
    expect(await onCurrentSales()).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === '0771234567 · Ravi')!;
    expect(order.status).toBe('HELD');
    // Its tile shows the label and, under it, the order number (A-347).
    expect(await findTile(user, '0771234567 · Ravi')).toHaveTextContent(order.number);
    // The number typed with spaces finds it too.
    const search = screen.getByRole('searchbox', { name: /Search customer/ });
    await user.clear(search);
    await user.type(search, '077 123 4567');
    expect(await screen.findByRole('button', { name: /0771234567 · Ravi/ })).toHaveTextContent(
      order.number,
    );
    expect(order.payments).toHaveLength(0);
    const kots = db.get().kots.filter((k) => k.orderId === order.id && k.kind === 'SEND');
    expect(kots).toHaveLength(1);
    // …and already printed, so paying it later gives the bill only.
    expect(printedKots.has(kots[0]!.id)).toBe(true);
  });

  /** Takeaway with one kitchen item, then the Phone order dialog. */
  it('shows the discounts given, and removes one from the Discount box (A-369)', async () => {
    const user = userEvent.setup();
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    const bill = screen.getByRole('region', { name: 'Current sale' });
    const before = bill.textContent;

    // Give 10% off the bill: Next, then why + PIN in the same box (A-368).
    await user.click(screen.getByRole('button', { name: 'Discount' }));
    const box = await screen.findByRole('dialog', { name: 'Discount' });
    await user.click(within(box).getByRole('button', { name: '10%' }));
    await user.click(within(box).getByRole('button', { name: 'Next' }));
    await approveOnOneScreen(user, /^Discount −/);

    // The bill's Discount line opens the box, which lists it with Remove.
    await user.click(
      await screen.findByRole('button', { name: 'Discounts: see, remove or change' }),
    );
    const again = await screen.findByRole('dialog', { name: 'Discount' });
    expect(within(again).getByRole('heading', { name: 'On this sale' })).toBeInTheDocument();
    await user.click(within(again).getByRole('button', { name: 'Remove 10% discount' }));
    // Gone: no list, no Discount line, the bill as it was.
    await waitFor(() =>
      expect(within(again).queryByRole('heading', { name: 'On this sale' })).toBeNull(),
    );
    expect(
      screen.queryByRole('button', { name: 'Discounts: see, remove or change' }),
    ).not.toBeInTheDocument();
    expect(bill.textContent).toBe(before);
  });

  it('Tools → Reports: today so far and a tile per report, each opening it (A-370)', async () => {
    const user = userEvent.setup();
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const column = await screen.findByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Tools' }));
    await user.click(await screen.findByRole('button', { name: 'Reports' }));

    // This till's location only, named in the heading.
    const today = await screen.findByRole('region', { name: /^Today so far/ });
    expect(today).toHaveTextContent(/Today so far · \S/);
    for (const label of ['Total sales', 'Bills', 'Cash', 'Card', 'Refunds'])
      expect(within(today).getByText(label)).toBeInTheDocument();
    await waitFor(() => expect(today).toHaveTextContent(/LKR/));

    const sales = screen.getByRole('button', { name: /^Sales By day, hour and payment/ });
    expect(screen.getByRole('button', { name: /^Audit/ })).toBeInTheDocument();
    await user.click(sales);
    // The Sales report screen opens in its place.
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: /^Today so far/ })).not.toBeInTheDocument(),
    );
    expect((await screen.findAllByRole('heading', { name: /Sales/ })).length).toBeGreaterThan(0);
  });

  it('takes a stuck unpaid sale from Orders to the till, and lists it at Sign out (A-376, A-377)', async () => {
    const user = userEvent.setup();
    await configure('classic');
    // A takeaway saved and left open (as MAIN-000443 was): no table, nothing paid.
    useSessionStore.getState().setLocation('loc_01MAIN');
    const stuck = await api.orders.create({
      type: 'TAKEAWAY',
      lines: [{ productId: 'prd_01K01', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01', `/sales/orders/${stuck.id}`);

    // Signing out first lists what isn't paid, with a way to go and take the payment.
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Sign out of this till?' });
    expect(within(ask).getByRole('status')).toHaveTextContent(/not paid/);
    expect(ask).toHaveTextContent(stuck.number);
    expect(within(ask).getByRole('button', { name: 'Sign out anyway' })).toBeInTheDocument();
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));

    // Orders → Open on till: its bill opens on Current Sales, with Cash Pay and Cancel Order.
    await user.click(
      await screen.findByRole('button', { name: 'Open on till' }, { timeout: 3000 }),
    );
    const bill = await screen.findByRole('dialog', { name: new RegExp(stuck.number) });
    expect(within(bill).getByRole('button', { name: /Cash Pay/ })).toBeInTheDocument();
    expect(within(bill).getByRole('button', { name: /Cancel Order/ })).toBeInTheDocument();
  });

  async function openPhoneOrder(user: ReturnType<typeof userEvent.setup>) {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Phone Order' }));
    return screen.findByRole('dialog', { name: 'Phone order' });
  }

  it('finds the caller by phone and holds the order under their number (A-330)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText('Phone'), '0771234567');
    await user.click(await within(dialog).findByRole('button', { name: 'Select Nimal Perera' }));
    expect(within(dialog).getByText('Nimal Perera · 0771234567')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));

    expect(await onCurrentSales()).toBeInTheDocument();
    // Held under the number (what the caller gives at the counter); the customer is on the order.
    const order = db.get().orders.find((o) => o.holdLabel === '0771234567')!;
    expect(order.status).toBe('HELD');
    expect(order.customer?.id).toBe('cus_01');
  });

  it('keeps the number and name while the caller adds an item (A-375)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    // The button says Print KOT only, no amount.
    expect(within(dialog).getByRole('button', { name: /Print KOT/ })).not.toHaveTextContent('LKR');
    await user.type(within(dialog).getByLabelText('Phone'), '0779998877');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Kamal');

    // "Add something else": back to the items without losing what's typed.
    await user.click(within(dialog).getByRole('button', { name: 'Add more items' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Phone order' })).not.toBeInTheDocument(),
    );
    const items = screen.getByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Phone Order' }));
    const again = await screen.findByRole('dialog', { name: 'Phone order' });
    expect(within(again).getByLabelText('Phone')).toHaveValue('0779998877');
    expect(within(again).getByLabelText(/^Name/)).toHaveValue('Kamal');
    await user.click(within(again).getByRole('button', { name: /Print KOT/ }));
    expect(await onCurrentSales()).toBeInTheDocument();

    // The next phone order starts empty.
    const next = await openPhoneOrder(user);
    expect(within(next).getByLabelText('Phone')).toHaveValue('');
  });

  it('takes the number from the touch keypad', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    for (const digit of '07712345678') {
      await user.click(within(dialog).getByRole('button', { name: digit }));
    }
    await user.click(within(dialog).getByRole('button', { name: 'Back space' }));
    expect(within(dialog).getByLabelText('Phone')).toHaveValue('0771234567');
    await user.click(await within(dialog).findByRole('button', { name: 'Select Nimal Perera' }));
    expect(within(dialog).getByText('Nimal Perera · 0771234567')).toBeInTheDocument();
  });

  it('finds the caller by name too', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Nimal');
    await user.click(await within(dialog).findByRole('button', { name: 'Select Nimal Perera' }));
    expect(within(dialog).getByText('Nimal Perera · 0771234567')).toBeInTheDocument();
  });

  it('keeps an unknown number as the label, with saving the customer optional', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText('Phone'), '0785551234');
    expect(await within(dialog).findByText('No customer with 0785551234')).toBeInTheDocument();
    // Saving needs a name: without one the box is off, and the number alone is the label.
    expect(within(dialog).getByRole('checkbox', { name: /Save as new customer/ })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));

    expect(await onCurrentSales()).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === '0785551234')!;
    expect(order.status).toBe('HELD');
    expect(order.customer).toBeFalsy();
  });

  it('saves a new caller as a customer when a name is given (A-354)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText('Phone'), '0785551234');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Kasun');
    expect(
      await within(dialog).findByRole('checkbox', { name: /Save as new customer/ }),
    ).toBeChecked();
    // Enter sends it, like the button.
    await user.keyboard('{Enter}');

    expect(await onCurrentSales()).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === '0785551234')!;
    expect(order.customer?.name).toBe('Kasun');
    expect(db.get().customers.some((c) => c.name === 'Kasun')).toBe(true);
  });

  it('types the name on the ABC touch keyboard on a touch till (A-355)', async () => {
    // A wide touch screen with the setting on Auto.
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      ...real(query),
      matches: query.includes('coarse') || query.includes('min-width: 768px'),
    })) as typeof window.matchMedia;
    useUiStore.setState({ touchKeyboard: 'auto' });
    try {
      const user = userEvent.setup();
      const dialog = await openPhoneOrder(user);
      // The number pad first; tapping Name swaps it for the ABC keyboard.
      expect(within(dialog).getByRole('button', { name: '7' })).toBeInTheDocument();
      await user.click(within(dialog).getByLabelText(/^Name/));
      const keyboard = within(dialog).getByRole('group', { name: 'Keyboard' });
      for (const ch of 'ravi')
        await user.click(
          within(keyboard).getByRole('button', { name: new RegExp(`^${ch}$`, 'i') }),
        );
      // The first letter is a capital by itself.
      expect(within(dialog).getByLabelText(/^Name/)).toHaveValue('Ravi');
      await user.click(within(keyboard).getByRole('button', { name: /Done/ }));
      expect(within(dialog).getByRole('button', { name: '7' })).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
      expect(await onCurrentSales()).toBeInTheDocument();
      expect(db.get().orders.some((o) => o.holdLabel === 'Ravi')).toBe(true);
    } finally {
      window.matchMedia = real;
    }
  });

  it('offers Phone Order only for takeaway / delivery with something for the kitchen', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const column = await screen.findByRole('navigation', { name: 'Actions' });
    // Empty till: nothing to send.
    expect(
      within(column).queryByRole('button', { name: 'Add to Phone Order' }),
    ).not.toBeInTheDocument();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
    await user.click(screen.getByRole('button', { name: 'Choose table' }));
    const tables = await screen.findByRole('dialog');
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(
      within(column).queryByRole('button', { name: 'Add to Phone Order' }),
    ).not.toBeInTheDocument();
  });

  it('lets a pay-first location take dine-in payment straight away', async () => {
    await configure('classic');
    db.update((d) => {
      d.posSettings.find((s) => s.locationId === 'loc_01MAIN')!.kitchenBeforePay = false;
    });
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
    await user.click(screen.getByRole('button', { name: 'Choose table' }));
    const tables = await screen.findByRole('dialog');
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const column = screen.getByRole('navigation', { name: 'Actions' });
    const cash = within(column).getByRole('button', { name: /CASH/ });
    expect(cash).not.toHaveAttribute('aria-disabled');
    await user.click(cash);
    expect(await screen.findByRole('dialog', { name: 'Cash payment' })).toBeInTheDocument();
    // The KOT went to the kitchen and printed first; the customer pays for the final bill (A-408).
    const order = db.get().orders.find((o) => o.table?.id === 'tbl_T1' && o.status === 'OPEN')!;
    const kots = db.get().kots.filter((k) => k.orderId === order.id && k.kind === 'SEND');
    expect(kots).toHaveLength(1);
    expect(printedKots.has(kots[0]!.id)).toBe(true);
  });

  it('Close on a paid takeaway still prints its KOT, and Check Bills prints it again (A-408)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: /CASH/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Cash payment' });
    await user.click(within(dialog).getByRole('button', { name: /^Exact / }));
    const paid = await screen.findByRole('dialog', { name: 'Paid' });
    // No Bill only: every way out of a paid sale gets its KOT out.
    expect(within(paid).queryByRole('button', { name: 'Bill only' })).not.toBeInTheDocument();
    await user.click(
      within(paid)
        .getAllByRole('button', { name: 'Close' })
        .find((b) => b.textContent === 'Close')!,
    );

    expect((await screen.findAllByText('1 kitchen ticket printed')).length).toBeGreaterThan(0);
    expect(await onCurrentSales()).toBeInTheDocument();
    // Paying made the takeaway's ticket (the newest one).
    const kot = db.get().kots.at(-1)!;
    const order = db.get().orders.find((o) => o.id === kot.orderId)!;
    expect(order).toMatchObject({ type: 'TAKEAWAY', status: 'PAID' });
    expect(printedKots.has(kot.id)).toBe(true);
    await waitFor(() => expect(db.get().kots.find((k) => k.id === kot.id)!.printCount).toBe(1));

    // Later: Tools → Check Bills → KOT prints it again (a COPY).
    await user.click(screen.getByRole('button', { name: /Tools/ }));
    await user.click(await screen.findByRole('button', { name: /Check Bills/ }));
    const history = await screen.findByRole('dialog', { name: /sales/i });
    await user.click(
      await within(history).findByRole('button', {
        name: `Print the kitchen tickets of ${order.number}`,
      }),
    );
    await waitFor(() => expect(db.get().kots.find((k) => k.id === kot.id)!.printCount).toBe(2));
  });

  it('opens and prints a return receipt from Tools → Check Bills (A-420)', async () => {
    await configure('classic');
    useSessionStore.getState().setLocation('loc_01MAIN');
    const order = await api.orders.create({
      lines: [{ productId: 'prd_01K01', quantity: 2 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const paid = await api.orders.pay(order.id, { method: 'CARD' });
    const { verificationId } = await api.identity.verifyEmployee({
      pin: '2222',
      action: 'pos.return',
    });
    await api.orders.createReturn(order.id, {
      lines: [{ lineId: paid.lines[0]!.id, quantity: 1 }],
      refundMethod: 'ORIGINAL',
      verification: { verificationId, reasonCode: 'CUSTOMER_RETURNED' },
    });
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Tools/ }));
    await user.click(await screen.findByRole('button', { name: /Check Bills/ }));
    const history = await screen.findByRole('dialog', { name: /sales/i });
    await user.click(
      await within(history).findByRole('button', { name: 'Return receipt RTN-MAIN-000001' }),
    );
    const slip = await screen.findByRole('dialog', { name: 'Return receipt RTN-MAIN-000001' });
    expect(slip).toHaveTextContent(order.number);
    expect(slip).toHaveTextContent('Refund · Card');
    await user.click(within(slip).getByRole('button', { name: /Print/ }));
    await waitFor(() =>
      expect(
        db.get().auditLog.some((e) => e.entityLabel === 'RTN-MAIN-000001 receipt printed'),
      ).toBe(true),
    );
  });

  it('splits a table bill and merges a table on the classic bill (A-419)', async () => {
    await configure('classic');
    useSessionStore.getState().setLocation('loc_01MAIN');
    const table = (tableId: string, productId: string, quantity: number) =>
      api.orders.create({
        type: 'DINE_IN',
        tableId,
        lines: [{ productId, quantity }],
        adjustmentIds: [],
        status: 'OPEN',
      });
    const t4 = await table('tbl_T4', 'prd_01K01', 2);
    const t1 = await table('tbl_T1', 'prd_01S01', 1);
    for (const o of [t4, t1]) await api.orders.release(o.id);
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01', `/pos?order=${t4.id}`);
    const user = userEvent.setup();

    // Split one kottu off; stay on this bill.
    await user.click(await screen.findByRole('button', { name: 'Split bill' }));
    const split = await screen.findByRole('dialog', { name: `Split ${t4.number}` });
    await user.click(within(split).getByRole('button', { name: 'Increase Chicken Kottu' }));
    await user.click(within(split).getByRole('button', { name: 'Increase Chicken Kottu' }));
    // Not everything: the bill keeps at least one item.
    expect(within(split).getByText('This bill must keep at least one item.')).toBeInTheDocument();
    expect(within(split).getByRole('button', { name: 'Move 2 items' })).toBeDisabled();
    await user.click(within(split).getByRole('button', { name: 'Decrease Chicken Kottu' }));
    await user.click(within(split).getByRole('button', { name: 'Move 1 item' }));
    const done = await screen.findByRole('dialog', { name: /^New bill / });
    await user.click(within(done).getByRole('button', { name: `Stay on ${t4.number}` }));
    const onT4 = (await api.tables.list()).find((tb) => tb.name === 'T4')!;
    expect(onT4.orders).toHaveLength(2);
    expect((await api.orders.get(t4.id)).lines.map((l) => l.quantity)).toEqual([1]);

    // Merge T1's bill into this one (manager PIN + reason).
    await user.click(screen.getByRole('button', { name: 'Merge' }));
    const pick = await screen.findByRole('dialog', { name: 'Merge a table into T4' });
    await user.click(await within(pick).findByRole('button', { name: /^Table T1 · Occupied/ }));
    const verify = await screen.findByRole('dialog', { name: 'Employee verification' });
    for (const d of '2222') await user.click(within(verify).getByRole('button', { name: d }));
    const reason = await screen.findByRole('dialog', { name: 'Why merge T1 into T4?' });
    await user.click(within(reason).getByRole('radio', { name: 'Customer request' }));
    await user.click(within(reason).getByRole('button', { name: 'Confirm' }));
    expect((await screen.findAllByText('Merged T1 into T4')).length).toBeGreaterThan(0);
    expect((await api.orders.get(t4.id)).lines.map((l) => [l.code, l.quantity])).toEqual([
      ['K01', 1],
      ['S01', 1],
    ]);
    expect((await api.tables.list()).find((tb) => tb.name === 'T1')?.status).toBe('FREE');
  });

  it('pays a table from Current Sales and lands back on Current Sales', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    // Put a sale on T1 first: that lands on Current Sales with no bill until a tile is tapped.
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await seatAt(user, /^Table T1 ·/);
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
    const t1 = await screen.findByRole('button', { name: /^T1(?!\d)/ });
    expect(screen.queryByRole('complementary', { name: /^Bill for/ })).not.toBeInTheDocument();
    await user.click(t1);
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Cash Pay/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Cash payment' });
    await user.click(within(dialog).getByRole('button', { name: /^Exact / }));
    const paid = await screen.findByRole('dialog', { name: 'Paid' });
    await user.click(
      within(paid)
        .getAllByRole('button', { name: 'Close' })
        .find((b) => b.textContent === 'Close')!,
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await onCurrentSales()).toBeInTheDocument();
  });

  it('finds bills on Current Sales by search and by table', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    // Two tables with different food.
    await screen.findByRole('region', { name: 'Items' });
    for (const [category, item, table] of [
      ['Rice & Curry', /^Egg Fried Rice/, /^Table T1 ·/],
      ['Kottu', /^Cheese Kottu/, /^Table T2 ·/],
    ] as const) {
      if (!screen.queryByRole('region', { name: 'Items' }))
        await user.click(await nextCustomerButton());
      const rail = await screen.findByRole('navigation', { name: 'Categories' });
      await user.click(await within(rail).findByRole('button', { name: category }));
      const items = await screen.findByRole('region', { name: 'Items' });
      await user.click((await within(items).findAllByRole('button', { name: item }))[0]!);
      await seatAt(user, table);
      const column = screen.getByRole('navigation', { name: 'Actions' });
      await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
      await onCurrentSales();
    }
    const tile = (name: string) =>
      // Tile names run together ("T2MAIN-000002…"): the table name, not followed by a digit.
      screen.queryByRole('button', { name: new RegExp(`^${name}(?!\\d)`) });
    await waitFor(() => expect(tile('T2')).toBeInTheDocument());
    expect(tile('T1')).toBeInTheDocument();
    // Tables in name order, not newest first (A-350).
    expect(
      tile('T1')!.compareDocumentPosition(tile('T2')!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Search by an item on the bill.
    await user.type(screen.getByRole('searchbox', { name: /Search customer/ }), 'kottu');
    await waitFor(() => expect(tile('T1')).not.toBeInTheDocument());
    expect(tile('T2')).toBeInTheDocument();
    await user.clear(screen.getByRole('searchbox', { name: /Search customer/ }));

    // A table's exact name shows only that table (A-388; no separate Table filter).
    expect(screen.queryByRole('combobox', { name: 'Table' })).not.toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: /Search customer/ }), 't1');
    await waitFor(() => expect(tile('T2')).not.toBeInTheDocument());
    expect(tile('T1')).toBeInTheDocument();
  });

  /** A takeaway saved open (sent to the kitchen / payment never finished) and let go of. */
  async function leaveOpenTakeaway() {
    await configure('classic');
    const { accessToken } = await api.auth.login({
      email: 'manager@pilot.demo',
      password: 'demo1234',
    });
    useSessionStore.getState().signIn(accessToken);
    useSessionStore.getState().setLocation('loc_01MAIN');
    useSessionStore.getState().setDevice('dev_01');
    const product = db.get().products.find((p) => p.name === 'Egg Fried Rice')!;
    const order = await api.orders.create({
      type: 'TAKEAWAY',
      lines: [{ productId: product.id, quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await api.orders.release(order.id);
    return order;
  }

  /** From the sale screen to Current Sales. */
  async function toCurrentSales(user: ReturnType<typeof userEvent.setup>) {
    const column = await screen.findByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Current Sales' }));
  }

  it('lists an unpaid takeaway left open on Current Sales and takes its payment', async () => {
    const stuck = await leaveOpenTakeaway();
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    await toCurrentSales(user);
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${stuck.number}`) }));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    // The bill opens in a popup over the tiles, its kind tag beside the title (A-351).
    expect(within(screen.getByRole('dialog')).getByText('Not paid')).toBeInTheDocument();
    await user.click(within(bill).getByRole('button', { name: /Cash Pay/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Cash payment' });
    await user.click(within(dialog).getByRole('button', { name: /^Exact / }));
    await screen.findByRole('dialog', { name: 'Paid' });
    expect(db.get().orders.find((o) => o.id === stuck.id)!.status).toBe('PAID');
  });

  it('asks Pay now / Pay later before moving on from an unpaid open bill', async () => {
    const stuck = await leaveOpenTakeaway();
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    await toCurrentSales(user);
    // Continue it on the till, then come back to Current Sales without paying.
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${stuck.number}`) }));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Continue/ }));
    await toCurrentSales(user);

    await user.click(await nextCustomerButton());
    const ask = await screen.findByRole('alertdialog', { name: /is not paid/ });
    await user.click(within(ask).getByRole('button', { name: 'Pay later' }));
    // Still open and unpaid, and still on Current Sales for later.
    await screen.findByRole('region', { name: 'Items' });
    const order = db.get().orders.find((o) => o.id === stuck.id)!;
    expect(order.status).toBe('OPEN');
    expect(order.payments).toHaveLength(0);
    await toCurrentSales(user);
    expect(
      await screen.findByRole('button', { name: new RegExp(`^${stuck.number}`) }),
    ).toBeInTheDocument();
  });

  it('puts a held sale opened and left unchanged back on hold, keeping its wait time (A-332)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    await onCurrentSales();
    const heldAt = db.get().orders.find((o) => o.holdLabel === 'Ravi')!.heldAt;
    expect(heldAt).toBeTruthy();

    // Open it on the till, change nothing, come back and move on: no "not paid" question.
    await user.click(await findTile(user, 'Ravi'));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Continue/ }));
    await toCurrentSales(user);
    expect(screen.queryByText(/not paid yet/)).not.toBeInTheDocument();
    await user.click(await nextCustomerButton());
    await screen.findByRole('region', { name: 'Items' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await waitFor(() =>
      expect(db.get().orders.find((o) => o.holdLabel === 'Ravi')!.status).toBe('HELD'),
    );
    expect(db.get().orders.find((o) => o.holdLabel === 'Ravi')!.heldAt).toBe(heldAt);
  });

  /** A held phone order "Ravi" (Egg Fried Rice), opened again with one Cheese Kottu added. */
  async function addToHeldOrder(user: ReturnType<typeof userEvent.setup>) {
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    await user.click(await findTile(user, 'Ravi'));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Continue/ }));
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Kottu' }));
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click((await within(items).findAllByRole('button', { name: /^Cheese Kottu/ }))[0]!);
  }

  it('shows items added to a saved order apart, as not saved (A-333)', async () => {
    const user = userEvent.setup();
    await addToHeldOrder(user);
    const bill = screen.getByRole('region', { name: 'Current sale' });
    const table = within(bill).getByRole('table');
    const rows = within(table)
      .getAllByRole('row')
      .map((r) => r.textContent ?? '');
    const newAt = rows.findIndex((r) => /New · not saved/i.test(r));
    const savedAt = rows.findIndex((r) => /On the order · MAIN-/.test(r));
    expect(newAt).toBeGreaterThan(-1);
    expect(savedAt).toBeGreaterThan(newAt);
    expect(rows.findIndex((r) => r.startsWith('Cheese Kottu'))).toBe(newAt + 1);
    expect(rows.findIndex((r) => r.startsWith('Egg Fried Rice'))).toBeGreaterThan(savedAt);
    expect(within(bill).getByText('1 new item not saved')).toBeInTheDocument();
  });

  it('asks before leaving a saved order with new items; Clear Items keeps the order as it was (A-365)', async () => {
    const user = userEvent.setup();
    await addToHeldOrder(user);
    const column = screen.getByRole('navigation', { name: 'Actions' });
    // F1 still doesn't cancel the order.
    await user.keyboard('{F1}');
    expect(await screen.findByText('Save or clear the new items first.')).toBeInTheDocument();

    await user.click(within(column).getByRole('button', { name: 'Current Sales' }));
    const ask = await screen.findByRole('alertdialog', {
      name: /1 new item on MAIN-\d+ is not saved/,
    });
    // It names what isn't saved and saves with the order's own button.
    expect(within(ask).getByRole('status')).toHaveTextContent('Not saved');
    expect(ask).toHaveTextContent('Cheese Kottu × 1');
    expect(within(ask).getByRole('button', { name: 'Add to Phone Order' })).toBeInTheDocument();
    await user.click(within(ask).getByRole('button', { name: 'Stay' }));

    // Clear Items: only the new item goes, then on to Current Sales with the order as it was.
    await user.click(within(column).getByRole('button', { name: 'Current Sales' }));
    const again = await screen.findByRole('alertdialog', { name: /is not saved/ });
    await user.click(within(again).getByRole('button', { name: 'Clear Items' }));
    expect(await onCurrentSales()).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    expect(order.lines.filter((l) => l.quantity > 0).map((l) => l.name)).toEqual([
      'Egg Fried Rice',
    ]);
  });

  it('asks before leaving a new sale: Stay keeps it, Hold saves it (A-360)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    await user.click(
      within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
        name: /^Fish Bun/,
      }),
    );
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Current Sales' }));
    const ask = await screen.findByRole('alertdialog', {
      name: '1 item on this sale is not saved',
    });
    expect(within(ask).getByRole('button', { name: 'Clear Items' })).toBeInTheDocument();
    await user.click(within(ask).getByRole('button', { name: 'Stay' }));
    expect(screen.getByRole('region', { name: 'Current sale' })).toHaveTextContent('Fish Bun');

    // A bakery till saves with Hold: its label box, then on to Current Sales.
    await user.click(within(column).getByRole('button', { name: 'Current Sales' }));
    const again = await screen.findByRole('alertdialog', { name: /is not saved/ });
    await user.click(within(again).getByRole('button', { name: 'Hold' }));
    const hold = await screen.findByRole('dialog', { name: /Hold this sale/ });
    await user.click(within(hold).getByRole('button', { name: /Hold sale/ }));
    expect(await onCurrentSales()).toBeInTheDocument();
  });

  it('Clear New Items takes the bill back to what is on the order (A-337)', async () => {
    const user = userEvent.setup();
    await addToHeldOrder(user);
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Clear New Items' }));

    const bill = screen.getByRole('region', { name: 'Current sale' });
    expect(within(bill).queryByText('Cheese Kottu')).not.toBeInTheDocument();
    expect(within(bill).getByText('Egg Fried Rice')).toBeInTheDocument();
    expect(within(bill).queryByText(/not saved/i)).not.toBeInTheDocument();
    // Nothing left to save: New Sale and Current Sales are back, and the order is as it was.
    expect(within(column).getByRole('button', { name: 'Current Sales' })).toBeInTheDocument();
    expect(within(column).getByRole('button', { name: 'Next Customer' })).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    expect(order.lines.filter((l) => l.quantity > 0).map((l) => l.name)).toEqual([
      'Egg Fried Rice',
    ]);
  });

  it('offers Add to Table on a new sale but not on a saved takeaway (A-334)', async () => {
    const user = userEvent.setup();
    await addToHeldOrder(user);
    const column = screen.getByRole('navigation', { name: 'Actions' });
    // A saved takeaway with a new item: sent with Add to Phone Order, never moved to a table.
    expect(within(column).getByRole('button', { name: 'Add to Phone Order' })).toBeInTheDocument();
    expect(within(column).queryByRole('button', { name: 'Phone Order' })).not.toBeInTheDocument();
    expect(within(column).queryByRole('button', { name: 'Add to Table' })).not.toBeInTheDocument();
  });

  it('sends only the new items of a saved phone order in one press, keeping its name (A-335)', async () => {
    const user = userEvent.setup();
    await addToHeldOrder(user);
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    const kotsBefore = db.get().kots.filter((k) => k.orderId === order.id).length;
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Phone Order' }));
    // No name / phone box: straight back to Current Sales.
    expect(screen.queryByRole('dialog', { name: 'Phone order' })).not.toBeInTheDocument();
    await onCurrentSales();

    const saved = db.get().orders.find((o) => o.id === order.id)!;
    expect(saved.status).toBe('HELD');
    expect(saved.holdLabel).toBe('Ravi');
    const kots = db.get().kots.filter((k) => k.orderId === order.id);
    expect(kots).toHaveLength(kotsBefore + 1);
    // The new ticket has only the item added now.
    expect(kots.at(-1)!.items.map((i) => i.name)).toEqual(['Cheese Kottu']);
  });

  it('Next Customer puts an unchanged held order back on hold, without cancelling it (A-340)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    await user.click(await findTile(user, 'Ravi'));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Continue/ }));

    const column = await screen.findByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Next Customer' }));
    // No "already in the kitchen" question: the till is simply empty for the next customer.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Current sale' })).toHaveTextContent(
        /Tap a product/,
      ),
    );
    await waitFor(() =>
      expect(db.get().orders.find((o) => o.holdLabel === 'Ravi')!.status).toBe('HELD'),
    );
  });

  it('shows Short Bill and Next Customer on an unchanged table order, but no Hold (A-341)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await seatAt(user, /^Table T1 ·/);
    const column = screen.getByRole('navigation', { name: 'Actions' });
    // New dine-in sale: Add to Table, no Hold (the table is the hold).
    expect(within(column).queryByRole('button', { name: /Hold/ })).not.toBeInTheDocument();
    await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
    await user.click(await screen.findByRole('button', { name: /^T1(?!\d)/ }));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Continue/ }));

    const again = await screen.findByRole('navigation', { name: 'Actions' });
    await within(again).findByRole('button', { name: 'Short Bill' });
    for (const name of ['Next Customer', 'Current Sales', 'Cancel Sale']) {
      expect(within(again).getByRole('button', { name })).toBeInTheDocument();
    }
    for (const name of [/Hold/, 'Add to Table', 'Staff Meal', 'Clear Sale']) {
      expect(within(again).queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it("won't step a line below what the kitchen already has (A-343)", async () => {
    const user = userEvent.setup();
    await addToHeldOrder(user);
    const bill = screen.getByRole('region', { name: 'Current sale' });
    // Egg Fried Rice went to the kitchen with the phone order: + only.
    await user.click(within(bill).getByRole('button', { name: 'Egg Fried Rice' }));
    expect(within(bill).getByRole('button', { name: /Decrease Egg Fried Rice/i })).toBeDisabled();
    const plus = within(bill).getByRole('button', { name: /Increase Egg Fried Rice/i });
    expect(plus).toBeEnabled();
    await user.click(plus);
    // The added one isn't in the kitchen yet, so it can come off again.
    expect(within(bill).getByRole('button', { name: /Decrease Egg Fried Rice/i })).toBeEnabled();
  });

  it("Edit won't set a quantity below what the kitchen has (A-343)", async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    // A phone order of 2 Egg Fried Rice, opened again.
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    const bill = screen.getByRole('region', { name: 'Current sale' });
    await user.click(within(bill).getByRole('button', { name: /Increase Egg Fried Rice/i }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Phone Order' }));
    const phone = await screen.findByRole('dialog', { name: 'Phone order' });
    await user.type(within(phone).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(phone).getByRole('button', { name: /Print KOT/ }));
    await user.click(await findTile(user, 'Ravi'));
    const panel = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(panel).getByRole('button', { name: /Continue/ }));

    const again = await screen.findByRole('region', { name: 'Current sale' });
    await user.click(await within(again).findByRole('button', { name: 'Egg Fried Rice' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const edit = await screen.findByRole('dialog', { name: /Egg Fried Rice/ });
    expect(within(edit).getByText(/the kitchen already has 2/)).toBeInTheDocument();
    await user.keyboard('1');
    expect(within(edit).getByRole('button', { name: 'Set quantity' })).toBeDisabled();
    expect(within(edit).getByRole('alert')).toHaveTextContent(/At least 2/);
    await user.keyboard('{Backspace}3');
    expect(within(edit).getByRole('button', { name: 'Set quantity' })).toBeEnabled();
  });

  it('F2 follows the Hold button: not on a dine-in sale (A-341)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await seatAt(user, /^Table T1 ·/);
    await user.keyboard('{F2}');
    expect(screen.queryByRole('dialog', { name: /Hold this sale/ })).not.toBeInTheDocument();
    // Takeaway: F2 holds, like the button. One tap makes the whole sale a takeaway (A-407).
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    expect(screen.getByRole('radio', { name: /Takeaway/ })).toBeChecked();
    await user.keyboard('{F2}');
    expect(await screen.findByRole('dialog', { name: /Hold this sale/ })).toBeInTheDocument();
  });

  it('goes back to Current Sales once a saved order is cancelled (A-345)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    await user.click(await findTile(user, 'Ravi'));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Continue/ }));

    const column = await screen.findByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Cancel Sale' }));
    // Food the kitchen has → what happens to it, then PIN and reason.
    await approveOnOneScreen(user, /^Cancel MAIN-/, { food: /Not prepared yet/ });

    expect(await onCurrentSales()).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    expect(order.status).toBe('CANCELLED');
    // The kitchen hears about it: its CANCEL ticket prints at the till.
    await waitFor(() => {
      const cancel = db.get().kots.find((k) => k.orderId === order.id && k.kind === 'CANCEL');
      expect(cancel && printedKots.has(cancel.id)).toBe(true);
    });
  });

  it('says "removed" only once a saved item is really gone, not when the question is cancelled', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    await user.click(await findTile(user, 'Ravi'));
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Continue/ }));

    const sale = await screen.findByRole('region', { name: 'Current sale' });
    await user.click(await within(sale).findByText('Egg Fried Rice'));
    const remove = () => user.click(screen.getByRole('button', { name: 'Remove' }));

    // Cancelled at the kitchen question: nothing removed, no message.
    await remove();
    await screen.findByRole('dialog', { name: 'Remove Egg Fried Rice' });
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Remove Egg Fried Rice' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.queryByText('Egg Fried Rice removed')).not.toBeInTheDocument();
    expect(sale).toHaveTextContent('Egg Fried Rice');

    // Done all the way: then it says so.
    await remove();
    await approveOnOneScreen(user, 'Remove Egg Fried Rice', { food: /Not prepared yet/ });
    expect(await screen.findByText('Egg Fried Rice removed')).toBeInTheDocument();
    // No kitchen screen: the kitchen's CANCEL ticket prints at the till at once.
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    await waitFor(() => {
      const cancel = db.get().kots.find((k) => k.orderId === order.id && k.kind === 'CANCEL');
      expect(cancel && printedKots.has(cancel.id)).toBe(true);
    });
  });

  it('puts Check food ready?, then Call customer, on a phone order that waits long (A-372)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    const tile = await findTile(user, 'Ravi');
    // Just placed: the time is plain.
    expect(tile).not.toHaveTextContent(/Check food ready\?|Call customer/);

    // A phone order turns amber at 15 minutes and red at 30.
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    order.heldAt = ago(20);
    await queryClient.invalidateQueries();
    await waitFor(async () =>
      expect(await findTile(user, 'Ravi')).toHaveTextContent(/^Check food ready\? .*· 2\dm$/),
    );
    order.heldAt = ago(40);
    await queryClient.invalidateQueries();
    await waitFor(async () =>
      expect(await findTile(user, 'Ravi')).toHaveTextContent(/^Call customer .*· 4\dm$/),
    );
  });

  it('uses the wait times set in Business settings (A-390)', async () => {
    db.update((d) => {
      d.tenants.find((t) => t.id === 'ten_01PILOT')!.waitTimes = {
        ...DEFAULT_WAIT_TIMES,
        phone: { amber: 5, red: 10 },
      };
    });
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    await findTile(user, 'Ravi');
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    order.heldAt = new Date(Date.now() - 7 * 60_000).toISOString();
    await queryClient.invalidateQueries();
    await waitFor(async () =>
      expect(await findTile(user, 'Ravi')).toHaveTextContent(/^Check food ready\? /),
    );
  });

  it('with a kitchen screen, shows where the food is on the tile (A-390)', async () => {
    const user = userEvent.setup();
    await configure('classic', undefined, true);
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Phone Order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Phone order' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Send to kitchen/ }));

    await waitFor(async () => expect(await findTile(user, 'Ravi')).toHaveTextContent('In kitchen'));
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    const kot = db.get().kots.find((k) => k.orderId === order.id && k.kind === 'SEND')!;
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const refresh = () => queryClient.invalidateQueries();
    // 20 minutes since the order, food just sent: no "Check food ready?" guess, no strip.
    order.heldAt = ago(20);
    kot.status = 'PREPARING';
    await refresh();
    await waitFor(async () => {
      const tile = await findTile(user, 'Ravi');
      expect(tile).toHaveTextContent(/^Ravi.*Preparing/);
    });
    // Still cooking 30 minutes after it was sent: the kitchen is late, not the customer (A-391).
    kot.createdAt = ago(30);
    await refresh();
    await waitFor(async () =>
      expect(await findTile(user, 'Ravi')).toHaveTextContent(/^Chase kitchen Ravi/),
    );
    // Ready just now: Food ready, however long ago it was ordered.
    order.heldAt = ago(40);
    kot.status = 'READY';
    kot.readyAt = ago(1);
    await refresh();
    await waitFor(async () =>
      expect(await findTile(user, 'Ravi')).toHaveTextContent(/^Food ready Ravi/),
    );
    // Ready 25 minutes and nobody came: now call the customer.
    kot.readyAt = ago(25);
    await refresh();
    await waitFor(async () =>
      expect(await findTile(user, 'Ravi')).toHaveTextContent(/^Call customer Ravi/),
    );
  });

  it('with a kitchen screen, a phone order with nothing in the kitchen waits on its customer (A-393)', async () => {
    const user = userEvent.setup();
    await configure('classic', undefined, true);
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Phone Order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Phone order' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Send to kitchen/ }));
    await findTile(user, 'Ravi');

    // The food was handed over (ticket done) but the bill is still open, 25 minutes on.
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    db.get().kots.find((k) => k.orderId === order.id)!.status = 'COMPLETED';
    order.heldAt = new Date(Date.now() - 25 * 60_000).toISOString();
    await queryClient.invalidateQueries();
    await waitFor(async () => {
      const tile = await findTile(user, 'Ravi');
      expect(tile).toHaveTextContent(/^Call customer Ravi/);
      expect(tile).not.toHaveTextContent(/Held too long/);
    });
  });

  it('groups phone orders apart from plain held sales on Current Sales (A-348)', async () => {
    const user = userEvent.setup();
    // A phone order (sent to the kitchen)…
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    // …and a plain hold (nothing sent).
    await user.click(await nextCustomerButton());
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: /Hold/ }));
    const hold = await screen.findByRole('dialog');
    await user.type(within(hold).getByRole('textbox'), 'Kamal');
    await user.click(within(hold).getByRole('button', { name: /Hold sale/ }));
    await onCurrentSales();

    // All: one row per group, each with its own tiles and ‹ › (A-349).
    // One row per group, each with its own ‹ › (first page: ‹ off).
    for (const name of ['Phone orders', 'Held']) {
      const row = screen.getByRole('region', { name });
      expect(within(row).getByRole('button', { name: `Previous: ${name}` })).toBeDisabled();
    }
    // Which group each landed in: by its chip (older seeded orders come first, so search).
    // (The chips hide while a search leaves one group, so look them up each time.)
    const chips = () => screen.getByRole('group', { name: 'Current Sales' });
    await user.click(within(chips()).getByRole('button', { name: /Phone orders/ }));
    await user.type(screen.getByRole('searchbox', { name: /Search customer/ }), 'Ravi');
    expect(await screen.findByRole('button', { name: /^Ravi/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Kamal/ })).not.toBeInTheDocument();
    // Kamal is held, so the Held chip shows him but not Ravi.
    await user.clear(screen.getByRole('searchbox', { name: /Search customer/ }));
    await user.click(within(chips()).getByRole('button', { name: /^Held/ }));
    // Held only: no phone order on any of its pages.
    expect(screen.queryByRole('button', { name: /^Ravi/ })).not.toBeInTheDocument();
    expect(await findTile(user, 'Kamal')).toBeInTheDocument();
  });

  it('cancels an order straight from the bill popup (A-352)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    await user.click(await findTile(user, 'Ravi'));

    const popup = await screen.findByRole('dialog', { name: /Ravi/ });
    // Kitchen marks on its lines; Cash Pay has the focus, so Enter pays and never cancels.
    expect(within(popup).getByText('In kitchen')).toBeInTheDocument();
    expect(within(popup).getByRole('button', { name: /Cash Pay/ })).toHaveFocus();

    await user.click(within(popup).getByRole('button', { name: /Cancel Order/ }));
    // One screen (A-366): kitchen banner on top (A-363), food, why, then the PIN finishes it.
    const ask = await screen.findByRole('dialog', { name: /^Cancel MAIN-/ });
    expect(within(ask).getByRole('status')).toHaveTextContent(/already in the kitchen/);
    // The PIN pad waits until the choices are made.
    expect(within(ask).getByRole('button', { name: '2' })).toBeDisabled();
    expect(ask).toHaveTextContent('Choose what happens to the food and why first.');
    await approveOnOneScreen(user, /^Cancel MAIN-/, { food: /Not prepared yet/ });

    await waitFor(() =>
      expect(db.get().orders.find((o) => o.holdLabel === 'Ravi')!.status).toBe('CANCELLED'),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Ravi/ })).not.toBeInTheDocument(),
    );
  });

  it('an order with every item removed: Empty on Current Sales, asks on leaving, cancels without a PIN (A-384)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/^Name/), 'Ravi');
    await user.click(within(dialog).getByRole('button', { name: /Print KOT/ }));
    await onCurrentSales();
    // Every item removed (on another till), each with its own PIN.
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi')!;
    for (const line of order.lines) {
      const { verificationId } = await api.identity.verifyEmployee({
        pin: '2222',
        action: 'pos.item.remove',
      });
      await api.orders.cancelItem(order.id, line.id, {
        quantity: line.quantity,
        verification: { verificationId, reasonCode: 'CUSTOMER_CHANGED' },
        disposition: 'NOT_PREPARED',
      });
    }
    await queryClient.invalidateQueries();

    // Current Sales flags it, and its bill offers no Cash Pay.
    const tile = await findTile(user, 'Ravi');
    await waitFor(() => expect(tile).toHaveTextContent('Empty'));
    await user.click(tile);
    let popup = await screen.findByRole('dialog', { name: /Ravi/ });
    expect(within(popup).queryByRole('button', { name: /Cash Pay/ })).not.toBeInTheDocument();

    // Opened on the till and left: asked once. Keep Open leaves it as it is.
    await user.click(within(popup).getByRole('button', { name: /Continue/ }));
    await toCurrentSales(user);
    let ask = await screen.findByRole('alertdialog', { name: /MAIN-\d+ has no items/ });
    await user.click(within(ask).getByRole('button', { name: 'Keep Open' }));
    await onCurrentSales();
    expect(db.get().orders.find((o) => o.id === order.id)!.status).not.toBe('CANCELLED');

    // Again, and Cancel Order: no PIN screen, the order is cancelled.
    await user.click(await findTile(user, 'Ravi'));
    popup = await screen.findByRole('dialog', { name: /Ravi/ });
    await user.click(within(popup).getByRole('button', { name: /Continue/ }));
    await toCurrentSales(user);
    ask = await screen.findByRole('alertdialog', { name: /has no items/ });
    await user.click(within(ask).getByRole('button', { name: 'Cancel Order' }));
    await waitFor(() =>
      expect(db.get().orders.find((o) => o.id === order.id)!.status).toBe('CANCELLED'),
    );
    expect(db.get().orders.find((o) => o.id === order.id)!.cancellation?.reason.code).toBe(
      'ALL_ITEMS_REMOVED',
    );
    expect(await onCurrentSales()).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: /^Cancel MAIN-/ })).not.toBeInTheDocument();
  });

  it('treats an open order already in the kitchen as a phone order: no "not paid", back to Held (A-353)', async () => {
    // A phone order left open on the server (opened elsewhere and never put back).
    const stuck = await leaveOpenTakeaway();
    await api.orders.sendToKitchen(stuck.id);
    await api.orders.release(stuck.id);
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    await toCurrentSales(user);
    await user.click(await findTile(user, stuck.number));
    const popup = await screen.findByRole('dialog', { name: new RegExp(stuck.number) });
    await user.click(within(popup).getByRole('button', { name: /Continue/ }));
    const column = await screen.findByRole('navigation', { name: 'Actions' });

    // Nothing changed: Next Customer puts it back on hold, with no "not paid" question.
    await user.click(within(column).getByRole('button', { name: 'Next Customer' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(db.get().orders.find((o) => o.id === stuck.id)!.status).toBe('HELD'),
    );
  });

  it('shows New Sale on the Classic home, with no Home / Sales / Back column (A-357)', async () => {
    await configure('classic');
    const { accessToken } = await api.auth.login({
      email: 'owner@pilot.demo',
      password: 'demo1234',
    });
    useSessionStore.getState().signIn(accessToken);
    useSessionStore.getState().setLocation('loc_01MAIN');
    queryClient.clear();
    render(
      <AppProviders>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/'] })} />
      </AppProviders>,
    );
    expect(
      await screen.findByRole('button', { name: 'New Sale' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'POS' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Back$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Home$/ })).not.toBeInTheDocument();
    // Current Sales sits right after New Sale and opens it (A-362).
    const tiles = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(tiles.indexOf('Current Sales')).toBe(tiles.indexOf('New Sale') + 1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Current Sales' }));
    expect(await onCurrentSales()).toBeInTheDocument();
    // The home waits up to 5s for its first tile: more than the default test timeout leaves.
  }, 15_000);

  it("shows the till's table picker as names and states only (A-358)", async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    await screen.findByRole('region', { name: 'Items' });
    // A bill on T1, so the picker has an occupied table with an amount to leave out.
    const product = db.get().products.find((p) => p.name === 'Egg Fried Rice')!;
    await api.orders.create({
      type: 'DINE_IN',
      tableId: 'tbl_T1',
      lines: [{ productId: product.id, quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
    await user.click(screen.getByRole('button', { name: 'Choose table' }));
    const tables = await screen.findByRole('dialog', { name: 'Tables' });
    await within(tables).findAllByRole('button', { name: /^Table T1 ·/ });
    // An occupied table shows its name and state, but no amount, time or cashier.
    expect(within(tables).getAllByText('Occupied').length).toBeGreaterThan(0);
    expect(within(tables).queryByText(/LKR|Rs\./)).not.toBeInTheDocument();
    expect(within(tables).queryByText(/ ago/)).not.toBeInTheDocument();
  });

  it('shows "2 bills" on a shared table in the picker (A-359)', async () => {
    db.update((d) => {
      for (const t of d.tenants) t.sharedTables = true;
    });
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    await screen.findByRole('region', { name: 'Items' });
    const product = db.get().products.find((p) => p.name === 'Egg Fried Rice')!;
    for (let i = 0; i < 2; i++) {
      await api.orders.create({
        type: 'DINE_IN',
        tableId: 'tbl_T1',
        lines: [{ productId: product.id, quantity: 1 }],
        adjustmentIds: [],
        status: 'OPEN',
      });
    }
    await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
    await user.click(screen.getByRole('button', { name: 'Choose table' }));
    const tables = await screen.findByRole('dialog', { name: 'Tables' });
    const t1 = (await within(tables).findAllByRole('button', { name: /^Table T1 ·/ }))[0]!;
    expect(t1).toHaveTextContent('2 bills');
  });

  it('parks a sale and lands on Current Sales', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    await user.click(
      within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
        name: /^Fish Bun/,
      }),
    );
    await user.click(
      within(screen.getByRole('navigation', { name: 'Actions' })).getByRole('button', {
        name: /Hold/,
      }),
    );
    const hold = await screen.findByRole('dialog');
    await user.click(within(hold).getByRole('button', { name: /Park|Hold/ }));
    expect(await onCurrentSales()).toBeInTheDocument();
  });

  it('shows the product picture on its tile', async () => {
    db.update((d) => {
      const p = d.products.find((x) => x.name === 'Fish Bun')!;
      p.imageUrl = 'data:image/png;base64,iVBORw0KGgo=' as typeof p.imageUrl;
    });
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    const tile = within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
      name: /^Fish Bun/,
    });
    expect(tile.querySelector('img')).toHaveAttribute('src', expect.stringContaining('data:image'));
  });

  it('keeps the Modern screen on a till overridden to Modern', async () => {
    await configure('classic', { id: 'dev_04', mode: 'modern' });
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    expect(await screen.findByRole('tablist', { name: 'Categories' })).toBeInTheDocument();
    expect(screen.queryByText('TOTAL')).not.toBeInTheDocument();
  });
});
