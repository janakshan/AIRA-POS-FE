import type { Order, Payment, PaymentMethod } from '@rbp/types';

/**
 * A-417 split / mixed payment: a bill paid with several tenders, each one its own
 * `POST /orders/{id}/payments` (the server takes part payments; BACKEND_TICKET_OFFLINE_03 adds a
 * one-request batch later). These are the till's sums; the server re-checks every one.
 */

/** Sale payments already taken on the order (captured, not refunds), oldest first. */
export function saleTenders(order: Pick<Order, 'payments'> | null | undefined): Payment[] {
  return (order?.payments ?? []).filter((p) => p.kind === 'SALE' && p.status === 'CAPTURED');
}

/** What the order has been paid so far: the server's figure when it sends one, else the sum. */
export function amountPaid(order: Pick<Order, 'payments' | 'totals'> | null | undefined): number {
  if (!order) return 0;
  if (order.totals.amountPaid) return order.totals.amountPaid.amount;
  return saleTenders(order).reduce((sum, p) => sum + p.amount.amount, 0);
}

export interface TenderPlan {
  /** Kept against the bill by this tender. */
  amount: number;
  /** Cash handed back (cash only: what was handed over less what is owed). */
  change: number;
  /** Leaves something still to pay. */
  part: boolean;
  /** Can be taken: something to take, and no more than what is owed (cash may be more). */
  valid: boolean;
}

/**
 * One tender against what is still owed (`due`). Cash: `entry` is what was handed over; it pays
 * at most what is owed and the rest is change. Other methods: `entry` is the amount (none = all
 * that is owed); more than is owed is refused, as the server would (PAYMENT_EXCEEDS_DUE).
 */
export function planTender(method: PaymentMethod, due: number, entry: number): TenderPlan {
  if (method === 'CASH') {
    const amount = Math.min(entry, due);
    return {
      amount,
      change: Math.max(entry - due, 0),
      part: amount < due,
      valid: due > 0 && entry > 0,
    };
  }
  const amount = entry > 0 ? entry : due;
  return { amount, change: 0, part: amount < due, valid: due > 0 && amount <= due };
}

/** The change handed back across a bill's cash tenders. */
export function changeGiven(order: Pick<Order, 'payments'>): number {
  return saleTenders(order).reduce((sum, p) => sum + (p.change?.amount ?? 0), 0);
}

/** Most people a bill can be shared between in equal parts on the till. */
export const MAX_SHARES = 8;

/**
 * Split in equal parts (FRONTEND_TICKET_OFFLINE_03): what the next person pays when the bill is
 * shared by `shares` people and `taken` of them have paid. What is left is shared by those left,
 * rounded down to the minor unit; the last person pays the rest, so the parts add up exactly
 * (1,000.00 by 3 = 333.33, 333.33, 333.34).
 */
export function equalShare(due: number, shares: number, taken: number): number {
  const left = Math.max(shares - taken, 1);
  return left === 1 ? due : Math.floor(due / left);
}
