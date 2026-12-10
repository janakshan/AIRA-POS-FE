import type { SyncAuth, SyncUploadRequest, SyncUploadResponse } from '@rbp/types';
import { describe, expect, it, vi } from 'vitest';
import { computeTotals } from '@rbp/utils';
import { ApiError } from '../errors';
import { toReceipt } from '../real/mappers/order';
import { createOfflineTill } from './engine';
import { applyChanges, applySnapshot, pullChanges } from './pull';
import { pruneOld, pushOutbox, retryRejected } from './push';
import { buildLocalReceipt } from './receipt';
import { createMemoryStore } from './store';
import { mockCheckPin, testSnapshot } from './test-fixture';

const NOW = new Date('2026-12-08T10:00:00.000Z');
const lkr = (amount: number) => ({ amount, currency: 'LKR' as const });

async function setup() {
  const store = createMemoryStore();
  await applySnapshot(store, testSnapshot(), NOW);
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

async function approve(till: Awaited<ReturnType<typeof setup>>['till'], action: string) {
  const v = await till.verifyEmployee({ pin: '2222', action: action as never });
  return { verificationId: v.verificationId, reasonCode: 'MISTAKE' };
}

describe('offline till', () => {
  it('sells and numbers from the till’s own series (plan §6)', async () => {
    const { till, store } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 3 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    expect(order.number).toBe('MAIN-01-000045');
    expect(order.totals.total).toEqual(lkr(30_000));
    const paid = await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(50_000) });
    expect(paid.status).toBe('PAID');
    expect(paid.payments[0]).toMatchObject({ change: lkr(20_000), occurredAt: NOW.toISOString() });

    const outbox = await store.outbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.record).toMatchObject({ kind: 'order', id: order.id });
    expect(outbox[0]?.record.kind === 'order' && outbox[0].record.data.order.status).toBe('PAID');

    const next = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'HELD',
    });
    expect(next.number).toBe('MAIN-01-000046');
  });

  it('never goes back below numbers the server already used', async () => {
    const { till, store } = await setup();
    await applyChanges(store, [
      {
        seq: '2',
        entity: 'till',
        id: '*',
        op: 'replace',
        data: {
          ...testSnapshot().till,
          lastNumbers: { ...testSnapshot().till.lastNumbers, ORDER: 99 },
        },
      },
    ]);
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    expect(order.number).toBe('MAIN-01-000100');
  });

  it('builds the receipt and kitchen tickets itself (B4)', async () => {
    const { till } = await setup();
    const order = await till.orders.create({
      type: 'DINE_IN',
      tableId: 'tbl_1',
      lines: [
        { productId: 'prd_kottu', quantity: 2 },
        { productId: 'prd_bun', quantity: 1 },
      ],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const { kots } = await till.orders.sendToKitchen(order.id);
    expect(kots).toHaveLength(1);
    expect(kots[0]).toMatchObject({ number: 'KOT-MAIN-01-000001', stationName: 'KITCHEN' });
    expect(kots[0]?.items).toEqual([expect.objectContaining({ name: 'Kottu', quantity: 2 })]);

    const tables = await till.tables.list();
    expect(tables[0]).toMatchObject({
      status: 'OCCUPIED',
      orders: [expect.objectContaining({ unsent: 0 })],
    });

    const total = order.totals.total;
    await till.orders.pay(order.id, { method: 'CARD' });
    const receipt = await till.orders.receipt(order.id);
    expect(receipt).toMatchObject({ kind: 'SALE', copy: 'ORIGINAL', number: order.number, total });
    expect(receipt.rows.map((r) => r.code ?? r.label)).toEqual(['SUBTOTAL', 'SERVICE', 'TAX']);
    expect(await till.orders.print(order.id)).toMatchObject({ copy: 'ORIGINAL' });
    expect((await till.orders.receipt(order.id)).copy).toBe('REPRINT');
  });

  it('needs an offline PIN approval for a void, and records who approved it', async () => {
    const { till, store } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(10_000) });
    await expect(
      till.orders.void(order.id, { verification: { verificationId: 'x', reasonCode: 'MISTAKE' } }),
    ).rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED' });
    await expect(
      till.verifyEmployee({ pin: '1111', action: 'pos.invoice.void' }),
    ).rejects.toMatchObject({ code: 'EMPLOYEE_NOT_AUTHORIZED' });
    const voided = await till.orders.void(order.id, {
      verification: await approve(till, 'pos.invoice.void'),
    });
    expect(voided.status).toBe('VOIDED');
    expect(voided.cancellation?.approvedBy.fullName).toBe('Manager Mia');
    const [entry] = await store.outbox();
    expect(entry?.record.kind === 'order' && entry.record.data.approvals).toEqual([
      expect.objectContaining({
        subject: 'void',
        verifiedOffline: expect.objectContaining({ employeeId: 'emp_manager' }),
      }),
    ]);
  });

  it('locks the PIN pad after 5 wrong tries', async () => {
    const { till } = await setup();
    for (let i = 0; i < 4; i++) {
      await expect(
        till.verifyEmployee({ pin: '9999', action: 'pos.return' }),
      ).rejects.toMatchObject({
        code: 'INVALID_PIN',
      });
    }
    await expect(till.verifyEmployee({ pin: '9999', action: 'pos.return' })).rejects.toMatchObject({
      code: 'EMPLOYEE_LOCKED',
    });
    await expect(till.verifyEmployee({ pin: '2222', action: 'pos.return' })).rejects.toMatchObject({
      code: 'EMPLOYEE_LOCKED',
    });
  });

  it('returns part of a sale from the RETURN series', async () => {
    const { till } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 4 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const paid = await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(40_000) });
    const returned = await till.orders.createReturn(order.id, {
      lines: [{ lineId: paid.lines[0]!.id, quantity: 1 }],
      refundMethod: 'CASH',
      verification: await approve(till, 'pos.return'),
    });
    expect(returned.returns[0]).toMatchObject({
      number: 'RTN-MAIN-01-000001',
      amount: lkr(10_000),
    });
    const receipt = await till.orders.returnReceipt(order.id, returned.returns[0]!.id);
    expect(receipt).toMatchObject({ kind: 'RETURN', originalNumber: order.number });
  });

  it('keeps credit sales on the customer’s balance (D6)', async () => {
    const { till, store } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 2 }],
      customerId: 'cus_1',
      adjustmentIds: [],
      status: 'OPEN',
    });
    await till.orders.pay(order.id, { method: 'CREDIT' });
    expect((await store.row('customer', 'cus_1'))?.outstanding).toEqual(lkr(20_000));
    const { payment, customer } = await till.customers.receivePayment('cus_1', {
      amount: lkr(5_000),
      method: 'CASH',
    });
    expect(payment.number).toBe('PAY-MAIN-01-000001');
    expect(customer.outstanding).toEqual(lkr(15_000));
    // The upload carries what the server's writer requires (BACKEND_TICKET_OFFLINE_11): without
    // occurredAt it refused every payment taken offline (INVALID_DATA, found live 2026-12-09).
    const queued = (await store.outbox()).find((e) => e.kind === 'customerPayment');
    expect(queued?.record.data).toEqual({
      customerId: 'cus_1',
      paymentId: payment.id,
      number: 'PAY-MAIN-01-000001',
      method: 'CASH',
      amount: 5_000,
      occurredAt: NOW.toISOString(),
      shiftId: null, // no shift open in this test
    });
  });

  it('opens and closes a shift with the expected cash', async () => {
    const { till, store } = await setup();
    const shift = await till.cashShifts.open({ pin: '1111', openingFloat: 500_000 });
    expect(shift.number).toBe('SFT-MAIN-01-000003');
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const paid = await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(20_000) });
    expect(paid.payments[0]?.shiftId).toBe(shift.id);
    await till.cashShifts.event(shift.id, { type: 'CASH_OUT', amount: 1_000, note: 'Milk' });
    const closed = await till.cashShifts.close(shift.id, { pin: '1111', countedCash: 509_000 });
    expect(closed.expectedCash).toEqual(lkr(509_000));
    expect(closed.variance).toEqual(lkr(0));
    expect((await store.outbox()).map((e) => e.kind)).toEqual([
      'shiftOpen',
      'order',
      'cashEvent',
      'shiftClose',
    ]);
  });

  it('refuses bank transfers offline (D9)', async () => {
    const { till } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await expect(
      till.orders.pay(order.id, { method: 'BANK_TRANSFER', reference: 'x' }),
    ).rejects.toMatchObject({ code: 'NEEDS_CONNECTION' });
  });

  it('takes a split payment: card part, then cash for the rest (A-417)', async () => {
    const { till } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 3 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const part = await till.orders.pay(order.id, { method: 'CARD', amount: lkr(10_000) });
    expect(part.status).toBe('OPEN');
    await expect(
      till.orders.pay(order.id, { method: 'CARD', amount: lkr(25_000) }),
    ).rejects.toMatchObject({ status: 409 });
    const paid = await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(50_000) });
    expect(paid.status).toBe('PAID');
    expect(paid.payments.map((p) => [p.method, p.amount.amount])).toEqual([
      ['CARD', 10_000],
      ['CASH', 20_000],
    ]);
    expect(paid.payments[1]?.change).toEqual(lkr(30_000));
  });

  it('sells an open item without a product or kitchen ticket (A-418)', async () => {
    const { till } = await setup();
    const order = await till.orders.create({
      lines: [
        { id: 'ln_open', openItem: { name: 'Cake 1 kg', unitPrice: 250_000 }, quantity: 1 },
        { productId: 'prd_bun', quantity: 1 },
      ],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const open = order.lines.find((l) => l.openItem);
    expect(open).toMatchObject({ id: 'ln_open', productId: null, name: 'Cake 1 kg' });
    expect(order.totals.total).toEqual(lkr(260_000));
    const updated = await till.orders.updateLines(order.id, {
      lines: [
        { id: 'ln_open', openItem: { name: 'Cake 1 kg', unitPrice: 250_000 }, quantity: 2 },
        { productId: 'prd_bun', quantity: 1 },
      ],
      adjustmentIds: [],
    });
    expect(updated.lines.filter((l) => l.openItem)).toHaveLength(1);
    expect(updated.totals.total).toEqual(lkr(510_000));
  });

  it('refuses an open item where the location turned them off (A-428)', async () => {
    const { till, store } = await setup();
    const settings = await store.getWhole<Record<string, unknown>>('posSettings');
    await store.setWhole('posSettings', { ...settings, openItemEnabled: false });
    await expect(
      till.orders.create({
        lines: [{ openItem: { name: 'Cake 1 kg', unitPrice: 250_000 }, quantity: 1 }],
        adjustmentIds: [],
        status: 'OPEN',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'OPEN_ITEM_DISABLED' } });
  });
});

