import type { CashShift, Order, PayOrderRequest } from '@rbp/types';
import { describe, expect, it, vi } from 'vitest';
import type { RbpApi } from '../endpoints';
import { ApiError } from '../errors';
import { createOfflineTill } from './engine';
import { parseTillNumber } from './numbers';
import { applySnapshot } from './pull';
import { uploadOrder } from './push';
import { createMemoryStore, type OutboxEntry } from './store';
import { mockCheckPin, testSnapshot } from './test-fixture';
import { withOfflineTill } from './wrap';

/** Fixes from the offline E2E run of 2026-12-09 (FRONTEND_TICKET_OFFLINE_09–21). */

const NOW = new Date('2026-12-09T10:00:00.000Z');

async function setup(snapshot = true) {
  const store = createMemoryStore();
  if (snapshot) await applySnapshot(store, testSnapshot(), NOW);
  let n = 0;
  const till = createOfflineTill({
    store,
    appVersion: 'test',
    checkPin: mockCheckPin,
    now: () => NOW,
    newId: (p) => `${p}_${String(++n).padStart(4, '0')}`,
  });
  return { store, till };
}

/** Any API: every leaf is a mock function (overridden per test). */
function fakeApi(overrides: Record<string, unknown> = {}): RbpApi {
  const make = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        const full = path ? `${path}.${key}` : key;
        if (full in overrides) return overrides[full];
        made[full] ??= make(full);
        return made[full];
      },
    });
  const made: Record<string, unknown> = {};
  return make('') as RbpApi;
}

const shift = (patch: Partial<CashShift> = {}) =>
  ({
    id: 'sft_online',
    number: 'SFT-MAIN-01-000007',
    status: 'OPEN',
    expectedCash: { amount: 500_000, currency: 'LKR' },
    events: [],
    ...patch,
  }) as CashShift;

describe('FRONTEND_TICKET_OFFLINE_10: numbers used online move the till’s counters on', () => {
  it('reads only this till’s own numbers', () => {
    expect(parseTillNumber('MAIN-01-000045', 'MAIN', '01')).toEqual({ scope: 'ORDER', n: 45 });
    expect(parseTillNumber('KOT-MAIN-01-000003', 'MAIN', '01')).toEqual({ scope: 'KOT', n: 3 });
    expect(parseTillNumber('SFT-MAIN-01-000009', 'MAIN', '01')).toEqual({
      scope: 'CASH_SHIFT',
      n: 9,
    });
    expect(parseTillNumber('MAIN-02-000045', 'MAIN', '01')).toBeNull();
    expect(parseTillNumber('MAIN-01-000045-D1', 'MAIN', '01')).toBeNull();
    expect(parseTillNumber('MAIN-001440', 'MAIN', '01')).toBeNull();
  });

  it('an offline sale after an online one on the same till gets the next number', async () => {
    const { till } = await setup();
    // The server numbered an online table order from this till's series.
    const onlineOrder = {
      id: 'ord_online',
      number: 'MAIN-01-000045',
      status: 'OPEN',
      lines: [],
      kots: [{ number: 'KOT-MAIN-01-000004' }],
    } as unknown as Order;
    let offline = false;
    const api = withOfflineTill(
      fakeApi({ 'orders.create': vi.fn().mockResolvedValue(onlineOrder) }),
      till,
      { enabled: () => true, offline: () => offline },
    );
    await api.orders.create({ lines: [], adjustmentIds: [], status: 'OPEN' });
    offline = true;
    const order = await api.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    expect(order.number).toBe('MAIN-01-000046');
    expect(await till.nextNumber('KOT')).toBe('KOT-MAIN-01-000005');
  });
});

