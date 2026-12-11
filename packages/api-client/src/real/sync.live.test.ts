import type { LocationProduct, Order, RestaurantTable } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../client';
import { createOfflineTill } from '../offline/engine';
import { applySnapshot } from '../offline/pull';
import { pushOutbox } from '../offline/push';
import { createMemoryStore } from '../offline/store';
import { createRealApi } from './index';

/**
 * Offline selling end to end against a LOCAL backend (OFFLINE-08…12): pair a till, take its copy,
 * sell offline with the till engine, upload through the real adapter and read the result back.
 *
 *   RBP_LIVE_API=http://localhost:3000 pnpm --filter @rbp/api-client exec vitest run src/real/sync.live.test.ts
 *
 * Writes to the local database: a device "QA Offline Till Main" (till code 92) at loc_MAIN, offline
 * selling on, and the orders, shift, customer and return it makes. Refuses any host but localhost
 * and any tenant but the local seed tenant.
 */
const env =
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const BASE = env.RBP_LIVE_API ?? '';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE);
const EMAIL = env.RBP_LIVE_EMAIL ?? 'owner@pilot.demo';
const PASSWORD = env.RBP_LIVE_PASSWORD ?? 'demo1234';
const TENANT = 'ten_01PILOT';
const LOCATION = 'loc_MAIN';
const MANAGER_PIN = '2222';

const lkr = (amount: number) => ({ amount, currency: 'LKR' as const });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function checkPin(check: string, pin: string): Promise<boolean> {
  // hash-wasm is the web app's dependency (features/offline/pin-check.ts).
  const path = new URL(
    '../../../../apps/web/node_modules/hash-wasm/dist/index.esm.js',
    import.meta.url,
  ).href;
  const { argon2Verify } = (await import(/* @vite-ignore */ path)) as {
    argon2Verify: (o: { password: string; hash: string }) => Promise<boolean>;
  };
  return argon2Verify({ password: pin, hash: check }).catch(() => false);
}

