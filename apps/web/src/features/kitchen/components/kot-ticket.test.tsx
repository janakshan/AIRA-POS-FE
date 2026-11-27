import type { Kot } from '@rbp/types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { KotTicket } from './kot-ticket';

const kot = {
  id: 'kot_1',
  number: 'KOT-MAIN-000001',
  kind: 'SEND',
  orderId: 'ord_1',
  orderNumber: 'MAIN-000001',
  orderType: 'TAKEAWAY',
  table: null,
  locationId: 'loc_01MAIN',
  stationId: 'ks_KIT',
  stationName: 'Main Kitchen',
  status: 'NEW',
  items: [{ lineId: 'l1', productId: 'p1', name: 'Egg Fried Rice', quantity: 1 }],
  createdBy: 'Cashier',
  createdAt: '2026-11-28T10:00:00.000Z',
} as Kot;

describe('KotTicket', () => {
  it('prints who a phone order is for (A-330)', () => {
    render(<KotTicket kot={kot} customer="Ravi Kumar · 077 759 3402" print />);
    expect(screen.getByText('Customer: Ravi Kumar · 077 759 3402')).toBeInTheDocument();
  });

  it('has no customer line without one', () => {
    render(<KotTicket kot={kot} print />);
    expect(screen.queryByText(/^Customer:/)).not.toBeInTheDocument();
  });
});
