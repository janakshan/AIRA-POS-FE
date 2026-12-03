import type { LocationProduct, Order } from '@rbp/types';
import { beforeEach, describe, expect, it } from 'vitest';
import { hasParcels, useCartStore } from './cart-store';

const KEY = 't:l:d';
const lkr = (amount: number) => ({ amount, currency: 'LKR' as const });
const product = (productId: string) =>
  ({
    productId,
    name: productId,
    nameTranslations: {},
    code: productId,
    price: lkr(10000),
  }) as unknown as LocationProduct;

const store = () => useCartStore.getState();
const cart = () => store().carts[KEY]!;
const lines = () => cart().lines.map((l) => [l.productId, l.quantity, l.serviceType ?? 'DINE_IN']);

describe('parcel lines on a dine-in sale (A-407)', () => {
  beforeEach(() => {
    store().clear(KEY);
    store().setOrderType(KEY, 'DINE_IN', { id: 'tbl_1', name: 'T1' });
    store().add(KEY, product('kottu'));
  });

  it('adds to the part picked under "Add items to", Table first, one line per product and part', () => {
    store().add(KEY, product('kottu'));
    store().setAddTo(KEY, 'TAKEAWAY');
    store().add(KEY, product('kottu'));
    store().add(KEY, product('rice'));
    expect(hasParcels(cart())).toBe(true);
    store().setAddTo(KEY, 'DINE_IN');
    store().add(KEY, product('kottu'));
    expect(lines()).toEqual([
      ['kottu', 3, 'DINE_IN'],
      ['kottu', 1, 'TAKEAWAY'],
      ['rice', 1, 'TAKEAWAY'],
    ]);
  });

  it('picking a line on the bill sets "Add items to" to its part', () => {
    store().setAddTo(KEY, 'TAKEAWAY');
    store().add(KEY, product('rice'));
    const [kottu, rice] = cart().lines;
    store().select(KEY, kottu!.lineId);
    expect(cart().addTo).toBe('DINE_IN');
    store().select(KEY, rice!.lineId);
    expect(cart().addTo).toBe('TAKEAWAY');
    // Nothing picked: it stays as it was.
    store().select(KEY, null);
    expect(cart().addTo).toBe('TAKEAWAY');
  });

  it('after a remove, "Add items to" follows the line selected next', () => {
    store().setAddTo(KEY, 'TAKEAWAY');
    store().add(KEY, product('rice'));
    const [kottu, rice] = cart().lines;
    store().select(KEY, rice!.lineId);
    store().remove(KEY, rice!.lineId);
    expect(cart().selectedId).toBe(kottu!.lineId);
    expect(cart().addTo).toBe('DINE_IN');
  });

  it('keeps parcel lines when the order is saved', () => {
    store().setAddTo(KEY, 'TAKEAWAY');
    store().add(KEY, product('rice'));
    const order = {
      id: 'ord_1',
      number: 'MAIN-1',
      lines: [
        { id: 'l1', productId: 'kottu', quantity: 1, sentQuantity: 1 },
        { id: 'l2', productId: 'rice', quantity: 1, sentQuantity: 1, serviceType: 'TAKEAWAY' },
      ],
    } as unknown as Order;
    store().linkOrder(KEY, order);
    expect(cart().order?.saved).toEqual({
      kottu: { lineId: 'l1', quantity: 1, sent: 1 },
      'rice~TAKEAWAY': { lineId: 'l2', quantity: 1, sent: 1 },
    });
    expect(lines()).toEqual([
      ['kottu', 1, 'DINE_IN'],
      ['rice', 1, 'TAKEAWAY'],
    ]);
  });

  it('Takeaway on the order-type bar makes the whole sale a takeaway', () => {
    store().setAddTo(KEY, 'TAKEAWAY');
    store().add(KEY, product('kottu'));
    store().setOrderType(KEY, 'TAKEAWAY');
    expect(hasParcels(cart())).toBe(false);
    expect(cart().table).toBeNull();
    expect(lines()).toEqual([['kottu', 2, 'DINE_IN']]);
    // Back to dine-in: new items go to the table again.
    store().setOrderType(KEY, 'DINE_IN');
    store().add(KEY, product('rice'));
    expect(lines()).toEqual([
      ['kottu', 2, 'DINE_IN'],
      ['rice', 1, 'DINE_IN'],
    ]);
  });
});