describe('sync', () => {
  it('uploads the outbox in dependency order and steps back after', async () => {
    const { till, store } = await setup();
    const customer = await till.customers.create({ name: 'Kamala', phone: '0771112223' });
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      customerId: customer.id,
      adjustmentIds: [],
      status: 'OPEN',
    });
    await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(10_000) });
    const upload = vi.fn(async (body: SyncUploadRequest): Promise<SyncUploadResponse> => ({
      serverTime: NOW.toISOString(),
      results: body.records.map((r) => ({ id: r.id, result: 'CREATED' as const })),
    }));
    const res = await pushOutbox({ upload }, store, { deviceId: 'dev_1', appVersion: 'test' });
    expect(res).toMatchObject({ sent: 2, saved: 2, pending: 0 });
    expect(upload.mock.calls[0]?.[0].records.map((r) => r.kind)).toEqual(['customer', 'order']);
    expect(await store.outbox()).toEqual([]);
    expect(await store.row('localOrder', order.id)).toBeUndefined();
    expect((await store.row('recentOrder', order.id))?.status).toBe('PAID');
    // Still there for a return.
    expect((await till.orders.get(order.id)).number).toBe(order.number);
  });

  it('signs the upload with the till’s device key when it has one (OFFLINE-10)', async () => {
    const { till, store } = await setup();
    await till.customers.create({ name: 'Kamala' });
    const upload = vi.fn(
      async (body: SyncUploadRequest, _auth?: SyncAuth): Promise<SyncUploadResponse> => ({
        serverTime: NOW.toISOString(),
        results: body.records.map((r) => ({ id: r.id, result: 'CREATED' as const })),
      }),
    );
    await pushOutbox({ upload }, store, { deviceId: 'd', appVersion: 't', deviceKey: 'd.secret' });
    expect(upload.mock.calls[0]?.[1]).toEqual({ deviceKey: 'd.secret' });
  });

  it('keeps a record the server refused, and gives up after a few tries', async () => {
    const { till, store } = await setup();
    await till.customers.create({ name: 'Kamala' });
    const upload = async (body: SyncUploadRequest): Promise<SyncUploadResponse> => ({
      serverTime: NOW.toISOString(),
      results: body.records.map((r) => ({
        id: r.id,
        result: 'REJECTED' as const,
        error: { code: 'VALIDATION_FAILED' },
      })),
    });
    for (let i = 0; i < 8; i++)
      await pushOutbox({ upload }, store, { deviceId: 'd', appVersion: 't' });
    const [entry] = await store.outbox();
    expect(entry).toMatchObject({
      status: 'rejected',
      attempts: 8,
      lastError: 'VALIDATION_FAILED',
    });

    // A manager looked at it and sends it again: a fresh set of tries.
    expect(await retryRejected(store)).toBe(1);
    expect((await store.outbox())[0]).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('takes a new snapshot when the server says the cursor is too old', async () => {
    const { store } = await setup();
    const api = {
      snapshot: vi.fn(async () => ({ ...testSnapshot(), cursor: 'c9' })),
      changes: vi.fn(async () => {
        throw new ApiError('RESNAPSHOT', 'Too old', 410);
      }),
    };
    await expect(pullChanges(api, store)).resolves.toMatchObject({ snapshot: true });
    expect(await store.getMeta('cursor')).toBe('c9');
  });

  it('forgets finished sales after 7 days', async () => {
    const { store } = await setup();
    await store.putRows('recentOrder', [
      {
        id: 'ord_old',
        paidAt: '2026-11-20T00:00:00.000Z',
        createdAt: '2026-11-20T00:00:00.000Z',
      } as never,
      {
        id: 'ord_new',
        paidAt: '2026-12-07T00:00:00.000Z',
        createdAt: '2026-12-07T00:00:00.000Z',
      } as never,
    ]);
    await pruneOld(store, NOW);
    expect((await store.rows('recentOrder')).map((o) => o.id)).toEqual(['ord_new']);
  });
});

