import type { LocationProduct } from '@rbp/types';
import type { PadCategory, PadModel } from '@/features/catalog/lib/quick-pad-model';

export interface PadItem {
  product: LocationProduct;
  /** The category the product sits in directly (for its colour and group header). */
  category: PadCategory;
}

/**
 * Everything a cashier can sell under one category: its own items first, then each subcategory's
 * (and theirs, depth-first), all in Quick Pad button order. Lets Classic show a whole parent
 * category ("Rice") without drilling into "Fried Rice" / "Biriyani".
 */
export function productsUnder(model: PadModel, categoryId: string): PadItem[] {
  const node = model.byId.get(categoryId);
  if (!node) return [];
  return [
    ...node.products.map((product) => ({ product, category: node })),
    ...model.childrenOf(categoryId).flatMap((child) => productsUnder(model, child.id)),
  ];
}
