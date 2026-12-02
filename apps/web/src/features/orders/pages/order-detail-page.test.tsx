import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/app/query-client';
import { routes } from '@/app/router';
import { api } from '@/lib/api';
import { useSessionStore } from '@/stores/session-store';

async function signIn(email: string) {
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation('loc_01MAIN');
  useSessionStore.getState().setDevice('dev_01');
}

function open(path: string) {
  queryClient.clear();
  render(
    <AppProviders>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </AppProviders>,
  );
}

/** A dine-in sale whose Chicken Kottu went to the kitchen and was then removed as "not prepared". */
async function saleWithRemovedFood() {
  await signIn('waiter@pilot.demo');
  const order = await api.orders.create({
    lines: [{ productId: 'prd_01K01', quantity: 2 }],
    adjustmentIds: [],
    status: 'OPEN',
    type: 'DINE_IN',
    tableId: 'tbl_T4',
  });
  const { order: sent } = await api.orders.sendToKitchen(order.id);
  const { verificationId } = await api.identity.verifyEmployee({
    pin: '2222',
    action: 'pos.item.quantity.decrease',
  });
  await api.orders.cancelItem(order.id, sent.lines[0]!.id, {
    quantity: 1,
    disposition: 'NOT_PREPARED',
    verification: { verificationId, reasonCode: 'CUSTOMER_CHANGED' },
  });
  return order;
}

describe('SAL-001 removed food (A-403)', () => {
  it('shows what happened to removed food and lets a kitchen manager change it', async () => {
    const order = await saleWithRemovedFood();
    await signIn('owner@pilot.demo');
    open(`/sales/orders/${order.id}`);
    const user = userEvent.setup();

    const heading = await screen.findByText('Taken back from the kitchen', {}, { timeout: 5000 });
    const section = heading.closest('div')!;
    expect(within(section).getByText('1 × Chicken Kottu')).toBeInTheDocument();
    expect(within(section).getByText('Not prepared yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change what happened to Chicken Kottu' }));
    const dialog = await screen.findByRole('dialog', {
      name: /What happened to 1 × Chicken Kottu/,
    });
    await user.click(within(dialog).getByRole('radio', { name: /Wastage/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Wastage')).toBeInTheDocument();
    const [ticket] = (await api.kots.list({ orderId: order.id, includeCompleted: true })).filter(
      (k) => k.kind === 'CANCEL',
    );
    expect(ticket!.items[0]).toMatchObject({ disposition: 'WASTAGE' });
  }, 15_000);

  it('shows the food but no Change for people without kot.manage', async () => {
    const order = await saleWithRemovedFood();
    // Waiters see kitchen tickets but don't manage them.
    await signIn('waiter@pilot.demo');
    open(`/sales/orders/${order.id}`);
    expect(await screen.findByText('1 × Chicken Kottu', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText('Not prepared yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Change what happened/ })).toBeNull();
  }, 15_000);

  it('shows nothing extra to people who can’t see kitchen tickets', async () => {
    const order = await saleWithRemovedFood();
    await signIn('cashier@pilot.demo');
    open(`/sales/orders/${order.id}`);
    expect(await screen.findByText('1 cancelled', {}, { timeout: 5000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Taken back from the kitchen')).toBeNull());
  }, 15_000);
});