describe('FRONTEND_TICKET_OFFLINE_05: what the till builds offline matches online', () => {
  it('order totals are the cart’s (the same computeTotals with the location’s settings)', async () => {
    const { till } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 3 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const snap = testSnapshot();
    const bun = snap.locationProducts.find((p) => p.productId === 'prd_bun')!;
    const expected = computeTotals(
      [
        {
          productId: 'prd_bun',
          unitPrice: bun.price,
          quantity: 3,
          taxMode: bun.taxMode,
          serviceCharge: bun.serviceCharge,
        },
      ],
      {
        serviceChargeBps: snap.posSettings.serviceChargeBps,
        taxRateBps: snap.posSettings.taxRateBps,
        parcelPacking: snap.posSettings.parcelPacking ?? null,
      },
      'LKR',
      [],
    );
    expect(order.totals).toEqual(expected);
  });

  it('queues one record per sale with what the upload contract needs', async () => {
    const { till, store } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(10_000) });
    const entries = await store.outbox();
    expect(entries).toHaveLength(1); // created then paid: still one record, its latest state
    expect(entries[0]).toMatchObject({
      id: order.id,
      kind: 'order',
      status: 'pending',
      attempts: 0,
      appVersion: 'test',
      schemaVersion: expect.any(Number),
      record: {
        kind: 'order',
        id: order.id,
        createdAt: NOW.toISOString(),
        hash: expect.any(String),
        actor: expect.objectContaining({ name: 'Cashier One' }),
        data: {
          order: expect.objectContaining({ id: order.id, status: 'PAID', number: order.number }),
          baseVersion: null,
          catalogVersion: 'cat-v1',
          kots: expect.any(Array),
          approvals: [],
        },
      },
    });
  });

  it('CREATED, DUPLICATE, MERGED and NEEDS_ATTENTION leave the outbox; REJECTED stays', async () => {
    const { till, store } = await setup();
    const made = [];
    for (const name of ['A', 'B', 'C', 'D', 'E'])
      made.push(await till.customers.create({ name, phone: `07711100${made.length}0` }));
    const answers = ['CREATED', 'DUPLICATE', 'MERGED', 'NEEDS_ATTENTION', 'REJECTED'] as const;
    const upload = async (body: SyncUploadRequest): Promise<SyncUploadResponse> => ({
      serverTime: NOW.toISOString(),
      results: body.records.map((r, i) =>
        answers[i] === 'REJECTED'
          ? { id: r.id, result: 'REJECTED' as const, error: { code: 'VALIDATION_FAILED' } }
          : { id: r.id, result: answers[i]! },
      ) as SyncUploadResponse['results'],
    });
    await pushOutbox({ upload }, store, { deviceId: 'd', appVersion: 't' });
    const left = await store.outbox();
    expect(left.map((e) => e.id)).toEqual([made[4]!.id]);
  });

  it('the receipt built offline is the one the online adapter builds for the same order', async () => {
    const { till } = await setup();
    const order = await till.orders.create({
      lines: [{ productId: 'prd_bun', quantity: 2 }],
      adjustmentIds: [],
      status: 'OPEN',
    });
    const paid = await till.orders.pay(order.id, { method: 'CASH', tendered: lkr(50_000) });
    const snap = testSnapshot();
    const offline = buildLocalReceipt({ me: snap.me, settings: snap.posSettings, prints: 0 }, paid);
    const online = toReceipt(paid, 0, snap.me, snap.posSettings, snap.me.device?.name ?? null);
    expect(offline).toEqual(online);
  });
});

describe('customers offline (FRONTEND_TICKET_OFFLINE_06)', () => {
  it('a customer made offline is found by the number as typed (077…, +94…, part of it)', async () => {
    const { till } = await setup();
    await till.customers.create({ name: 'Kamala', phone: '0770184348' });
    for (const search of ['0770184348', '+94770184348', '077 018', '4348', 'kam']) {
      const found = await till.customers.list({ search });
      expect(
        found.items.map((c) => c.name),
        search,
      ).toEqual(['Kamala']);
    }
    expect((await till.customers.list({ search: '0711' })).items).toEqual([]);
  });
});
