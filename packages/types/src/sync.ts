import type { Reason } from './audit';
import type { CategoryTreeNode, KitchenStation, LocationProduct, QuickPadLayout } from './catalog';
import type { IsoDateTime } from './common';
import type { Customer } from './customer';
import type { EmployeeSummary, MeResponse } from './identity';
import type { Kot, Order, PaymentMethod, RestaurantTable } from './order';
import type { ChargeType, PosSettings, Promotion } from './pos';
import type { BusinessSettings, PaymentMethodSetting } from './settings';
import type { CashShift } from './staff';

/**
 * Offline selling (docs/OFFLINE_MASTER_PLAN.md). The frontend's own contract for the `/sync/*`
 * endpoints: every collection holds exactly what the matching `RbpApi` read returns, so the till
 * can answer those reads from its copy while offline. The real adapter (`real/sync.ts`) maps the
 * backend's shapes (BACKEND_TICKET_OFFLINE_08 / 11) onto these.
 */

/** Documents a till numbers from its own series (plan §6). */
export type NumberScope = 'ORDER' | 'KOT' | 'RETURN' | 'CUSTOMER_PAYMENT' | 'CASH_SHIFT';

export const NUMBER_SCOPES: readonly NumberScope[] = [
  'ORDER',
  'KOT',
  'RETURN',
  'CUSTOMER_PAYMENT',
  'CASH_SHIFT',
];

/** This device as an offline till. */
export interface SyncTill {
  deviceId: string;
  /** `"01"`…`"99"`; null = not set (the till can't sell offline). */
  tillCode: string | null;
  offlineTill: boolean;
  /** Last number issued per scope (0 = none yet). */
  lastNumbers: Record<NumberScope, number>;
}

/** An employee as the offline till knows them (D18, D19). */
export interface OfflineEmployee extends EmployeeSummary {
  isActive: boolean;
  locationIds: string[];
  /** From the employee's roles: what they may approve. */
  permissions: string[];
  /**
   * Slow salted hash of the PIN for checking it without the server (argon2id PHC string, or
   * `mock$<pin>` in mock mode). Null = not set yet: the employee enters their PIN online once.
   */
  offlinePinCheck: string | null;
}

export interface SyncSnapshot {
  schemaVersion: number;
  /** Where the changes feed continues from. */
  cursor: string;
  generatedAt: IsoDateTime;
  /** Identifies the prices the till sells with (sent with each offline sale). */
  catalogVersion: string;
  /** OFFLINE-15: sent back as `If-None-Match`; a 304 means the copy is still current. */
  etag?: string | null;
  me: MeResponse;
  till: SyncTill;
  locationProducts: LocationProduct[];
  /** `catalog.categories.tree({ active: true })`. */
  categoryTree: CategoryTreeNode[];
  /** The layout resolved for this device. */
  quickPad: QuickPadLayout | null;
  kitchenStations: KitchenStation[];
  tables: RestaurantTable[];
  posSettings: PosSettings;
  paymentMethods: PaymentMethodSetting[];
  chargeTypes: ChargeType[];
  promotions: Promotion[];
  reasons: Reason[];
  business: BusinessSettings | null;
  employees: OfflineEmployee[];
  /** All customers of the tenant (D8). */
  customers: Customer[];
  /** Every OPEN / HELD order of the location (plan §7.1). */
  openOrders: Order[];
  /** This device's open cash shift. */
  currentShift: CashShift | null;
}

/** Collections kept as one value: a change replaces the whole value. */
export type SyncWholeEntity =
  | 'me'
  | 'till'
  | 'categoryTree'
  | 'quickPad'
  | 'kitchenStations'
  | 'posSettings'
  | 'paymentMethods'
  | 'chargeTypes'
  | 'promotions'
  | 'reasons'
  | 'business'
  | 'currentShift';

/** Collections kept row by row. */
export type SyncRowEntity = 'locationProduct' | 'table' | 'employee' | 'customer' | 'openOrder';

export type SyncChange =
  | { seq: string; entity: SyncWholeEntity; id: '*'; op: 'replace'; data: unknown }
  | { seq: string; entity: SyncRowEntity; id: string; op: 'upsert'; data: unknown }
  | { seq: string; entity: SyncRowEntity; id: string; op: 'delete'; data: null }
  /**
   * OFFLINE-15: one of this till's shifts (opened, cash in / out, closed). An open one becomes
   * the copy's current shift; the current one closed (or gone) leaves the copy without one.
   */
  | { seq: string; entity: 'cashShift'; id: string; op: 'upsert'; data: CashShift }
  | { seq: string; entity: 'cashShift'; id: string; op: 'delete'; data: null };

