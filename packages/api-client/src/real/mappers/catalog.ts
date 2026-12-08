import {
  type Category,
  type CategoryTreeNode,
  type CreateProductRequest,
  type LocationId,
  type LocationProduct,
  type LocationStock,
  type Money,
  type OrderTypePrices,
  PRICED_ORDER_TYPES,
  type Product,
  type QuickPadLayout,
  type StockStatus,
  TILE_COLUMN_CHOICES,
  TILE_SHADES,
  type TileShade,
  type UpdateProductRequest,
} from '@rbp/types';
import { compact, iso, money, type Row } from '../http';

export function toCategory(row: Row): Category {
  return {
    id: row.id,
    tenantId: row.tenantId,
    parentId: row.parentId ?? null,
    code: row.code,
    name: row.name,
    nameTranslations: row.nameTranslations ?? {},
    color: row.color,
    imageUrl: row.imageUrl ?? null,
    sortOrder: row.sortOrder ?? 0,
    isActive: row.isActive ?? true,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** Depth-first order with depth/path/counts, as `GET /categories?tree=true` returns it. */
export function toCategoryTree(categories: Category[], products: Product[]): CategoryTreeNode[] {
  const byParent = new Map<string | null, Category[]>();
  for (const c of categories) {
    const siblings = byParent.get(c.parentId) ?? [];
    siblings.push(c);
    byParent.set(c.parentId, siblings);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }
  const productCount = new Map<string, number>();
  for (const p of products)
    productCount.set(p.categoryId, (productCount.get(p.categoryId) ?? 0) + 1);

  const out: CategoryTreeNode[] = [];
  const known = new Set(categories.map((c) => c.id));
  const walk = (parentId: string | null, depth: number, path: string[]) => {
    for (const c of byParent.get(parentId) ?? []) {
      out.push({
        ...c,
        depth,
        path,
        childCount: byParent.get(c.id)?.length ?? 0,
        productCount: productCount.get(c.id) ?? 0,
      });
      walk(c.id, depth + 1, [...path, c.name]);
    }
  };
  walk(null, 0, []);
  // Orphans (parent missing) still show, at the top level.
  for (const c of categories) {
    if (c.parentId && !known.has(c.parentId) && !out.some((n) => n.id === c.id)) {
      out.push({
        ...c,
        depth: 0,
        path: [],
        childCount: 0,
        productCount: productCount.get(c.id) ?? 0,
      });
    }
  }
  return out;
}

/** A category and every category below it. */
export function descendantIds(categories: Category[], rootId: string): Set<string> {
  const ids = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of categories) {
      if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) {
        ids.add(c.id);
        grew = true;
      }
    }
  }
  return ids;
}

