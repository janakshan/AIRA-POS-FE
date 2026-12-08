import type { OrderLine } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { lineProductKey, savedLineInput } from './open-item';

const lkr = (amount: number) => ({ amount, currency: 'LKR' as const });
const line = (l: Partial<OrderLine>): OrderLine =>
  ({
    id: 'ln_1',
    productId: 'prd_1',
    code: 'K',
    name: 'Kottu',
    nameTranslations: {},
    quantity: 2,
    cancelledQuantity: 0,
    returnedQuantity: 0,
    sentQuantity: 0,
    unitPrice: lkr(90000),
    taxMode: 'INCLUSIVE',
    serviceCharge: true,
    ...l,
  }) as OrderLine;

describe('open item lines (A-418)', () => {
  it('sends a catalogue line by product and an open item with its own id, name and price', () => {
    expect(savedLineInput(line({ serviceType: 'TAKEAWAY', note: 'Spicy' }))).toEqual({
      productId: 'prd_1',
      quantity: 2,
      note: 'Spicy',
      serviceType: 'TAKEAWAY',
    });
    expect(
      savedLineInput(line({ id: 'ln_9', productId: null, openItem: true, name: 'Cake' })),
    ).toEqual({
      id: 'ln_9',
      quantity: 2,
      openItem: { name: 'Cake', unitPrice: 90000, taxMode: 'INCLUSIVE', serviceCharge: true },
    });
  });

  it('keys an open item by its line id', () => {
    expect(lineProductKey(line({}))).toBe('prd_1');
    expect(lineProductKey(line({ id: 'ln_9', productId: null }))).toBe('open:ln_9');
  });
});
