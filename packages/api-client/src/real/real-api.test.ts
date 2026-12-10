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
  it('asks for a new pairing code and never lists one (OFFLINE-10)', async () => {
    const row = {
      id: 'dev_1',
      tenantId: 'ten_1',
      locationId: 'loc_1',
      name: 'Till 1',
      type: 'POS',
      isActive: true,
      paired: true,
      activation: { paired: true, codeExpiresAt: null },
    };
    const fake = fakeClient({
      'GET /api/v1/settings/devices': [row],
      'POST /api/v1/settings/devices/dev_1/pairing-code': {
        code: '483920',
        expiresAt: '2026-12-09T10:10:00.000Z',
      },
    });
    const api = createRealApi(fake.client);
    const [listed] = await api.settings.devices.list();
    expect(listed).toMatchObject({ activationCode: '', codeExpiresAt: null, paired: true });
    expect(await api.settings.devices.newCode('dev_1')).toMatchObject({
      id: 'dev_1',
      activationCode: '483920',
      codeExpiresAt: '2026-12-09T10:10:00.000Z',
    });
  });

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

  it('OFFLINE-01: reads and saves Offline selling and its threshold; devices keep till code and offline till', async () => {
    const tenant = { name: 'Pilot', timezone: 'Asia/Colombo', currency: 'LKR' };
    const device = {
      id: 'dev_1',
      name: 'Till 1',
      type: 'POS_TERMINAL',
      isActive: true,
      locationId: 'loc_1',
    };
    const fake = fakeClient({
      'GET /api/v1/settings/business': tenant,
      'PATCH /api/v1/settings/business': (call: Call) => ({
        ...tenant,
        ...(call.options?.body as object),
      }),
      'GET /api/v1/settings/devices': [
        device,
        { ...device, id: 'dev_2', tillCode: '07', offlineTill: true },
      ],
      'PATCH /api/v1/settings/devices/dev_1': {},
    });
    const api = createRealApi(fake.client);
    // Missing on an older server: off, no threshold.
    const read = await api.settings.business.get();
    expect(read).toMatchObject({ offlineSelling: false, offlineReviewThresholdMinor: null });
    await api.settings.business.save({
      ...read,
      offlineSelling: true,
      offlineReviewThresholdMinor: 500_000,
    });
    expect(fake.calls.find((c) => c.method === 'PATCH')!.options?.body).toMatchObject({
      offlineSelling: true,
      offlineReviewThresholdMinor: 500_000,
    });
    const [plain, till] = await api.settings.devices.list();
    expect(plain).toMatchObject({ tillCode: null, offlineTill: false });
    expect(till).toMatchObject({ tillCode: '07', offlineTill: true });
    await api.settings.devices.update('dev_1', {
      name: 'Till 1',
      type: 'POS_TERMINAL',
      locationId: 'loc_1',
      tillCode: '03',
      offlineTill: true,
    });
    expect(fake.calls.filter((c) => c.method === 'PATCH').at(-1)!.options?.body).toMatchObject({
      tillCode: '03',
      offlineTill: true,
    });
  });

  it('saves the kitchen screen switch as the real field and drops the old key (A-389, backend 2c0b5e5)', async () => {
    // A tenant that had the switch in the JSON before the field existed; the server now always sends the field.
    let stored: Record<string, unknown> = {
      name: 'Vinmeen',
      timezone: 'Asia/Colombo',
      currency: 'LKR',
      kitchenScreen: false,
      waitTimes: null,
      customerDisplay: { enabled: true, __kitchenScreen: true },
    };
    const fake = fakeClient({
      'GET /api/v1/settings/business': () => stored,
      'PATCH /api/v1/settings/business': (call: Call) =>
        (stored = { ...stored, ...(call.options?.body as object) }),
    });
    const api = createRealApi(fake.client);
    const read = await api.settings.business.get();
    // The real field wins over the old key.
    expect(read.kitchenScreen).toBe(false);
    expect(read.customerDisplay).not.toHaveProperty('__kitchenScreen');

    const saved = await api.settings.business.save({ ...read, kitchenScreen: true });
    const sent = fake.calls.find((c) => c.method === 'PATCH')!.options?.body as Record<
      string,
      unknown
    >;
    expect(sent.kitchenScreen).toBe(true);
    // The whole JSON is replaced, without the old keys.
    expect(sent.customerDisplay).toMatchObject({ enabled: true });
    expect(sent.customerDisplay).not.toHaveProperty('__kitchenScreen');
    expect(saved.kitchenScreen).toBe(true);

    const me = toMe({ tenant: stored, roles: [], permissions: [], features: [] });
    expect(me.tenant.kitchenScreen).toBe(true);
    // Old key only when the field is missing (an older backend).
    const old = toMe({
      tenant: { customerDisplay: { __kitchenScreen: true } },
      roles: [],
      permissions: [],
      features: [],
    });
    expect(old.tenant.kitchenScreen).toBe(true);
  });

  it('saves the Current Sales wait times as the real field (A-390, backend 2c0b5e5)', async () => {
    let stored: Record<string, unknown> = {
      name: 'Vinmeen',
      timezone: 'Asia/Colombo',
      currency: 'LKR',
      kitchenScreen: false,
      // Keys in any order; a broken pair falls back to the default.
      waitTimes: { tables: { red: 50, amber: 35 }, phone: { amber: 20, red: 10 } },
      customerDisplay: { __waitTimes: { tables: { amber: 1, red: 2 } } },
    };
    const fake = fakeClient({
      'GET /api/v1/settings/business': () => stored,
      'PATCH /api/v1/settings/business': (call: Call) =>
        (stored = { ...stored, ...(call.options?.body as object) }),
    });
    const api = createRealApi(fake.client);
    const read = await api.settings.business.get();
    expect(read.waitTimes.tables).toEqual({ amber: 35, red: 50 });
    expect(read.waitTimes.phone).toEqual({ amber: 15, red: 30 });

    const waitTimes = { ...read.waitTimes, tables: { amber: 40, red: 60 } };
    const saved = await api.settings.business.save({ ...read, waitTimes });
    const sent = fake.calls.find((c) => c.method === 'PATCH')!.options?.body as Record<
      string,
      unknown
    >;
    expect(sent.waitTimes).toEqual(waitTimes);
    expect(sent.customerDisplay).not.toHaveProperty('__waitTimes');
    expect(saved.waitTimes.tables).toEqual({ amber: 40, red: 60 });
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

  it('sends "No station" as null and leaves the station out when it was not changed (backend 2c0b5e5)', async () => {
    const fake = fakeClient({
      'GET /api/v1/catalog/products/prd_1': {
        id: 'prd_1',
        name: 'Coca Cola',
        kind: 'ITEM',
        priceMinor: 25000,
      },
      'GET /api/v1/catalog/products/prd_1/locations/loc_1': { enabled: true, stationId: 'kst_bar' },
      'PUT /api/v1/catalog/products/prd_1/locations/loc_1': (call: Call) => ({
        enabled: true,
        ...(call.options?.body as object),
      }),
      'GET /api/v1/inventory': { items: [], hasMore: false },
    });
    const api = createRealApi(fake.client);
    const puts = () =>
      fake.calls
        .filter((c) => c.method === 'PUT')
        .map((c) => c.options?.body as Record<string, unknown>);

    await api.catalog.locationProducts.update('prd_1', 'loc_1', { stationId: null });
    expect(puts()[0]).toHaveProperty('stationId', null);
    // Another change (on/off): the station is not sent, so the server keeps it.
    await api.catalog.locationProducts.update('prd_1', 'loc_1', { isAvailable: false });
    expect(puts()[1]).not.toHaveProperty('stationId');
    await api.catalog.locationProducts.update('prd_1', 'loc_1', { stationId: 'kst_kit' });
    expect(puts()[2]).toHaveProperty('stationId', 'kst_kit');
  });

  it("keeps the till's menu when the server says nothing changed (304, FRONTEND_TICKET_PERF_09)", async () => {
    const page = {
      items: [
        {
          productId: 'prd_1',
          enabled: true,
          onHand: 5,
          product: {
            id: 'prd_1',
            name: 'Fish Bun',
            stockUnit: 'pcs',
            kind: 'ITEM',
            active: true,
            barcodes: [{ code: '111', position: 0 }],
          },
        },
      ],
      hasMore: false,
    };
    let changed = false;
    const seen: (string | undefined)[] = [];
    const queries: unknown[] = [];
    const fake = fakeClient({
      'GET /api/v1/catalog/locations/loc_1/products': (call: Call) => {
        const opts = call.options as RequestOptions;
        seen.push(opts.ifNoneMatch);
        queries.push(opts.query);
        if (opts.ifNoneMatch === 'W/"v1"' && !changed) {
          opts.onResponse?.({ status: 304, etag: 'W/"v1"' });
          return undefined;
        }
        opts.onResponse?.({ status: 200, etag: changed ? 'W/"v2"' : 'W/"v1"' });
        return changed ? { ...page, items: [{ ...page.items[0], onHand: 4 }] } : page;
      },
    });
    const api = createRealApi(fake.client);
    const first = await api.catalog.locationProducts.list({ locationId: 'loc_1' });
    const again = await api.catalog.locationProducts.list({ locationId: 'loc_1' });
    expect(again).toEqual(first);
    expect(first[0]?.barcodes).toEqual(['111']);
    changed = true; // a sale took one
    const after = await api.catalog.locationProducts.list({ locationId: 'loc_1' });
    expect(after[0]?.stock?.onHand).toBe(4);
    expect(seen).toEqual([undefined, 'W/"v1"', 'W/"v1"']);
    expect(queries[0]).toMatchObject({ include: 'stock', fields: 'pos', enabled: true });
    // The management screen keeps every field.
    await api.catalog.locationProducts.list({ locationId: 'loc_1', all: true });
    expect((queries[3] as Record<string, unknown>).fields).toBeUndefined();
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

  // FRONTEND_TICKET_PERF_08 (backend PERF-01): no amount sent, the paid order comes in the answer.
  const paidRow = () =>
    orderRow({
      status: 'PAID',
      totals: { ...orderRow().totals, amountPaid: 160000, amountDue: 0 },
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
    });
  const paidAnswer = () => ({ payment: {}, fullyPaid: true, kots: [], order: paidRow() });
  const conflict = (reason: string) =>
    new ApiError('CONFLICT', reason, 409, { details: { reason } });

  it('pays with one request: no amount, and the paid order from the answer', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders/ord_1/payments': paidAnswer,
    });
    const order = await createRealApi(client).orders.pay('ord_1', {
      method: 'CASH',
      tendered: { amount: 200000, currency: 'LKR' },
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/orders/ord_1/payments',
    ]);
    expect(calls[0]?.options?.body).toEqual({ method: 'CASH', tenderedAmount: 200000 });
    expect(order.status).toBe('PAID');
    expect(order.payments[0]?.change).toEqual({ amount: 40000, currency: 'LKR' });
  });

  it('sends only the method for a card, and a reference for a bank transfer', async () => {
    const { client, calls } = fakeClient({ 'POST /api/v1/orders/ord_1/payments': paidAnswer });
    const api = createRealApi(client);
    await api.orders.pay('ord_1', { method: 'CARD', tendered: { amount: 999, currency: 'LKR' } });
    await api.orders.pay('ord_1', { method: 'BANK_TRANSFER', reference: 'TX-1' });
    expect(calls.map((c) => c.options?.body)).toEqual([
      { method: 'CARD' },
      { method: 'BANK_TRANSFER', reference: 'TX-1' },
    ]);
  });

  it('A-417: a split tender sends its amount; cash sends what was handed over', async () => {
    const { client, calls } = fakeClient({ 'POST /api/v1/orders/ord_1/payments': paidAnswer });
    const api = createRealApi(client);
    await api.orders.pay('ord_1', {
      method: 'CARD',
      amount: { amount: 31000, currency: 'LKR' },
      reference: '123456',
    });
    await api.orders.pay('ord_1', { method: 'CASH', tendered: { amount: 50000, currency: 'LKR' } });
    expect(calls.map((c) => c.options?.body)).toEqual([
      { method: 'CARD', amount: 31000, reference: '123456' },
      { method: 'CASH', tenderedAmount: 50000 },
    ]);
  });

  it('OFFLINE-01: sends the order, line and payment ids an offline till made; none when not given', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders': orderRow(),
      'POST /api/v1/orders/ord_1/payments': { order: orderRow() },
    });
    const api = createRealApi(client);
    await api.orders.create({
      id: 'ord_01TILL',
      lines: [{ id: 'ln_01TILL', productId: 'prd_1', quantity: 2 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await api.orders.create({
      lines: [{ productId: 'prd_1', quantity: 2 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await api.orders.pay('ord_1', { id: 'pay_01TILL', method: 'CARD' });
    const bodies = calls.map((c) => c.options?.body as Record<string, unknown>);
    expect(bodies[0]).toMatchObject({
      id: 'ord_01TILL',
      lines: [{ id: 'ln_01TILL', productId: 'prd_1' }],
    });
    expect(bodies[1]).not.toHaveProperty('id');
    expect((bodies[1]!.lines as object[])[0]).not.toHaveProperty('id');
    expect(bodies.at(-1)).toMatchObject({ id: 'pay_01TILL', method: 'CARD' });
  });

  it('A-418: sends open items with the till line id, and catalogue lines by product', async () => {
    const created = orderRow({
      lines: [
        ...orderRow().lines,
        {
          id: 'ln_OPEN1',
          productId: null,
          openItem: true,
          stationId: 'ks_KIT',
          code: 'OPEN',
          name: 'Cake 1 kg',
          quantity: 1,
          unitPriceAmount: 450000,
          taxMode: 'INCLUSIVE',
          serviceCharge: false,
        },
      ],
    });
    const { client, calls } = fakeClient({ 'POST /api/v1/orders': created });
    const order = await createRealApi(client).orders.create({
      lines: [
        { productId: 'prd_1', quantity: 2 },
        {
          id: 'ln_OPEN1',
          openItem: {
            name: 'Cake 1 kg',
            unitPrice: 450000,
            taxMode: 'INCLUSIVE',
            stationId: 'ks_KIT',
          },
          quantity: 1,
          note: 'Happy birthday',
        },
      ],
      adjustmentIds: [],
      status: 'OPEN',
    });
    expect(calls[0]?.options?.body).toMatchObject({
      lines: [
        { productId: 'prd_1', quantity: 2 },
        {
          id: 'ln_OPEN1',
          openItem: {
            name: 'Cake 1 kg',
            unitPrice: 450000,
            taxMode: 'INCLUSIVE',
            stationId: 'ks_KIT',
          },
          quantity: 1,
          note: 'Happy birthday',
        },
      ],
    });
    expect(order.lines[1]).toMatchObject({
      id: 'ln_OPEN1',
      productId: null,
      openItem: true,
      stationId: 'ks_KIT',
      unitPrice: { amount: 450000 },
    });
  });

  it('A-418: changes a saved open item by line id, adds new ones, removes dropped ones', async () => {
    const openLine = (id: string, name: string, quantity: number) => ({
      id,
      productId: null,
      openItem: true,
      code: 'OPEN',
      name,
      quantity,
      unitPriceAmount: 1000,
      taxMode: 'INCLUSIVE',
      serviceCharge: false,
    });
    const saved = orderRow({
      lines: [...orderRow().lines, openLine('ln_A', 'Cake', 1), openLine('ln_B', 'Candle', 1)],
    });
    const { client, calls } = fakeClient({
      'GET /api/v1/orders/ord_1': saved,
      'PUT /api/v1/orders/ord_1/lines': saved,
    });
    await createRealApi(client).orders.updateLines('ord_1', {
      lines: [
        { productId: 'prd_1', quantity: 2 },
        { id: 'ln_A', openItem: { name: 'Cake', unitPrice: 1000 }, quantity: 2 },
        {
          id: 'ln_C',
          openItem: { name: 'Card', unitPrice: 500, serviceCharge: false },
          quantity: 1,
        },
      ],
      adjustmentIds: [],
    });
    expect(calls[1]?.options?.body).toEqual({
      lines: [
        { lineId: 'ln_A', quantity: 2 },
        {
          id: 'ln_C',
          openItem: { name: 'Card', unitPrice: 500, serviceCharge: false },
          quantity: 1,
        },
        { lineId: 'ln_B', quantity: 0 },
      ],
    });
  });

  it('A-418: keeps 409 OPEN_ITEM_DISABLED as the reason', async () => {
    const { client } = fakeClient({
      'POST /api/v1/orders': () => {
        throw normalizeError(
          new ApiError('CONFLICT', 'Open items are switched off at this location', 409, {
            details: { reason: 'OPEN_ITEM_DISABLED' },
          }),
        );
      },
    });
    await expect(
      createRealApi(client).orders.create({
        lines: [{ id: 'ln_X', openItem: { name: 'Cake', unitPrice: 1000 }, quantity: 1 }],
        adjustmentIds: [],
        status: 'OPEN',
      }),
    ).rejects.toMatchObject({ status: 409, details: { reason: 'OPEN_ITEM_DISABLED' } });
  });

  it('reads the order once when the answer has none (an older server)', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders/ord_1/payments': { payment: {}, fullyPaid: true },
      'GET /api/v1/orders/ord_1': paidRow,
    });
    const order = await createRealApi(client).orders.pay('ord_1', { method: 'CARD' });
    expect(order.status).toBe('PAID');
    expect(calls.map((c) => c.method)).toEqual(['POST', 'GET']);
  });

  it('retries a payment whose answer was lost with the very same body', async () => {
    let attempts = 0;
    const { client, calls } = fakeClient({
      'POST /api/v1/orders/ord_1/payments': () => {
        attempts += 1;
        if (attempts === 1) throw new ApiError('NETWORK_ERROR', 'connection reset', 0);
        return paidAnswer(); // the server's replay of the saved answer
      },
    });
    const api = createRealApi(client);
    const press = () =>
      api.orders.pay('ord_1', { method: 'CASH', tendered: { amount: 200000, currency: 'LKR' } });
    await expect(press()).rejects.toThrow('connection reset');
    const order = await press();
    expect(calls.map((c) => c.options?.body)).toEqual([
      { method: 'CASH', tenderedAmount: 200000 },
      { method: 'CASH', tenderedAmount: 200000 },
    ]);
    expect(order.status).toBe('PAID');
  });

  it('refuses an order another till already paid (FRONTEND_TICKET_PAID_ELSEWHERE)', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders/ord_1/payments': () => {
        throw conflict('INVALID_STATUS');
      },
      'GET /api/v1/orders/ord_1': paidRow,
    });
    const err = await createRealApi(client)
      .orders.pay('ord_1', { method: 'CASH' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 409,
      details: { reason: 'ALREADY_PAID', amountPaid: 160000 },
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it("shows the order as paid when this till's own lost payment went through and the retry differs", async () => {
    let saved = false;
    const { client } = fakeClient({
      'POST /api/v1/orders/ord_1/payments': () => {
        if (saved) throw conflict('INVALID_STATUS');
        saved = true;
        throw new ApiError('NETWORK_ERROR', 'connection reset', 0);
      },
      'GET /api/v1/orders/ord_1': paidRow,
    });
    const api = createRealApi(client);
    await expect(
      api.orders.pay('ord_1', { method: 'CASH', tendered: { amount: 200000, currency: 'LKR' } }),
    ).rejects.toThrow('connection reset');
    // The cashier types another amount before trying again.
    const order = await api.orders.pay('ord_1', {
      method: 'CASH',
      tendered: { amount: 500000, currency: 'LKR' },
    });
    expect(order.status).toBe('PAID');
  });

  it('passes other refusals on as they are (nothing was saved)', async () => {
    const { client } = fakeClient({
      'POST /api/v1/orders/ord_1/payments': () => {
        throw conflict('INVALID_STATUS');
      },
      'GET /api/v1/orders/ord_1': orderRow({ status: 'VOIDED' }),
    });
    const api = createRealApi(client);
    await expect(api.orders.pay('ord_1', { method: 'CARD' })).rejects.toMatchObject({
      details: { reason: 'INVALID_STATUS' },
    });
    const { client: c2 } = fakeClient({
      'POST /api/v1/orders/ord_1/payments': () => {
        throw conflict('PAYMENT_EXCEEDS_DUE');
      },
    });
    await expect(createRealApi(c2).orders.pay('ord_1', { method: 'CARD' })).rejects.toMatchObject({
      details: { reason: 'PAYMENT_EXCEEDS_DUE' },
    });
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

  it('reports "All locations" by asking for each location and adding them up (never locationId=all)', async () => {
    const byLocation: Record<string, unknown> = {
      loc_1: {
        summary: { totalOrders: 2, totalAmount: 5000, discountTotal: 100 },
        byHour: [{ hour: 12, count: 2, amount: 5000 }],
        byPaymentMethod: [{ method: 'CASH', count: 2, amount: 5000 }],
      },
      loc_2: {
        summary: { totalOrders: 1, totalAmount: 3000, discountTotal: 0 },
        byHour: [
          { hour: 12, count: 1, amount: 1000 },
          { hour: 18, count: 1, amount: 2000 },
        ],
        byPaymentMethod: [{ method: 'CARD', count: 1, amount: 3000 }],
      },
    };
    const fake = fakeClient({
      'GET /api/v1/me': {
        user: { id: 'u1' },
        tenant: { currency: 'LKR' },
        tenantUser: { id: 'tu1' },
        roles: [],
        permissions: [],
        features: [],
        limits: {},
        locations: [
          { id: 'loc_1', name: 'Main' },
          { id: 'loc_2', name: 'Bakery' },
        ],
        currentLocation: { id: 'loc_1', name: 'Main' },
      },
      'GET /api/v1/reports/sales': (call: Call) =>
        byLocation[String(call.options?.query?.locationId)] ?? { summary: {} },
    });
    const api = createRealApi(fake.client);
    await api.identity.me();
    fake.calls.length = 0;

    const all = await api.reports.sales({
      from: '2026-12-05',
      to: '2026-12-05',
      locationId: 'all',
    });
    expect(fake.calls.map((c) => c.options?.query?.locationId)).toEqual(['loc_1', 'loc_2']);
    expect(all.locationIds).toEqual(['loc_1', 'loc_2']);
    expect(all.totals.orders).toBe(3);
    expect(all.totals.sales.amount).toBe(8000);
    expect(all.totals.discounts.amount).toBe(100);
    expect(all.byHour.map((h) => [h.hour, h.net.amount, h.orders])).toEqual([
      [12, 6000, 3],
      [18, 2000, 1],
    ]);
    expect(all.byPayment.map((x) => [x.method, x.net.amount])).toEqual([
      ['CASH', 5000],
      ['CARD', 3000],
    ]);

    fake.calls.length = 0;
    const one = await api.reports.sales({ from: '2026-12-05', locationId: 'loc_2' });
    expect(fake.calls.map((c) => c.options?.query?.locationId)).toEqual(['loc_2']);
    expect(one.totals.sales.amount).toBe(3000);
  });

  it("sets a device back to the shop's screen style by sending uiMode null", async () => {
    const { client, calls } = fakeClient({
      'PATCH /api/v1/settings/devices/dev_1': {},
      'GET /api/v1/settings/devices': [
        {
          id: 'dev_1',
          name: 'Tablet',
          type: 'TABLET',
          locationId: 'loc_1',
          isActive: true,
          uiMode: null,
        },
      ],
    });
    const device = await createRealApi(client).settings.devices.update('dev_1', {
      name: 'Tablet',
      type: 'TABLET',
      locationId: 'loc_1',
      isActive: true,
      uiMode: null,
    });
    expect(calls[0]?.options?.body).toEqual({ name: 'Tablet', isActive: true, uiMode: null });
    expect(device.uiMode).toBeNull();
  });

  it('Add device keeps the till code and Offline till (an edit after the create, OFFLINE-14)', async () => {
    const row = { id: 'dev_9', name: 'Till 9', type: 'POS_TERMINAL', locationId: 'loc_1' };
    const { client, calls } = fakeClient({
      'POST /api/v1/settings/devices': row,
      'PATCH /api/v1/settings/devices/dev_9': {},
      'GET /api/v1/settings/devices': [
        { ...row, isActive: true, tillCode: '09', offlineTill: true },
      ],
    });
    const device = await createRealApi(client).settings.devices.create({
      name: 'Till 9',
      type: 'POS_TERMINAL',
      locationId: 'loc_1',
      tillCode: '09',
      offlineTill: true,
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/settings/devices',
      'PATCH /api/v1/settings/devices/dev_9',
      'GET /api/v1/settings/devices',
    ]);
    expect(calls[0]?.options?.body).not.toHaveProperty('tillCode');
    expect(calls[1]?.options?.body).toEqual({ tillCode: '09', offlineTill: true });
    expect(device).toMatchObject({ tillCode: '09', offlineTill: true });
  });

  it('sends the heartbeat with the last upload and refused count (OFFLINE-15)', async () => {
    const { client, calls } = fakeClient({ 'POST /api/v1/sync/heartbeat': {} });
    await createRealApi(client).sync.heartbeat({
      deviceId: 'dev_1',
      pendingRecords: 2,
      rejectedRecords: 1,
      oldestPendingAt: null,
      lastUploadAt: '2026-12-09T08:00:00.000Z',
      appVersion: 'v',
      catalogVersion: null,
      offlineReady: true,
    });
    expect(calls[0]?.options?.body).toMatchObject({
      deviceId: 'dev_1',
      pendingRecords: 2,
      rejectedRecords: 1,
      lastUploadAt: '2026-12-09T08:00:00.000Z',
      schemaVersion: 1,
      offlineReady: { ok: true },
    });
  });

  it('maps the tills list and the review rows from the server (FRONTEND_TICKET_OFFLINE_08)', async () => {
    const { client } = fakeClient({
      'GET /api/v1/sync/tills': [
        {
          deviceId: 'dev_1',
          name: 'Till 1',
          tillCode: '01',
          offlineTill: true,
          lastHeartbeatAt: '2026-12-09T08:00:00.000Z',
          pendingRecords: '3',
          oldestPendingAt: null,
          offlineReady: { ok: true, checks: {} },
        },
        { deviceId: 'dev_2', name: 'Kitchen', offlineTill: false, offlineReady: null },
      ],
      'GET /api/v1/sync/issues': {
        items: [
          {
            id: 'sis_1',
            code: 'PRICE_DIFFERS',
            severity: 'HIGH',
            recordId: 'ord_1',
            recordKind: 'order',
            recordNumber: 'MAIN-01-000045',
            deviceId: 'dev_1',
            deviceName: 'Till 1',
            detail: { productName: 'Tea' },
            status: 'RESOLVED',
            createdAt: '2026-12-09T08:00:00.000Z',
            resolvedAt: '2026-12-09T09:00:00.000Z',
            resolvedByUserId: 'usr_1',
            resolvedByName: 'Owner',
            note: 'ok',
          },
          { id: 'sis_2', code: 'CONFLICT', severity: 'NORMAL', recordId: 'ord_2', status: 'OPEN' },
        ],
        total: 2,
      },
    });
    const api = createRealApi(client);
    expect(await api.sync.tills()).toEqual([
      {
        deviceId: 'dev_1',
        deviceName: 'Till 1',
        tillCode: '01',
        offlineTill: true,
        lastSeenAt: '2026-12-09T08:00:00.000Z',
        pendingRecords: 3,
        oldestPendingAt: null,
        offlineReady: true,
      },
      expect.objectContaining({ deviceId: 'dev_2', offlineTill: false, offlineReady: false }),
    ]);
    const issues = await api.sync.issues({ status: 'RESOLVED' });
    expect(issues.total).toBe(2);
    expect(issues.items[0]).toEqual({
      id: 'sis_1',
      code: 'PRICE_DIFFERS',
      severity: 'HIGH',
      recordId: 'ord_1',
      recordKind: 'order',
      recordLabel: 'MAIN-01-000045',
      deviceId: 'dev_1',
      deviceName: 'Till 1',
      detail: { productName: 'Tea' },
      status: 'RESOLVED',
      createdAt: '2026-12-09T08:00:00.000Z',
      resolvedAt: '2026-12-09T09:00:00.000Z',
      resolvedBy: { id: 'usr_1', name: 'Owner' },
      note: 'ok',
    });
    // An unknown severity reads as LOW; no number → the record id.
    expect(issues.items[1]).toMatchObject({ severity: 'LOW', recordLabel: 'ord_2', detail: {} });
  });

  it('filters the review list by problem and till on the server (FRONTEND_TICKET_OFFLINE_07)', async () => {
    const { client, calls } = fakeClient({ 'GET /api/v1/sync/issues': { items: [] } });
    await createRealApi(client).sync.issues({
      status: 'OPEN',
      code: 'PRICE_DIFFERS',
      deviceId: 'dev_2',
    });
    expect(calls[0]?.options?.query).toMatchObject({
      status: 'OPEN',
      code: 'PRICE_DIFFERS',
      deviceId: 'dev_2',
      pageSize: 200,
    });
  });

  it('uploads a drawer opened offline as drawerEvent, answered under the till id (OFFLINE-16)', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/sync/upload': {
        serverTime: '2026-12-09T08:00:00.000Z',
        results: [
          {
            id: 'cde_01M9CEXK25XFGRN9JATPXP4JDD',
            result: 'NEEDS_ATTENTION',
            issues: [{ code: 'APPROVED_OFFLINE' }],
          },
        ],
      },
    });
    const res = await createRealApi(client).sync.upload({
      deviceId: 'dev_1',
      deviceTime: '2026-12-09T08:00:00.000Z',
      appVersion: 'v',
      schemaVersion: 1,
      records: [
        {
          kind: 'drawerOpen',
          id: 'drw_01M9CEXK25XFGRN9JATPXP4JDD',
          createdAt: '2026-12-09T07:00:00.000Z',
          actor: { employeeId: null, name: 'Owner' },
          hash: 'h',
          data: {
            eventId: 'drw_01M9CEXK25XFGRN9JATPXP4JDD',
            verifiedOffline: {
              employeeId: 'emp_2',
              employeeName: 'Suresh',
              action: 'pos.drawer.open',
              at: '2026-12-09T07:00:00.000Z',
              reasonCode: 'CHANGE',
            },
          },
        },
      ],
    });
    expect(res.results).toEqual([
      {
        id: 'drw_01M9CEXK25XFGRN9JATPXP4JDD',
        result: 'NEEDS_ATTENTION',
        issues: [{ code: 'APPROVED_OFFLINE' }],
      },
    ]);
    expect(calls.map((c) => c.path)).toEqual(['/api/v1/sync/upload']);
    const sent = (calls[0]?.options?.body as { records: Record<string, unknown>[] }).records;
    expect(sent).toMatchObject([
      { kind: 'drawerEvent', id: 'cde_01M9CEXK25XFGRN9JATPXP4JDD', data: { reasonCode: 'CHANGE' } },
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

describe('sale round trips (FRONTEND_TICKET_PERF_02 / PERF_07)', () => {
  const me = {
    user: { id: 'u1' },
    tenant: { currency: 'LKR' },
    tenantUser: { id: 'tu1' },
    roles: [],
    permissions: [],
    features: [],
    limits: {},
    locations: [{ id: 'loc_1', name: 'Main' }],
    currentLocation: { id: 'loc_1', name: 'Main' },
  };
  const due = (amountDue: number) => ({ ...orderRow().totals, amountDue, amountPaid: 0 });
  const sale = {
    lines: [{ productId: 'prd_1', quantity: 2 }],
    adjustmentIds: [],
    status: 'OPEN' as const,
  };

  it('keeps the order the server created even when the connection drops right after', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/orders': orderRow({ totals: due(160000), stockWarnings: [] }),
      'GET /api/v1/orders/ord_1': () => {
        throw new ApiError('NETWORK_ERROR', 'offline', 0);
      },
    });
    const order = await createRealApi(client).orders.create(sale);
    expect(order.id).toBe('ord_1');
    expect(order.lines).toHaveLength(1);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/v1/orders']);
  });

  it('pays a sale with two requests in all, and builds the receipt from the payment answer', async () => {
    const paid = orderRow({ status: 'PAID', totals: due(0) });
    const fake = fakeClient({
      'GET /api/v1/me': me,
      'POST /api/v1/orders': orderRow({ totals: due(160000) }),
      'POST /api/v1/orders/ord_1/payments': { payment: {}, fullyPaid: true, kots: [], order: paid },
      'GET /api/v1/orders/ord_1': paid,
      'GET /api/v1/pos-config/settings/loc_1': { receiptHeader: 'Hi' },
    });
    const api = createRealApi(fake.client);
    await api.identity.me();
    fake.calls.length = 0;
    await api.orders.create(sale);
    const order = await api.orders.pay('ord_1', { method: 'CASH' });
    await api.orders.receipt('ord_1');
    expect(order.status).toBe('PAID');
    expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/orders',
      'POST /api/v1/orders/ord_1/payments',
      'GET /api/v1/pos-config/settings/loc_1',
    ]);
    expect(fake.calls[1]?.options?.body).toEqual({ method: 'CASH' });
    // A reprint later reads the order again; the settings stay cached.
    fake.calls.length = 0;
    await api.orders.receipt('ord_1');
    expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/v1/orders/ord_1']);
  });

  it('holds and resumes from the answers, without reading the order again', async () => {
    const held = orderRow({ status: 'HELD' });
    const fake = fakeClient({
      'POST /api/v1/orders': orderRow({ totals: due(160000) }),
      'POST /api/v1/orders/ord_1/hold': held,
      'GET /api/v1/orders/ord_1': held,
      'POST /api/v1/orders/ord_1/resume': orderRow({ status: 'OPEN' }),
    });
    const api = createRealApi(fake.client);
    const saved = await api.orders.create({ ...sale, status: 'HELD' as const, holdLabel: 'Ravi' });
    expect(saved.status).toBe('HELD');
    const resumed = await api.orders.resume('ord_1');
    expect(resumed.status).toBe('OPEN');
    expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/orders',
      'POST /api/v1/orders/ord_1/hold',
      'GET /api/v1/orders/ord_1', // resume first checks it is HELD (an OPEN bill is just read)
      'POST /api/v1/orders/ord_1/resume',
    ]);
  });

  it('takes a line change from its answer and keeps the delivery details', async () => {
    const withDelivery = orderRow({
      type: 'DELIVERY',
      delivery: { address: '1 Main St', phone: '0771234567', status: 'PENDING' },
    });
    const fake = fakeClient({
      'GET /api/v1/orders/ord_1': withDelivery,
      'PUT /api/v1/orders/ord_1/lines': orderRow({
        type: 'DELIVERY',
        lines: [{ ...orderRow().lines[0], quantity: 3 }],
      }),
    });
    const order = await createRealApi(fake.client).orders.updateLines('ord_1', {
      lines: [{ productId: 'prd_1', quantity: 3 }],
      adjustmentIds: [],
    });
    expect(order.lines[0]?.quantity).toBe(3);
    expect(order.delivery?.address).toBe('1 Main St');
    expect(fake.calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  });

  it('sorts lines the way GET does when they come from a write answer', () => {
    const row = orderRow({
      lines: [
        { ...orderRow().lines[0], id: 'b', sortOrder: 2 },
        { ...orderRow().lines[0], id: 'gone', sortOrder: 0, quantity: 0 },
        { ...orderRow().lines[0], id: 'a', sortOrder: 1 },
      ],
    });
    expect(toOrder(row).lines.map((l) => l.id)).toEqual(['a', 'b']);
  });

  it('reads the charge types once when settings and the charges list load together', async () => {
    const fake = fakeClient({
      'GET /api/v1/me': me,
      'GET /api/v1/pos-config/settings/loc_1': {},
      'GET /api/v1/pos-config/charge-types/loc_1': [],
    });
    const api = createRealApi(fake.client);
    await api.identity.me();
    fake.calls.length = 0;
    await Promise.all([api.pos.settings(), api.pos.chargeTypes()]);
    expect(fake.calls.filter((c) => c.path.includes('charge-types'))).toHaveLength(1);
  });
});

