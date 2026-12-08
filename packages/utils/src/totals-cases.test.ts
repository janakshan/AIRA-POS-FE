import { describe, expect, it } from 'vitest';
import cases from './__fixtures__/totals-cases.json';
import { computeTotals, type TotalsAdjustment, type TotalsLine } from './pos-totals';

/**
 * The shared totals cases (offline plan D20): the same file runs in the backend's tests, so the
 * till's totals and the server's can't drift apart. Offline, the till's total is what the customer
 * pays; a difference found on upload is flagged PRICE_DIFFERS.
 */
describe('shared totals cases', () => {
  for (const c of cases.cases) {
    it(c.name, () => {
      const lines = c.lines.map((l): TotalsLine => ({
        ...(l as Omit<TotalsLine, 'unitPrice'>),
        unitPrice: { amount: l.unitPrice, currency: 'LKR' },
      }));
      const t = computeTotals(
        lines,
        c.settings,
        'LKR',
        c.adjustments as unknown as TotalsAdjustment[],
      );
      expect({
        subtotal: t.subtotal.amount,
        lineDiscounts: t.lineDiscounts.amount,
        billDiscounts: t.billDiscounts.map((b) => ({ id: b.id, amount: b.amount.amount })),
        discountTotal: t.discountTotal.amount,
        serviceChargeBps: t.serviceChargeBps,
        serviceCharge: t.serviceCharge.amount,
        charges: t.charges.map((x) => ({ id: x.id, code: x.code, amount: x.amount.amount })),
        tax: t.tax.amount,
        total: t.total.amount,
        itemCount: t.itemCount,
        lines: t.lines.map((l) => ({
          gross: l.gross.amount,
          discount: l.discount.amount,
          net: l.net.amount,
        })),
      }).toEqual(c.expected);
    });
  }
});
