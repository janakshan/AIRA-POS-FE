import type { CustomerDisplayOptions, Money } from '@rbp/types';
import { formatMoney } from '@rbp/utils';
import { localizedName } from '@/features/catalog/lib/localized-name';
import type { CartView } from '@/features/pos/hooks/use-cart';
import type {
  DisplayCart,
  DisplayPayment,
  DisplayPhase,
  DisplayRow,
  DisplayState,
  DisplayThanks,
} from './channel';

export interface SnapshotLabels {
  discount: string;
  serviceCharge: string;
  tax: string;
}

/** Display-side view of the cart: names in the cashier's language, money already formatted. */
export function buildDisplayCart(
  cart: Pick<CartView, 'lines' | 'totals' | 'lastTouchedId'>,
  lang: string,
  locale: string,
  labels: SnapshotLabels,
): DisplayCart | null {
  const totals = cart.totals;
  if (!totals || cart.lines.length === 0) return null;
  const fmt = (m: Money) => formatMoney(m, locale);
  const neg = (m: Money) => fmt({ ...m, amount: -m.amount });

  const rows: DisplayRow[] = [];
  if (totals.lineDiscounts.amount > 0) {
    rows.push({ label: labels.discount, amount: neg(totals.lineDiscounts) });
  }
  for (const d of totals.billDiscounts) {
    if (d.amount.amount > 0)
      rows.push({ label: d.label || labels.discount, amount: neg(d.amount) });
  }
  if (totals.serviceCharge.amount > 0) {
    rows.push({ label: labels.serviceCharge, amount: fmt(totals.serviceCharge) });
  }
  for (const c of totals.charges) {
    if (c.amount.amount !== 0) rows.push({ label: c.label, amount: fmt(c.amount) });
  }
  if (totals.tax.amount > 0) rows.push({ label: labels.tax, amount: fmt(totals.tax) });

  return {
    // Gross per line; discounts show once, under the subtotal, as on the receipt.
    lines: cart.lines.map((line) => ({
      id: line.lineId,
      name: localizedName(line.product ?? line.snapshot, lang),
      quantity: line.quantity,
      unitPrice: fmt(line.unitPrice),
      total: fmt(line.lineTotal),
      ...(line.note ? { note: line.note } : {}),
    })),
    itemCount: totals.itemCount,
    subtotal: fmt(totals.subtotal),
    rows,
    total: fmt(totals.total),
    focusId: cart.lastTouchedId,
  };
}

/** What the customer should see: payment and thank-you win over the cart, an empty cart is idle. */
export function resolvePhase(
  cart: DisplayCart | null,
  payment: DisplayPayment | null,
  thanks: DisplayThanks | null,
): DisplayPhase {
  if (thanks) return 'thanks';
  if (payment && cart) return 'payment';
  if (cart) return 'cart';
  return 'idle';
}

export function buildDisplayState(input: {
  cart: DisplayCart | null;
  payment: DisplayPayment | null;
  thanks: DisplayThanks | null;
  lang: string;
  business: DisplayState['business'];
}): DisplayState {
  const phase = resolvePhase(input.cart, input.payment, input.thanks);
  return {
    phase,
    lang: input.lang,
    business: input.business,
    cart: input.cart,
    payment: phase === 'payment' ? input.payment : null,
    thanks: phase === 'thanks' ? input.thanks : null,
    show: { slides: true, qr: true },
  };
}

/**
 * The owner's choices of what the customer may see (SET-001). Hidden data is removed here, on the
 * POS, so it never reaches the customer's window.
 */
export function applyDisplayOptions(
  state: DisplayState,
  options: CustomerDisplayOptions,
): DisplayState {
  if (!options.enabled) {
    return {
      ...state,
      phase: 'idle',
      cart: null,
      payment: null,
      thanks: null,
      show: { slides: false, qr: false, off: true },
    };
  }
  const cart = state.cart && {
    ...state.cart,
    ...(options.showItems ? {} : { lines: [], focusId: null, itemsHidden: true }),
    ...(options.showBreakdown ? {} : { rows: [] }),
  };
  const noCash = !options.showCashChange;
  const payment =
    state.payment && noCash
      ? { method: state.payment.method, total: state.payment.total }
      : state.payment;
  const thanks =
    state.thanks && noCash
      ? {
          total: state.thanks.total,
          ...(state.thanks.orderNumber ? { orderNumber: state.thanks.orderNumber } : {}),
        }
      : state.thanks;
  return {
    ...state,
    cart,
    payment,
    thanks,
    show: { slides: options.showSlides, qr: options.showQr },
  };
}
