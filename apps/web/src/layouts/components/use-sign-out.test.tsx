import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useOfflineStore } from '@/features/offline/offline-store';
import { useSignOut } from './use-sign-out';

vi.mock('@/features/auth/api/queries', () => ({ useLogout: () => ({ mutate: vi.fn() }) }));
vi.mock('@/features/ui-mode/use-ui-mode', () => ({ useUiMode: () => ({ classic: true }) }));
vi.mock('@/features/pos/hooks/use-unpaid-sales', () => ({
  useUnpaidSales: () => ({
    orders: [
      {
        id: 'ord_1',
        number: 'MAIN-01-000001',
        table: { name: 'B1' },
        createdAt: new Date().toISOString(),
        totals: { total: { amount: 50_000, currency: 'LKR' } },
      },
    ],
    total: { amount: 50_000, currency: 'LKR' },
  }),
}));

function Harness() {
  const { request, dialog } = useSignOut();
  return (
    <>
      <button type="button" onClick={request}>
        out
      </button>
      {dialog}
    </>
  );
}

describe('useSignOut', () => {
  // FRONTEND_TICKET_OFFLINE_17: tables are almost always unpaid in a restaurant.
  it('warns about sales not uploaded even when sales are unpaid', async () => {
    useOfflineStore.getState().setEnabled(true);
    useOfflineStore.getState().setSync({ pending: 2, rejected: 0 });
    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'out' }));
    expect(
      await screen.findByText(/2 items made offline haven't uploaded yet/),
    ).toBeInTheDocument();
    expect(screen.getByText(/MAIN-01-000001/)).toBeInTheDocument();
  });
});
