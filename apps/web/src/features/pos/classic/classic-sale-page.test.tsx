import type { UiMode } from '@rbp/types';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/app/query-client';
import { routes } from '@/app/router';
import { useUiModeOverride } from '@/features/ui-mode/ui-mode-store';
import { api } from '@/lib/api';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';
import { useUiStore } from '@/stores/ui-store';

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

  it('adds one per tap, newest on top', async () => {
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
    await user.click(within(dialog).getByRole('button', { name: 'Exact' }));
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

  it('opens a parent category with all its subcategories’ items, and chips narrow it', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    const rail = await screen.findByRole('navigation', { name: 'Categories' });
    await user.click(await within(rail).findByRole('button', { name: 'Rice & Curry' }));

    // No drilling in: Rice & Curry's own items and Biriyani's share the grid.
    const items = screen.getByRole('region', { name: 'Items' });
    expect(
      within(items).getByRole('button', { name: /^Chicken Rice & Curry/ }),
    ).toBeInTheDocument();
    const chips = screen.getByRole('group', { name: 'Rice & Curry groups' });
    expect(within(chips).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(within(chips).getByRole('button', { name: 'Biriyani' }));
    expect(within(items).getByRole('button', { name: /^Chicken Biriyani/ })).toBeInTheDocument();
    expect(
      within(items).queryByRole('button', { name: /^Chicken Rice & Curry/ }),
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

    // Send-to-kitchen then leave both save: the second save must update the first order.
    // The till then goes back to Current Sales.
    expect(await screen.findByRole('button', { name: /Next Customer/ })).toBeInTheDocument();
    const onT1 = db.get().orders.filter((o) => o.table?.id === 'tbl_T1' && o.status === 'OPEN');
    expect(onT1).toHaveLength(1);
  });

  it('pays a table from Current Sales and lands back on Current Sales', async () => {
    await configure('classic');
    await openPos('manager@pilot.demo', 'loc_01MAIN', 'dev_01');
    const user = userEvent.setup();
    // Put a sale on T1 first: that lands on Current Sales with its bill open.
    const items = await screen.findByRole('region', { name: 'Items' });
    await user.click(await within(items).findByRole('button', { name: /^Egg Fried Rice/ }));
    const column = screen.getByRole('navigation', { name: 'Actions' });
    await user.click(within(column).getByRole('button', { name: 'Add to Table' }));
    const tables = await screen.findByRole('dialog');
    await user.click(within(tables).getAllByRole('button', { name: /^Table T1 ·/ })[0]!);
    const bill = await screen.findByRole('complementary', { name: /^Bill for/ });
    await user.click(within(bill).getByRole('button', { name: /Cash Pay/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Cash payment' });
    await user.click(within(dialog).getByRole('button', { name: 'Exact' }));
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
        name: /Park/,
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
