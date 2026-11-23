import { env } from '@/lib/env';
import { useUiStore } from '@/stores/ui-store';

/**
 * What the connected backend serves. Screens whose `release` (nav-config) is later than the
 * build's release are "pending": listed in the menu with a Needs API badge, opening an info
 * page instead of the real screen. Mock mode serves everything.
 */
export const isPendingRelease = (release: number | undefined): boolean =>
  env.release !== null && (release ?? 1) > env.release;

/** Actions inside connected screens that the backend can't serve yet. */
export type Capability =
  /** Discounts, charges and POS price changes can't be attached to an order (BE-18). */
  | 'saleAdjustments'
  | 'roleDelete'
  | 'deviceNewCode'
  | 'quickPadReset'
  | 'returnReceipt'
  | 'stationDelete';

export const CAPABILITIES: readonly Capability[] = [
  'saleAdjustments',
  'roleDelete',
  'deviceNewCode',
  'quickPadReset',
  'returnReceipt',
  'stationDelete',
];

const MISSING_IN_REAL = new Set<Capability>(CAPABILITIES);

export const supports = (capability: Capability): boolean =>
  env.isMock || !MISSING_IN_REAL.has(capability);

/** Endpoints each pending screen needs (frontend contract paths, under /api/v1). */
export const SCREEN_ENDPOINTS: Record<string, string[]> = {
  pricing: ['GET /price-matrix', 'PUT /price-matrix'],
  externalShops: ['/wholesale/shops', '/wholesale/shops/{id}/ledger'],
  transfers: ['/stock-transfers', 'POST /stock-transfers/{id}/receive'],
  suppliers: ['/suppliers'],
  purchaseOrders: ['/purchase-orders'],
  goodsReceiving: ['/goods-receipts', 'POST /purchase-orders/{id}/receipts'],
  ingredients: ['/ingredients'],
  recipes: ['/recipes'],
  portions: ['GET /recipe-planning'],
  prepared: ['/prepared-items'],
  bakeryProduction: ['GET /production/summary'],
  productionPlan: ['/production/plans'],
  productionBatches: ['/production/batches'],
  finishedGoods: ['GET /production/finished-goods'],
  wastage: ['/production/wastage'],
  productionFormulas: ['/production/formulas'],
  fieldSales: ['/wholesale/invoices', 'GET /wholesale/products'],
  routes: ['GET /wholesale/routes'],
  collections: ['/wholesale/collections'],
  returns: ['/wholesale/returns'],
  wholesalePrices: ['/wholesale/prices'],
  attendance: ['/staff/attendance', 'POST /staff/attendance/clock', '/staff/roster'],
  foodAllowance: ['GET /staff/allowance'],
  staffReport: ['GET /reports/staff'],
  charges: ['GET /settings/charges/{locationId}', 'PUT /settings/charges/{locationId}'],
};

/** Endpoints each pending action needs. */
export const CAPABILITY_ENDPOINTS: Record<Capability, string[]> = {
  saleAdjustments: ['adjustmentIds on POST /orders and PUT /orders/{id}/lines'],
  roleDelete: ['DELETE /settings/roles/{id}'],
  deviceNewCode: ['POST /settings/devices/{id}/code'],
  quickPadReset: ['DELETE /catalog/quick-pad/{locationId}?deviceId='],
  returnReceipt: ['GET /orders/{id}/returns/{returnId}/receipt'],
  stationDelete: ['DELETE /settings/stations/{id}'],
};

/**
 * Connected screens whose endpoint currently fails on the server
 * (docs/qa/BACKEND_ISSUES.md references). Shown on Settings → API integration.
 */
// Empty since the 2026-11-18 retest: BE-01…09 and BE-22…28 are fixed (docs/qa/BACKEND_BUGS_2026-11-18.md).
export const BACKEND_ISSUES: { key: string; endpoints: string[]; ref: string }[] = [];

export const backendIssueFor = (key: string) =>
  env.isMock ? undefined : BACKEND_ISSUES.find((i) => i.key === key);

/**
 * Whether unconnected modules are left out (Settings → API integration toggle). Off: they are
 * shown, marked Needs API. Mock mode has nothing unconnected.
 */
export function useOnlyConnected(): boolean {
  const only = useUiStore((s) => s.onlyConnected);
  return !env.isMock && only;
}
