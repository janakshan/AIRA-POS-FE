import type { Money, Order } from '@rbp/types';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useOrders } from '../api/orders';

/**
 * A-377: every sale at this location that isn't paid yet — open (on a table, or sent to the
 * kitchen) and held — so a forgotten payment is seen before the till is left (Sign out) and on
 * Reports. Only for people who sell; empty for everyone else.
 */
export function useUnpaidSales(): {
  orders: Order[];
  total: Money;
  isPending: boolean;
} {
  const { can } = useAccess();
  const enabled = can('pos.sale.create');
  const open = useOrders({ status: 'OPEN', pageSize: 100 }, enabled);
  const held = useOrders({ status: 'HELD', pageSize: 100 }, enabled);
  const orders = enabled
    ? [...(open.data?.items ?? []), ...(held.data?.items ?? [])].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt),
      )
    : [];
  const currency = orders[0]?.totals.total.currency ?? 'LKR';
  return {
    orders,
    total: { amount: orders.reduce((n, o) => n + o.totals.total.amount, 0), currency },
    isPending: enabled && (open.isPending || held.isPending),
  };
}
