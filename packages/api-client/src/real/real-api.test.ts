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

  it('keeps the Quick Pad colour strength inside categoryColors, Soft not stored (A-415)', async () => {
    const stored = {
      id: 'qpl_1',
      categoryOrder: ['c1'],
      categoryColors: { c1: '#ff0000', __tileColours: 'bright' },
      updatedAt: '2026-12-07T00:00:00Z',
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
      tileColours: 'bright',
    });
    const put = fake.calls.find((c) => c.method === 'PUT')!;
    expect((put.options?.body as { categoryColors: unknown }).categoryColors).toEqual({
      c1: '#ff0000',
      __tileColours: 'bright',
    });
    expect(layout.tileColours).toBe('bright');
    expect(layout.categoryColors).toEqual({ c1: '#ff0000' });

    const colourful = fakeClient({
      'PUT /api/v1/catalog/quick-pad/loc_1': (call: Call) => ({
        ...stored,
        categoryColors: (call.options?.body as { categoryColors: object }).categoryColors,
      }),
      'GET /api/v1/catalog/quick-pad/loc_1': {
        ...stored,
        categoryColors: { __tileColours: 'colourful' },
      },
    });
    const saved = await createRealApi(colourful.client).catalog.quickPad.update('loc_1', {
      categoryOrder: ['c1'],
      categoryColors: {},
      productOrder: {},
      tileColours: 'colourful',
    });
    expect(
      (
        colourful.calls.find((c) => c.method === 'PUT')!.options?.body as {
          categoryColors: unknown;
        }
      ).categoryColors,
    ).toEqual({ __tileColours: 'colourful' });
    expect(saved.tileColours).toBe('colourful');

    // Soft is the default: nothing stored, and an unknown value reads as Soft.
    const soft = fakeClient({
      'PUT /api/v1/catalog/quick-pad/loc_1': { ...stored, categoryColors: {} },
      'GET /api/v1/catalog/quick-pad/loc_1': { ...stored, categoryColors: { __tileColours: 'x' } },
    });
    await createRealApi(soft.client).catalog.quickPad.update('loc_1', {
      categoryOrder: ['c1'],
      categoryColors: {},
      productOrder: {},
      tileColours: 'soft',
    });
    expect(
      (soft.calls.find((c) => c.method === 'PUT')!.options?.body as { categoryColors: unknown })
        .categoryColors,
    ).toEqual({});
    expect((await createRealApi(soft.client).catalog.quickPad.get('loc_1')).tileColours).toBe(
      'soft',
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

  it('keeps the kitchen screen switch in customerDisplay until the backend has a column (A-389)', async () => {
    let stored: Record<string, unknown> = {
      name: 'Vinmeen',
      timezone: 'Asia/Colombo',
      currency: 'LKR',
      customerDisplay: { enabled: true },
    };
    const fake = fakeClient({
      'GET /api/v1/settings/business': () => stored,
      'PATCH /api/v1/settings/business': (call: Call) =>
        (stored = { ...stored, ...(call.options?.body as object) }),
    });
    const api = createRealApi(fake.client);
    const read = await api.settings.business.get();
    // Absent = off: the till prints KOTs.
    expect(read.kitchenScreen).toBe(false);

    const saved = await api.settings.business.save({ ...read, kitchenScreen: true });
    expect(stored.customerDisplay).toMatchObject({ enabled: true, __kitchenScreen: true });
    expect(saved.kitchenScreen).toBe(true);
    expect(saved.customerDisplay).not.toHaveProperty('__kitchenScreen');

    const me = toMe({ tenant: stored, roles: [], permissions: [], features: [] });
    expect(me.tenant.kitchenScreen).toBe(true);
    expect(me.tenant.customerDisplay).not.toHaveProperty('__kitchenScreen');
    // A real column wins over the stored key.
    const real = toMe({
      tenant: { ...stored, kitchenScreen: false },
      roles: [],
      permissions: [],
      features: [],
    });
    expect(real.tenant.kitchenScreen).toBe(false);
  });

  it('keeps the Current Sales wait times in customerDisplay too (A-390)', async () => {
    let stored: Record<string, unknown> = {
      name: 'Vinmeen',
      timezone: 'Asia/Colombo',
      currency: 'LKR',
      // A broken pair falls back to the default.
      customerDisplay: { __waitTimes: { phone: { amber: 20, red: 10 } } },
    };
    const fake = fakeClient({
      'GET /api/v1/settings/business': () => stored,
      'PATCH /api/v1/settings/business': (call: Call) =>
        (stored = { ...stored, ...(call.options?.body as object) }),
    });
    const api = createRealApi(fake.client);
    const read = await api.settings.business.get();
    expect(read.waitTimes.phone).toEqual({ amber: 15, red: 30 });

    const waitTimes = { ...read.waitTimes, tables: { amber: 40, red: 60 } };
    const saved = await api.settings.business.save({ ...read, waitTimes });
    expect(saved.waitTimes.tables).toEqual({ amber: 40, red: 60 });
    expect(saved.customerDisplay).not.toHaveProperty('__waitTimes');
    const me = toMe({ tenant: stored, roles: [], permissions: [], features: [] });
    expect(me.tenant.waitTimes?.tables).toEqual({ amber: 40, red: 60 });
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

  it('pays what the server says is still owed, and reads its paid / due / change', async () => {
    // Another till took Rs 600 already; the server's totals say so (OVERPAYMENT, 63c3ce3).
    let paid = false;
    const totals = (amountPaid: number, amountDue: number, changeAmount: number) => ({
      ...orderRow().totals,
      amountPaid,
      amountDue,
      changeAmount,
    });
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': () =>
        orderRow(
          paid
            ? { status: 'PAID', totals: totals(160000, 0, 0) }
            : { totals: totals(60000, 100000, 0) },
        ),
      'POST /api/v1/orders/ord_1/payments': () => {
        paid = true;
        return { payment: {}, fullyPaid: true };
      },
    });
    const order = await createRealApi(client).orders.pay('ord_1', { method: 'CARD' });
    expect(calls.find((c) => c.method === 'POST')?.options?.body).toEqual({
      method: 'CARD',
      amount: 100000,
    });
    expect(order.totals.amountPaid).toEqual({ amount: 160000, currency: 'LKR' });
    expect(order.totals.amountDue).toEqual({ amount: 0, currency: 'LKR' });
  });

  it('takes the whole shift, expected cash included, from the cash in / out answer', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/staff/cash-shifts/sft_1/events': {
        id: 'sft_1',
        number: 'SFT-000001',
        status: 'OPEN',
        openingFloatMinor: 500000,
        cashSalesMinor: 200000,
        cashRefundsMinor: 0,
        cashInsMinor: 0,
        cashOutsMinor: 100000,
        expectedCashMinor: 600000,
        events: [
          {
            id: 'cse_1',
            type: 'CASH_OUT',
            amountMinor: 100000,
            note: 'Milk supplier',
            byName: 'Cashier',
            at: '2026-12-03T08:00:00.000Z',
            approvedByName: 'Manager',
          },
        ],
      },
    });
    const shift = await createRealApi(client).staff.cashShifts.event('sft_1', {
      type: 'CASH_OUT',
      amount: 100000,
      note: 'Milk supplier',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options?.body).toEqual({
      type: 'CASH_OUT',
      amountMinor: 100000,
      note: 'Milk supplier',
    });
    expect(shift.expectedCash).toEqual({ amount: 600000, currency: 'LKR' });
    expect(shift.events[0]).toMatchObject({ note: 'Milk supplier', approvedBy: 'Manager' });
  });

  it('pays a takeaway without sending it to the kitchen first (the server does, A-234)', async () => {
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': () => orderRow({ type: 'TAKEAWAY' }),
      'POST /api/v1/orders/ord_1/payments': () => ({ payment: {}, fullyPaid: true, kots: [] }),
    });
    await createRealApi(client).orders.pay('ord_1', { method: 'CARD' });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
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

  it('approves and removes sale adjustments on /pos-config/adjustments', async () => {
    const row = {
      id: 'adj_1',
      kind: 'DISCOUNT',
      scope: 'ORDER',
      mode: 'PERCENT',
      value: 1000,
      label: '10% discount',
      status: 'ACTIVE',
      reasonCode: 'MANAGER_DISCRETION',
      reasonLabel: 'Manager discretion',
      approvedById: 'emp_1',
      approvedByName: 'Suresh',
      createdByName: 'Cashier',
      createdAt: '2026-11-28T03:00:00.000Z',
      locationId: 'loc_1',
      deviceId: 'dev_1',
    };
    const { client, calls } = fakeClient({
      'POST /api/v1/pos-config/adjustments': row,
      'POST /api/v1/pos-config/adjustments/adj_1/void': { ...row, status: 'VOIDED' },
    });
    const api = createRealApi(client);
    const created = await api.pos.adjustments.create({
      kind: 'DISCOUNT',
      scope: 'ORDER',
      mode: 'PERCENT',
      value: 1000,
      verification: {
        verificationId: 'ver_1',
        reasonCode: 'MANAGER_DISCRETION',
        reasonComment: 'Regular',
      },
    });
    expect(calls[0]?.options?.body).toEqual({
      kind: 'DISCOUNT',
      scope: 'ORDER',
      mode: 'PERCENT',
      value: 1000,
      verificationId: 'ver_1',
      reasonCode: 'MANAGER_DISCRETION',
      reasonComment: 'Regular',
    });
    expect(created).toMatchObject({
      id: 'adj_1',
      approvedBy: { id: 'emp_1', fullName: 'Suresh' },
      reason: { code: 'MANAGER_DISCRETION' },
    });
    const voided = await api.pos.adjustments.void('adj_1', { system: 'SALE_CLEARED' });
    expect(calls[1]?.options?.body).toEqual({ system: 'SALE_CLEARED' });
    expect(voided.status).toBe('VOIDED');
  });

  it('attaches new adjustments to a saved order, even without line changes', async () => {
    const attached = { id: 'adj_old', kind: 'DISCOUNT', scope: 'ORDER', status: 'ACTIVE' };
    const voided = { id: 'adj_gone', kind: 'CHARGE', scope: 'ORDER', status: 'VOIDED' };
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': orderRow({ adjustments: [attached, voided] }),
      'PUT /api/v1/orders/ord_1/lines': {},
    });
    const api = createRealApi(client);
    const order = await api.orders.get('ord_1');
    expect(order.adjustments.map((a) => a.id)).toEqual(['adj_old']);
    await api.orders.updateLines('ord_1', {
      lines: [{ productId: 'prd_1', quantity: 2 }],
      adjustmentIds: ['adj_old', 'adj_new'],
    });
    expect(calls.filter((c) => c.method === 'PUT')[0]?.options?.body).toEqual({
      lines: [],
      adjustmentIds: ['adj_new'],
    });
  });

  it("shows the server's bill discounts, charges and changed prices in the totals", async () => {
    const { client } = fakeClient({
      'GET /api/v1/orders/ord_1': orderRow({
        totals: {
          lines: [
            {
              lineId: 'ln_1',
              productId: 'prd_1',
              unitPrice: 90000,
              gross: 180000,
              discount: 18000,
              net: 162000,
            },
          ],
          lineDiscounts: 0,
          billDiscounts: [{ adjustmentId: 'adj_d', label: '10% off', amount: 18000 }],
          discountTotal: 18000,
          serviceCharge: 16200,
          serviceChargeBps: 1000,
          serviceOverridden: true,
          charges: [{ adjustmentId: 'adj_c', code: 'PACKAGING', label: 'Packaging', amount: 5000 }],
          tax: 0,
          total: 183200,
        },
      }),
    });
    const t = (await createRealApi(client).orders.get('ord_1')).totals;
    expect(t.lineDiscounts.amount).toBe(0);
    expect(t.billDiscounts).toEqual([
      { id: 'adj_d', label: '10% off', amount: { amount: 18000, currency: 'LKR' } },
    ]);
    expect(t.charges[0]?.id).toBe('adj_c');
    expect(t).toMatchObject({ serviceChargeBps: 1000, serviceOverridden: true });
    expect(t.lines[0]?.unitPrice.amount).toBe(90000);
  });

  it("reads and saves a location's kitchen-before-pay switch (A-328)", async () => {
    const pos = {
      taxRateBps: 0,
      taxLabel: 'Tax',
      maxDiscountBps: 5000,
      returnWindowDays: 30,
      receiptFooter: 'Thanks',
      serviceChargeBps: 0,
      kitchenBeforePay: false,
    };
    const loc = { id: 'loc_1', code: 'MAIN', name: 'Main', type: 'RESTAURANT', isActive: true };
    const { client, calls } = fakeClient({
      'GET /api/v1/settings/locations': [loc],
      'GET /api/v1/settings/users': [],
      'GET /api/v1/pos-config/settings/loc_1': pos,
      'PATCH /api/v1/settings/locations/loc_1': loc,
      'PUT /api/v1/pos-config/settings/loc_1': pos,
    });
    const api = createRealApi(client);
    const [listed] = await api.settings.locations.list();
    expect(listed?.pos.kitchenBeforePay).toBe(false);
    await api.settings.locations.update('loc_1', {
      code: 'MAIN',
      name: 'Main',
      type: 'RESTAURANT',
      address: '',
      pos: { ...listed!.pos, kitchenBeforePay: true },
    });
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.options?.body).toMatchObject({ kitchenBeforePay: true });
  });

  it('reads and saves charge settings per charge type', async () => {
    const rows = [
      {
        code: 'PACKAGING',
        name: 'Packaging',
        mode: 'FIXED',
        defaultValue: 5000,
        automatic: false,
        offered: true,
      },
    ];
    const { client, calls } = fakeClient({
      'GET /api/v1/pos-config/charge-types/loc_1': rows,
      'PUT /api/v1/pos-config/charge-types/loc_1/SERVICE': {},
      'PUT /api/v1/pos-config/charge-types/loc_1/PACKAGING': {},
      'PUT /api/v1/pos-config/settings/loc_1': {},
    });
    const api = createRealApi(client);
    const got = await api.settings.charges.get('loc_1');
    expect(got.charges.map((c) => [c.code, c.offered])).toEqual([
      ['SERVICE', false],
      ['DELIVERY', false],
      ['PACKAGING', true],
      ['OTHER', false],
    ]);
    await api.settings.charges.save('loc_1', {
      charges: got.charges.map((c) =>
        c.code === 'SERVICE'
          ? { ...c, offered: true, defaultValue: 1000, automatic: true }
          : c.code === 'PACKAGING'
            ? { ...c, offered: false }
            : c,
      ),
    });
    const puts = calls.filter((c) => c.method === 'PUT');
    // DELIVERY and OTHER were never set up and stay off: no row is created for them.
    expect(puts.map((c) => c.path)).toEqual([
      '/api/v1/pos-config/charge-types/loc_1/SERVICE',
      '/api/v1/pos-config/charge-types/loc_1/PACKAGING',
      '/api/v1/pos-config/settings/loc_1',
    ]);
    expect(puts[1]?.options?.body).toMatchObject({
      code: 'PACKAGING',
      name: 'Packaging',
      offered: false,
    });
    expect(puts[2]?.options?.body).toEqual({ serviceChargeBps: 1000 });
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

  it('cancels an order with what happens to the food the kitchen has (A-374)', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders/ord_1/cancel': {},
      'GET /api/v1/orders/ord_1': orderRow({ status: 'CANCELLED' }),
    });
    await createRealApi(client).orders.cancel('ord_1', {
      verification: { verificationId: 'ver_1', reasonCode: 'CUSTOMER_REQUEST' },
      disposition: 'WASTAGE',
    });
    expect(calls[0]?.options?.body).toEqual({
      verificationId: 'ver_1',
      reasonCode: 'CUSTOMER_REQUEST',
      disposition: 'WASTAGE',
    });
  });

  it('removes a sent item with what happens to its food (A-398)', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders/ord_1/cancel-item': {},
      'GET /api/v1/orders/ord_1': orderRow(),
    });
    await createRealApi(client).orders.cancelItem('ord_1', 'ln_1', {
      quantity: 1,
      verification: { verificationId: 'ver_1', reasonCode: 'CUSTOMER_REQUEST' },
      disposition: 'RESALE',
    });
    expect(calls[0]?.options?.body).toEqual({
      lineId: 'ln_1',
      quantity: 1,
      verificationId: 'ver_1',
      reasonCode: 'CUSTOMER_REQUEST',
      disposition: 'RESALE',
    });
  });

  /** An API whose session is at loc_1 (what /me gives after sign-in). */
  async function atLocation(routes: Record<string, unknown>) {
    const fake = fakeClient({
      'GET /api/v1/me': {
        user: { id: 'u1' },
        tenant: { currency: 'LKR' },
        tenantUser: { id: 'tu1' },
        roles: [],
        permissions: [],
        features: [],
        limits: {},
        locations: [{ id: 'loc_1', name: 'Main' }],
        currentLocation: { id: 'loc_1', name: 'Main' },
      },
      ...routes,
    });
    const api = createRealApi(fake.client);
    await api.identity.me();
    fake.calls.length = 0;
    return { api, calls: fake.calls };
  }

  it('adds and changes tables under the current location, then reads their live state', async () => {
    const live = { id: 'tbl_9', name: 'T9', area: 'Patio', seats: 6, status: 'FREE', orders: [] };
    const { api, calls } = await atLocation({
      'POST /api/v1/tables/loc_1': { id: 'tbl_9', name: 'T9', area: 'Patio', seats: 6 },
      'PATCH /api/v1/tables/loc_1/tbl_9': { id: 'tbl_9', name: 'T9', area: 'Patio', seats: 2 },
      'GET /api/v1/tables': [live],
    });
    expect(await api.tables.create({ name: 'T9', area: 'Patio', seats: 6 })).toEqual(live);
    expect(calls[0]?.options?.body).toEqual({ name: 'T9', area: 'Patio', seats: 6 });
    await api.tables.update('tbl_9', { seats: 2 });
    expect(calls[2]).toMatchObject({
      method: 'PATCH',
      path: '/api/v1/tables/loc_1/tbl_9',
      options: { body: { seats: 2 } },
    });
  });

  it('corrects a cancelled item’s food on the kitchen ticket and reads the ticket back', async () => {
    const kot = { id: 'kot_1', kind: 'CANCEL', items: [{ id: 'kti_1', disposition: 'WASTAGE' }] };
    const { client, calls } = fakeClient({
      'PATCH /api/v1/kots/kot_1/items/kti_1/disposition': { id: 'kti_1' },
      'GET /api/v1/kots/kot_1': kot,
    });
    expect(
      await createRealApi(client).kots.setDisposition('kot_1', 'kti_1', { disposition: 'WASTAGE' }),
    ).toEqual(kot);
    expect(calls[0]?.options?.body).toEqual({ disposition: 'WASTAGE' });
  });

  it('keeps a business rule’s own code as the reason (409 PREPARED_ITEM_USED)', async () => {
    const { client } = fakeClient({
      'PATCH /api/v1/kots/kot_1/items/kti_1/disposition': () => {
        throw new ApiError('PREPARED_ITEM_USED' as never, 'already sold', 409);
      },
    });
    const error = await createRealApi(client)
      .kots.setDisposition('kot_1', 'kti_1', { disposition: 'WASTAGE' })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'CONFLICT', details: { reason: 'PREPARED_ITEM_USED' } });
  });

  it('records a KOT print on the server, which says whether it is a copy (A-408)', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/kots/kot_1/print': { kot: { id: 'kot_1', printCount: 2 }, copy: true },
    });
    const res = await createRealApi(client).kots.print('kot_1');
    expect(res).toMatchObject({ copy: true, kot: { id: 'kot_1', printCount: 2 } });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/v1/kots/kot_1/print']);
  });

  it('asks the server for one sale’s tickets', async () => {
    const { client, calls } = fakeClient({
      'GET /api/v1/kots': [{ id: 'kot_1', orderId: 'ord_1' }],
    });
    const rows = await createRealApi(client).kots.list({
      orderId: 'ord_1',
      includeCompleted: true,
    });
    expect(rows.map((k) => k.id)).toEqual(['kot_1']);
    expect(calls[0]?.options?.query).toEqual({ includeCompleted: true, orderId: 'ord_1' });
  });

  it('says who ate food taken back from the kitchen (A-398)', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders/ord_1/cancel-item': {},
      'POST /api/v1/orders/ord_1/cancel': {},
      'PATCH /api/v1/kots/kot_1/items/kti_1/disposition': {},
      'GET /api/v1/kots/kot_1': { id: 'kot_1' },
      'GET /api/v1/orders/ord_1': orderRow(),
    });
    const api = createRealApi(client);
    const verification = { verificationId: 'ver_1', reasonCode: 'CUSTOMER_CHANGED_MIND' };
    await api.orders.cancelItem('ord_1', 'oln_1', {
      quantity: 1,
      verification,
      disposition: 'STAFF_MEAL',
      staffMealEmployeeId: 'emp_2',
    });
    await api.orders.cancel('ord_1', {
      verification,
      disposition: 'STAFF_MEAL',
      staffMealEmployeeId: 'emp_3',
    });
    await api.kots.setDisposition('kot_1', 'kti_1', {
      disposition: 'STAFF_MEAL',
      staffMealEmployeeId: 'emp_4',
    });
    const bodies = calls
      .filter((c) => c.method !== 'GET')
      .map((c) => (c.options?.body as { staffMealEmployeeId?: string }).staffMealEmployeeId);
    expect(bodies).toEqual(['emp_2', 'emp_3', 'emp_4']);
  });

  it('passes on the units taken from the prepared queue on send-to-kitchen (A-404)', async () => {
    const taken = [
      {
        preparedItemId: 'pi_1',
        productId: 'prd_1',
        productName: 'Kottu',
        lineId: 'oln_1',
        quantity: 1,
      },
    ];
    const { client } = fakeClient({
      'POST /api/v1/orders/ord_1/send-to-kitchen': {
        order: orderRow(),
        kots: [],
        fromPrepared: taken,
      },
    });
    const res = await createRealApi(client).orders.sendToKitchen('ord_1');
    expect(res.fromPrepared).toEqual(taken);
  });

  it('serves the prepared-items queue from the server (A-404)', async () => {
    const { client, calls } = fakeClient({
      'GET /api/v1/prepared-items': [{ id: 'pi_1' }],
      'POST /api/v1/prepared-items/pi_1/dispose': { id: 'pi_1' },
    });
    const api = createRealApi(client);
    expect(await api.preparedItems.list({ status: 'AVAILABLE' })).toEqual([{ id: 'pi_1' }]);
    await api.preparedItems.dispose('pi_1', { outcome: 'WASTAGE', reason: 'Past 4 hours' });
    expect(calls[0]?.options?.query).toEqual({ status: 'AVAILABLE' });
    expect(calls[1]?.options?.body).toEqual({ outcome: 'WASTAGE', reason: 'Past 4 hours' });
  });

  it('adds a promotion after the last one', async () => {
    const { client, calls } = fakeClient({
      'GET /api/v1/pos-config/promotions': [
        { code: 'A', name: 'A', mode: 'PERCENT', value: 500, scope: 'ORDER', position: 0 },
        { code: 'B', name: 'B', mode: 'FIXED', value: 10000, scope: 'LINE', position: 3 },
      ],
      'POST /api/v1/pos-config/promotions': (call: Call) => ({
        ...(call.options?.body as object),
        tenantId: 'ten_1',
      }),
    });
    const body = { code: 'HH', name: 'Happy hour', mode: 'PERCENT', value: 1000, scope: 'ORDER' };
    const saved = await createRealApi(client).pos.createPromotion(body as never);
    expect(calls[1]?.options?.body).toEqual({ ...body, position: 4 });
    expect(saved).toEqual(body);
  });

  it('names who opened the drawer, why and where', async () => {
    const { api, calls } = await atLocation({
      'GET /api/v1/pos-config/drawer-events': {
        items: [
          {
            id: 'cde_1',
            locationId: 'loc_1',
            deviceId: 'dev_1',
            employeeId: 'emp_1',
            reasonCode: 'CASH_PICKUP',
            reasonComment: null,
            openedAt: '2026-11-30T05:00:00.000Z',
          },
        ],
        page: 1,
        pageSize: 25,
        total: 1,
      },
      'GET /api/v1/employees': [{ id: 'emp_1', fullName: 'Nimal' }],
      'GET /api/v1/reasons': [{ code: 'CASH_PICKUP', label: 'Cash pickup' }],
      'GET /api/v1/devices': () => {
        throw new ApiError('FORBIDDEN', 'no', 403);
      },
    });
    const res = await api.pos.drawerEvents({ locationId: 'loc_1' });
    expect(res).toEqual({
      items: [
        {
          id: 'cde_1',
          locationId: 'loc_1',
          locationName: 'Main',
          deviceName: 'dev_1',
          employeeName: 'Nimal',
          reasonCode: 'CASH_PICKUP',
          reasonLabel: 'Cash pickup',
          reasonComment: null,
          openedAt: '2026-11-30T05:00:00.000Z',
        },
      ],
      page: 1,
      pageSize: 25,
      total: 1,
    });
    expect(calls[0]?.options?.query).toEqual({ locationId: 'loc_1', page: 1, pageSize: 25 });
  });

  it('approves removing an item as pos.item.remove, the action the server consumes', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/employee-verifications': { verificationId: 'ver_1', action: 'x' },
    });
    const res = await createRealApi(client).identity.verifyEmployee({
      pin: '2222',
      action: 'pos.item.remove',
    });
    expect(calls[0]?.options?.body).toEqual({ pin: '2222', action: 'pos.item.remove' });
    expect(res.action).toBe('pos.item.remove');
  });

  it('uses the server local sales-by-hour buckets as they come', async () => {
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
    // Hours are already Asia/Colombo (BACKEND_TICKET_REPORT_TIMEZONE, fixed 2026-11-28).
    expect(r.byHour.map((h) => [h.hour, h.net.amount])).toEqual([
      [9, 1000],
      [13, 2000],
      [20, 3000],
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

  it('keeps the reason of a business 409 the contract has no code for (void with returns)', () => {
    const raw = new ApiError('ORDER_HAS_RETURNS' as never, 'Return the remaining items', 409, {
      details: { reason: 'ORDER_HAS_RETURNS', returns: 1 },
    });
    expect(normalizeError(raw)).toMatchObject({
      code: 'CONFLICT',
      status: 409,
      details: { reason: 'ORDER_HAS_RETURNS', returns: 1 },
    });
  });

  it('keeps the 2026-12-03 codes: SERVER_BUSY as is, the others as a reason', () => {
    const busy = new ApiError('SERVER_BUSY', 'The server took too long', 503, {
      details: { reason: 'LOCK_TIMEOUT' },
    });
    expect(normalizeError(busy)).toBe(busy);
    const due = new ApiError('PAYMENT_EXCEEDS_DUE' as never, 'Only Rs 225.00 left', 409, {
      details: { reason: 'PAYMENT_EXCEEDS_DUE', amountDue: 22500 },
    });
    expect(normalizeError(due)).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'PAYMENT_EXCEEDS_DUE', amountDue: 22500 },
    });
    const saved = new ApiError('IDEMPOTENCY_ALREADY_SAVED' as never, 'Already saved', 409, {
      details: { reason: 'IDEMPOTENCY_ALREADY_SAVED' },
    });
    expect(normalizeError(saved)).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'IDEMPOTENCY_ALREADY_SAVED' },
    });
  });
});
