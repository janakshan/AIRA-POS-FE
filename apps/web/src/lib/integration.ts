import { env } from '@/lib/env';
import { adminOnDemoData } from '@/stores/admin-key-store';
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
  /** Discounts, charges and POS price changes (BE-18; on the server since 2026-11-28). */
  | 'saleAdjustments'
  | 'roleDelete'
  | 'deviceNewCode'
  | 'quickPadReset'
  /** A-420: return receipts (refund slip) and their reprints (OFFLINE-07; on the server since 2026-12-09). */
  | 'returnReceipt'
  /** A-419: merge table bills (OFFLINE-04; on the server since 2026-12-09). */
  | 'orderMerge'
  /** A-419: split a bill into a new one (OFFLINE-04; on the server since 2026-12-09). */
  | 'orderSplit'
  | 'stationDelete'
  /** A-405: per-location "block or warn" when a sale needs more than is on hand (on the server since 2026-12-03). */
  | 'stockAtSale'
  /** A-407: Dine-in + Takeaway on one table bill (parcel lines, packing per parcel item; on the server since 2026-12-03). */
  | 'lineServiceType'
  /** A-408: KOT prints recorded on the server, so a reprint on any till says COPY (on the server since 2026-12-03). */
  | 'kotPrints'
  /** Offline tills (docs/OFFLINE_MASTER_PLAN.md): /sync/*, till codes, per-till numbering. */
  | 'offlineSelling'
  /** POS-013 X report of a till's shift (A-421, OFFLINE-06; on the server since 2026-12-09). */
  | 'xReport'
  /** A-418: open items, name and price typed at the till (BACKEND_TICKET_OFFLINE_05). */
  | 'openItem'
  /** Platform admin (ADM-004/005): the server has only list + create tenant. */
  | 'adminTenantDetail'
  | 'adminTenantStatus'
  | 'adminTenantPlan'
  | 'adminOwnerReset'
  | 'adminDeviceCode'
  | 'adminAddLocation'
  | 'adminAddDevice'
  | 'adminAudit'
  | 'adminAuth'
  | 'adminUsers'
  | 'adminDevices'
  | 'adminAnnouncements'
  | 'adminUsage'
  | 'adminSupport'
  | 'adminBilling';

export const CAPABILITIES: readonly Capability[] = [
  'roleDelete',
  'quickPadReset',
  'stationDelete',
  'adminTenantDetail',
  'adminTenantStatus',
  'adminTenantPlan',
  'adminOwnerReset',
  'adminDeviceCode',
  'adminAddLocation',
  'adminAddDevice',
  'adminAudit',
  'adminAuth',
  'adminUsers',
  'adminDevices',
  'adminAnnouncements',
  'adminUsage',
  'adminSupport',
  'adminBilling',
];

const MISSING_IN_REAL = new Set<Capability>(CAPABILITIES);

/** Platform admin actions follow the admin data source (env.adminApi and the key in use). */
const isAdmin = (capability: Capability) => capability.startsWith('admin');

export const supports = (capability: Capability): boolean =>
  isAdmin(capability) ? adminOnDemoData() : env.isMock || !MISSING_IN_REAL.has(capability);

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
  offlineSync: ['GET /sync/tills', 'GET /sync/issues', 'POST /sync/issues/{id}/resolve'],
};

/** Endpoints each pending action needs. */
export const CAPABILITY_ENDPOINTS: Record<Capability, string[]> = {
  saleAdjustments: ['adjustmentIds on POST /orders and PUT /orders/{id}/lines'],
  roleDelete: ['DELETE /settings/roles/{id}'],
  // Connected: POST /settings/devices/{id}/pairing-code (OFFLINE-10).
  deviceNewCode: ['POST /settings/devices/{id}/code'],
  quickPadReset: ['DELETE /catalog/quick-pad/{locationId}?deviceId='],
  returnReceipt: ['returns on GET /orders/{id}', 'POST /orders/{id}/returns/{returnId}/receipt'],
  orderMerge: ['POST /orders/{id}/merge'],
  orderSplit: ['POST /orders/{id}/split'],
  stationDelete: ['DELETE /settings/stations/{id}'],
  stockAtSale: [
    'stockAtSale on GET/PUT /pos-config/settings/{locationId}',
    'OUT_OF_STOCK check on POST /orders, PUT /orders/{id}/lines, POST /orders/{id}/payments',
  ],
  lineServiceType: [
    'serviceType on order lines (POST /orders, PUT /orders/{id}/lines)',
    'parcel on KOT items',
    'perParcel on /pos-config/charge-types/{locationId}',
  ],
  kotPrints: ['POST /kots/{id}/print', 'printCount / printedAt on KOTs'],
  offlineSelling: [
    'GET /sync/snapshot, GET /sync/changes, POST /sync/upload (BACKEND_TICKET_OFFLINE_08, 11)',
    'tillCode / offlineTill on PATCH /settings/devices/{id} (OFFLINE_01)',
    'offlineSelling on PATCH /settings/business (OFFLINE_01)',
    'employees[].offlinePinCheck (OFFLINE_09)',
    'POST /employee-verifications/offline-pin, offlinePinReady on staff (OFFLINE_14)',
    'cashShift + lastNumbers in GET /sync/changes, snapshot If-None-Match (OFFLINE_15)',
    'drawerEvent records in POST /sync/upload (OFFLINE_16)',
  ],
  xReport: ['GET /reports/x?shiftId= | ?deviceId='],
  openItem: [
    'openItem lines on POST /orders and PUT /orders/{id}/lines (productId null)',
    'permission pos.open_item',
  ],
  adminTenantDetail: ['GET /admin/tenants/{id}'],
  adminTenantStatus: ['PATCH /admin/tenants/{id}/status'],
  adminTenantPlan: ['PUT /admin/tenants/{id}/features', 'PUT /admin/tenants/{id}/limits'],
  adminOwnerReset: ['POST /admin/tenants/{id}/owner/reset-password'],
  adminDeviceCode: ['POST /admin/tenants/{id}/devices/{deviceId}/code'],
  adminAddLocation: ['POST /admin/tenants/{id}/locations'],
  adminAddDevice: ['POST /admin/tenants/{id}/devices'],
  adminAudit: ['GET /admin/audit'],
  adminAuth: ['POST /admin/auth/login', 'GET /admin/me', '/admin/admins'],
  adminUsers: ['/admin/tenants/{id}/users/*', 'PATCH /admin/tenants/{id}'],
  adminDevices: ['PATCH /admin/tenants/{id}/devices/{deviceId}', 'POST …/unpair'],
  adminAnnouncements: ['/admin/announcements', 'GET /me/announcements'],
  adminUsage: ['GET /admin/tenants/{id}/usage'],
  adminSupport: ['POST /admin/tenants/{id}/support-session'],
  adminBilling: ['/admin/plans', '/admin/invoices', 'PUT /admin/tenants/{id}/subscription'],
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
