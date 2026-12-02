import type { Money, Order, PaymentMethod } from '@rbp/types';

/**
 * What a voided sale gave back (BACKEND_TICKET_VOID): the void turns every sale payment into a
 * REFUND row of the same method and amount. One entry per method, in the order they were paid,
 * for "VOIDED — Rs 1,200.00 cash returned" on the receipt. Empty unless the sale is VOIDED.
 */
export function voidReturns(
  order: Pick<Order, 'status' | 'payments'>,
): { method: PaymentMethod; amount: Money }[] {
  if (order.status !== 'VOIDED') return [];
  const byMethod = new Map<PaymentMethod, Money>();
  for (const p of order.payments) {
    if (p.kind !== 'REFUND' || p.status !== 'CAPTURED') continue;
    const so = byMethod.get(p.method);
    byMethod.set(p.method, so ? { ...so, amount: so.amount + p.amount.amount } : p.amount);
  }
  return [...byMethod].map(([method, amount]) => ({ method, amount }));
}