describe.skipIf(!LOCAL)('offline selling against the local backend', () => {
  it('pairs, sells offline and uploads every kind of record', { timeout: 180_000 }, async () => {
    const session = {
      accessToken: null as string | null,
      locationId: LOCATION,
      deviceId: null as string | null,
    };
    const client = createApiClient({ baseUrl: BASE, getContext: () => ({ ...session }) });
    const api = createRealApi(client);

    const login = await api.auth.login({ email: EMAIL, password: PASSWORD });
    session.accessToken = login.accessToken;
    const me = await api.identity.me();
    expect(me.tenant.id, 'only the local seed tenant').toBe(TENANT);

    // ── the till: offline selling on, a device with till code and offline till, paired ──
    await api.settings.business.save({
      ...(await api.settings.business.get()),
      offlineSelling: true,
    });
    const devices = await api.settings.devices.list();
    let device = devices.find((d) => d.name === 'QA Offline Till Main');
    if (!device) {
      device = await api.settings.devices.create({
        name: 'QA Offline Till Main',
        type: 'POS_TERMINAL',
        locationId: LOCATION,
        isActive: true,
      } as never);
    }
    device = await api.settings.devices.update(device.id, {
      name: device.name,
      type: 'POS_TERMINAL',
      locationId: LOCATION,
      isActive: true,
      tillCode: '92',
      offlineTill: true,
    } as never);
    expect(device).toMatchObject({ tillCode: '92', offlineTill: true });
    session.deviceId = device.id;

    // A manager's PIN checked online once: the server keeps its offline PIN check (OFFLINE-09).
    await api.identity.verifyEmployee({ pin: MANAGER_PIN, action: 'pos.invoice.void' } as never);
    await sleep(1500);

    const code = await api.settings.devices.newCode(device.id);
    expect(code.activationCode).toMatch(/^\d{6}$/);
    expect(code.codeExpiresAt).toBeTruthy();
    const paired = await api.sync.pair({ deviceId: device.id, code: code.activationCode });
    expect(paired.deviceKey).toBeTruthy();

    // FRONTEND_TICKET_OFFLINE_21 #6: a bill opened and changed online (version > 0), which the
    // till then takes over offline. It must upload as MERGED, not a "changed on both" CONFLICT.
    const onlineProduct = (await api.catalog.locationProducts.list({})).find(
      (p) => p.price.amount > 0,
    )!;
    const onlineBill = await api.orders.create({
      lines: [{ productId: onlineProduct.productId, quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    } as never);
    await api.orders.updateLines(onlineBill.id, {
      lines: [{ productId: onlineProduct.productId, quantity: 2 }],
      adjustmentIds: [],
    } as never);
    const onlineVersion = (await api.orders.get(onlineBill.id)).version;
    expect(onlineVersion).toBeGreaterThan(0);

    await api.identity.me();
    const snapshot = (await api.sync.snapshot())!;
    expect(snapshot.openOrders.find((o) => o.id === onlineBill.id)?.version).toBe(onlineVersion);
    expect(snapshot.till).toMatchObject({ deviceId: device.id, tillCode: '92', offlineTill: true });
    const manager = snapshot.employees.find((e) => e.offlinePinCheck);
    expect(manager, 'a manager with an offline PIN check').toBeTruthy();
    expect(manager!.permissions).toContain('pos.refund');

    const store = createMemoryStore();
    await applySnapshot(store, snapshot);
    const till = createOfflineTill({ store, appVersion: 'live-test', checkPin });
    const approve = async (action: string) => {
      const v = await till.verifyEmployee({ pin: MANAGER_PIN, action: action as never });
      return { verificationId: v.verificationId, reasonCode: 'MISTAKE' };
    };

    const products = (snapshot.locationProducts as LocationProduct[]).filter(
      (p) => p.price.amount > 0 && (p as { enabled?: boolean }).enabled !== false,
    );
    expect(products.length).toBeGreaterThan(1);
    const [p1, p2] = products;
    const freeTable = (snapshot.tables as RestaurantTable[]).find(
      (t) => (t as { status?: string }).status !== 'OCCUPIED',
    );

    // ── offline: a day at the till ──
    if (await till.cashShifts.current()) {
      throw new Error('The copy has an open shift on this till: close it first');
    }
    const shift = await till.cashShifts.open({ pin: MANAGER_PIN, openingFloat: 500_000 } as never);

    // 1. cash sale
    const sale = await till.orders.create({
      lines: [
        { productId: p1!.productId, quantity: 2 },
        { productId: p2!.productId, quantity: 1 },
      ],
      adjustmentIds: [],
      status: 'OPEN',
    } as never);
    const paidSale = await till.orders.pay(sale.id, {
      method: 'CASH',
      tendered: lkr(sale.totals.total.amount + 10_000),
    } as never);
    expect(paidSale.status).toBe('PAID');

    // 2. bill discount (manager approval) paid by card
    const discount = await till.adjustments.create({
      kind: 'DISCOUNT',
      scope: 'ORDER',
      mode: 'PERCENT',
      value: 1000,
      label: 'Live test 10%',
      verification: await approve('pos.discount.apply'),
    } as never);
    const discounted = await till.orders.create({
      lines: [{ productId: p1!.productId, quantity: 1 }],
      adjustmentIds: [discount.id],
      status: 'OPEN',
    } as never);
    await till.orders.pay(discounted.id, { method: 'CARD', reference: 'LIVE' } as never);

    // 3. an item taken off, then the bill cancelled
    const cancelled = await till.orders.create({
      lines: [
        { productId: p1!.productId, quantity: 2 },
        { productId: p2!.productId, quantity: 1 },
      ],
      adjustmentIds: [],
      status: 'OPEN',
    } as never);
    const firstLine = cancelled.lines[0]!;
    await till.orders.cancelItem(cancelled.id, firstLine.id, {
      quantity: 1,
      verification: await approve(
        firstLine.quantity === 1 ? 'pos.item.remove' : 'pos.item.quantity.decrease',
      ),
    } as never);
    await till.orders.cancel(cancelled.id, {
      verification: await approve('pos.order.cancel'),
    } as never);

    // 4. paid, then voided
    const toVoid = await till.orders.create({
      lines: [{ productId: p2!.productId, quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN',
    } as never);
    await till.orders.pay(toVoid.id, { method: 'CASH', tendered: toVoid.totals.total } as never);
    await till.orders.void(toVoid.id, { verification: await approve('pos.invoice.void') } as never);

    // 5. paid, then one item returned
    const toReturn = await till.orders.create({
      lines: [{ productId: p1!.productId, quantity: 2 }],
      adjustmentIds: [],
      status: 'OPEN',
    } as never);
    const paidReturn = await till.orders.pay(toReturn.id, {
      method: 'CASH',
      tendered: toReturn.totals.total,
    } as never);
    await till.orders.createReturn(paidReturn.id, {
      lines: [{ lineId: paidReturn.lines[0]!.id, quantity: 1 }],
      refundMethod: 'CASH',
      verification: await approve('pos.return'),
    } as never);

    // 6. a new customer buying on credit, then paying part of it
    const customer = await till.customers.create({
      name: `Live Test ${Date.now()}`,
      phone: `077${String(Date.now()).slice(-7)}`,
    } as never);
    const credit = await till.orders.create({
      lines: [{ productId: p2!.productId, quantity: 1 }],
      customerId: customer.id,
      adjustmentIds: [],
      status: 'OPEN',
    } as never);
    await till.orders.pay(credit.id, { method: 'CREDIT' } as never);
    await till.customers.receivePayment(customer.id, {
      amount: lkr(1_000),
      method: 'CASH',
    } as never);

    // 6b. the bill opened online, paid here offline (#6)
    const takenOver = await till.orders.get(onlineBill.id);
    await till.orders.pay(onlineBill.id, {
      method: 'CASH',
      tendered: takenOver.totals.total,
    } as never);

    // 7. dine-in at a table, sent to the kitchen, paid
    let dineIn: Order | null = null;
    if (freeTable) {
      dineIn = await till.orders.create({
        type: 'DINE_IN',
        tableId: freeTable.id,
        lines: [{ productId: p1!.productId, quantity: 1 }],
        adjustmentIds: [],
        status: 'OPEN',
      } as never);
      await till.orders.sendToKitchen(dineIn.id);
      dineIn = await till.orders.pay(dineIn.id, {
        method: 'CASH',
        tendered: dineIn.totals.total,
      } as never);
    }

    // 8. cash out, a drawer opening, shift closed
    await till.cashShifts.event(shift.id, {
      type: 'CASH_OUT',
      amount: 2_000,
      note: 'Live test',
    } as never);
    await till.drawer.open({ verification: await approve('pos.drawer.open') } as never);
    const current = await till.cashShifts.current();
    await till.cashShifts.close(shift.id, {
      pin: MANAGER_PIN,
      countedCash: current!.expectedCash.amount,
    } as never);

    const queued = await store.outbox();
    console.info('queued', queued.map((e) => `${e.kind}:${e.id}`).join(', '));

    // ── back online: upload ──
    const upload = api.sync.upload;
    const sync = {
      ...api.sync,
      upload: async (body: Parameters<typeof upload>[0], auth?: Parameters<typeof upload>[1]) => {
        const res = await upload(body, auth);
        for (const r of res.results) console.info('result', JSON.stringify(r).slice(0, 400));
        return res;
      },
    };
    // OFFLINE-10: signed out (the session ended while offline): the till's key alone uploads.
    const signedIn = session.accessToken;
    session.accessToken = null;
    const first = await pushOutbox(sync, store, {
      deviceId: device.id,
      appVersion: 'live-test',
      deviceKey: paired.deviceKey,
    });
    const keyBeat = await api.sync.heartbeat(
      {
        deviceId: device.id,
        pendingRecords: 0,
        oldestPendingAt: null,
        appVersion: 'live-test',
        catalogVersion: null,
        offlineReady: true,
      },
      { deviceKey: paired.deviceKey },
    );
    expect(keyBeat).toMatchObject({ offlineSelling: true, offlineTill: true });
    // A wrong key is refused as the key, never as the session.
    await expect(
      api.sync.heartbeat(
        {
          deviceId: device.id,
          pendingRecords: 0,
          oldestPendingAt: null,
          appVersion: 'live-test',
          catalogVersion: null,
          offlineReady: true,
        },
        { deviceKey: `${device.id}.wrong` },
      ),
    ).rejects.toMatchObject({ status: 401, details: { reason: 'DEVICE_KEY_INVALID' } });
    session.accessToken = signedIn;
    const after = await store.outbox();
    for (const e of after) console.info('left', e.kind, e.id, e.status, JSON.stringify(e.result));
    console.info('first push', JSON.stringify(first));

    // Everything is saved, the drawer opening too (OFFLINE-16 drawerEvent).
    expect(after).toEqual([]);

    // Sending again changes nothing on the server.
    const second = await pushOutbox(api.sync, store, {
      deviceId: device.id,
      appVersion: 'live-test',
    });
    expect(second.sent).toBe(0);

    // ── what the server has ──
    const read = (id: string) => api.orders.get(id);
    expect((await read(sale.id)).status).toBe('PAID');
    expect((await read(sale.id)).number).toBe(sale.number);
    expect(
      (await read(discounted.id)).adjustments.filter((a) => a.status === 'ACTIVE'),
    ).toHaveLength(1);
    const cancelledNow = await read(cancelled.id);
    expect(cancelledNow.status).toBe('CANCELLED');
    expect((await read(toVoid.id)).status).toBe('VOIDED');
    const returned = await read(toReturn.id);
    expect(returned.lines[0]!.returnedQuantity).toBe(1);
    expect((await read(credit.id)).status).toBe('PAID');
    if (dineIn) expect((await read(dineIn.id)).status).toBe('PAID');
    expect((await read(onlineBill.id)).status).toBe('PAID');
    // FRONTEND_TICKET_OFFLINE_21 #8: the till's totals go with each sale; they equal the
    // server's (one shared rule), so no PRICE_DIFFERS, and the server keeps the same total.
    for (const o of [sale, discounted, credit]) {
      expect((await read(o.id)).totals.total.amount, o.number).toBe(o.totals.total.amount);
    }
    const priceIssues = (await api.sync.issues({ status: 'OPEN', code: 'PRICE_DIFFERS' })).items;
    expect(
      priceIssues.filter((i) => [sale.id, discounted.id, credit.id].includes(i.recordId)),
    ).toEqual([]);
    const billIssues = await api.sync.issues({ status: 'OPEN' });
    expect(
      billIssues.items.filter((i) => i.recordId === onlineBill.id && i.code === 'CONFLICT'),
    ).toEqual([]);

    // ── OFFLINE-11/12: the review list, checking an item, the tills, the heartbeat ──
    const issues = await api.sync.issues({ status: 'OPEN' });
    const ours = issues.items.filter((i) => i.recordId === discounted.id);
    expect(ours[0]).toMatchObject({ code: 'APPROVED_OFFLINE', severity: 'LOW', status: 'OPEN' });
    expect(ours[0]!.deviceName).toBe(device.name);
    const checked = await api.sync.resolveIssue(ours[0]!.id, 'live test');
    expect(checked).toMatchObject({ id: ours[0]!.id, status: 'RESOLVED' });
    expect(checked.resolvedBy?.name).toBeTruthy();
    const tills = await api.sync.tills();
    expect(tills.find((t) => t.deviceId === device.id)).toMatchObject({
      tillCode: '92',
      offlineTill: true,
    });
    const beat = await api.sync.heartbeat({
      deviceId: device.id,
      pendingRecords: 1,
      oldestPendingAt: null,
      appVersion: 'live-test',
      catalogVersion: null,
      offlineReady: true,
    });
    expect(beat).toMatchObject({ offlineSelling: true, offlineTill: true });
    expect(typeof beat.resnapshot).toBe('boolean');

    const shifts = await api.staff.cashShifts.list({} as never).catch(() => null);
    console.info(
      'shift',
      shift.number,
      JSON.stringify((shifts as { items?: unknown[] } | null)?.items?.[0] ?? null).slice(0, 300),
    );
  });
});
