import type { MeResponse, Order, PaymentMethod, PosSettings, Receipt } from '@rbp/types';
import { lineKey, voidReturns } from '@rbp/utils';

/**
 * The receipt the till builds itself while offline (plan B4). Same layout the server sends
 * online (`GET /orders/:id/receipt`), so the printed slip looks the same either way.
 */

const methodLabel: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  BANK_TRANSFER: 'Bank transfer',
  CREDIT: 'Credit sale',
};

export interface ReceiptContext {
  me: MeResponse;
  settings: Pick<PosSettings, 'taxLabel' | 'taxRateBps' | 'receiptFooter'>;
  /** Times the receipt was printed before (0 = this is the original). */
  prints: number;
}

export function buildLocalReceipt(ctx: ReceiptContext, order: Order, returnId?: string): Receipt {
  const { me, settings } = ctx;
  const location = me.currentLocation;
  const common = {
    copy:
      order.status === 'OPEN' || order.status === 'HELD'
        ? ('BILL' as const)
        : ctx.prints > 0
          ? ('REPRINT' as const)
          : ('ORIGINAL' as const),
    orderType: order.type,
    table: order.table?.name ?? null,
    business: {
      name: me.tenant.name,
      logoText: me.tenant.branding?.logoText ?? '',
      ...(me.tenant.tagline ? { tagline: me.tenant.tagline } : {}),
      ...(me.tenant.phone ? { phone: me.tenant.phone } : {}),
      ...(me.tenant.taxRegNo ? { taxRegNo: me.tenant.taxRegNo } : {}),
    },
    location: {
      name: location?.name ?? '',
      address: location?.address ?? '',
      showName: me.tenant.receiptShowsLocation ?? false,
    },
    cashier: order.createdBy,
    device: me.device?.name ?? null,
    customer: order.customer ? { name: order.customer.name, phone: order.customer.phone } : null,
    status: order.status,
    footer: settings.receiptFooter,
  };
  if (returnId) {
    const ret = order.returns.find((r) => r.id === returnId);
    if (!ret) throw new Error('Return not found');
    return {
      ...common,
      kind: 'RETURN',
      number: ret.number,
      originalNumber: order.number,
      at: ret.createdAt,
      lines: ret.lines.map((l) => ({
        name: l.name,
        quantity: l.quantity,
        unitPrice: { ...l.amount, amount: Math.round(l.amount.amount / l.quantity) },
        total: l.amount,
      })),
      rows: [],
      total: ret.amount,
      payments: [
        {
          label: `Refund · ${methodLabel[ret.refundMethod]}`,
          amount: ret.amount,
          method: ret.refundMethod,
          refund: true,
        },
      ],
    };
  }
  const t = order.totals;
  const byLine = new Map(t.lines.map((l) => [lineKey(l.productId ?? '', l.serviceType), l]));
  const change = order.payments.find((p) => p.change)?.change;
  return {
    ...common,
    kind: 'SALE',
    number: order.number,
    at: order.paidAt ?? order.createdAt,
    lines: order.lines
      .filter((l) => l.quantity > 0)
      .map((l) => {
        const computed = byLine.get(lineKey(l.productId, l.serviceType));
        return {
          name: l.name,
          quantity: l.quantity,
          unitPrice: computed?.unitPrice ?? l.unitPrice,
          total: computed?.gross ?? l.unitPrice,
          ...(l.serviceType === 'TAKEAWAY' ? { parcel: true } : {}),
        };
      }),
    rows: [
      { label: 'Subtotal', amount: t.subtotal, kind: 'default', code: 'SUBTOTAL' },
      ...(t.lineDiscounts.amount > 0
        ? [
            {
              label: 'Item discounts',
              amount: t.lineDiscounts,
              kind: 'discount' as const,
              code: 'ITEM_DISCOUNTS' as const,
            },
          ]
        : []),
      ...t.billDiscounts.map((d) => ({
        label: d.label,
        amount: d.amount,
        kind: 'discount' as const,
      })),
      ...(t.serviceCharge.amount > 0
        ? [
            {
              label: `Service charge (${t.serviceChargeBps / 100}%)`,
              amount: t.serviceCharge,
              kind: 'charge' as const,
              code: 'SERVICE' as const,
              rateBps: t.serviceChargeBps,
            },
          ]
        : []),
      ...t.charges.map((c) => ({ label: c.label, amount: c.amount, kind: 'charge' as const })),
      ...(t.tax.amount > 0
        ? [
            {
              label: settings.taxLabel,
              amount: t.tax,
              kind: 'charge' as const,
              code: 'TAX' as const,
              rateBps: settings.taxRateBps,
            },
          ]
        : []),
    ],
    total: t.total,
    payments: order.payments
      .filter((p) => p.kind === 'SALE')
      .map((p) => ({
        label: p.method === 'CASH' && p.tendered ? 'Cash tendered' : methodLabel[p.method],
        amount: p.tendered ?? p.amount,
        method: p.method,
        ...(p.method === 'CASH' && p.tendered ? { tendered: true } : {}),
        ...(p.reference ? { reference: p.reference } : {}),
      })),
    ...(change ? { change } : {}),
    ...(order.status === 'VOIDED' ? { returned: voidReturns(order) } : {}),
  };
}
