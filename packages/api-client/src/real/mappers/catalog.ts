import type {
  Category,
  CategoryTreeNode,
  CreateProductRequest,
  LocationId,
  LocationProduct,
  LocationStock,
  Product,
  QuickPadLayout,
  StockStatus,
  UpdateProductRequest,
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
    isAvailable: row?.isAvailable ?? false,
    ...(row?.stockNote ? { stockNote: row.stockNote } : {}),
    quickPadOrder: row?.quickPadOrder ?? 0,
    showOnQuickPad: product.showOnQuickPad,
    enabled: row?.enabled ?? false,
    stationId: row?.stationId ?? null,
    serviceCharge: row?.serviceCharge ?? false,
    // The backend keeps a level row for every product; only products with a stock unit count.
    stock: product.stockUnit ? toLocationStock(level, product.stockUnit) : null,
  };
}

export function toQuickPad(
  row: Row,
  locationId: string,
  deviceId: string | null,
  source: QuickPadLayout['source'],
): QuickPadLayout {
  return {
    locationId: locationId as LocationId,
    deviceId,
    source,
    categoryOrder: row?.categoryOrder ?? [],
    categoryColors: row?.categoryColors ?? {},
    productOrder: row?.productOrder ?? {},
    updatedAt: row?.updatedAt ? iso(row.updatedAt) : null,
  };
}
