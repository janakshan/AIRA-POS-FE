import type { LocationProduct, Order } from '@rbp/types';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCartStore } from './cart-store';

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

  it('adds to the part picked under "Add items to", one line per product and part', () => {
    store().setParcels(KEY, true);
    store().add(KEY, product('kottu'));
    store().add(KEY, product('kottu'));
    store().setAddTo(KEY, 'DINE_IN');
    store().add(KEY, product('kottu'));
    expect(lines()).toEqual([
      ['kottu', 2, 'DINE_IN'],
      ['kottu', 2, 'TAKEAWAY'],
    ]);
  });

  it('moves an unsaved line across, merging with the same item there', () => {
    store().setParcels(KEY, true);
    store().add(KEY, product('kottu'));
    const dineIn = cart().lines[0]!.lineId;
    store().setServiceType(KEY, dineIn, 'TAKEAWAY');
    expect(lines()).toEqual([['kottu', 2, 'TAKEAWAY']]);
  });

  it('turning Takeaway off brings unsaved parcel lines back to dine-in', () => {
    store().setParcels(KEY, true);
    store().add(KEY, product('kottu'));
    store().add(KEY, product('rice'));
    store().setParcels(KEY, false);
    expect(cart().parcels).toBe(false);
    expect(lines()).toEqual([
      ['kottu', 2, 'DINE_IN'],
      ['rice', 1, 'DINE_IN'],
    ]);
  });

  it('keeps saved parcel lines where they are', () => {
    store().setParcels(KEY, true);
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
    const rice = cart().lines[1]!.lineId;
    store().setServiceType(KEY, rice, 'DINE_IN');
    store().setParcels(KEY, false);
    expect(cart().parcels).toBe(true);
    expect(lines()).toEqual([
      ['kottu', 1, 'DINE_IN'],
      ['rice', 1, 'TAKEAWAY'],
    ]);
  });

  it('a sale that stops being dine-in has no parcel lines', () => {
    store().setParcels(KEY, true);
    store().add(KEY, product('kottu'));
    store().setOrderType(KEY, 'TAKEAWAY');
    expect(cart().parcels).toBe(false);
    expect(lines()).toEqual([['kottu', 2, 'DINE_IN']]);
  });
});
