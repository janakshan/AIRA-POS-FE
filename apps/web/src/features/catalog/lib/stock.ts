import type { LocationProduct, StockAtSale } from '@rbp/types';
import type { TFunction } from 'i18next';

/** INV: at 0 on hand an item is out of stock. */
export const isOutOfStock = (p: Pick<LocationProduct, 'stock'>) => !!p.stock && p.stock.onHand <= 0;

/**
 * Whether the till lets the item be added. Under the location's BLOCK rule (default) an item at 0
 * can't be sold; under WARN it can, with a warning, and stock goes below zero (A-405).
 */
export const canSell = (
  p: Pick<LocationProduct, 'isAvailable' | 'stock'>,
  rule: StockAtSale = 'BLOCK',
) => p.isAvailable && (rule === 'WARN' || !isOutOfStock(p));

/** Units on hand that a sale can take without going below zero (Infinity when not tracked). */
export const sellableQty = (p: Pick<LocationProduct, 'stock'> | undefined) =>
  p?.stock ? Math.max(0, p.stock.onHand) : Number.POSITIVE_INFINITY;

/**
 * Tile chip: "1 ready" (REC-005 prepared plates), "Out of stock" for an item that can still be
 * sold under WARN, "3 left" when low, else the stock note.
 */
export function stockChip(
  p: Pick<LocationProduct, 'stock' | 'stockNote'>,
  t: TFunction,
  rule: StockAtSale = 'BLOCK',
) {
  if (p.stock?.prepared) return t('common:pos.ready', { count: p.stock.prepared });
  if (rule === 'WARN' && isOutOfStock(p)) return t('common:pos.outOfStock');
  if (p.stock?.status === 'LOW') return t('common:pos.left', { count: p.stock.onHand });
  return p.stockNote;
}

export function unavailableLabel(p: Pick<LocationProduct, 'isAvailable' | 'stock'>, t: TFunction) {
  return p.isAvailable && isOutOfStock(p)
    ? t('common:pos.outOfStock')
    : t('common:pos.unavailable');
}
