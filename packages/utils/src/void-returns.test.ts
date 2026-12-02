import type { Order } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { voidReturns } from './void-returns';

const lkr = (amount: number) => ({ amount, currency: 'LKR' as const });
const pay = (
  kind: 'SALE' | 'REFUND',
  method: 'CASH' | 'CARD' | 'CREDIT',
  amount: number,
  status: 'CAPTURED' | 'REFUNDED' = 'CAPTURED',
) => ({ kind, method, amount: lkr(amount), status }) as unknown as Order['payments'][number];

describe('voidReturns', () => {
  it('lists what a voided sale gave back, one row per method', () => {
    expect(
      voidReturns({
        status: 'VOIDED',
        payments: [
          pay('SALE', 'CASH', 100000, 'REFUNDED'),
          pay('SALE', 'CARD', 20000, 'REFUNDED'),
          pay('REFUND', 'CASH', 100000),
          pay('REFUND', 'CARD', 20000),
        ],
      }),
    ).toEqual([
      { method: 'CASH', amount: lkr(100000) },
      { method: 'CARD', amount: lkr(20000) },
    ]);
  });

  it('adds up two refunds of one method', () => {
    expect(
      voidReturns({
        status: 'VOIDED',
        payments: [pay('REFUND', 'CASH', 500), pay('REFUND', 'CASH', 700)],
      }),
    ).toEqual([{ method: 'CASH', amount: lkr(1200) }]);
  });

  it('is empty for a sale that is not voided (a return refund is not a void)', () => {
    expect(
      voidReturns({
        status: 'PAID',
        payments: [pay('SALE', 'CASH', 1000), pay('REFUND', 'CASH', 300)],
      }),
    ).toEqual([]);
  });
});
