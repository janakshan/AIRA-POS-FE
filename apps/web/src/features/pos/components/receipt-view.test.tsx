import type { Receipt } from '@rbp/types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '@/app/i18n';
import { ReceiptView } from './receipt-view';

const money = (amount: number) => ({ amount, currency: 'LKR' as const });

const receipt = (over: Partial<Receipt> = {}): Receipt => ({
  copy: 'ORIGINAL',
  orderType: 'TAKEAWAY',
  table: null,
  kind: 'SALE',
  business: {
    name: 'Vinmeen',
    logoText: 'V',
    tagline: 'Restaurant and Bakery',
    phone: '021 226 1051',
  },
  location: { name: 'Main Restaurant', address: '87 Main Street\nNelliyady' },
  number: 'S-0001',
  at: '2026-11-27T06:00:00.000Z',
  cashier: 'Vageesan',
  device: null,
  customer: null,
  lines: [{ name: 'Egg Kottu', quantity: 1, unitPrice: money(55000), total: money(55000) }],
  rows: [],
  total: money(55000),
  payments: [],
  status: 'PAID',
  footer: '',
  ...over,
});

describe('receipt header (A-319)', () => {
  it('prints name, business type and each address line, without the location name', () => {
    render(<ReceiptView receipt={receipt()} />);
    const header = screen.getByRole('banner');
    expect(header).toHaveTextContent(
      /^Vinmeen\s*Restaurant and Bakery\s*87 Main Street\s*Nelliyady/,
    );
    expect(header).not.toHaveTextContent('Main Restaurant');
    // The address keeps its line break, shown as two lines.
    expect(screen.getByText(/87 Main Street/)).toHaveClass('whitespace-pre-line');
  });

  it('prints the location name when the business setting says so', () => {
    render(
      <ReceiptView
        receipt={receipt({
          location: { name: 'Main Restaurant', address: '87 Main Street', showName: true },
        })}
      />,
    );
    expect(screen.getByRole('banner')).toHaveTextContent(
      /Restaurant and Bakery\s*Main Restaurant\s*87 Main Street/,
    );
  });
});

describe('Short Bill (A-380)', () => {
  it("prints the order's number, as on its KOT", () => {
    render(
      <ReceiptView
        receipt={receipt({
          copy: 'BILL',
          orderType: 'DINE_IN',
          table: 'T2',
          number: 'MAIN-000082',
          status: 'OPEN',
        })}
      />,
    );
    expect(screen.getByText('Bill: MAIN-000082')).toBeInTheDocument();
  });
});
