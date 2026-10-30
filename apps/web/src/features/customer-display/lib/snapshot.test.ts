import type { Money } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import type { CartView } from '@/features/pos/hooks/use-cart';
import { DEFAULT_CUSTOMER_DISPLAY } from '@rbp/types';
import { applyDisplayOptions, buildDisplayCart, buildDisplayState, resolvePhase } from './snapshot';

const lkr = (amount: number): Money => ({ amount, currency: 'LKR' });
const labels = { discount: 'Discount', serviceCharge: 'Service charge', tax: 'Tax' };

function cart(overrides: Partial<CartView['totals'] & object> = {}) {
  const line = {
    lineId: 'l1',
    productId: 'p1',
    quantity: 2,
    note: 'No sugar',
    snapshot: { name: 'Tea', nameTranslations: { ta: 'தேநீர்' }, code: 'T1', price: lkr(15000) },
    product: undefined,
    unitPrice: lkr(15000),
    lineTotal: lkr(30000),
  };
  return {
    lines: [line] as unknown as CartView['lines'],
    lastTouchedId: 'l1',
    totals: {
      subtotal: lkr(30000),
      lineDiscounts: lkr(0),
      billDiscounts: [{ id: 'd1', label: 'Loyalty 10%', amount: lkr(3000) }],
      discountTotal: lkr(3000),
      serviceCharge: lkr(2700),
      serviceChargeBps: 1000,
      serviceOverridden: false,
      charges: [],
      tax: lkr(0),
      total: lkr(29700),
      itemCount: 2,
      lines: [],
      ...overrides,
    },
  } satisfies Pick<CartView, 'lines' | 'totals' | 'lastTouchedId'>;
}

describe('buildDisplayCart', () => {
  it('formats money, localises names and lists discounts and charges', () => {
    const view = buildDisplayCart(cart(), 'ta', 'en-LK', labels)!;
    expect(view.lines).toEqual([
      expect.objectContaining({ id: 'l1', name: 'தேநீர்', quantity: 2, note: 'No sugar' }),
    ]);
    expect(view.lines[0]!.total).toMatch(/LKR\s?300\.00/);
    expect(view.rows.map((r) => r.label)).toEqual(['Loyalty 10%', 'Service charge']);
    expect(view.rows[0]!.amount).toMatch(/-.*30\.00/);
    expect(view.total).toMatch(/LKR\s?297\.00/);
    expect(view.itemCount).toBe(2);
    expect(view.focusId).toBe('l1');
  });

  it('is null for an empty cart or before totals load', () => {
    expect(buildDisplayCart({ ...cart(), lines: [] }, 'en', 'en-LK', labels)).toBeNull();
    expect(buildDisplayCart({ ...cart(), totals: null }, 'en', 'en-LK', labels)).toBeNull();
  });
});

describe('display phase', () => {
  const view = buildDisplayCart(cart(), 'en', 'en-LK', labels);
  const payment = { method: 'CASH' as const, total: 'LKR 297.00' };
  const thanks = { total: 'LKR 297.00' };

  it('puts thanks over payment over cart over idle', () => {
    expect(resolvePhase(null, null, null)).toBe('idle');
    expect(resolvePhase(view, null, null)).toBe('cart');
    expect(resolvePhase(view, payment, null)).toBe('payment');
    expect(resolvePhase(null, null, thanks)).toBe('thanks');
    // Payment with nothing in the cart (just cleared) isn't a payment screen.
    expect(resolvePhase(null, payment, null)).toBe('idle');
  });

  it('only carries the payment and thanks the phase shows', () => {
    const state = buildDisplayState({
      cart: view,
      payment,
      thanks: null,
      lang: 'en',
      business: { name: 'Shop', logoText: 'S' },
    });
    expect(state).toMatchObject({ phase: 'payment', payment, thanks: null });
  });
});

describe('applyDisplayOptions', () => {
  const view = buildDisplayCart(cart(), 'en', 'en-LK', labels);
  const base = (over: Partial<Parameters<typeof buildDisplayState>[0]>) =>
    buildDisplayState({
      cart: view,
      payment: null,
      thanks: null,
      lang: 'en',
      business: { name: 'Shop', logoText: 'S' },
      ...over,
    });

  it('changes nothing with everything allowed', () => {
    const state = base({ payment: { method: 'CASH', total: 'T', tendered: 'X', change: 'C' } });
    expect(applyDisplayOptions(state, DEFAULT_CUSTOMER_DISPLAY)).toEqual(state);
  });

  it('strips what the owner hides before it is sent', () => {
    const off = {
      enabled: true,
      showItems: false,
      showBreakdown: false,
      showCashChange: false,
      showSlides: false,
      showQr: false,
    };
    const paying = applyDisplayOptions(
      base({ payment: { method: 'CASH', total: 'T', tendered: 'X', change: 'C' } }),
      off,
    );
    expect(paying.cart).toMatchObject({ lines: [], rows: [], itemsHidden: true, focusId: null });
    expect(paying.cart?.total).toBe(view!.total);
    expect(paying.payment).toEqual({ method: 'CASH', total: 'T' });
    expect(paying.show).toEqual({ slides: false, qr: false });

    const done = applyDisplayOptions(
      base({ cart: null, thanks: { total: 'T', change: 'C', orderNumber: 'N1' } }),
      off,
    );
    expect(done.thanks).toEqual({ total: 'T', orderNumber: 'N1' });
  });

  it('sends nothing about the sale when the owner turns the display off', () => {
    const state = applyDisplayOptions(
      base({ payment: { method: 'CASH', total: 'T', change: 'C' } }),
      { ...DEFAULT_CUSTOMER_DISPLAY, enabled: false },
    );
    expect(state).toMatchObject({ phase: 'idle', cart: null, payment: null, thanks: null });
    expect(state.show.off).toBe(true);
  });
});
