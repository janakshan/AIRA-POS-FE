import type { UiMode } from '@rbp/types';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/app/query-client';
import { routes } from '@/app/router';
import { printedKots } from '@/features/kitchen/lib/printed-kots';
import { useUiModeOverride } from '@/features/ui-mode/ui-mode-store';
import { api } from '@/lib/api';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';
import { useUiStore } from '@/stores/ui-store';
import { allowRepeatTaps } from '@/test/quick-pad';

/** As the owner: set the shop's screen style and (optionally) one till's override. */
async function configure(shop: UiMode, till?: { id: string; mode: UiMode | null }) {
  const { accessToken } = await api.auth.login({ email: 'owner@pilot.demo', password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  const business = await api.settings.business.get();
  const { currency: _, ...body } = business;
  await api.settings.business.save({ ...body, uiMode: shop });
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

async function openPos(email: string, locationId: string, deviceId: string | null) {
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation(locationId);
  useSessionStore.getState().setDevice(deviceId);
  queryClient.clear();
  render(
    <AppProviders>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/pos'] })} />
    </AppProviders>,
  );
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
    for (const name of ['New Sale', 'Tools', 'Current Sales', 'Cancel Sale', 'CASH']) {
      expect(within(column).getByRole('button', { name: new RegExp(name) })).toBeInTheDocument();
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
    const rows = within(bill).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent(/Fish Bun\s*2/);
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
    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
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
    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cancels an unsaved sale after a confirm', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01BAKERY', 'dev_04');
    const user = userEvent.setup();
    const cancel = await screen.findByRole('button', { name: 'Cancel Sale' });
    expect(cancel).toBeDisabled();

    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Short Eats' }));
    await user.click(
      within(screen.getByRole('region', { name: 'Items' })).getByRole('button', {
        name: /^Fish Bun/,
      }),
    );
    await user.click(cancel);
    const confirm = await screen.findByRole('alertdialog', { name: 'Clear this sale?' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel Sale' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('region', { name: 'Current sale' })).toHaveTextContent('0 items');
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
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
    const tables = await screen.findByRole('dialog');
    // One press: picking the table saves the order, sends the KOT and frees the till.
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    // The new kitchen ticket is offered for printing first (A-314).
    const prompt = await screen.findByRole('dialog', { name: 'Print kitchen tickets?' });
    expect(within(prompt).getByText(/new ticket for T1/)).toBeInTheDocument();
    await user.click(within(prompt).getByRole('button', { name: 'Print KOT' }));

    // Send-to-kitchen then leave both save: the second save must update the first order.
    // The till then goes back to Current Sales.
    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
    const onT1 = db.get().orders.filter((o) => o.table?.id === 'tbl_T1' && o.status === 'OPEN');
    expect(onT1).toHaveLength(1);
  });

  it('keeps CASH off for dine-in until the order goes to the kitchen (A-328)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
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

  it('sends a phoned-in takeaway to the kitchen unpaid and holds it under its label (A-330)', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Phone Order' }));

    const dialog = await screen.findByRole('dialog', { name: 'Phone order' });
    await user.type(within(dialog).getByRole('textbox'), 'Ravi 0771234567');
    // One press: held, sent to the kitchen and its KOT printed, with no "Print kitchen tickets?" step.
    await user.click(within(dialog).getByRole('button', { name: 'Confirm Order' }));
    expect(
      screen.queryByRole('dialog', { name: 'Print kitchen tickets?' }),
    ).not.toBeInTheDocument();

    // Unpaid and held (so it's on Current Sales), with its KOT already made.
    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === 'Ravi 0771234567')!;
    expect(order.status).toBe('HELD');
    expect(order.payments).toHaveLength(0);
    const kots = db.get().kots.filter((k) => k.orderId === order.id && k.kind === 'SEND');
    expect(kots).toHaveLength(1);
    // …and already printed, so paying it later gives the bill only.
    expect(printedKots.has(kots[0]!.id)).toBe(true);
  });

  /** Takeaway with one kitchen item, then the Phone order dialog. */
  async function openPhoneOrder(user: ReturnType<typeof userEvent.setup>) {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Takeaway/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Phone Order' }));
    return screen.findByRole('dialog', { name: 'Phone order' });
  }

  it('finds the caller by phone and holds the order under their number (A-330)', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/Customer name or phone/), '0771234567');
    await user.click(await within(dialog).findByRole('button', { name: 'Select Nimal Perera' }));
    expect(within(dialog).getByText('Nimal Perera · 077 123 4567')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Confirm Order' }));

    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
    // Held under the number (what the caller gives at the counter); the customer is on the order.
    const order = db.get().orders.find((o) => o.holdLabel === '077 123 4567')!;
    expect(order.status).toBe('HELD');
    expect(order.customer?.id).toBe('cus_01');
  });

  it('finds the caller by name too', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/Customer name or phone/), 'Nimal');
    await user.click(await within(dialog).findByRole('button', { name: 'Select Nimal Perera' }));
    expect(within(dialog).getByText('Nimal Perera · 077 123 4567')).toBeInTheDocument();
  });

  it('keeps an unknown number as the label, with saving the customer optional', async () => {
    const user = userEvent.setup();
    const dialog = await openPhoneOrder(user);
    await user.type(within(dialog).getByLabelText(/Customer name or phone/), '0785551234');
    expect(await within(dialog).findByText('No customer with 078 555 1234')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: /Save as new customer/ }),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Confirm Order' }));

    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
    const order = db.get().orders.find((o) => o.holdLabel === '0785551234')!;
    expect(order.status).toBe('HELD');
    expect(order.customer).toBeFalsy();
  });

  it('offers Phone Order only for takeaway / delivery with something for the kitchen', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const column = await screen.findByRole('navigation', { name: 'Actions' });
    // Empty till: nothing to send.
    expect(within(column).queryByRole('button', { name: 'Phone Order' })).not.toBeInTheDocument();
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    await user.click(screen.getByRole('radio', { name: /Dine-in/ }));
    const tables = await screen.findByRole('dialog');
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(column).queryByRole('button', { name: 'Phone Order' })).not.toBeInTheDocument();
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
    const tables = await screen.findByRole('dialog');
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const column = screen.getByRole('navigation', { name: 'Actions' });
    const cash = within(column).getByRole('button', { name: /CASH/ });
    expect(cash).not.toHaveAttribute('aria-disabled');
    await user.click(cash);
    expect(await screen.findByRole('dialog', { name: 'Cash payment' })).toBeInTheDocument();
  });

  it('pays a table from Current Sales and lands back on Current Sales', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    // Put a sale on T1 first: that lands on Current Sales with no bill until a tile is tapped.
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
    const tables = await screen.findByRole('dialog');
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    await skipKotPrompt(user);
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
    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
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
        await user.click(await screen.findByRole('button', { name: /Next Customer/ }));
      const rail = await screen.findByRole('navigation', { name: 'Categories' });
      await user.click(await within(rail).findByRole('button', { name: category }));
      const items = await screen.findByRole('region', { name: 'Items' });
      await user.click((await within(items).findAllByRole('button', { name: item }))[0]!);
      const column = screen.getByRole('navigation', { name: 'Actions' });
      await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
      const tables = await screen.findByRole('dialog');
      await user.click(within(tables).getAllByRole('button', { name: table })[0]!);
      await skipKotPrompt(user);
      await screen.findByRole('button', { name: /Next Customer/ });
    }
    const tile = (name: string) =>
      // Tile names run together ("T2MAIN-000002…"): the table name, not followed by a digit.
      screen.queryByRole('button', { name: new RegExp(`^${name}(?!\\d)`) });
    await waitFor(() => expect(tile('T2')).toBeInTheDocument());
    expect(tile('T1')).toBeInTheDocument();

    // Search by an item on the bill.
    await user.type(screen.getByRole('searchbox', { name: /Search customer/ }), 'kottu');
    await waitFor(() => expect(tile('T1')).not.toBeInTheDocument());
    expect(tile('T2')).toBeInTheDocument();
    await user.clear(screen.getByRole('searchbox', { name: /Search customer/ }));

    // Filter by table.
    await user.click(screen.getByRole('combobox', { name: 'Table' }));
    await user.click(await screen.findByRole('option', { name: 'T1' }));
    await waitFor(() => expect(tile('T2')).not.toBeInTheDocument());
    expect(tile('T1')).toBeInTheDocument();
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
    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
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

/** Add to Table asks whether to print the new kitchen tickets (A-314): skip it. */
async function skipKotPrompt(user: ReturnType<typeof userEvent.setup>) {
  const prompt = await screen.findByRole('dialog', { name: 'Print kitchen tickets?' });
  await user.click(within(prompt).getByRole('button', { name: 'Skip' }));
}