export function toProduct(row: Row): Product {
  const portion =
    row.portionDescription != null
      ? compact({
          description: row.portionDescription as string,
          grams: row.portionGrams ?? undefined,
          perPack: row.portionPerPack ?? undefined,
        })
      : undefined;
  return {
    id: row.id,
    tenantId: row.tenantId,
    categoryId: row.categoryId,
    code: row.code,
    name: row.name,
    nameTranslations: row.nameTranslations ?? {},
    ...(row.description ? { description: row.description } : {}),
    imageUrl: row.imageUrl ?? null,
    basePrice: money(row.basePriceMinor, row.currency ?? 'LKR'),
    taxMode: row.taxMode,
    barcodes: (row.barcodes ?? []).map((b: Row) => (typeof b === 'string' ? b : b.code)),
    isActive: row.isActive ?? true,
    showOnQuickPad: row.showOnQuickPad ?? true,
    trackStock: row.trackStock ?? true,
    ...(row.stockUnit ? { stockUnit: row.stockUnit } : {}),
    kind: row.kind ?? 'ITEM',
    ...(portion ? { portion } : {}),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function toProductBody(body: CreateProductRequest | UpdateProductRequest) {
  return compact({
    categoryId: body.categoryId,
    code: body.code,
    name: body.name,
    nameTranslations: body.nameTranslations,
    description: body.description,
    imageUrl: body.imageUrl ?? undefined,
    basePriceMinor: body.basePrice?.amount,
    taxMode: body.taxMode,
    barcodes: body.barcodes,
    showOnQuickPad: body.showOnQuickPad,
    trackStock: body.trackStock,
    isActive: 'isActive' in body ? body.isActive : undefined,
  });
}

export function stockStatus(onHand: number, minStock: number): StockStatus {
  if (onHand <= 0) return 'OUT';
  if (onHand <= minStock) return 'LOW';
  return 'OK';
}

export function toLocationStock(
  level: Row | undefined,
  unit: string | undefined,
): LocationStock | null {
  if (!level) return null;
  return {
    onHand: level.onHand,
    minStock: level.minStock,
    unit: (unit ?? 'pcs') as LocationStock['unit'],
    status: stockStatus(level.onHand, level.minStock),
  };
}

/** Product + its row for this location (null = not sold here). */
/**
 * A-313: `orderTypePricesMinor` ({ DINE_IN: 15000, … }) as proposed in
 * docs/qa/done/BACKEND_TICKET_ORDER_TYPE_PRICES.md. Until the server sends it, every order type sells
 * at the standard price.
 */
function orderTypePrices(row: Row | null, currency: Money['currency']) {
  const raw = row?.orderTypePricesMinor as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== 'object') return {};
  const prices: OrderTypePrices = {};
  for (const type of PRICED_ORDER_TYPES) {
    const amount = raw[type];
    if (typeof amount === 'number') prices[type] = money(amount, currency);
  }
  return Object.keys(prices).length ? { orderTypePrices: prices } : {};
}

export function toLocationProduct(
  product: Product,
  locationId: string,
  row: Row | null,
  level: Row | undefined,
): LocationProduct {
  const override = row?.priceOverrideMinor ?? null;
  const currency = product.basePrice.currency;
  return {
    productId: product.id,
    locationId: locationId as LocationId,
    categoryId: product.categoryId,
    code: product.code,
    name: product.name,
    nameTranslations: product.nameTranslations,
    imageUrl: product.imageUrl,
    barcodes: product.barcodes,
    taxMode: product.taxMode,
    price: override === null ? product.basePrice : money(override, currency),
    priceOverride: override === null ? null : money(override, currency),
    ...orderTypePrices(row, currency),
    isAvailable: row?.isAvailable ?? false,
    ...(row?.stockNote ? { stockNote: row.stockNote } : {}),
    quickPadOrder: row?.quickPadOrder ?? 0,
    showOnQuickPad: product.showOnQuickPad,
    enabled: row?.enabled ?? false,
    stationId: row?.stationId ?? null,
    serviceCharge: row?.serviceCharge ?? false,
    // The backend keeps a level row for every product; only products with a stock unit that
    // keep stock count.
    stock:
      product.stockUnit && product.trackStock !== false
        ? toLocationStock(level, product.stockUnit)
        : null,
  };
}

/** Reserved categoryColors key carrying the Quick Pad tile shade (BE-GAP, A-315). */
export const TILE_SHADE_KEY = '__tileShade';
/** Reserved categoryColors key: "bright" / "colourful" for the till's colours (BE-GAP, A-415). */
export const TILE_COLOURS_KEY = '__tileColours';
/** Reserved categoryColors key carrying the Quick Pad items-per-row count (BE-GAP, A-316). */
export const TILE_COLUMNS_KEY = '__tileColumns';
/** Reserved categoryColors key: "1" when a second tap adds one more (BE-GAP, A-329). */
export const TAP_ADDS_MORE_KEY = '__tapAddsMore';
/** Prefix of categoryColors keys carrying a per-item tile colour, `p:<productId>` (BE-GAP, A-317). */
export const PRODUCT_COLOR_PREFIX = 'p:';

export function toQuickPad(
  row: Row,
  locationId: string,
  deviceId: string | null,
  source: QuickPadLayout['source'],
): QuickPadLayout {
  // BE-GAP: the layout has no tile-shade / items-per-row fields; they ride in the categoryColors
  // JSON (A-315, A-316).
  const {
    [TILE_SHADE_KEY]: shade,
    [TILE_COLOURS_KEY]: colourStrength,
    [TILE_COLUMNS_KEY]: columnsText,
    [TAP_ADDS_MORE_KEY]: tapAddsMore,
    ...colors
  } = (row?.categoryColors ?? {}) as Record<string, string>;
  const categoryColors: Record<string, string> = {};
  const productColors: Record<string, string> = {};
  for (const [key, value] of Object.entries(colors)) {
    if (key.startsWith(PRODUCT_COLOR_PREFIX))
      productColors[key.slice(PRODUCT_COLOR_PREFIX.length)] = value;
    else categoryColors[key] = value;
  }
  return {
    locationId: locationId as LocationId,
    deviceId,
    source,
    categoryOrder: row?.categoryOrder ?? [],
    categoryColors,
    productOrder: row?.productOrder ?? {},
    tileShade: (TILE_SHADES as readonly string[]).includes(shade ?? '')
      ? (shade as TileShade)
      : 'light',
    tileColours:
      colourStrength === 'bright' || colourStrength === 'colourful' ? colourStrength : 'soft',
    tileColumns: (TILE_COLUMN_CHOICES as readonly number[]).includes(Number(columnsText))
      ? Number(columnsText)
      : null,
    productColors,
    tapAddsMore: tapAddsMore === '1',
    updatedAt: row?.updatedAt ? iso(row.updatedAt) : null,
  };
}
