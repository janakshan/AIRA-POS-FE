import type { CategoryTreeNode, LocationProduct, QuickPadLayout } from '@rbp/types';
import { SWATCH_COLORS } from '@rbp/ui';

/** A category as the Quick Pad shows it at one location. */
export interface PadCategory {
  id: string;
  parentId: string | null;
  /** In the UI language when `localize` was given. */
  name: string;
  /** Location override, else the category colour. */
  color: string;
  imageUrl: string | null;
  /** Products directly in this category, in button order. */
  products: LocationProduct[];
  /** Products in this category and all descendants. */
  total: number;
}

export interface PadModel {
  byId: Map<string, PadCategory>;
  /** Visible (has products somewhere below) children of a level, in button order. */
  childrenOf: (parentId: string | null) => PadCategory[];
  /** All children regardless of products (designer). */
  allChildrenOf: (parentId: string | null) => PadCategory[];
  /**
   * An item's tile colour (A-317): its own if the layout gives one, else an automatic one from the
   * swatch palette, so neighbouring items differ, as on the old POS.
   */
  colorOf: (productId: string, category: Pick<PadCategory, 'color'>) => string;
}

/**
 * Join the category tree, the location's layout and what it sells into the Quick Pad structure.
 * Shared by POS-001 and the CAT-007 designer so the preview is exactly what cashiers see.
 */
export function buildPadModel(
  tree: CategoryTreeNode[],
  products: LocationProduct[],
  layout:
    | (Pick<QuickPadLayout, 'categoryOrder' | 'categoryColors' | 'productOrder'> &
        Partial<Pick<QuickPadLayout, 'productColors'>>)
    | undefined,
  localize: (item: {
    name: string;
    nameTranslations?: CategoryTreeNode['nameTranslations'];
  }) => string = (item) => item.name,
): PadModel {
  const order = new Map((layout?.categoryOrder ?? tree.map((c) => c.id)).map((id, i) => [id, i]));
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;

  const byProduct = new Map<string, LocationProduct[]>();
  for (const p of products.filter((x) => x.showOnQuickPad !== false))
    byProduct.set(p.categoryId, [...(byProduct.get(p.categoryId) ?? []), p]);

  const byId = new Map<string, PadCategory>();
  for (const c of tree) {
    const direct = byProduct.get(c.id) ?? [];
    const productRank = new Map(
      (layout?.productOrder[c.id] ?? []).map((id, i) => [id as string, i]),
    );
    byId.set(c.id, {
      id: c.id,
      parentId: c.parentId,
      name: localize(c),
      color: layout?.categoryColors[c.id] ?? c.color,
      imageUrl: c.imageUrl,
      products: [...direct].sort(
        (a, b) =>
          (productRank.get(a.productId) ?? Number.MAX_SAFE_INTEGER) -
            (productRank.get(b.productId) ?? Number.MAX_SAFE_INTEGER) ||
          a.quickPadOrder - b.quickPadOrder,
      ),
      total: 0,
    });
  }
  // Automatic item colours: the palette in turn, in category-then-button order, so items next to
  // each other (also across sub-categories under "All") get different colours. Keyed by position,
  // so they stay put while selling and only shift when the items are reordered.
  const autoColors = new Map<string, string>();
  let n = 0;
  for (const c of tree)
    for (const p of byId.get(c.id)?.products ?? [])
      autoColors.set(p.productId, SWATCH_COLORS[n++ % SWATCH_COLORS.length] ?? c.color);

  // Tree is depth-first, so walking it backwards adds children before parents.
  for (const c of [...tree].reverse()) {
    const node = byId.get(c.id);
    if (!node) continue;
    node.total += node.products.length;
    if (c.parentId) {
      const parent = byId.get(c.parentId);
      if (parent) parent.total += node.total;
    }
  }

  const allChildrenOf = (parentId: string | null) =>
    [...byId.values()]
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => rank(a.id) - rank(b.id));
  return {
    byId,
    allChildrenOf,
    colorOf: (productId, category) =>
      layout?.productColors?.[productId] ?? autoColors.get(productId) ?? category.color,
    childrenOf: (parentId) => allChildrenOf(parentId).filter((c) => c.total > 0),
  };
}

/**
 * Reorder `ids` (siblings) inside the global `order`, keeping the slots the siblings occupy.
 * Non-sibling positions never move. Siblings the saved order doesn't know yet (categories created
 * after the layout was last saved) get slots at the end first, or they could never be moved.
 */
export function reorderWithin(order: string[], siblingsInNewOrder: string[]): string[] {
  const known = new Set(order);
  const base = [...order, ...siblingsInNewOrder.filter((id) => !known.has(id))];
  const siblingSet = new Set(siblingsInNewOrder);
  const queue = [...siblingsInNewOrder];
  return base.map((id) => (siblingSet.has(id) ? (queue.shift() ?? id) : id));
}

/**
 * Where to open a level so items show straight away: the first category (button order, depth
 * first) under `parentId` that has items of its own. `level` is the category whose children list
 * holds it (null = top level); `selected` is that category. Null when nothing below is sold.
 */
export function firstWithProducts(
  model: Pick<PadModel, 'childrenOf'>,
  parentId: string | null,
): { level: string | null; selected: string } | null {
  for (const c of model.childrenOf(parentId)) {
    if (c.products.length > 0) return { level: parentId, selected: c.id };
    const below = firstWithProducts(model, c.id);
    if (below) return below;
  }
  return null;
}