describe('FRONTEND_TICKET_OFFLINE_11: the till knows a shift opened online', () => {
  it('keeps the shift an online open returns, so cash out and close work offline', async () => {
    const { till, store } = await setup();
    let offline = false;
    const api = withOfflineTill(
      fakeApi({ 'staff.cashShifts.open': vi.fn().mockResolvedValue(shift()) }),
      till,
      {
        enabled: () => true,
        offline: () => offline,
        shiftChanged: (s) => store.setWhole('currentShift', s),
      },
    );
    await api.staff.cashShifts.open({ pin: '1111', openingFloat: 500_000 });
    offline = true;
    const after = await api.staff.cashShifts.event('sft_online', {
      type: 'CASH_OUT',
      amount: 20_000,
      note: 'Milk',
    });
    expect(after.expectedCash.amount).toBe(480_000);
    const sale = await api.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const record = (await store.outbox()).find((e) => e.id === sale.id)?.record;
    expect(record?.kind === 'order' && record.data.shiftId).toBe('sft_online');
  });

  it('says the shift isn’t on the till (not "changed by someone else")', async () => {
    const { till } = await setup();
    const error = await till.cashShifts
      .close('sft_unknown', { pin: '1111', countedCash: 0 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: 'NEEDS_CONNECTION',
      details: { reason: 'SHIFT_NOT_ON_TILL' },
    });
  });

  it('a closed shift online clears the till’s shift', async () => {
    const { till, store } = await setup();
    await store.setWhole('currentShift', shift());
    const api = withOfflineTill(
      fakeApi({
        'staff.cashShifts.close': vi.fn().mockResolvedValue(shift({ status: 'CLOSED' })),
      }),
      till,
      {
        enabled: () => true,
        offline: () => false,
        shiftChanged: (s) => store.setWhole('currentShift', s),
      },
    );
    await api.staff.cashShifts.close('sft_online', { pin: '1111', countedCash: 500_000 });
    expect(await store.getWhole('currentShift')).toBeNull();
  });
});

describe('FRONTEND_TICKET_OFFLINE_09: no whole copy', () => {
  it('a sale offline without a copy says so clearly', async () => {
    const { till } = await setup(false);
    const error = await till.orders
      .create({ lines: [{ productId: 'prd_bun', quantity: 1 }], adjustmentIds: [], status: 'OPEN' })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'NEEDS_CONNECTION',
      details: { reason: 'NO_OFFLINE_COPY' },
    });
  });
});