export interface SyncChangesResponse {
  cursor: string;
  hasMore: boolean;
  changes: SyncChange[];
  /** OFFLINE-15: the till's last numbers as the server has them (online sales move them too). */
  lastNumbers?: Partial<Record<NumberScope, number>>;
}

/** A sensitive action approved with the offline PIN check (plan §8). */
export interface VerifiedOffline {
  employeeId: string;
  employeeName: string;
  action: string;
  at: IsoDateTime;
  reasonCode: string;
  reasonComment?: string;
}

/** Kinds of record the till uploads (plan §5.4). */
export type OutboxKind =
  | 'shiftOpen'
  | 'customer'
  | 'order'
  | 'return'
  | 'customerPayment'
  | 'cashEvent'
  | 'drawerOpen'
  | 'shiftClose';

/** Upload order within one batch: what others depend on goes first. */
export const OUTBOX_KIND_ORDER: Record<OutboxKind, number> = {
  shiftOpen: 0,
  customer: 1,
  order: 2,
  return: 3,
  customerPayment: 4,
  cashEvent: 5,
  drawerOpen: 6,
  shiftClose: 7,
};

/** One finished thing, with its whole final state. */
export interface OfflineOrderRecord {
  /** The order as the till ended it (lines, adjustments, payments, returns, totals). */
  order: Order;
  /** Server version when the order was taken over from an online order; null = born offline. */
  baseVersion: number | null;
  catalogVersion: string;
  /** Kitchen tickets printed at the till for it (uploaded as completed). */
  kots: Kot[];
  /** Approvals made offline, by what they approved. */
  approvals: { subject: string; verifiedOffline: VerifiedOffline }[];
  shiftId: string | null;
}

export interface OfflineCustomerRecord {
  customer: Customer;
}

export interface OfflineReturnRecord {
  orderId: string;
  returnId: string;
  /** Number from the till's RETURN series. */
  number: string;
  lines: { lineId: string; quantity: number }[];
  refundMethod: PaymentMethod;
  amount: number;
  restock: boolean;
  verifiedOffline: VerifiedOffline;
  shiftId: string | null;
}

export interface OfflineCustomerPaymentRecord {
  customerId: string;
  paymentId: string;
  number: string;
  method: PaymentMethod;
  amount: number;
  reference?: string;
  note?: string;
  /** When the money was taken (till clock); required by the server. */
  occurredAt: string;
  shiftId: string | null;
}

export interface OfflineCashEventRecord {
  shiftId: string;
  eventId: string;
  type: 'CASH_IN' | 'CASH_OUT';
  amount: number;
  note: string;
  verifiedOffline: VerifiedOffline | null;
}

/** Uploaded as the server's `drawerEvent` (OFFLINE-16). */
export interface OfflineDrawerOpenRecord {
  eventId: string;
  verifiedOffline: VerifiedOffline;
  /** The till's shift at the time (missing on records made before OFFLINE-16). */
  shiftId?: string | null;
}

export interface OfflineShiftOpenRecord {
  shift: CashShift;
  verifiedOffline: VerifiedOffline;
}

export interface OfflineShiftCloseRecord {
  shiftId: string;
  countedCash: number;
  note?: string;
  /** What the till worked out (the provisional report). */
  expectedCash: number;
  /** Cash taken and given back in the shift (missing on records made before OFFLINE-17). */
  cashSales?: number;
  cashRefunds?: number;
  verifiedOffline: VerifiedOffline;
}

export interface OutboxDataByKind {
  shiftOpen: OfflineShiftOpenRecord;
  customer: OfflineCustomerRecord;
  order: OfflineOrderRecord;
  return: OfflineReturnRecord;
  customerPayment: OfflineCustomerPaymentRecord;
  cashEvent: OfflineCashEventRecord;
  drawerOpen: OfflineDrawerOpenRecord;
  shiftClose: OfflineShiftCloseRecord;
}

export type UploadRecord = {
  [K in OutboxKind]: {
    kind: K;
    /** The record's own id (order id, return id, …): uploading it twice gives one record. */
    id: string;
    /** When the till made it (last changed). */
    createdAt: IsoDateTime;
    /** Who was working the till. */
    actor: { employeeId: string | null; name: string };
    /** Hash of `data`: the same id with other content is a conflict, not a duplicate. */
    hash: string;
    data: OutboxDataByKind[K];
  };
}[OutboxKind];

/**
 * OFFLINE-10: how an upload or heartbeat is signed. With the till's device key it goes without
 * the signed-in user, so what the till made offline still uploads after the session ended.
 */
export interface SyncAuth {
  deviceKey: string;
}

export interface SyncUploadRequest {
  deviceId: string;
  deviceTime: IsoDateTime;
  appVersion: string;
  schemaVersion: number;
  records: UploadRecord[];
}

