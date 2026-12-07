import type { LocationStock, StockUnit } from './inventory';
import type { SensitiveActionContext } from './audit';
import type {
  CategoryId,
  IsoDateTime,
  LocationId,
  Money,
  Paginated,
  ProductId,
  TenantId,
} from './common';

/** Names in the other UI languages (REQ-861…883). English `name` is the fallback. */
export type NameTranslations = Partial<Record<'ta' | 'si', string>>;

/**
 * Button image as a data: URL (downscaled on upload) or an https URL. The real API will store
 * an uploaded asset and return its URL; the contract is the same.
 */
export type ImageUrl = string;

/**
 * CAT-001/002. Tenant-wide and multi-level (REQ-114…136: Rice → Fried Rice → …).
 * Availability and price per location live on LocationProduct.
 */
export interface Category {
  id: CategoryId;
  tenantId: TenantId;
  /** null = top level. */
  parentId: CategoryId | null;
  code: string;
  name: string;
  nameTranslations: NameTranslations;
  /** Any CSS colour; drives Quick Pad tile accents. */
  color: string;
  imageUrl: ImageUrl | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** A category in depth-first tree order (`GET /categories?tree=true`). */
export interface CategoryTreeNode extends Category {
  depth: number;
  /** Ancestor names from the root, excluding this category. */
  path: string[];
  childCount: number;
  /** Products directly in this category (not descendants). */
  productCount: number;
}

export type TaxMode = 'INCLUSIVE' | 'EXCLUSIVE';

/** CAT-003/004. Tenant-wide product master. */
export type ProductKind = 'ITEM' | 'INGREDIENT';

/** REC-004, e.g. "150 g boneless", 150 g, a 1 kg pack = 6 portions. Prototype shape. */
export interface PortionDefinition {
  description: string;
  grams?: number;
  perPack?: number;
}

export interface Product {
  id: ProductId;
  tenantId: TenantId;
  categoryId: CategoryId;
  /** SKU / PLU, unique per tenant. */
  code: string;
  name: string;
  nameTranslations: NameTranslations;
  description?: string;
  imageUrl: ImageUrl | null;
  basePrice: Money;
  taxMode: TaxMode;
  barcodes: string[];
  isActive: boolean;
  showOnQuickPad: boolean;
  /**
   * Keep stock for it (default true). Off for dishes: sales, kitchen wastage, staff meals and
   * returns move no stock, and stock screens leave it out.
   */
  trackStock?: boolean;
  /** How stock is counted (INV-*); pcs when unset. */
  stockUnit?: StockUnit;
  /** REC-001: kitchen ingredients are stock-only products, never sold on the POS. Unset = ITEM. */
  kind?: ProductKind;
  /** REC-004: what one portion of an ingredient is. */
  portion?: PortionDefinition;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/**
 * Restaurant order types that can have their own selling price at a location (A-313), e.g. a
 * juice that's 100 for takeaway but 150 at a table. RETAIL always sells at the standard price.
 */
export const PRICED_ORDER_TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY'] as const;
export type PricedOrderType = (typeof PRICED_ORDER_TYPES)[number];

/** Per-order-type prices at one location; a missing type sells at the standard price. */
export type OrderTypePrices = Partial<Record<PricedOrderType, Money>>;

/**
 * A product as sold at one location (CAT-005/006, POS-001).
 * `price` is the effective (standard) selling price: `priceOverride ?? product.basePrice`.
 * `orderTypePrices` replace it for those restaurant order types (A-313).
 */
export interface LocationProduct {
  productId: ProductId;
  locationId: LocationId;
  categoryId: CategoryId;
  code: string;
  name: string;
  nameTranslations: NameTranslations;
  imageUrl: ImageUrl | null;
  /** For scanner / code entry at the POS (POS-002). */
  barcodes: string[];
  taxMode: TaxMode;
  price: Money;
  priceOverride: Money | null;
  /** A-313: the price for these order types here instead of `price`. Missing/empty = none. */
  orderTypePrices?: OrderTypePrices;
  isAvailable: boolean;
  /** e.g. "3 left". */
  stockNote?: string;
  quickPadOrder: number;
  /** false = still sold (search / scan) but gets no Quick Pad button. */
  showOnQuickPad?: boolean;
  /** Sold at this location. Only `false` in the back-office view (`all=true`). */
  enabled: boolean;
  /** Where the KOT prints / kitchen display routes this item (REQ-354…361). null = no KOT. */
  stationId: string | null;
  /** Service charge applies to this item at this location (REQ-463…483). */
  serviceCharge: boolean;
  /** Live stock here (INV-*); null when not tracked. At 0 it can't be sold. */
  stock?: LocationStock | null;
}

/** A kitchen/bar/bakery station at a location, with the printer its tickets go to. */
export interface KitchenStation {
  id: string;
  locationId: LocationId;
  code: string;
  name: string;
  /** Simulated printer name (hardware is simulated in the prototype, INS-421…434). */
  printerName: string;
}

export interface LocationProductListParams {
  /** Back office only: another allowed location instead of the X-Location-Id one. */
  locationId?: string;
  /** Include products this location does not sell (enabled: false). Requires catalog.manage. */
  all?: boolean;
}

/** CAT-005: switch a product on/off for a location and set its availability. Never deletes. */
export interface UpdateLocationProductRequest {
  enabled?: boolean;
  isAvailable?: boolean;
  stockNote?: string | null;
  stationId?: string | null;
  serviceCharge?: boolean;
}

/**
 * CAT-006 price grid row. `prices[locationId]` is the location override (null = uses base price);
 * `orderTypePrices[locationId]` the order-type prices there (A-313).
 */
export interface PriceMatrixRow {
  productId: ProductId;
  code: string;
  name: string;
  categoryId: CategoryId;
  basePrice: Money;
  prices: Record<string, Money | null>;
  orderTypePrices?: Record<string, OrderTypePrices>;
  /** Whether the product is sold at each location. */
  enabled: Record<string, boolean>;
}

export interface PriceMatrix extends Paginated<PriceMatrixRow> {
  locations: { id: LocationId; code: string; name: string }[];
}

export interface PriceMatrixParams {
  page?: number;
  pageSize?: number;
  search?: string;
  categoryId?: string;
}

export interface PriceChange {
  productId: string;
  /** null = the tenant-wide base price. */
  locationId: string | null;
  /** null clears a location override (not allowed for the base price). */
  price: Money | null;
  /**
   * A-313: set this order type's price at the location instead of the standard one (needs a
   * `locationId`). null `price` removes it, so the order type sells at the standard price again.
   */
  orderType?: PricedOrderType;
}

export interface UpdatePricesRequest {
  changes: PriceChange[];
  /** Required when any change lowers an effective selling price (pos.price.override, REQ-224). */
  verification?: SensitiveActionContext;
}

export interface UpdatePricesResponse {
  updated: number;
}

/**
 * CAT-007 Quick Pad layout. Resolved Location → Device (INS-297…321): a device uses its own
 * layout when one is saved, otherwise the location's, otherwise the catalog default order.
 */
export interface QuickPadLayout {
  locationId: LocationId;
  /** Set when this layout (or the request) is for one device. */
  deviceId: string | null;
  /** Where the returned order came from. */
  source: 'device' | 'location' | 'default';
  /** Every category id in display order; siblings are ordered by their position here. */
  categoryOrder: string[];
  /** Per-location button colour overrides. */
  categoryColors: Record<string, string>;
  /** Product id button order per category id. */
  productOrder: Record<string, string[]>;
  /** How strongly classic POS item tiles are tinted with their category colour (A-315). */
  tileShade: TileShade;
  /**
   * Soft (default) draws tile, category and classic button colours as stored; Bright turns their
   * colour up when drawn; Colourful snaps each to the old POS's light, cheerful palette (A-415).
   * Stored colours never change.
   */
  tileColours: TileColourStrength;
  /** Classic POS item tiles side by side in a row; null = as many as fit (A-316). */
  tileColumns: number | null;
  /** Per-item tile colours (product id → colour), over the category colour (A-317). */
  productColors: Record<string, string>;
  /**
   * Tapping an item already on the bill adds one more. Off (default): the tap only selects its
   * line, and − / + change the quantity, so a double tap can't sell two by mistake (A-329).
   */
  tapAddsMore: boolean;
  updatedAt: IsoDateTime | null;
}

export const TILE_SHADES = ['light', 'medium', 'dark'] as const;
export type TileShade = (typeof TILE_SHADES)[number];
export const TILE_COLOUR_STRENGTHS = ['soft', 'bright', 'colourful'] as const;
export type TileColourStrength = (typeof TILE_COLOUR_STRENGTHS)[number];
export const TILE_COLUMN_CHOICES = [2, 3, 4, 5, 6, 7, 8] as const;

export type UpdateQuickPadLayoutRequest = Pick<
  QuickPadLayout,
  'categoryOrder' | 'categoryColors' | 'productOrder'
> &
  Partial<
    Pick<
      QuickPadLayout,
      'tileShade' | 'tileColours' | 'tileColumns' | 'productColors' | 'tapAddsMore'
    >
  >;

export interface ListParams {
  page?: number;
  pageSize?: number;
  search?: string;
}

export interface CategoryListParams extends ListParams {
  active?: boolean;
  /** Direct children of this category ('root' = top level). */
  parentId?: string;
}

export interface CategoryTreeParams {
  active?: boolean;
  /**
   * false = skip `productCount` (left 0). The real backend has no counts, so filling them means
   * loading the whole product list — the POS doesn't show them and shouldn't wait for that.
   */
  counts?: boolean;
}

export interface ProductListParams extends ListParams {
  /** Matches the category and all of its descendants. */
  categoryId?: string;
  active?: boolean;
}

export interface CreateCategoryRequest {
  code: string;
  name: string;
  nameTranslations?: NameTranslations;
  color: string;
  imageUrl?: ImageUrl | null;
  parentId?: string | null;
  sortOrder?: number;
}

export type UpdateCategoryRequest = Partial<CreateCategoryRequest> & { isActive?: boolean };

export interface CreateProductRequest {
  categoryId: string;
  code: string;
  name: string;
  nameTranslations?: NameTranslations;
  description?: string;
  imageUrl?: ImageUrl | null;
  basePrice: Money;
  taxMode: TaxMode;
  barcodes?: string[];
  showOnQuickPad?: boolean;
  trackStock?: boolean;
}

export type UpdateProductRequest = Partial<CreateProductRequest> & { isActive?: boolean };
