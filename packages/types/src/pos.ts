import type { SensitiveActionContext } from './audit';
import type { IsoDateTime, LocationId } from './common';

/** What the till and server do when a sale needs more than is on hand (A-405). */
export type StockAtSale = 'BLOCK' | 'WARN';

/** Per-location POS settings used for sale totals (REQ-463…483, REQ-896…912). */
export interface PosSettings {
  locationId: LocationId;
  /** Service charge in basis points (1000 = 10%), applied to lines flagged `serviceCharge`. */
  serviceChargeBps: number;
  /** Tax in basis points, added to tax-EXCLUSIVE lines (INCLUSIVE prices already contain it). */
  taxRateBps: number;
  /** e.g. "VAT". */
  taxLabel: string;
  /** Largest percentage discount staff may approve (basis points). */
  maxDiscountBps: number;
  /** Days after sale that returns are accepted. */
  returnWindowDays: number;
  receiptFooter: string;
  /**
   * Dine-in: CASH stays off while items are still to go to the kitchen, so nothing is paid
   * without a KOT. Absent = on. Pay-first cafés turn it off (SET-002, A-328).
   */
  kitchenBeforePay?: boolean;
  /**
   * Selling more than is on hand (A-405): BLOCK refuses it (409 OUT_OF_STOCK), WARN lets the sale
   * through with a warning and takes stock below zero. Absent = BLOCK.
   */
  stockAtSale?: StockAtSale;
  /**
   * A-418/A-428: the till may sell open items (typed name and price) here. Off → the key is hidden
   * and the server answers 409 OPEN_ITEM_DISABLED. Absent = on (the server sends it once it has it).
   */
  openItemEnabled?: boolean;
  /**
   * A-407: packing charged once per takeaway item on a dine-in order, from the location's
   * Packaging charge when it's offered, FIXED and set "per parcel item". Absent/null = none.
   */
  parcelPacking?: { amount: number; label: string } | null;
  /** Simulated receipt printer receipts go to (SET-008). */
  receiptPrinter: string;
}

export type AdjustmentMode = 'PERCENT' | 'FIXED';
export type ChargeCode = 'SERVICE' | 'DELIVERY' | 'PACKAGING' | 'OTHER';

/** POS-005 configurable charge (REQ-463…483). */
export interface ChargeType {
  code: ChargeCode;
  name: string;
  mode: AdjustmentMode;
  /** Basis points (PERCENT) or minor units (FIXED); null = no default (staff enter it). */
  defaultValue: number | null;
  /** Applied to every sale without staff action (e.g. restaurant service charge). */
  automatic: boolean;
  /** A-407, PACKAGING + FIXED only: added once per takeaway item on a dine-in order. */
  perParcel?: boolean;
}

/** POS-004 promotional discount configured by the admin (REQ-485…491). */
export interface Promotion {
  code: string;
  name: string;
  mode: AdjustmentMode;
  value: number;
  scope: 'ORDER' | 'LINE';
}

/** SET-007: add a promotion (tenant-wide). The server has no edit or delete yet. */
export interface CreatePromotionRequest {
  code: string;
  name: string;
  mode: AdjustmentMode;
  /** Basis points (PERCENT) or minor units (FIXED), above zero. */
  value: number;
  scope: 'ORDER' | 'LINE';
}

/**
 * An approved discount or charge on a sale. Created (and audited) by the server before it
 * affects the draft; removing it voids the record — it's never deleted.
 */
export interface SaleAdjustment {
  id: string;
  /** PRICE = POS line price change: `value` is the new unit price (minor units). */
  kind: 'DISCOUNT' | 'CHARGE' | 'PRICE';
  scope: 'ORDER' | 'LINE';
  /** LINE scope only. */
  productId?: string;
  mode: AdjustmentMode;
  /** Basis points (PERCENT) or minor units (FIXED). */
  value: number;
  promotionCode?: string;
  chargeCode?: ChargeCode;
  /** Shown on the receipt/totals, e.g. "Loyalty Rs 100 off", "Delivery". */
  label: string;
  /** PRICE only: the catalog price it replaced. */
  previousValue?: number;
  status: 'ACTIVE' | 'VOIDED';
  reason: { code: string; label: string; comment?: string } | null;
  approvedBy: { id: string; fullName: string } | null;
  createdBy: string;
  createdAt: IsoDateTime;
  locationId: LocationId;
  deviceId: string | null;
}

export interface CreateAdjustmentRequest {
  kind: 'DISCOUNT' | 'CHARGE' | 'PRICE';
  scope: 'ORDER' | 'LINE';
  productId?: string;
  /** Promotions take mode/value from the server; omit mode/value when set. */
  promotionCode?: string;
  chargeCode?: ChargeCode;
  mode?: AdjustmentMode;
  value?: number;
  label?: string;
  verification?: SensitiveActionContext;
}

/** POS drawer kick outside a sale (PIN + reason, audited). */
export interface DrawerEventRequest {
  verification: SensitiveActionContext;
}

/** POS-006 one drawer opening outside a sale (audited), newest first in the history. */
export interface DrawerEvent {
  id: string;
  locationId: LocationId;
  locationName: string;
  /** The till it was opened from; null when not known. */
  deviceName: string | null;
  /** Who approved it with their PIN. */
  employeeName: string;
  reasonCode: string;
  reasonLabel: string;
  reasonComment: string | null;
  openedAt: IsoDateTime;
}

export interface DrawerEventListParams {
  locationId?: string;
  page?: number;
  pageSize?: number;
}

export interface VoidAdjustmentRequest {
  verification?: SensitiveActionContext;
  /** System voids (e.g. sale cleared) don't need a verification. */
  system?: 'SALE_CLEARED';
}
