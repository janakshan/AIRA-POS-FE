import type { Money } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import {
  isOpenItemKey,
  openItemKey,
  orderLineKey,
  priceForOrderType,
  withOrderTypePrice,
} from './order-type-price';

const lkr = (rupees: number): Money => ({ amount: rupees * 100, currency: 'LKR' });

describe('priceForOrderType (A-313)', () => {
  const juice = { price: lkr(100), orderTypePrices: { DINE_IN: lkr(150), DELIVERY: lkr(120) } };

  it('uses the order type price when one is set', () => {
    expect(priceForOrderType(juice, 'DINE_IN')).toEqual(lkr(150));
    expect(priceForOrderType(juice, 'DELIVERY')).toEqual(lkr(120));
  });

  it('falls back to the standard price', () => {
    expect(priceForOrderType(juice, 'TAKEAWAY')).toEqual(lkr(100));
    expect(priceForOrderType(juice, 'RETAIL')).toEqual(lkr(100));
    expect(priceForOrderType({ price: lkr(100) }, 'DINE_IN')).toEqual(lkr(100));
  });

  it('keeps the same object when nothing changes', () => {
    expect(withOrderTypePrice(juice, 'TAKEAWAY')).toBe(juice);
    expect(withOrderTypePrice(juice, 'DINE_IN')).toEqual({ ...juice, price: lkr(150) });
  });
});

describe('line keys (A-407, A-418)', () => {
  it('keys a line by product and service type, an open item by its own line id', () => {
    expect(orderLineKey({ id: 'ln_1', productId: 'prd_1' })).toBe('prd_1');
    expect(orderLineKey({ id: 'ln_1', productId: 'prd_1', serviceType: 'TAKEAWAY' })).toBe(
      'prd_1~TAKEAWAY',
    );
    expect(orderLineKey({ id: 'ln_1', productId: null })).toBe(openItemKey('ln_1'));
    expect(isOpenItemKey(openItemKey('ln_1'))).toBe(true);
    expect(isOpenItemKey('prd_1')).toBe(false);
  });
});
