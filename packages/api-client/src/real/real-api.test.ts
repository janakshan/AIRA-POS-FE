import { describe, expect, it } from 'vitest';
import type { ApiClient, HttpMethod, RequestOptions } from '../client';
import { ApiError } from '../errors';
import { normalizeError } from './errors';
import { createRealApi } from './index';
import { toLocationProduct } from './mappers/catalog';
import { toOrder } from './mappers/order';
import { toMe } from './identity';
import { toBackendPermissions, toFrontendPermissions } from './permissions';
import { PERMISSIONS } from '@rbp/types';

type Call = { method: HttpMethod; path: string; options: RequestOptions | undefined };
type Handler = (call: Call) => unknown;

/** A fake client answering from a route table; records every call. */
function fakeClient(routes: Record<string, Handler | unknown>) {
  const calls: Call[] = [];
  const request = async <T>(method: HttpMethod, path: string, options?: RequestOptions) => {
    const call = { method, path, options };
    calls.push(call);
    const key = `${method} ${path}`;
    if (!(key in routes)) throw new ApiError('NOT_FOUND', `no route ${key}`, 404);
    const route = routes[key];
    return (typeof route === 'function' ? (route as Handler)(call) : route) as T;
  };
  const client: ApiClient = {
    request,
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts) => request('POST', path, { ...opts, body }),
    patch: (path, body, opts) => request('PATCH', path, { ...opts, body }),
    put: (path, body, opts) => request('PUT', path, { ...opts, body }),
    delete: (path, opts) => request('DELETE', path, opts),
  };
  return { client, calls };
}

const orderRow = (over: Record<string, unknown> = {}) => ({
  id: 'ord_1',
  number: 'MAIN-0001',
  type: 'RETAIL',
  status: 'OPEN',
  locationId: 'loc_1',
  currency: 'LKR',
  totalAmount: 160000,
  totals: {
    lines: [{ lineId: 'ln_1', gross: 160000, discount: 0, net: 160000 }],
    subtotal: 160000,
    discountTotal: 0,
    serviceCharge: 0,
    charges: [],
    tax: 0,
    total: 160000,
  },
  lines: [
    {
      id: 'ln_1',
      productId: 'prd_1',
      code: 'CR',
      name: 'Chicken Rice',
      quantity: 2,
      cancelledQuantity: 0,
      returnedQuantity: 0,
      sentQuantity: 0,
      unitPriceAmount: 80000,
      taxMode: 'INCLUSIVE',
      serviceCharge: false,
    },
  ],
  payments: [],
  adjustments: [],
  createdByName: 'Cashier',
  createdAt: '2026-10-30T08:00:00.000Z',
  ...over,
});

