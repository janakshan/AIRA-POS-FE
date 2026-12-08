import { PERMISSIONS } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import type { ApiClient, HttpMethod, RequestOptions } from '../client';
import { ApiError } from '../errors';
import { createRealApi } from './index';
import { toBackendPermissions, toFrontendPermissions } from './permissions';

type Call = { method: HttpMethod; path: string; options: RequestOptions | undefined };

/** A fake client answering from a route table; records every call. */
function fakeClient(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  const request = async <T>(method: HttpMethod, path: string, options?: RequestOptions) => {
    calls.push({ method, path, options });
    const key = `${method} ${path}`;
    if (!(key in routes)) throw new ApiError('NOT_FOUND', `no route ${key}`, 404);
    const route = routes[key];
    if (route instanceof ApiError) throw route;
    return route as T;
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

/** The backend ticket's example blocks (plain minor units). */
const figures = {
  sales: {
    count: 84,
    gross: 9950000,
    discounts: 120000,
    serviceCharge: 450000,
    charges: 30000,
    tax: 0,
    net: 10310000,
  },
  byMethod: [
    { method: 'CASH', count: 60, amount: 7100000 },
    { method: 'CARD', count: 24, amount: 3210000 },
  ],
  refunds: { count: 2, amount: 90000, byMethod: [{ method: 'CASH', amount: 90000 }] },
  voids: { count: 1, amount: 45000 },
  cancelled: { count: 3 },
  customerPayments: { count: 1, amount: 50000, byMethod: [{ method: 'CASH', amount: 50000 }] },
  cash: {
    openingFloat: 500000,
    cashSales: 7100000,
    cashRefunds: 90000,
    cashIn: 0,
    cashOut: 20000,
    cashOnAccount: 50000,
    expected: 7540000,
  },
};

const lkr = (amount: number) => ({ amount, currency: 'LKR' });

describe('real X report and day-end (BACKEND_TICKET_OFFLINE_06)', () => {
  it('reads the X report of a shift as Money', async () => {
    const { client, calls } = fakeClient({
      'GET /api/v1/reports/x': {
        generatedAt: '2026-12-08T15:04:00.000Z',
        shift: {
          id: 'sft_1',
          number: 'SFT-MAIN-01-000007',
          deviceId: 'dev_1',
          deviceName: 'Till 1',
          tillCode: '01',
          status: 'OPEN',
          openedAt: '2026-12-08T03:00:00.000Z',
          openedBy: 'Kasun',
          closedAt: null,
        },
        ...figures,
        openOrders: { count: 2, amount: 310000 },
      },
    });
    const x = await createRealApi(client).tillReports.x({ shiftId: 'sft_1' });
    expect(calls[0]?.options?.query).toEqual({ shiftId: 'sft_1' });
    expect(x.shift).toMatchObject({ number: 'SFT-MAIN-01-000007', tillCode: '01', closedAt: null });
    expect(x.sales.net).toEqual(lkr(10310000));
    expect(x.byMethod[1]).toEqual({ method: 'CARD', count: 24, amount: lkr(3210000) });
    expect(x.refunds.byMethod).toEqual([{ method: 'CASH', amount: lkr(90000) }]);
    expect(x.cash.expected).toEqual(lkr(7540000));
    expect(x.openOrders).toEqual({ count: 2, amount: lkr(310000) });
  });

  it('closes the day with the PIN proof, and sends a force reason as its own block', async () => {
    const dayEnd = {
      id: 'dye_1',
      locationId: 'loc_1',
      businessDate: '2026-12-08T00:00:00.000Z',
      status: 'FORCED',
      requestedAt: '2026-12-08T17:00:00.000Z',
      requestedBy: 'Fathima',
      closedAt: '2026-12-08T17:00:00.000Z',
      forcedReasonCode: 'TILL_OFFLINE',
      forcedComment: 'Till 2 broken',
      approvedBy: 'Suresh',
      totals: figures,
      shifts: [{ id: 'sft_1', number: 'S1', deviceName: 'Till 1', expected: 100, counted: 90 }],
      provisional: [],
      pendingDevices: [{ deviceId: 'dev_2', name: 'Till 2', pendingRecords: 3 }],
      lateRecords: 0,
    };
    const { client, calls } = fakeClient({ 'POST /api/v1/reports/day-end': dayEnd });
    const api = createRealApi(client);
    const forced = await api.tillReports.closeDay({
      locationId: 'loc_1',
      businessDate: '2026-12-08',
      verification: {
        verificationId: 'ver_1',
        reasonCode: 'TILL_OFFLINE',
        reasonComment: 'Till 2 broken',
      },
      force: true,
    });
    expect(calls[0]?.options?.body).toEqual({
      locationId: 'loc_1',
      businessDate: '2026-12-08',
      verification: { verificationId: 'ver_1' },
      force: { reasonCode: 'TILL_OFFLINE', comment: 'Till 2 broken' },
    });
    expect(forced).toMatchObject({
      businessDate: '2026-12-08',
      status: 'FORCED',
      forced: { reasonCode: 'TILL_OFFLINE', comment: 'Till 2 broken', approvedBy: 'Suresh' },
      shifts: [{ expected: lkr(100), counted: lkr(90), variance: null }],
      pendingDevices: [{ deviceId: 'dev_2', pendingRecords: 3, oldestPendingAt: null }],
    });
    expect(forced.totals.cash.cashOnAccount).toEqual(lkr(50000));

    await api.tillReports.closeDay({
      locationId: 'loc_1',
      businessDate: '2026-12-08',
      verification: { verificationId: 'ver_2', reasonCode: 'DAY_END' },
    });
    expect(calls[1]?.options?.body).toEqual({
      locationId: 'loc_1',
      businessDate: '2026-12-08',
      verification: { verificationId: 'ver_2' },
    });
  });

  it('keeps 409 SALES_PENDING_SYNC readable as details.reason', async () => {
    const { client } = fakeClient({
      'POST /api/v1/reports/day-end': new ApiError('SALES_PENDING_SYNC' as never, 'pending', 409, {
        details: { devices: [{ deviceId: 'dev_2', name: 'Till 2', pendingRecords: 3 }] },
      }),
    });
    const error = await createRealApi(client)
      .tillReports.closeDay({
        locationId: 'loc_1',
        businessDate: '2026-12-08',
        verification: { verificationId: 'ver_1', reasonCode: 'DAY_END' },
      })
      .catch((e: ApiError) => e);
    expect(error).toMatchObject({
      code: 'CONFLICT',
      status: 409,
      details: { reason: 'SALES_PENDING_SYNC', devices: [{ name: 'Till 2' }] },
    });
  });

  it('asks the server for its one day-end PIN action', async () => {
    const { client, calls } = fakeClient({
      'POST /api/v1/employee-verifications': { verificationId: 'ver_1' },
    });
    const api = createRealApi(client);
    const v = await api.identity.verifyEmployee({ pin: '2222', action: 'pos.dayEnd.force' });
    expect(calls[0]?.options?.body).toEqual({ pin: '2222', action: 'pos.day_end' });
    expect(v.action).toBe('pos.dayEnd.force');
  });

  it('maps the day-end permission both ways', () => {
    expect(toBackendPermissions(['pos.dayEnd.close'], PERMISSIONS)).toEqual(['reports.day_end']);
    expect(toFrontendPermissions(['reports.day_end'], PERMISSIONS)).toEqual(['pos.dayEnd.close']);
  });
});
