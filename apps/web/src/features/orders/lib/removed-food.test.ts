import type { Kot } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { removedFood } from './removed-food';

const ticket = (over: Partial<Kot>): Kot =>
  ({ id: 'kot_1', kind: 'CANCEL', createdAt: '2026-12-01T02:00:00Z', items: [], ...over }) as Kot;

describe('A-403 removedFood', () => {
  it('lists every item on the sale’s CANCEL tickets, oldest first, even when the line is gone', () => {
    const rows = removedFood([
      ticket({
        id: 'kot_2',
        createdAt: '2026-12-01T03:00:00Z',
        items: [{ id: 'ki_2', lineId: 'ln_veg', productId: 'p', name: 'Veg Kottu', quantity: 1 }],
      }),
      ticket({
        id: 'kot_s',
        kind: 'SEND',
        items: [{ id: 'ki_s', lineId: 'ln_egg', productId: 'p', name: 'Egg Kottu', quantity: 1 }],
      }),
      ticket({
        items: [
          {
            id: 'ki_1',
            lineId: 'ln_egg',
            productId: 'p',
            name: 'Egg Kottu',
            quantity: 1,
            disposition: 'STAFF_MEAL',
          },
          { lineId: 'ln_x', productId: 'p', name: 'No id', quantity: 1 },
        ],
      }),
    ]);
    expect(rows).toEqual([
      { kotId: 'kot_1', itemId: 'ki_1', name: 'Egg Kottu', quantity: 1, disposition: 'STAFF_MEAL' },
      {
        kotId: 'kot_2',
        itemId: 'ki_2',
        name: 'Veg Kottu',
        quantity: 1,
        disposition: 'NOT_PREPARED',
      },
    ]);
  });
});
