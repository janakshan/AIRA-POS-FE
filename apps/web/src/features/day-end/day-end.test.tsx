import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/app/query-client';
import { routes } from '@/app/router';
import { api } from '@/lib/api';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';

type User = ReturnType<typeof userEvent.setup>;

async function signIn(email: string, deviceId: string | null = 'dev_01') {
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation('loc_01MAIN');
  useSessionStore.getState().setDevice(deviceId);
}

async function openAs(email: string, path: string, deviceId: string | null = 'dev_01') {
  await signIn(email, deviceId);
  queryClient.clear();
  render(
    <AppProviders>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </AppProviders>,
  );
  return userEvent.setup();
}

async function enterPin(user: User, pin: string) {
  const dialog = await screen.findByRole('dialog', { name: 'Employee verification' });
  for (const digit of pin) await user.click(within(dialog).getByRole('button', { name: digit }));
}

/** The X report dialog of this till's open shift shows its figures and prints. */
async function expectXReport(user: User) {
  const dialog = await screen.findByRole('dialog', { name: /^X report · SFT-/ }, { timeout: 5000 });
  const slip = await within(dialog).findByRole('article', { name: /^X report · SFT-/ });
  for (const label of ['Net sales', 'Expected cash', 'Opening float', 'Payments'])
    expect(within(slip).getByText(label)).toBeInTheDocument();
  expect(slip).toHaveTextContent('Shift still open: figures so far');
  await user.click(within(dialog).getByRole('button', { name: /Print/ }));
  expect((await screen.findAllByText('Sent to the printer')).length).toBeGreaterThan(0);
}

/** The open shift on the counter till, closed with its expected cash (as at the end of a day). */
async function closeCounterShift() {
  await signIn('cashier@pilot.demo');
  const shift = (await api.staff.cashShifts.current())!;
  await api.staff.cashShifts.close(shift.id, {
    pin: '3333',
    countedCash: shift.expectedCash.amount,
  });
}

describe('POS-013 X report (A-421)', () => {
  it('opens from the modern till', async () => {
    const user = await openAs('cashier@pilot.demo', '/pos');
    await user.click(await screen.findByRole('button', { name: 'X report' }, { timeout: 5000 }));
    await expectXReport(user);
  }, 20_000);

  it('opens from the classic Tools screen', async () => {
    await signIn('owner@pilot.demo');
    const business = await api.settings.business.get();
    const { currency: _, ...body } = business;
    await api.settings.business.save({ ...body, uiMode: 'classic', kitchenScreen: false });
    const user = await openAs('cashier@pilot.demo', '/pos/tools');
    await user.click(await screen.findByRole('button', { name: 'X report' }, { timeout: 5000 }));
    await expectXReport(user);
  }, 20_000);

  it('opens for the open shift and any past one on the Shifts page', async () => {
    const user = await openAs('manager@pilot.demo', '/staff/shifts?tab=drawer');
    const open = (await api.staff.cashShifts.current())!;
    // The open shift's card, then the same shift's row in the history.
    const buttons = await screen.findAllByRole('button', { name: /X report/ }, { timeout: 5000 });
    await user.click(buttons[0]!);
    await expectXReport(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: `X report of ${open.number}` }));
    expect(
      await screen.findByRole('dialog', { name: `X report · ${open.number}` }),
    ).toBeInTheDocument();
  }, 20_000);
});

describe('POS-014 day end (A-422)', () => {
  it('refuses while a shift is open and points to the Shifts page', async () => {
    const user = await openAs('manager@pilot.demo', '/sales/day-end');
    const tills = await screen.findByRole('region', { name: 'Tills' }, { timeout: 5000 });
    expect(await within(tills).findByText('Counter POS 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Close day/ }));
    // An ordinary close is a PIN only: its reason (DAY_END) goes without saying.
    await enterPin(user, '2222');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Close every shift first');
    expect(alert).toHaveTextContent(/SFT-\d+ \(Counter POS 1\)/);
    expect(within(alert).getByRole('link', { name: 'Go to shifts' })).toHaveAttribute(
      'href',
      '/staff/shifts?tab=drawer',
    );
  }, 20_000);

  it('waits for a till with sales to upload, then closes with a reason and prints the Z report', async () => {
    await closeCounterShift();
    db.update((d) => {
      d.tillUploads.dev_02 = { pendingRecords: 2, oldestPendingAt: null };
    });
    const user = await openAs('manager@pilot.demo', '/sales/day-end');
    const tills = await screen.findByRole('region', { name: 'Tills' }, { timeout: 5000 });
    expect(await within(tills).findByText('2 sales waiting')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Close day/ }));
    await enterPin(user, '2222');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Tills still have sales to upload');
    expect(alert).toHaveTextContent('Waiter Tablet 1: 2 sales waiting');

    await user.click(within(alert).getByRole('button', { name: 'Close anyway' }));
    await enterPin(user, '2222');
    const reason = await screen.findByRole('dialog', { name: 'Why close with tills waiting?' });
    await user.click(within(reason).getByRole('radio', { name: 'Till broken' }));
    await user.click(within(reason).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText('The day is closed')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getAllByText('Closed with tills waiting').length).toBeGreaterThan(0),
    );
    const z = screen.getByRole('article', { name: /^DAY END \(Z\) REPORT/ });
    expect(z).toHaveTextContent('Approved by Suresh Kumar: Till broken');
    await user.click(screen.getByRole('button', { name: /Print day-end report/ }));
    expect(screen.queryByRole('button', { name: /Close day/ })).not.toBeInTheDocument();
  }, 30_000);

  it('is for managers: a cashier gets the access-denied state', async () => {
    await openAs('cashier@pilot.demo', '/sales/day-end');
    expect(await screen.findByText('Access denied', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close day/ })).not.toBeInTheDocument();
  }, 20_000);
});
