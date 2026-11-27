import { describe, expect, it } from 'vitest';
import type { CategoryTreeNode, LocationProduct } from '@rbp/types';
import { SWATCH_COLORS } from '@rbp/ui';
import { buildPadModel, firstWithProducts, reorderWithin } from './quick-pad-model';

describe('buildPadModel colorOf (A-317)', () => {
  it("uses an item's own colour, else the palette in turn", () => {
    const tree = [
      { id: 'c1', parentId: null, name: 'Kottu', color: 'purple', imageUrl: null },
    ] as unknown as CategoryTreeNode[];
    const products = [
      { productId: 'p1', categoryId: 'c1', quickPadOrder: 0 },
      { productId: 'p2', categoryId: 'c1', quickPadOrder: 1 },
    ] as unknown as LocationProduct[];
    const model = buildPadModel(tree, products, {
      categoryOrder: ['c1'],
      categoryColors: {},
      productOrder: {},
      productColors: { p1: 'red' },
    });
    const kottu = model.byId.get('c1')!;
    expect(model.colorOf('p1', kottu)).toBe('red');
    // p2 is the second item, so it gets the second palette colour.
    expect(model.colorOf('p2', kottu)).toBe(SWATCH_COLORS[1]);
    expect(model.colorOf('p1', kottu)).not.toBe(model.colorOf('p2', kottu));
  });
});

describe('reorderWithin', () => {
  it('moves siblings within the slots they hold', () => {
    expect(reorderWithin(['a', 'x', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'x', 'a', 'b']);
  });

  it('reorders categories the saved order does not contain yet', () => {
    // Layout saved before the categories were created: none of them are in the order.
    expect(reorderWithin(['old1', 'old2'], ['n2', 'n1', 'n3'])).toEqual([
      'old1',
      'old2',
      'n2',
      'n1',
      'n3',
    ]);
  });

  it('handles a mix of known and new siblings', () => {
    expect(reorderWithin(['a', 'x', 'b'], ['n', 'b', 'a'])).toEqual(['n', 'x', 'b', 'a']);
  });
});

describe('firstWithProducts', () => {
  const tree = [
    { id: 'kottu', parentId: null, name: 'Kottu', color: 'purple', imageUrl: null },
    { id: 'chicken', parentId: 'kottu', name: 'Chicken', color: 'red', imageUrl: null },
    { id: 'tea', parentId: null, name: 'Tea', color: 'blue', imageUrl: null },
  ] as unknown as CategoryTreeNode[];
  const layout = {
    categoryOrder: ['kottu', 'chicken', 'tea'],
    categoryColors: {},
    productOrder: {},
  };

  it('drills into a parent that only has items in sub-categories', () => {
    const products = [
      { productId: 'p1', categoryId: 'chicken', quickPadOrder: 0 },
      { productId: 'p2', categoryId: 'tea', quickPadOrder: 0 },
    ] as unknown as LocationProduct[];
    const model = buildPadModel(tree, products, layout);
    expect(firstWithProducts(model, null)).toEqual({ level: 'kottu', selected: 'chicken' });
  });

  it('stops at the first category with items of its own', () => {
    const products = [
      { productId: 'p1', categoryId: 'kottu', quickPadOrder: 0 },
      { productId: 'p2', categoryId: 'chicken', quickPadOrder: 0 },
    ] as unknown as LocationProduct[];
    const model = buildPadModel(tree, products, layout);
    expect(firstWithProducts(model, null)).toEqual({ level: null, selected: 'kottu' });
  });

  it('is null when nothing is sold', () => {
    expect(firstWithProducts(buildPadModel(tree, [], layout), null)).toBeNull();
  });
});
