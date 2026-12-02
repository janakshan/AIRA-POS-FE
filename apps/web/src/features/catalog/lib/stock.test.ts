import type { LocationProduct } from '@rbp/types';
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { canSell, sellableQty, stockChip } from './stock';

type P = Pick<LocationProduct, 'isAvailable' | 'stock' | 'stockNote'>;
const t = ((key: string, o?: { count?: number }) =>
  o?.count !== undefined ? `${key}:${o.count}` : key) as unknown as TFunction;
const item = (onHand: number | null, status: 'OK' | 'LOW' | 'OUT' = 'OK'): P => ({
  isAvailable: true,
  stock: onHand === null ? null : { onHand, minStock: 2, unit: 'pcs', status },
});

describe('stock rules at the till (A-405)', () => {
  it('blocks an item at 0 by default and lets it through under WARN', () => {
    expect(canSell(item(0, 'OUT'))).toBe(false);
    expect(canSell(item(0, 'OUT'), 'BLOCK')).toBe(false);
    expect(canSell(item(0, 'OUT'), 'WARN')).toBe(true);
    expect(canSell(item(-2, 'OUT'), 'WARN')).toBe(true);
  });

  it('never sells an item switched off, whatever the rule', () => {
    expect(canSell({ ...item(5), isAvailable: false }, 'WARN')).toBe(false);
  });

  it('keeps showing "out of stock" on a tile that can still be sold under WARN', () => {
    expect(stockChip(item(0, 'OUT'), t, 'WARN')).toBe('common:pos.outOfStock');
    expect(stockChip(item(0, 'OUT'), t)).toBeUndefined();
    expect(stockChip(item(1, 'LOW'), t, 'WARN')).toBe('common:pos.left:1');
  });

  it('counts what is on hand, never below zero, and untracked items as unlimited', () => {
    expect(sellableQty(item(3))).toBe(3);
    expect(sellableQty(item(-1, 'OUT'))).toBe(0);
    expect(sellableQty(item(null))).toBe(Number.POSITIVE_INFINITY);
  });
});
