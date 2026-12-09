import type { SyncIssue } from '@rbp/types';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/app/query-client';
import { routes } from '@/app/router';
import { api } from '@/lib/api';
import { db } from '@/mocks/db';
import { useSessionStore } from '@/stores/session-store';

const day = 24 * 60 * 60_000;

function issue(id: string, over: Partial<SyncIssue>): SyncIssue {
  return {
    id,
    code: 'PRICE_DIFFERS',
    severity: 'MEDIUM',
    recordId: `ord_${id}`,
    recordKind: 'order',
    recordLabel: `MAIN-01-${id}`,
    deviceId: 'dev_01',
    deviceName: 'Counter POS 1',
    detail: {},
    status: 'OPEN',
    createdAt: new Date().toISOString(),
    ...over,
  } as SyncIssue;
}

async function open(path = '/settings/offline-sync') {
  const { accessToken } = await api.auth.login({ email: 'owner@pilot.demo', password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation('loc_01MAIN');
  const me = await api.identity.me();
  db.update((d) => {
    d.syncIssues = [
      issue('000001', {}),
      issue('000002', { code: 'APPROVED_OFFLINE', deviceId: 'dev_02', deviceName: 'Tablet' }),
      issue('000003', {
        code: 'CONFLICT',
        severity: 'HIGH',
        createdAt: new Date(Date.now() - 10 * day).toISOString(),
      }),
    ].map((i) => ({ ...i, tenantId: me.tenant.id, locationId: 'loc_01MAIN' }));
    const tenant = d.tenants.find((x) => x.id === me.tenant.id);
    if (tenant) tenant.offlineSelling = true;
  });
  queryClient.clear();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return userEvent.setup();
}

const shown = (label: string) => screen.queryAllByText(label).length > 0;

describe('SET-012 sync issues review (FRONTEND_TICKET_OFFLINE_07)', () => {
  it('filters by problem and by day, and marks an issue as checked', async () => {
    const user = await open();
    await screen.findAllByText('MAIN-01-000001', undefined, { timeout: 5000 });
    expect(shown('MAIN-01-000002')).toBe(true);
    expect(shown('MAIN-01-000003')).toBe(true);

    // By problem: the server filters (mock: plain equality).
    await user.click(screen.getByRole('combobox', { name: 'What' }));
    await user.click(
      await screen.findByRole('option', { name: 'Approved with PIN while offline' }),
    );
    await waitFor(() => expect(shown('MAIN-01-000001')).toBe(false));
    expect(shown('MAIN-01-000002')).toBe(true);
    await user.click(screen.getByRole('combobox', { name: 'What' }));
    await user.click(await screen.findByRole('option', { name: 'Any problem' }));
    await screen.findAllByText('MAIN-01-000001');

    // From a day: the 10-day-old one goes.
    const from = new Date(Date.now() - 3 * day).toISOString().slice(0, 10);
    await user.type(screen.getByLabelText('From'), from);
    await waitFor(() => expect(shown('MAIN-01-000003')).toBe(false));
    expect(shown('MAIN-01-000001')).toBe(true);

    // Checked: it leaves the open list.
    await user.click(screen.getByRole('button', { name: /Checked: MAIN-01-000001/ }));
    await waitFor(() => expect(shown('MAIN-01-000001')).toBe(false));
    expect(db.get().syncIssues?.find((i) => i.id === '000001')?.status).toBe('RESOLVED');
  }, 20_000);
});

describe('dashboard: offline sales to check (FRONTEND_TICKET_OFFLINE_08)', () => {
  it('counts the open issues, says how many are important, and links to the review', async () => {
    await open('/');
    expect(
      await screen.findByText('3 offline sales to check', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText('1 is important.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review' })).toHaveAttribute(
      'href',
      '/settings/offline-sync',
    );
  }, 20_000);
});
