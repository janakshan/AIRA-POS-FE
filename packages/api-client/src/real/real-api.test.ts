import { describe, expect, it } from 'vitest';
import type { ApiClient, HttpMethod, RequestOptions } from '../client';
import { ApiError } from '../errors';
import { normalizeError } from './errors';
import { createRealApi } from './index';
import { toOrder } from './mappers/order';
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

  it('refuses to add a new product to a saved order', async () => {
    const { client } = fakeClient({ 'GET /api/v1/orders/ord_1': orderRow() });
    const api = createRealApi(client);
    await expect(
      api.orders.updateLines('ord_1', {
        lines: [
          { productId: 'prd_1', quantity: 2 },
          { productId: 'prd_2', quantity: 1 },
        ],
        adjustmentIds: [],
      }),
    ).rejects.toMatchObject({ code: 'NOT_SUPPORTED' });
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
});

describe('normalizeError', () => {
  it("gives Nest's HTTP_ERROR the contract code for its status", () => {
    const raw = new ApiError('HTTP_ERROR' as never, 'Cannot GET /x', 404);
    expect(normalizeError(raw)).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    const known = new ApiError('CONFLICT', 'x', 409);
    expect(normalizeError(known)).toBe(known);
  });
});