describe('FRONTEND_TICKET_OFFLINE_21 code review', () => {
  it('#1 merge and split need the connection on an offline till', async () => {
    const { till } = await setup();
    const api = withOfflineTill(fakeApi(), till, { enabled: () => true, offline: () => true });
    await expect(
      api.orders.merge('ord_a', { sourceOrderIds: ['ord_b'] } as never),
    ).rejects.toMatchObject({ code: 'NEEDS_CONNECTION' });
    await expect(api.orders.split('ord_a', {} as never)).rejects.toMatchObject({
      code: 'NEEDS_CONNECTION',
    });
  });

  it('#2 a sale only on the till is read and paid on the till while online', async () => {
    const { till } = await setup();
    const local = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const serverGet = vi.fn().mockRejectedValue(new ApiError('NOT_FOUND', 'Order not found', 404));
    const serverPay = vi.fn();
    const api = withOfflineTill(
      fakeApi({ 'orders.get': serverGet, 'orders.pay': serverPay }),
      till,
      { enabled: () => true, offline: () => false },
    );
    expect((await api.orders.get(local.id)).number).toBe(local.number);
    const paid = await api.orders.pay(local.id, {
      method: 'CASH',
      tendered: { amount: 10_000, currency: 'LKR' },
    });
    expect(paid.status).toBe('PAID');
    expect(serverGet).not.toHaveBeenCalled();
    expect(serverPay).not.toHaveBeenCalled();
  });

  it('#2 Sales history online also lists a sale still waiting to upload', async () => {
    const { till } = await setup();
    const local = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const server = {
      items: [{ id: 'ord_srv', number: 'MAIN-000900' }],
      page: 1,
      pageSize: 25,
      total: 1,
    };
    const api = withOfflineTill(
      fakeApi({ 'orders.list': vi.fn().mockResolvedValue(server) }),
      till,
      { enabled: () => true, offline: () => false },
    );
    const first = await api.orders.list({ search: local.number });
    expect(first.items.map((x) => x.id)).toEqual([local.id, 'ord_srv']);
    expect(first.total).toBe(2);
    const second = await api.orders.list({ page: 2 });
    expect(second.items.map((x) => x.id)).toEqual(['ord_srv']);
  });

  it('#3 uploads one shift at a time: close shift 1 before opening shift 2', () => {
    const entry = (seq: number, kind: OutboxEntry['kind']) =>
      ({ id: `${kind}_${seq}`, seq, kind }) as OutboxEntry;
    const order = uploadOrder([
      entry(1, 'shiftOpen'),
      entry(2, 'order'),
      entry(3, 'cashEvent'),
      entry(4, 'shiftClose'),
      entry(5, 'shiftOpen'),
      entry(6, 'order'),
      entry(7, 'customer'),
    ]).map((e) => e.id);
    expect(order).toEqual([
      'shiftOpen_1',
      'order_2',
      'cashEvent_3',
      'shiftClose_4',
      'shiftOpen_5',
      'customer_7',
      'order_6',
    ]);
  });

  it('#5 a new snapshot keeps customers and the shift not uploaded yet', async () => {
    const { till, store } = await setup();
    const opened = await till.cashShifts.open({ pin: '1111', openingFloat: 100_000 });
    const c = await till.customers.create({ name: 'New Walk-in', phone: '0779990001' } as never);
    await applySnapshot(store, testSnapshot(), NOW);
    expect(await store.row('customer', c.id)).toBeTruthy();
    expect((await store.getWhole<CashShift>('currentShift'))?.id).toBe(opened.id);
  });

  it('#12 no cash out above what the drawer should hold, as online', async () => {
    const { till } = await setup();
    const s = await till.cashShifts.open({ pin: '1111', openingFloat: 10_000 });
    await expect(
      till.cashShifts.event(s.id, { type: 'CASH_OUT', amount: 20_000, note: 'x' }),
    ).rejects.toMatchObject({
      details: { reason: 'CASH_OUT_EXCEEDS_DRAWER', expectedCash: 10_000 },
    });
  });

  it('#10 a payment holds the connection status while it is saved', async () => {
    const { till } = await setup();
    const release = vi.fn();
    const hold = vi.fn(() => release);
    const pay = vi.fn().mockResolvedValue({ id: 'ord_x', status: 'PAID', lines: [] });
    const api = withOfflineTill(fakeApi({ 'orders.pay': pay }), till, {
      enabled: () => true,
      offline: () => false,
      hold,
    });
    await api.orders.pay('ord_x', { method: 'CARD' });
    expect(hold).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('FRONTEND_TICKET_OFFLINE_21 #6: a bill taken over sends the version the till saw', () => {
  /** A bill that came from the server (in the copy, not made on this till). */
  async function serverBill(version?: number) {
    const { store, till } = await setup();
    const made = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await store.deleteRows('localOrder', [made.id]);
    await store.removeOutbox([made.id]);
    const { version: _drop, ...bill } = made;
    await store.putRows('openOrder', [version === undefined ? bill : { ...bill, version }]);
    await till.orders.pay(made.id, {
      method: 'CASH',
      tendered: { amount: 10_000, currency: 'LKR' },
    });
    const record = (await store.outbox()).find((e) => e.id === made.id)?.record;
    return record?.kind === 'order' ? record.data.baseVersion : 'missing';
  }

  it('the bill’s version from the copy', async () => {
    expect(await serverBill(3)).toBe(3);
  });

  it('0 when the copy has no version (an untouched bill is 0)', async () => {
    expect(await serverBill()).toBe(0);
  });
});

describe('FRONTEND_TICKET_OFFLINE_19: X report offline', () => {
  it('answers NEEDS_CONNECTION (the dialog shows the till’s own figures)', async () => {
    const { till } = await setup();
    const api = withOfflineTill(fakeApi(), till, { enabled: () => true, offline: () => true });
    await expect(api.tillReports.x({})).rejects.toMatchObject({
      code: 'NEEDS_CONNECTION',
      details: { reason: 'X_REPORT_OFFLINE' },
    });
  });
});

describe('FRONTEND_TICKET_OFFLINE_01 #2: an offline till sends its own ids on an online sale', () => {
  const sale = () => ({
    lines: [{ productId: 'prd_bun', quantity: 1 }],
    adjustmentIds: [],
    status: 'OPEN' as const,
  });
  const hung = () => new ApiError('NETWORK_ERROR', 'No answer', 0);

  it('sends an order id and line ids made on the till', async () => {
    const { till } = await setup();
    const create = vi.fn().mockResolvedValue({ id: 'x', status: 'OPEN', lines: [] });
    const api = withOfflineTill(fakeApi({ 'orders.create': create }), till, {
      enabled: () => true,
      offline: () => false,
    });
    await api.orders.create(sale());
    const body = create.mock.calls[0]![0];
    expect(body.id).toMatch(/^ord_[0-9A-Z]{26}$/);
    expect(body.lines[0].id).toMatch(/^ln_[0-9A-Z]{26}$/);
  });

  it('a create that hung and is finished offline keeps the same order and line ids', async () => {
    const { till } = await setup();
    let offline = false;
    const create = vi.fn().mockImplementation(async () => {
      offline = true; // the call hangs and the till goes offline
      throw hung();
    });
    const api = withOfflineTill(fakeApi({ 'orders.create': create }), till, {
      enabled: () => true,
      offline: () => offline,
    });
    await expect(api.orders.create(sale())).rejects.toThrow();
    const sent = create.mock.calls[0]![0];
    const local = await api.orders.create(sale());
    expect(local.id).toBe(sent.id);
    expect(local.lines[0]!.id).toBe(sent.lines[0].id);
  });

  it('a pay that hung and is finished offline keeps the same payment id', async () => {
    const { till } = await setup();
    const order = await till.orders.create(sale());
    // The order is on the server too (an online sale), so the pay goes there first.
    await till.store.deleteRows('localOrder', [order.id]);
    await till.store.putRows('openOrder', [order]);
    let offline = false;
    const pay = vi.fn().mockImplementation(async () => {
      offline = true;
      throw hung();
    });
    const api = withOfflineTill(fakeApi({ 'orders.pay': pay }), till, {
      enabled: () => true,
      offline: () => offline,
    });
    const body: PayOrderRequest = { method: 'CASH', tendered: { amount: 10_000, currency: 'LKR' } };
    await expect(api.orders.pay(order.id, body)).rejects.toThrow();
    const sentId = pay.mock.calls[0]![1].id;
    expect(sentId).toMatch(/^pay_/);
    const paid = await api.orders.pay(order.id, body);
    expect(paid.payments.at(-1)!.id).toBe(sentId);
  });

  it('a refused id (clock far out) is sent once more without ids', async () => {
    const { till } = await setup();
    const refused = new ApiError('VALIDATION_FAILED', 'Validation failed', 422, {
      details: { fieldErrors: { id: ['invalid_client_id'] } },
    });
    const create = vi
      .fn()
      .mockRejectedValueOnce(refused)
      .mockResolvedValue({ id: 'ord_server', status: 'OPEN', lines: [] });
    const api = withOfflineTill(fakeApi({ 'orders.create': create }), till, {
      enabled: () => true,
      offline: () => false,
    });
    await api.orders.create(sale());
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]![0].id).toBeUndefined();
    expect(create.mock.calls[1]![0].lines[0].id).toBeUndefined();
  });

  it('a till that is not an offline till sends no ids', async () => {
    const { till } = await setup();
    const create = vi.fn().mockResolvedValue({ id: 'x', status: 'OPEN', lines: [] });
    const api = withOfflineTill(fakeApi({ 'orders.create': create }), till, {
      enabled: () => false,
      offline: () => false,
    });
    await api.orders.create(sale());
    expect(create.mock.calls[0]![0].id).toBeUndefined();
  });
});

describe('FRONTEND_TICKET_OFFLINE_04: the app opens from the till’s copy', () => {
  it('offline, /me comes from the copy (RequireAuth renders the app from it)', async () => {
    const { till } = await setup();
    const serverMe = vi.fn();
    const api = withOfflineTill(fakeApi({ 'identity.me': serverMe }), till, {
      enabled: () => true,
      offline: () => true,
    });
    const me = await api.identity.me();
    expect(me.user.email).toBe('cashier@example.com');
    expect(serverMe).not.toHaveBeenCalled();
  });

  it('the browser says online but the server can’t be reached: the copy, and the till goes offline', async () => {
    const { till } = await setup();
    const unreachable = vi.fn();
    const api = withOfflineTill(
      fakeApi({
        'identity.me': vi.fn().mockRejectedValue(new ApiError('NETWORK_ERROR', 'No answer', 0)),
      }),
      till,
      { enabled: () => true, offline: () => false, onUnreachable: unreachable },
    );
    expect((await api.identity.me()).user.email).toBe('cashier@example.com');
    expect(unreachable).toHaveBeenCalledOnce();
  });
});