/** Saved and flagged for the owner (plan §10.7). */
export const SYNC_ISSUE_CODES = [
  'PRICE_DIFFERS',
  'PRODUCT_INACTIVE',
  'PRODUCT_DELETED',
  'EMPLOYEE_INACTIVE',
  'OUT_OF_STOCK',
  'LATE_VOID',
  'RETURN_WINDOW',
  'APPROVED_OFFLINE',
  'SHIFT_CLOSED',
  'CONFLICT',
  'CLOCK_CORRECTED',
  'NUMBER_DUPLICATE',
  'CUSTOMER_DUPLICATE',
  'STALE_SALE',
  /** OFFLINE-12: made before the till's current pairing. */
  'BEFORE_PAIRING',
  'SHIFT_OVERLAP',
  'PAYMENT_SHORT',
  'RETURN_EXCEEDS',
  'TABLE_OCCUPIED',
] as const;
export type SyncIssueCode = (typeof SYNC_ISSUE_CODES)[number];

export type SyncIssueSeverity = 'LOW' | 'MEDIUM' | 'HIGH';

export interface SyncIssueRef {
  code: SyncIssueCode;
  detail?: Record<string, unknown>;
}

export type UploadResult =
  | { id: string; result: 'CREATED' | 'DUPLICATE' | 'MERGED' }
  | { id: string; result: 'NEEDS_ATTENTION'; issues: SyncIssueRef[] }
  | {
      id: string;
      result: 'REJECTED';
      /** retry: true = send it again later (e.g. its shift isn't uploaded yet), OFFLINE-11. */
      error: { code: string; message?: string; retry?: boolean };
    };

export interface SyncUploadResponse {
  serverTime: IsoDateTime;
  results: UploadResult[];
}

export interface SyncIssue {
  id: string;
  code: SyncIssueCode;
  severity: SyncIssueSeverity;
  recordId: string;
  recordKind: OutboxKind;
  /** e.g. the order number, for people. */
  recordLabel: string;
  deviceId: string;
  deviceName: string;
  detail: Record<string, unknown>;
  status: 'OPEN' | 'RESOLVED';
  createdAt: IsoDateTime;
  resolvedBy?: { id: string; name: string };
  resolvedAt?: IsoDateTime;
  note?: string;
}

export interface SyncIssueListParams {
  status?: 'OPEN' | 'RESOLVED';
  locationId?: string;
  /** Review filters (FRONTEND_TICKET_OFFLINE_07); the server has both. */
  code?: SyncIssueCode;
  deviceId?: string;
}

export interface SyncHeartbeatRequest {
  deviceId: string;
  pendingRecords: number;
  /** Records the server refused, kept on the till (FRONTEND_TICKET_OFFLINE_15). */
  rejectedRecords?: number;
  oldestPendingAt: IsoDateTime | null;
  /** The till's last upload that the server answered (the server shows it per till). */
  lastUploadAt?: IsoDateTime | null;
  appVersion: string;
  catalogVersion: string | null;
  offlineReady: boolean;
  /** Each ready check, for the owner's till list (OFFLINE-12). */
  readyChecks?: Record<string, boolean>;
  /** OFFLINE-14: active staff of this location whose PIN the till can't check offline yet. */
  staffWithoutPinCheck?: number;
}

/** What the server answers a heartbeat (OFFLINE-12). */
export interface SyncHeartbeatResponse {
  serverTime: IsoDateTime;
  /** false: the business stopped offline selling: upload what's left, then stop. */
  offlineSelling: boolean;
  /** false: this device is no longer an offline till. */
  offlineTill: boolean;
  /** true: take a new snapshot. */
  resnapshot: boolean;
  /** An older app must update before it sells offline; null = any. */
  minAppVersion: string | null;
  /** OFFLINE-15: the till's last numbers as the server has them. */
  lastNumbers?: Partial<Record<NumberScope, number>>;
}

/** A till as the back office sees it (plan §10.8 "Till status"). */
export interface TillStatus {
  deviceId: string;
  deviceName: string;
  tillCode: string | null;
  offlineTill: boolean;
  lastSeenAt: IsoDateTime | null;
  pendingRecords: number;
  oldestPendingAt: IsoDateTime | null;
  offlineReady: boolean;
}

/** `GET /health`: the cheap probe the connection monitor uses; `time` gives the clock skew. */
export interface HealthResponse {
  status: 'ok';
  time: IsoDateTime;
}

/** Pairing a device as an offline till (BACKEND_TICKET_OFFLINE_10). */
export interface DevicePairRequest {
  deviceId: string;
  /** The 6-digit code shown in Settings → Devices. */
  code: string;
}

export interface DevicePairResponse {
  deviceId: string;
  /** Secret the till keeps and sends as `X-Device-Key` on `/sync/*`. */
  deviceKey: string;
}
