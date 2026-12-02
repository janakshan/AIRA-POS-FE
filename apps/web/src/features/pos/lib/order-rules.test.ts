import type { Order } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { hasReturns, returnable, summaryOnly, voidBlock } from './order-rules';

const line = (quantity: number, returnedQuantity = 0) =>
  ({ id: 'l1', quantity, returnedQuantity }) as Order['lines'][number];

const order = (over: Partial<Order> = {}): Order =>
  ({
    status: 'PAID',
    paidAt: new Date().toISOString(),
    lines: [line(2)],
    returns: [],
    totals: { itemCount: 2 },
    ...over,
  }) as unknown as Order;

describe('order rules (POS-011 / POS-012)', () => {
  it('sees a return from the lines alone, as the real server sends it', () => {
    const returned = order({ lines: [line(2, 1)] });
    expect(hasReturns(returned)).toBe(true);
    expect(voidBlock(returned)).toBe('returns');
    // One of two is still there to return.
    expect(returnable(returned)).toBe(true);
    expect(voidBlock(order())).toBeNull();
  });

  it('only allows a void on the day of the sale', () => {
    const old = order({ paidAt: new Date(Date.now() - 2 * 86_400_000).toISOString() });
    expect(voidBlock(old)).toBe('day');
  });

  it('knows a listed-only sale (no lines, but items) from an empty one', () => {
    expect(summaryOnly(order({ lines: [] }))).toBe(true);
    expect(summaryOnly(order())).toBe(false);
    expect(summaryOnly(order({ lines: [], totals: { itemCount: 0 } as Order['totals'] }))).toBe(
      false,
    );
  });
});