describe('return receipts, merge and split (BACKEND_TICKET_OFFLINE_04 / 07)', () => {
  const me = {
    user: { id: 'u1' },
    tenant: { currency: 'LKR', name: 'Pilot' },
    tenantUser: { id: 'tu1' },
    roles: [],
    permissions: [],
    features: [],
    limits: {},
    locations: [{ id: 'loc_1', name: 'Main' }],
    currentLocation: { id: 'loc_1', name: 'Main' },
  };
  const returnRow = (over: Record<string, unknown> = {}) => ({
    id: 'rtn_1',
    number: 'RTN-MAIN-000001',
    lines: [
      { lineId: 'ln_1', productId: 'prd_1', name: 'Chicken Rice', quantity: 1, amount: 80000 },
    ],
    amount: 80000,
    refundMethod: 'CASH',
    approvalReasonCode: 'CUSTOMER_RETURNED',
    approvedByEmployeeId: 'emp_1',
    createdAt: '2026-12-08T09:00:00.000Z',
    createdByName: 'Cashier',
    ...over,
  });

  it('builds the return receipt from the returns GET /orders/:id lists (A-420)', async () => {
    const fake = fakeClient({
      'GET /api/v1/me': me,
      'GET /api/v1/orders/ord_1': orderRow({
        status: 'PAID',
        returns: [returnRow({ receiptPrints: 1 })],
      }),
      'GET /api/v1/pos-config/settings/loc_1': { receiptPrinter: 'Front' },
      'POST /api/v1/orders/ord_1/returns/rtn_1/receipt': { receiptPrints: 2 },
    });
    const api = createRealApi(fake.client);
    await api.identity.me();
    expect((await api.orders.get('ord_1')).returns).toMatchObject([
      { id: 'rtn_1', number: 'RTN-MAIN-000001', amount: { amount: 80000 } },
    ]);
    const receipt = await api.orders.returnReceipt('ord_1', 'rtn_1');
    expect(receipt).toMatchObject({
      kind: 'RETURN',
      copy: 'REPRINT',
      number: 'RTN-MAIN-000001',
      originalNumber: 'MAIN-0001',
      business: { name: 'Pilot' },
      lines: [{ name: 'Chicken Rice', quantity: 1, total: { amount: 80000 } }],
      rows: [],
      total: { amount: 80000 },
      payments: [{ label: 'Refund · Cash', method: 'CASH', refund: true }],
    });
    expect(receipt.change).toBeUndefined();
    expect(await api.orders.print('ord_1', 'rtn_1')).toEqual({ printer: 'Front', copy: 'REPRINT' });
    // An unknown return on a server that lists them: not served.
    await expect(api.orders.returnReceipt('ord_1', 'rtn_x')).rejects.toMatchObject({
      code: 'NOT_SUPPORTED',
    });
  });

  it('prints the slip right after a return from its answer, before the server lists returns', async () => {
    const fake = fakeClient({
      'GET /api/v1/me': me,
      'POST /api/v1/orders/ord_1/returns': returnRow(),
      'GET /api/v1/orders/ord_1': orderRow({ status: 'PAID' }),
      'GET /api/v1/pos-config/settings/loc_1': {},
    });
    const api = createRealApi(fake.client);
    await api.identity.me();
    const order = await api.orders.createReturn('ord_1', {
      lines: [{ lineId: 'ln_1', quantity: 1 }],
      refundMethod: 'CASH',
      verification: { verificationId: 'v1', reasonCode: 'CUSTOMER_RETURNED' },
    });
    expect(order.returns.map((r) => r.id)).toEqual(['rtn_1']);
    expect(await api.orders.returnReceipt('ord_1', 'rtn_1')).toMatchObject({
      kind: 'RETURN',
      copy: 'ORIGINAL',
      number: 'RTN-MAIN-000001',
    });
  });

  it('merges bills with the manager PIN, and splits a bill (A-419)', async () => {
    const fake = fakeClient({
      'POST /api/v1/orders/ord_1/merge': {
        order: orderRow({ type: 'DINE_IN', tableId: 'tbl_1', tableName: 'T1' }),
        merged: [{ id: 'ord_2', number: 'MAIN-0002', mergedIntoOrderId: 'ord_1' }],
        voidedAdjustments: [{ id: 'adj_1', label: 'Loyalty 10%' }],
      },
      'POST /api/v1/orders/ord_1/split': {
        source: orderRow(),
        created: orderRow({ id: 'ord_3', number: 'MAIN-0003', splitFromOrderId: 'ord_1' }),
      },
    });
    const api = createRealApi(fake.client);
    const merged = await api.orders.merge('ord_1', {
      sourceOrderIds: ['ord_2'],
      verification: { verificationId: 'v1', reasonCode: 'CUSTOMER_REQUEST' },
    });
    expect(fake.calls[0]?.options?.body).toEqual({
      sourceOrderIds: ['ord_2'],
      verificationId: 'v1',
      reasonCode: 'CUSTOMER_REQUEST',
    });
    expect(merged).toMatchObject({
      order: { id: 'ord_1', table: { id: 'tbl_1', name: 'T1' } },
      merged: [{ id: 'ord_2', status: 'CANCELLED', mergedIntoOrderId: 'ord_1' }],
      voidedAdjustments: [{ id: 'adj_1', label: 'Loyalty 10%' }],
    });

    const split = await api.orders.split('ord_1', { lines: [{ lineId: 'ln_1', quantity: 1 }] });
    expect(fake.calls[1]?.options?.body).toEqual({ lines: [{ lineId: 'ln_1', quantity: 1 }] });
    expect(split.created).toMatchObject({ id: 'ord_3', splitFromOrderId: 'ord_1' });

    // null = the new bill gets no table; it must reach the server as null.
    await api.orders.split('ord_1', { lines: [{ lineId: 'ln_1', quantity: 1 }], tableId: null });
    expect(fake.calls[2]?.options?.body).toEqual({
      lines: [{ lineId: 'ln_1', quantity: 1 }],
      tableId: null,
    });
  });

  it('keeps the merge refusals readable (409 MERGE_DISCOUNT_CLASH, 428 without a PIN)', () => {
    const clash = normalizeError(
      new ApiError('CONFLICT', '"Tea 10%" would also change MAIN-0002', 409, {
        details: { reason: 'MERGE_DISCOUNT_CLASH', adjustmentId: 'adj_1', productName: 'Tea' },
      }),
    );
    expect(clash).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'MERGE_DISCOUNT_CLASH', productName: 'Tea' },
    });
    const pin = normalizeError(
      new ApiError('VERIFICATION_REQUIRED', 'PIN verification required', 428, {
        details: { action: 'restaurant.table.merge' },
      }),
    );
    expect(pin).toMatchObject({ code: 'VERIFICATION_REQUIRED', status: 428 });
  });
});
