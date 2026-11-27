import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/app/query-client';
import { routes } from '@/app/router';
import { api } from '@/lib/api';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';
import { useAdminKey } from '../lib/admin-key';

function open(path: string) {
  queryClient.clear();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router, user: userEvent.setup() };
}

const wait = { timeout: 5000 };

afterEach(() => useAdminKey.getState().lock());

describe('ADM platform admin', () => {
  it('asks for the admin key and rejects a wrong one', async () => {
    const { user } = open('/admin');
    await user.click(await screen.findByRole('tab', { name: 'Admin key' }, wait));
    const key = await screen.findByLabelText('Admin key', { selector: 'input' }, wait);
    await user.type(key, 'wrong');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('That admin key was not accepted.')).toBeInTheDocument();
    expect(useAdminKey.getState().key).toBeNull();

    await user.clear(key);
    await user.type(key, 'demo-admin');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(
      await screen.findByText('Platform overview', { selector: 'h1' }, wait),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Pilot Foods & Bakery').length).toBeGreaterThan(0);
  }, 15_000);

  it('creates a tenant through the wizard and shows the one-time credentials', async () => {
    useAdminKey.getState().setKey('demo-admin');
    const { user, router } = open('/admin/tenants/new');

    // Step 1: the required fields block Next.
    await user.click(await screen.findByRole('button', { name: /Next/ }, wait));
    expect(await screen.findByText('Business name is required')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Business name'), 'Vinmeen');
    await user.type(screen.getByLabelText('Logo text'), 'VIN');
    await user.click(screen.getByRole('button', { name: /Next/ }));

    // Step 2 keeps the restaurant preset.
    expect(await screen.findByText('Restaurant POS')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Next/ }));

    await user.type(await screen.findByLabelText('Location name'), 'Main Restaurant');
    await user.click(screen.getByRole('button', { name: /Next/ }));

    await user.type(await screen.findByLabelText('Owner name'), 'Vageesan K');
    await user.type(screen.getByLabelText('Email (login)'), 'owner@vinmeen.lk');
    await user.type(screen.getByLabelText('Approval PIN'), '1234');
    await user.click(screen.getByRole('button', { name: /Next/ }));

    await screen.findByText('Devices');
    await user.click(screen.getByRole('button', { name: /Next/ }));

    await user.click(await screen.findByRole('button', { name: 'Validate (dry run)' }));
    expect(await screen.findByText('Dry run passed', undefined, wait)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Create tenant/ }));
    expect(await screen.findByText('Vinmeen is ready', undefined, wait)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/tenants/new/done');
    expect(screen.getByText('Shown once — save these now')).toBeInTheDocument();
    expect(screen.getByText('POS Terminal 1 (pos terminal)')).toBeInTheDocument();
    expect(screen.getAllByText(/^\d{6}$/)).toHaveLength(1);
    expect(screen.getByText(/^rbp-/)).toBeInTheDocument();
  }, 30_000);

  it('sends the operator to the step the server rejected', async () => {
    useAdminKey.getState().setKey('demo-admin');
    const { user } = open('/admin/tenants/new');
    await user.type(await screen.findByLabelText('Business name', undefined, wait), 'Copy');
    await user.type(screen.getByLabelText('Tenant code'), 'T001');
    await user.type(screen.getByLabelText('Logo text'), 'CP');
    await user.click(screen.getByRole('button', { name: /Owner/ }));
    await user.type(await screen.findByLabelText('Owner name'), 'X');
    await user.type(screen.getByLabelText('Email (login)'), 'x@copy.lk');
    await user.type(screen.getByLabelText('Approval PIN'), '9999');
    await user.click(screen.getByRole('button', { name: /First location/ }));
    await user.type(await screen.findByLabelText('Location name'), 'Main');
    await user.click(screen.getByRole('button', { name: /Review/ }));
    await user.click(await screen.findByRole('button', { name: 'Validate (dry run)' }));
    expect(await screen.findByText('T001 is already used', undefined, wait)).toBeInTheDocument();
    expect(screen.getByLabelText('Tenant code')).toBeInTheDocument();
  }, 30_000);
});

