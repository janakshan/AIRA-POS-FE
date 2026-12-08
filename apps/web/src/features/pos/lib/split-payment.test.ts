import type { Order, Payment } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { amountPaid, changeGiven, planTender, saleTenders } from './split-payment';

const lkr = (amount: number) => ({ amount, currency: 'LKR' as const });
const pay = (p: Partial<Payment>): Payment =>
  ({
    id: 'pay',
    method: 'CASH',
    amount: lkr(0),
    status: 'CAPTURED',
    kind: 'SALE',
    createdAt: '',
    createdBy: '',
    ...p,
  }) as Payment;
const order = (payments: Payment[], extra: Partial<Order['totals']> = {}) =>
  ({ payments, totals: { total: lkr(81000), ...extra } }) as unknown as Order;

describe('split payment sums (A-417)', () => {
  it('counts captured sale payments only, or the server figure when sent', () => {
    const o = order([
      pay({ method: 'CARD', amount: lkr(31000) }),
      pay({ amount: lkr(1000), kind: 'REFUND' }),
      pay({ amount: lkr(5000), status: 'REFUNDED' }),
    ]);
    expect(saleTenders(o).map((p) => p.method)).toEqual(['CARD']);
    expect(amountPaid(o)).toBe(31000);
    expect(amountPaid(order([], { amountPaid: lkr(500) }))).toBe(500);
    expect(amountPaid(null)).toBe(0);
  });

  it('cash pays at most what is owed; the rest is change', () => {
    expect(planTender('CASH', 81000, 100000)).toEqual({
      amount: 81000,
      change: 19000,
      part: false,
      valid: true,
    });
    expect(planTender('CASH', 81000, 50000)).toEqual({
      amount: 50000,
      change: 0,
      part: true,
      valid: true,
    });
    expect(planTender('CASH', 81000, 0).valid).toBe(false);
  });

  it('card / transfer / credit: no amount pays all, less is a part, more is refused', () => {
    expect(planTender('CARD', 81000, 0)).toMatchObject({ amount: 81000, part: false, valid: true });
    expect(planTender('CARD', 81000, 31000)).toMatchObject({ amount: 31000, part: true });
    expect(planTender('BANK_TRANSFER', 81000, 90000).valid).toBe(false);
    expect(planTender('CREDIT', 0, 0).valid).toBe(false);
  });

  it('adds up the change across cash tenders', () => {
    expect(
      changeGiven(
        order([
          pay({ amount: lkr(50000), change: lkr(0) }),
          pay({ method: 'CARD', amount: lkr(1000) }),
          pay({ amount: lkr(30000), change: lkr(20000) }),
        ]),
      ),
    ).toBe(20000);
  });
});
