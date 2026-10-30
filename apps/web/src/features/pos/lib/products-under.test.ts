import type { CategoryTreeNode, LocationProduct } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { buildPadModel } from '@/features/catalog/lib/quick-pad-model';
import { productsUnder } from './products-under';

const cat = (id: string, parentId: string | null, depth: number) =>
  ({ id, parentId, depth, name: id, color: 'red', imageUrl: null }) as unknown as CategoryTreeNode;
const product = (productId: string, categoryId: string, quickPadOrder: number) =>
  ({ productId, categoryId, quickPadOrder, showOnQuickPad: true }) as unknown as LocationProduct;

// Depth-first, as the API returns it: Rice › (Rice and Curry › Seafood), Fried Rice; Kottu.
const tree = [
  cat('rice', null, 0),
  cat('rnc', 'rice', 1),
  cat('seafood', 'rnc', 2),
  cat('fried', 'rice', 1),
  cat('kottu', null, 0),
];
const products = [
  product('lamprais', 'rice', 1),
  product('chicken', 'rnc', 1),
  product('veg', 'rnc', 2),
  product('prawn', 'seafood', 1),
  product('nasi', 'fried', 1),
  product('cheese', 'kottu', 1),
];

describe('productsUnder', () => {
  const model = buildPadModel(tree, products, undefined);
  const ids = (id: string) => productsUnder(model, id).map((i) => i.product.productId);

  it('lists the parent’s own items, then each subcategory depth-first', () => {
    expect(ids('rice')).toEqual(['lamprais', 'chicken', 'veg', 'prawn', 'nasi']);
  });

  it('keeps each item’s own category for its colour and group header', () => {
    expect(productsUnder(model, 'rice').map((i) => i.category.id)).toEqual([
      'rice',
      'rnc',
      'rnc',
      'seafood',
      'fried',
    ]);
  });

  it('narrows to one subcategory, and is empty for an unknown one', () => {
    expect(ids('rnc')).toEqual(['chicken', 'veg', 'prawn']);
    expect(ids('nope')).toEqual([]);
  });
});
