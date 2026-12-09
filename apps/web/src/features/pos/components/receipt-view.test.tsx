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

const pay = (method: 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT', amount = 55000) => ({
  label: method,
  method,
  amount: money(amount),
});

describe('PAID stamp with payment type (A-394)', () => {
  it('stamps a paid sale with how it was paid, on screen and on paper', () => {
    const { unmount } = render(<ReceiptView receipt={receipt({ payments: [pay('CASH')] })} />);
    expect(screen.getByRole('article')).toHaveTextContent(/^PAID · CASH/);
    unmount();
    render(<ReceiptView receipt={receipt({ payments: [pay('CASH')] })} print />);
    expect(screen.getByText('*** PAID · CASH ***')).toBeInTheDocument();
  });

  it('names each method once on a split payment, and ignores refunds', () => {
    render(
      <ReceiptView
        receipt={receipt({
          payments: [
            pay('CASH', 30000),
            pay('CARD', 20000),
            pay('CASH', 5000),
            { ...pay('BANK_TRANSFER'), refund: true },
          ],
        })}
        print
      />,
    );
    expect(screen.getByText('*** PAID · CASH + CARD ***')).toBeInTheDocument();
  });

  it('says CREDIT SALE, not PAID, when any of it is on credit', () => {
    const { unmount } = render(
      <ReceiptView receipt={receipt({ payments: [pay('CREDIT')] })} print />,
    );
    expect(screen.getByText('*** CREDIT SALE ***')).toBeInTheDocument();
    unmount();
    render(
      <ReceiptView
        receipt={receipt({ payments: [pay('CASH', 20000), pay('CREDIT', 35000)] })}
        print
      />,
    );
    expect(screen.getByText('*** CASH + CREDIT SALE ***')).toBeInTheDocument();
    expect(screen.queryByText(/PAID/)).not.toBeInTheDocument();
  });

  it('puts REPRINT on its own line under the paid stamp', () => {
    render(<ReceiptView receipt={receipt({ copy: 'REPRINT', payments: [pay('CARD')] })} print />);
    expect(screen.getByText('*** PAID · CARD ***')).toBeInTheDocument();
    expect(screen.getByText('*** REPRINT ***')).toBeInTheDocument();
  });

  it('says just PAID when no payment method is known', () => {
    render(<ReceiptView receipt={receipt()} print />);
    expect(screen.getByText('*** PAID ***')).toBeInTheDocument();
  });

  it('leaves out PAID on an unpaid bill, a return and a voided sale', () => {
    const { unmount } = render(
      <ReceiptView receipt={receipt({ copy: 'BILL', status: 'OPEN' })} print />,
    );
    expect(screen.queryByText(/PAID \*\*\*/)).not.toBeInTheDocument();
    unmount();
    const r = render(
      <ReceiptView receipt={receipt({ kind: 'RETURN', payments: [pay('CASH')] })} print />,
    );
    expect(screen.queryByText(/PAID/)).not.toBeInTheDocument();
    r.unmount();
    render(<ReceiptView receipt={receipt({ status: 'VOIDED', payments: [pay('CASH')] })} print />);
    expect(screen.getByText('*** VOIDED ***')).toBeInTheDocument();
    expect(screen.queryByText(/PAID/)).not.toBeInTheDocument();
  });

  it('says what a voided sale gave back, per method (BACKEND_TICKET_VOID)', () => {
    render(
      <ReceiptView
        receipt={receipt({
          status: 'VOIDED',
          payments: [pay('CASH'), pay('CREDIT')],
          returned: [
            { method: 'CASH', amount: money(30000) },
            { method: 'CREDIT', amount: money(25000) },
          ],
        })}
        print
      />,
    );
    expect(screen.getByText('Voided · Cash returned :')).toBeInTheDocument();
    expect(screen.getByText('300.00')).toBeInTheDocument();
    expect(screen.getByText('Voided · taken off the account :')).toBeInTheDocument();
  });
});

describe('takeaway items on a table bill (A-407)', () => {
  it('prints them last, under "Parcel"', () => {
    render(
      <ReceiptView
        receipt={receipt({
          orderType: 'DINE_IN',
          table: 'T4',
          lines: [
            {
              name: 'Fried Rice',
              quantity: 1,
              unitPrice: money(115000),
              total: money(115000),
              parcel: true,
            },
            { name: 'Egg Kottu', quantity: 2, unitPrice: money(55000), total: money(110000) },
          ],
        })}
      />,
    );
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items[0]).toMatch(/^1\. Egg Kottu/);
    expect(items[1]).toMatch(/^-- Parcel --\s*2\. Fried Rice/);
  });

  it('has no Parcel heading on an ordinary bill', () => {
    render(<ReceiptView receipt={receipt()} />);
    expect(screen.queryByText(/-- Parcel --/)).not.toBeInTheDocument();
  });
});

describe('refund slip (found offline 2026-12-09)', () => {
  it('prints no "Rounding Off" line: a refund slip has no total rows', () => {
    render(
      <ReceiptView
        receipt={receipt({
          kind: 'RETURN',
          number: 'RTN-MAIN-96-000001',
          originalNumber: 'S-0001',
          total: money(75000),
          payments: [
            { label: 'Refund · Cash', amount: money(75000), method: 'CASH', refund: true },
          ],
        })}
      />,
    );
    expect(screen.queryByText(/Rounding Off/)).not.toBeInTheDocument();
  });
});