describe('ADM-005 overview and ADM-004 tenant detail', () => {
  it('shows KPIs and the trial ending soon', async () => {
    useAdminKey.getState().setKey('demo-admin');
    open('/admin');
    expect(
      await screen.findByText('Platform overview', { selector: 'h1' }, wait),
    ).toBeInTheDocument();
    expect(screen.getByText('Trials ending within 14 days')).toBeInTheDocument();
    expect(await screen.findByText('5d left')).toBeInTheDocument();
    expect(await screen.findByText(/· Created Demo Grocery$/, undefined, wait)).toBeInTheDocument();
  }, 15_000);

  it('suspends a tenant with a reason; its owner can no longer sign in', async () => {
    useAdminKey.getState().setKey('demo-admin');
    const { user } = open('/admin/tenants/ten_02GROCERY');
    await user.click(await screen.findByRole('button', { name: /Suspend/ }, wait));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    expect(await within(dialog).findByText('Say why the tenant is suspended')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Reason'), 'Unpaid invoice');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    expect(
      await screen.findByText(/Suspended: Unpaid invoice/, undefined, wait),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(await screen.findByText('Suspended Demo Grocery', undefined, wait)).toBeInTheDocument();
    await expect(
      api.auth.login({ email: 'owner@grocery.demo', password: 'demo1234' }),
    ).rejects.toMatchObject({ details: { reason: 'TENANT_SUSPENDED' } });
  }, 20_000);

  it('refuses a limit below usage and resets the owner password', async () => {
    useAdminKey.getState().setKey('demo-admin');
    const { user } = open('/admin/tenants/ten_01PILOT?tab=plan');
    const max = await screen.findByLabelText('Max locations', undefined, wait);
    await user.clear(max);
    await user.type(max, '1');
    await user.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(
      await screen.findByText(/already uses 4 locations/, undefined, wait),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Users' }));
    await user.click(await screen.findByRole('button', { name: 'Actions for Fathima Rizvi' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Reset PIN' }));
    await user.click(await screen.findByRole('button', { name: 'Reset PIN' }));
    expect(
      (await screen.findAllByText('New PIN for Fathima Rizvi', undefined, wait)).length,
    ).toBeGreaterThan(0);
    const pin = screen.getByText(/^\d{4}$/).textContent!;
    expect(db.get().employees.find((e) => e.id === 'emp_03')?.pin).toBe(pin);
  }, 20_000);
});

describe('ADM-006 roles in the console', () => {
  it('a support admin signs in and sees no suspend or admins page', async () => {
    const { user } = open('/admin');
    await user.type(await screen.findByLabelText('Email', undefined, wait), 'support@rbp.demo');
    await user.type(screen.getByLabelText('Password'), 'demo1234');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Sam Support', undefined, wait)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admins' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Tenants' }));
    await user.click(await screen.findByRole('link', { name: 'Demo Grocery' }, wait));
    expect(await screen.findByRole('tab', { name: 'Users' }, wait)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Suspend/ })).not.toBeInTheDocument();
  }, 20_000);
});

describe('ADM-007 announcements', () => {
  it('sends a warning that shows as a banner in the tenant app', async () => {
    useAdminKey.getState().setKey('demo-admin');
    const { user } = open('/admin/announcements');
    await user.type(await screen.findByLabelText('Title', undefined, wait), 'Maintenance tonight');
    await user.type(screen.getByLabelText('Message'), 'Offline from 2 to 3 am.');
    await user.click(screen.getByRole('radio', { name: 'Warning' }));
    await user.click(screen.getByRole('button', { name: /Send/ }));
    expect(await screen.findByText('Showing', undefined, wait)).toBeInTheDocument();
    cleanup();

    const { accessToken } = await api.auth.login({
      email: 'owner@pilot.demo',
      password: 'demo1234',
    });
    useSessionStore.getState().signIn(accessToken);
    useSessionStore.getState().setLocation('loc_01MAIN');
    open('/');
    expect(await screen.findByRole('alert', undefined, wait)).toHaveTextContent(
      'Maintenance tonight',
    );
  }, 20_000);
});

describe('ADM-008 billing', () => {
  it('records a payment for the overdue invoice', async () => {
    useAdminKey.getState().setKey('demo-admin');
    const { user } = open('/admin/billing');
    expect(await screen.findByText('INV-0004', undefined, wait)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Record payment' }));
    await user.type(await screen.findByLabelText('Reference'), 'BOC-777');
    await user.click(screen.getByRole('button', { name: 'Mark paid' }));
    expect(await screen.findByText('No invoices.', undefined, wait)).toBeInTheDocument();
    expect(db.get().invoices.find((i) => i.number === 'INV-0004')).toMatchObject({
      reference: 'BOC-777',
    });
  }, 20_000);
});

describe('ADM-002 plan in the wizard', () => {
  it('picks a plan, fills its limits and shows the first invoice after create', async () => {
    useAdminKey.getState().setKey('demo-admin');
    const { user } = open('/admin/tenants/new');
    await user.type(await screen.findByLabelText('Business name', undefined, wait), 'Kopi Corner');
    await user.type(screen.getByLabelText('Logo text'), 'KC');
    await user.click(screen.getByRole('button', { name: /Next/ }));

    await user.click(await screen.findByLabelText('Plan'));
    await user.click(await screen.findByRole('option', { name: /Starter/ }));
    expect(screen.getByLabelText('Max devices')).toHaveValue('2');
    expect(screen.getByRole('checkbox', { name: /Retail POS/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Invoice the first month now/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: /Next/ }));

    await user.type(await screen.findByLabelText('Location name'), 'Kiosk');
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await user.type(await screen.findByLabelText('Owner name'), 'Kumar');
    await user.type(screen.getByLabelText('Email (login)'), 'kumar@kopi.lk');
    await user.type(screen.getByLabelText('Approval PIN'), '2468');
    await user.click(screen.getByRole('button', { name: /Next/ }));
    // The plan allows 2 devices; the default list has one.
    await user.click(await screen.findByRole('button', { name: /Next/ }));
    expect(await screen.findByText(/Starter · LKR/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Create tenant/ }));
    expect(await screen.findByText('Kopi Corner is ready', undefined, wait)).toBeInTheDocument();
    expect(screen.getByText(/First invoice INV-0005/)).toBeInTheDocument();
  }, 30_000);
});
