import type { Money, ServiceType } from '@rbp/types';
import type { ReactNode } from 'react';
import type { CartLineView, CartView } from '../hooks/use-cart';

/**
 * A-407: with Takeaway on as well, the bill shows a Dine-in part and a Takeaway part; otherwise
 * one list with no headers.
 */
export function linePartsOf(
  cart: Pick<CartView, 'parcels' | 'lines'>,
): { part: ServiceType | null; lines: CartLineView[] }[] {
  if (!cart.parcels) return [{ part: null, lines: cart.lines }];
  return [
    { part: 'DINE_IN', lines: cart.lines.filter((l) => !l.parcel) },
    { part: 'TAKEAWAY', lines: cart.lines.filter((l) => l.parcel) },
  ];
}

/** What a part's items come to (after their own discounts). */
export function partTotal(lines: CartLineView[]): Money {
  const currency = lines[0]?.itemTotal.currency ?? 'LKR';
  return { amount: lines.reduce((s, l) => s + l.itemTotal.amount, 0), currency };
}

/** Badges under a line name, with the PARCEL badge first when there is one. */
export function withBadge(first: ReactNode, rest: ReactNode): ReactNode {
  if (!first) return rest;
  return (
    <>
      {first}
      {rest}
    </>
  );
}
