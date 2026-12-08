import type { LocationProduct, MeResponse, OfflineEmployee, SyncSnapshot } from '@rbp/types';

/** A small shop for the offline engine tests: one location, till 01, two products, two staff. */

const lkr = (amount: number) => ({ amount, currency: 'LKR' as const });

const me = {
  user: { id: 'usr_1', email: 'cashier@example.com', displayName: 'Cashier One' },
  tenant: {
    id: 'ten_1',
    code: 'T1',
    name: 'Test Bakery',
    status: 'ACTIVE',
    currency: 'LKR',
    defaultLanguage: 'en',
    timezone: 'Asia/Colombo',
    branding: { logoText: 'TB' },
    languages: ['en'],
    kitchenScreen: false,
    offlineSelling: true,
  },
  tenantUser: {},
  roles: [],
  permissions: ['pos.sale.create', 'pos.openItem'],
  features: ['POS_RETAIL', 'POS_RESTAURANT', 'KOT', 'TABLE_MANAGEMENT'],
  limits: {},
  locations: [],
  currentLocation: {
    id: 'loc_1',
    tenantId: 'ten_1',
    code: 'MAIN',
    name: 'Main',
    type: 'OUTLET',
    address: '1 Main St',
    isActive: true,
  },
  device: {
    id: 'dev_1',
    tenantId: 'ten_1',
    locationId: 'loc_1',
    name: 'Till 1',
    type: 'POS',
    isActive: true,
    tillCode: '01',
    offlineTill: true,
  },
} as unknown as MeResponse;

const product = (
  id: string,
  name: string,
  price: number,
  extra: Partial<LocationProduct> = {},
): LocationProduct =>
  ({
    productId: id,
    locationId: 'loc_1',
    categoryId: 'cat_1',
    code: id.toUpperCase(),
    name,
    nameTranslations: {},
    imageUrl: null,
    barcodes: [],
    taxMode: 'INCLUSIVE',
    price: lkr(price),
    priceOverride: null,
    isAvailable: true,
    quickPadOrder: 1,
    enabled: true,
    stationId: null,
    serviceCharge: false,
    ...extra,
  }) as LocationProduct;

const employee = (
  id: string,
  fullName: string,
  pin: string,
  permissions: string[],
): OfflineEmployee => ({
  id: id as OfflineEmployee['id'],
  code: id.toUpperCase(),
  fullName,
  jobTitle: 'Staff',
  isActive: true,
  locationIds: ['loc_1'],
  permissions,
  offlinePinCheck: `mock$${pin}`,
});

export function testSnapshot(): SyncSnapshot {
  return {
    schemaVersion: 1,
    cursor: 'c1',
    generatedAt: '2026-12-08T08:00:00.000Z',
    catalogVersion: 'cat-v1',
    me,
    till: {
      deviceId: 'dev_1',
      tillCode: '01',
      offlineTill: true,
      lastNumbers: { ORDER: 44, KOT: 0, RETURN: 0, CUSTOMER_PAYMENT: 0, CASH_SHIFT: 2 },
    },
    locationProducts: [
      product('prd_bun', 'Bun', 10_000),
      product('prd_kottu', 'Kottu', 120_000, {
        stationId: 'stn_kitchen',
        taxMode: 'EXCLUSIVE',
        serviceCharge: true,
      }),
    ],
    categoryTree: [],
    quickPad: null,
    kitchenStations: [{ id: 'stn_kitchen', locationId: 'loc_1', code: 'KITCHEN' } as never],
    tables: [
      {
        id: 'tbl_1',
        locationId: 'loc_1' as never,
        name: 'T1',
        area: 'Hall',
        seats: 4,
        status: 'FREE',
        orders: [],
      },
    ],
    posSettings: {
      locationId: 'loc_1',
      serviceChargeBps: 1000,
      taxRateBps: 1800,
      taxLabel: 'VAT',
      maxDiscountBps: 2000,
      returnWindowDays: 30,
      receiptFooter: 'Thank you!',
      receiptPrinter: 'Receipt Printer',
    } as SyncSnapshot['posSettings'],
    paymentMethods: [
      { method: 'CASH', enabled: true },
      { method: 'CARD', enabled: true },
      { method: 'CREDIT', enabled: true },
      { method: 'BANK_TRANSFER', enabled: true },
    ],
    chargeTypes: [],
    promotions: [],
    reasons: [{ code: 'MISTAKE', label: 'Entered by mistake', requiresComment: false }],
    business: null,
    employees: [
      employee('emp_cashier', 'Cashier One', '1111', ['pos.sale.create']),
      employee('emp_manager', 'Manager Mia', '2222', [
        'pos.sale.create',
        'pos.item.cancel',
        'pos.order.void',
        'pos.refund',
        'pos.discount.apply',
        'pos.drawer.open',
      ]),
    ],
    customers: [
      {
        id: 'cus_1' as never,
        tenantId: 'ten_1' as never,
        name: 'Nimal',
        type: 'REGULAR',
        phones: [{ number: '+94771234567', primary: true }],
        outstanding: lkr(0),
        lastOrderAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    openOrders: [],
    currentShift: null,
  };
}

/** Matches `offlinePinCheck: "mock$<pin>"`. */
export const mockCheckPin = async (check: string, pin: string) => check === `mock$${pin}`;