describe('real API adapters', () => {
  it('reports a Quick Pad save the server did not keep (BE-GAP B20)', async () => {
    const saved = { id: 'qpl_new', categoryOrder: ['c2', 'c1'], updatedAt: '2026-11-24T00:00:00Z' };
    const old = { id: 'qpl_old', categoryOrder: ['c1', 'c2'], updatedAt: '2026-11-10T00:00:00Z' };
    const body = { categoryOrder: ['c2', 'c1'], categoryColors: {}, productOrder: {} };

    const lost = fakeClient({
      'PUT /api/v1/catalog/quick-pad/loc_1': saved,
      'GET /api/v1/catalog/quick-pad/loc_1': old,
    });
    await expect(createRealApi(lost.client).catalog.quickPad.update('loc_1', body)).rejects.toThrow(
      /not available on the server/,
    );

    const kept = fakeClient({
      'PUT /api/v1/catalog/quick-pad/loc_1': saved,
      'GET /api/v1/catalog/quick-pad/loc_1': saved,
    });
    const layout = await createRealApi(kept.client).catalog.quickPad.update('loc_1', body);
    expect(layout.categoryOrder).toEqual(['c2', 'c1']);
  });

  it('keeps the Quick Pad tile shade inside categoryColors (A-315)', async () => {
    const stored = {
      id: 'qpl_1',
      categoryOrder: ['c1'],
      categoryColors: { c1: '#ff0000', __tileShade: 'dark' },
      updatedAt: '2026-11-26T00:00:00Z',
    };
    const fake = fakeClient({
      'PUT /api/v1/catalog/quick-pad/loc_1': stored,
      'GET /api/v1/catalog/quick-pad/loc_1': stored,
    });
    const api = createRealApi(fake.client);
    const layout = await api.catalog.quickPad.update('loc_1', {
      categoryOrder: ['c1'],
      categoryColors: { c1: '#ff0000' },
      productOrder: {},
      tileShade: 'dark',
    });
    const put = fake.calls.find((c) => c.method === 'PUT')!;
    expect((put.options?.body as { categoryColors: unknown }).categoryColors).toEqual({
      c1: '#ff0000',
      __tileShade: 'dark',
    });
    expect(layout.tileShade).toBe('dark');
    expect(layout.tileColumns).toBeNull();
    expect(layout.categoryColors).toEqual({ c1: '#ff0000' });

    const cols = fakeClient({
      'PUT /api/v1/catalog/quick-pad/loc_1': (call: Call) => ({
        ...stored,
        categoryColors: (call.options?.body as { categoryColors: object }).categoryColors,
      }),
      'GET /api/v1/catalog/quick-pad/loc_1': { ...stored, categoryColors: { __tileColumns: '5' } },
    });
    await createRealApi(cols.client).catalog.quickPad.update('loc_1', {
      categoryOrder: ['c1'],
      categoryColors: {},
      productOrder: {},
      tileColumns: 5,
    });
    expect(
      (cols.calls.find((c) => c.method === 'PUT')!.options?.body as { categoryColors: unknown })
        .categoryColors,
    ).toEqual({ __tileColumns: '5' });
    const read = await createRealApi(cols.client).catalog.quickPad.get('loc_1');
    expect(read.tileColumns).toBe(5);
    expect(read.categoryColors).toEqual({});

    // Per-item colours ride as `p:<productId>` keys (A-317).
    const items = fakeClient({
      'PUT /api/v1/catalog/quick-pad/loc_1': (call: Call) => ({
        ...stored,
        categoryColors: (call.options?.body as { categoryColors: object }).categoryColors,
      }),
      'GET /api/v1/catalog/quick-pad/loc_1': {
        ...stored,
        categoryColors: { c1: '#ff0000', 'p:prd_1': '#00ff00' },
      },
    });
    await createRealApi(items.client).catalog.quickPad.update('loc_1', {
      categoryOrder: ['c1'],
      categoryColors: { c1: '#ff0000' },
      productOrder: {},
      productColors: { prd_1: '#00ff00' },
    });
    expect(
      (items.calls.find((c) => c.method === 'PUT')!.options?.body as { categoryColors: unknown })
        .categoryColors,
    ).toEqual({ c1: '#ff0000', 'p:prd_1': '#00ff00' });
    const withItems = await createRealApi(items.client).catalog.quickPad.get('loc_1');
    expect(withItems.categoryColors).toEqual({ c1: '#ff0000' });
    expect(withItems.productColors).toEqual({ prd_1: '#00ff00' });

    const plain = fakeClient({
      'GET /api/v1/catalog/quick-pad/loc_1': { ...stored, categoryColors: { __tileShade: 'odd' } },
    });
    expect((await createRealApi(plain.client).catalog.quickPad.get('loc_1')).tileShade).toBe(
      'light',
    );
  });

  it('reads and writes the receipt business type and location-name switch (A-319)', async () => {
    const tenant = {
      name: 'Vinmeen',
      timezone: 'Asia/Colombo',
      currency: 'LKR',
      tagline: 'Restaurant and Bakery',
      receiptShowsLocation: true,
      // Left over from the old workaround: ignored when the real fields are there, and dropped.
      customerDisplay: { enabled: true, __tagline: 'Old', __receiptLocationName: false },
    };
    const fake = fakeClient({
      'GET /api/v1/settings/business': tenant,
      'PATCH /api/v1/settings/business': (call: Call) => ({
        ...tenant,
        ...(call.options?.body as object),
      }),
    });
    const api = createRealApi(fake.client);
    const read = await api.settings.business.get();
    expect(read.tagline).toBe('Restaurant and Bakery');
    expect(read.receiptShowsLocation).toBe(true);
    expect(read.customerDisplay).not.toHaveProperty('__tagline');

    await api.settings.business.save({ ...read, tagline: ' Bakery ', receiptShowsLocation: false });
    const sent = fake.calls.find((c) => c.method === 'PATCH')!.options?.body as Record<
      string,
      unknown
    >;
    expect(sent).toMatchObject({ tagline: 'Bakery', receiptShowsLocation: false });
    expect(sent.customerDisplay).not.toHaveProperty('__tagline');
    expect(sent.customerDisplay).not.toHaveProperty('__receiptLocationName');

    const me = toMe({ tenant, roles: [], permissions: [], features: [] });
    expect(me.tenant).toMatchObject({
      tagline: 'Restaurant and Bakery',
      receiptShowsLocation: true,
    });
    expect(me.tenant.customerDisplay).toEqual({ enabled: true });
  });

  it('falls back to the old customerDisplay keys on a backend without the fields', () => {
    const me = toMe({
      tenant: {
        customerDisplay: { enabled: true, __tagline: 'Bakery', __receiptLocationName: true },
      },
      roles: [],
      permissions: [],
      features: [],
    });
    expect(me.tenant).toMatchObject({ tagline: 'Bakery', receiptShowsLocation: true });
  });

  it('maps a backend order to the frontend shape', () => {
    const order = toOrder(
      orderRow({ tableId: 'tbl_1', tableName: 'T1', customerId: 'cus_1', customerName: 'Nimal' }),
    );
    expect(order.lines[0]).toMatchObject({
      id: 'ln_1',
      unitPrice: { amount: 80000, currency: 'LKR' },
      quantity: 2,
    });
    expect(order.totals.total).toEqual({ amount: 160000, currency: 'LKR' });
    expect(order.totals.itemCount).toBe(2);
    expect(order.totals.lines[0]?.productId).toBe('prd_1');
    expect(order.table).toEqual({ id: 'tbl_1', name: 'T1' });
    expect(order.customer).toEqual({ id: 'cus_1', name: 'Nimal', phone: null });
  });

  it('pays what is owed and reads the order back with the change', async () => {
    let paid = false;
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': () =>
        paid
          ? orderRow({
              status: 'PAID',
              payments: [
                {
                  id: 'pay_1',
                  method: 'CASH',
                  kind: 'SALE',
                  status: 'CAPTURED',
                  amount: 160000,
                  tenderedAmount: 200000,
                  createdByName: 'Cashier',
                  createdAt: '2026-10-30T08:01:00.000Z',
                },
              ],
            })
          : orderRow(),
      'POST /api/v1/orders/ord_1/payments': () => {
        paid = true;
        return { payment: {}, fullyPaid: true };
      },
    });
    const api = createRealApi(client);
    const order = await api.orders.pay('ord_1', {
      method: 'CASH',
      tendered: { amount: 200000, currency: 'LKR' },
    });
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.options?.body).toEqual({ method: 'CASH', amount: 160000, tenderedAmount: 200000 });
    expect(order.status).toBe('PAID');
    expect(order.payments[0]?.change).toEqual({ amount: 40000, currency: 'LKR' });
  });

  it('sends a takeaway to the kitchen before paying it (A-234), but not a retail sale', async () => {
    let sent = false;
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': () =>
        orderRow({
          type: 'TAKEAWAY',
          lines: [{ ...orderRow().lines[0], sentQuantity: sent ? 2 : 0 }],
        }),
      'POST /api/v1/orders/ord_1/send-to-kitchen': () => {
        sent = true;
        return { order: orderRow(), kots: [] };
      },
      'POST /api/v1/orders/ord_1/payments': () => ({ payment: {}, fullyPaid: true }),
    });
    const api = createRealApi(client);
    await api.orders.pay('ord_1', { method: 'CARD' });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      '/api/v1/orders/ord_1/send-to-kitchen',
      '/api/v1/orders/ord_1/payments',
    ]);

    const retail = fakeClient({
      'GET /api/v1/orders/ord_1': () => orderRow(),
      'POST /api/v1/orders/ord_1/payments': () => ({ payment: {}, fullyPaid: true }),
    });
    await createRealApi(retail.client).orders.pay('ord_1', { method: 'CARD' });
    expect(retail.calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      '/api/v1/orders/ord_1/payments',
    ]);
  });

  it('creates then holds a held sale, sending only fields the backend accepts', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders': { id: 'ord_1' },
      'POST /api/v1/orders/ord_1/hold': {},
      'GET /api/v1/orders/ord_1': orderRow({ status: 'HELD' }),
    });
    const api = createRealApi(client);
    const order = await api.orders.create({
      lines: [{ productId: 'prd_1', quantity: 2 }],
      customerId: null,
      adjustmentIds: [],
      status: 'HELD',
      holdLabel: 'Window',
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/orders',
      'POST /api/v1/orders/ord_1/hold',
      'GET /api/v1/orders/ord_1',
    ]);
    expect(calls[0]?.options?.body).toEqual({
      type: 'RETAIL',
      holdLabel: 'Window',
      lines: [{ productId: 'prd_1', quantity: 2 }],
    });
    expect(order.status).toBe('HELD');
  });

  it('opens an OPEN table order without /resume, and resumes a HELD one', async () => {
    let status = 'HELD';
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': () => orderRow({ status, tableId: 'tbl_3', tableName: 'T3' }),
      'POST /api/v1/orders/ord_1/resume': () => {
        status = 'OPEN';
        return { id: 'ord_1' };
      },
    });
    const api = createRealApi(client);

    expect((await api.orders.resume('ord_1')).status).toBe('OPEN');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);

    // Already open (a table's running bill): read it, never POST /resume (backend: 409).
    calls.length = 0;
    const open = await api.orders.resume('ord_1');
    expect(open.table).toEqual({ id: 'tbl_3', name: 'T3' });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/v1/orders/ord_1']);
  });

  it('reads order-type prices from a location product row when the server sends them', () => {
    const product = {
      id: 'prd_1',
      categoryId: 'cat_1',
      code: 'J01',
      name: 'Lemon Juice',
      nameTranslations: {},
      imageUrl: null,
      basePrice: { amount: 10000, currency: 'LKR' },
      taxMode: 'INCLUSIVE',
      barcodes: [],
      showOnQuickPad: true,
    } as unknown as Parameters<typeof toLocationProduct>[0];
    const row = { enabled: true, isAvailable: true, priceOverrideMinor: null };
    expect(toLocationProduct(product, 'loc_1', row, undefined).orderTypePrices).toBeUndefined();
    expect(
      toLocationProduct(
        product,
        'loc_1',
        { ...row, orderTypePricesMinor: { DINE_IN: 15000, RETAIL: 1, DELIVERY: 'x' } },
        undefined,
      ),
    ).toMatchObject({
      price: { amount: 10000 },
      orderTypePrices: { DINE_IN: { amount: 15000, currency: 'LKR' } },
    });
  });

  it('adds new products to a saved order as productId lines in the same PUT', async () => {
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': orderRow(),
      'PUT /api/v1/orders/ord_1/lines': {},
    });
    const api = createRealApi(client);
    await api.orders.updateLines('ord_1', {
      lines: [
        { productId: 'prd_1', quantity: 3 },
        { productId: 'prd_2', quantity: 1, note: 'No onions' },
      ],
      adjustmentIds: [],
    });
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.options?.body).toEqual({
      lines: [
        { lineId: 'ln_1', quantity: 3 },
        { productId: 'prd_2', quantity: 1, note: 'No onions' },
      ],
    });
  });

  it('sends nothing for unchanged lines and spreads changes over duplicate product lines', async () => {
    const line = orderRow().lines[0]!;
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': orderRow({
        lines: [line, { ...line, id: 'ln_2', quantity: 1 }],
      }),
      'PUT /api/v1/orders/ord_1/lines': {},
    });
    const api = createRealApi(client);
    // 2 + 1 on the server, 3 in the cart: nothing to send.
    await api.orders.updateLines('ord_1', {
      lines: [{ productId: 'prd_1', quantity: 3 }],
      adjustmentIds: [],
    });
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
    // Down to 1: the later line goes first.
    await api.orders.updateLines('ord_1', {
      lines: [{ productId: 'prd_1', quantity: 1 }],
      adjustmentIds: [],
    });
    expect(calls.filter((c) => c.method === 'PUT')[0]?.options?.body).toEqual({
      lines: [
        { lineId: 'ln_1', quantity: 1 },
        { lineId: 'ln_2', quantity: 0 },
      ],
    });
  });

  it('gives /me the frontend permission names and drops modules the backend lacks', async () => {
    const { client } = fakeClient({
      'GET /api/v1/me': {
        user: { id: 'u1' },
        tenant: { currency: 'LKR' },
        tenantUser: { id: 'tu1' },
        roles: [{ id: 'r1', permissions: ['reports.view', 'pos.sale.view'] }],
        permissions: ['reports.view', 'pos.return.create', 'pos.sale.create', 'pos.sale.view'],
        features: ['POS_RETAIL', 'WHOLESALE', 'ATTENDANCE', 'KOT'],
        limits: {},
        locations: [],
      },
    });
    const me = await createRealApi(client).identity.me();
    expect(me.permissions).toEqual(['report.sales.view', 'pos.refund', 'pos.sale.create']);
    expect(me.roles[0]?.permissions).toEqual(['report.sales.view']);
    expect(me.features).toEqual(['POS_RETAIL', 'KOT']);
  });

  it('approves removing an item as the quantity decrease the backend consumes', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/employee-verifications': { verificationId: 'ver_1', action: 'x' },
    });
    const res = await createRealApi(client).identity.verifyEmployee({
      pin: '2222',
      action: 'pos.item.remove',
    });
    expect(calls[0]?.options?.body).toEqual({ pin: '2222', action: 'pos.item.quantity.decrease' });
    expect(res.action).toBe('pos.item.remove');
  });

  it('moves the UTC sales-by-hour buckets onto the business clock (Asia/Colombo)', async () => {
    const fake = fakeClient({
      'GET /api/v1/reports/sales': {
        summary: { totalOrders: 3, totalAmount: 6000 },
        byHour: [
          { hour: 9, count: 1, amount: 1000 },
          { hour: 13, count: 1, amount: 2000 },
          { hour: 20, count: 1, amount: 3000 },
        ],
      },
    });
    const r = await createRealApi(fake.client).reports.sales({ from: '2026-11-27' });
    // 09 UTC = 2:30 PM, 13 UTC = 6:30 PM, 20 UTC = 1:30 AM (sorted onto the local day).
    expect(r.byHour.map((h) => [h.hour, h.net.amount])).toEqual([
      [1.5, 3000],
      [14.5, 1000],
      [18.5, 2000],
    ]);
  });

  it('builds the customer statement oldest first with a running balance', async () => {
    const { client } = fakeClient({
      'GET /api/v1/customers/cus_1': { id: 'cus_1', outstandingMinor: 30000 },
      'GET /api/v1/customers/cus_1/ledger': {
        items: [
          { id: 'l3', kind: 'PAYMENT', amountMinor: -20000, at: '2026-10-03', reference: 'P1' },
          { id: 'l2', kind: 'CREDIT_SALE', amountMinor: 40000, at: '2026-10-02', reference: 'O2' },
          { id: 'l1', kind: 'CREDIT_SALE', amountMinor: 10000, at: '2026-10-01', reference: 'O1' },
        ],
        total: 3,
        page: 1,
        pageSize: 100,
      },
    });
    const ledger = await createRealApi(client).customers.ledger('cus_1');
    expect(ledger.map((e) => [e.id, e.balance.amount])).toEqual([
      ['l1', 10000],
      ['l2', 50000],
      ['l3', 30000],
    ]);
  });
});

describe('permission mapping', () => {
  it('keeps backend-only permissions when a role is saved', () => {
    const saved = toBackendPermissions(['report.sales.view'], PERMISSIONS, [
      'reports.view',
      'pos.shift.view',
      'staff.meal',
    ]);
    expect(saved.sort()).toEqual(['pos.shift.view', 'reports.view', 'staff.meal']);
    expect(toFrontendPermissions(saved, PERMISSIONS)).toEqual(['report.sales.view']);
  });

  it('lets a role that sells see the tables (Add to Table)', () => {
    expect(toBackendPermissions(['pos.sale.create'], PERMISSIONS)).toContain(
      'restaurant.table.view',
    );
  });
});

describe('normalizeError', () => {
  it("gives Nest's HTTP_ERROR the contract code for its status", () => {
    const raw = new ApiError('HTTP_ERROR' as never, 'Cannot GET /x', 404);
    expect(normalizeError(raw)).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    const known = new ApiError('CONFLICT', 'x', 409);
    expect(normalizeError(known)).toBe(known);
  });
});
