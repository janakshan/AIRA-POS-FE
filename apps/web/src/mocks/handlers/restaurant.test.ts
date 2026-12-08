import type { ApiError } from '@rbp/api-client';
import type { SensitiveActionCode } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { api } from '@/lib/api';
import { useSessionStore } from '@/stores/session-store';
import { db } from '@/mocks/db';

async function signInAs(email: string, deviceId: string | null = 'dev_01') {
  const { accessToken } = await api.auth.login({ email, password: 'demo1234' });
  useSessionStore.getState().signIn(accessToken);
  useSessionStore.getState().setLocation('loc_01MAIN');
  useSessionStore.getState().setDevice(deviceId);
}

const fail = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: ApiError) => e,
  );

async function pin(code: string, action: SensitiveActionCode, reasonCode = 'MANAGER_INSTRUCTION') {
  const { verificationId } = await api.identity.verifyEmployee({ pin: code, action });
  return { verificationId, reasonCode };
}

const lkr = (rupees: number) => ({ amount: Math.round(rupees * 100), currency: 'LKR' as const });

/** Kottu → Kitchen, Milk Tea → Bar, Fish Bun → no station (counter item). */
const ROUND_1 = [
  { productId: 'prd_01K01', quantity: 2, note: 'Less spicy' },
  { productId: 'prd_01D02', quantity: 1 },
  { productId: 'prd_01S01', quantity: 3 },
];

const dineIn = (tableId = 'tbl_T4') =>
  api.orders.create({
    lines: ROUND_1,
    adjustmentIds: [],
    status: 'OPEN',
    type: 'DINE_IN',
    tableId,
  });

/** SET-001: different customers may share a table, each with their own bill. */
const shareTables = () =>
  db.update((d) => {
    for (const t of d.tenants) t.sharedTables = true;
  });

const tableOf = async (name: string) => (await api.tables.list()).find((t) => t.name === name)!;

describe('mock restaurant: REST-001 tables', () => {
  it('lists tables by area and derives their state from open orders', async () => {
    await signInAs('waiter@pilot.demo');
    const tables = await api.tables.list();
    expect(tables).toHaveLength(15);
    expect(new Set(tables.map((t) => t.area))).toEqual(new Set(['Indoor', 'Outdoor', 'Bar']));
    expect(tables.every((t) => t.status === 'FREE')).toBe(true);

    const order = await dineIn();
    expect(order).toMatchObject({ type: 'DINE_IN', table: { id: 'tbl_T4', name: 'T4' } });
    expect(order.lines.map((l) => l.sentQuantity)).toEqual([0, 0, 0]);
    expect(await tableOf('T4')).toMatchObject({
      status: 'OCCUPIED',
      // Fish Bun has no kitchen station, so only Kottu ×2 and Milk Tea ×1 are waiting to be sent.
      orders: [{ id: order.id, itemCount: 6, unsent: 3, billPrinted: false }],
    });

    // One order per table.
    expect(await fail(dineIn())).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'TABLE_OCCUPIED' },
    });
    // Dine-in needs a table.
    expect(
      await fail(
        api.orders.create({ lines: ROUND_1, adjustmentIds: [], status: 'OPEN', type: 'DINE_IN' }),
      ),
    ).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('prints the bill (BILLING), and paying frees the table', async () => {
    await signInAs('cashier@pilot.demo');
    const order = await dineIn('tbl_O1');
    await api.orders.bill(order.id);
    expect((await tableOf('O1')).status).toBe('BILLING');
    const bill = await api.orders.receipt(order.id);
    expect(bill).toMatchObject({ copy: 'BILL', orderType: 'DINE_IN', table: 'O1' });

    await api.orders.pay(order.id, { method: 'CASH', tendered: lkr(5000) });
    expect(await tableOf('O1')).toMatchObject({ status: 'FREE', orders: [] });
  });

  it('keeps several bills on a shared table, freeing it once every bill is paid', async () => {
    await signInAs('cashier@pilot.demo');
    shareTables();
    const first = await dineIn('tbl_O1');
    const second = await dineIn('tbl_O1');
    const table = await tableOf('O1');
    expect(table.status).toBe('OCCUPIED');
    expect(table.orders.map((o) => o.id)).toEqual([first.id, second.id]);

    // BILLING only once every bill on the table is printed.
    await api.orders.bill(first.id);
    expect((await tableOf('O1')).status).toBe('OCCUPIED');
    await api.orders.bill(second.id);
    expect((await tableOf('O1')).status).toBe('BILLING');

    await api.orders.pay(first.id, { method: 'CASH', tendered: lkr(5000) });
    expect(await tableOf('O1')).toMatchObject({ status: 'BILLING', orders: [{ id: second.id }] });
    await api.orders.pay(second.id, { method: 'CASH', tendered: lkr(5000) });
    expect(await tableOf('O1')).toMatchObject({ status: 'FREE', orders: [] });
  });

  it('transfers a table with a manager PIN, and the kitchen tickets follow', async () => {
    await signInAs('waiter@pilot.demo');
    const order = await dineIn('tbl_T1');
    await api.orders.sendToKitchen(order.id);
    await dineIn('tbl_T2');

    // Waiters can't approve transfers; the target must be free.
    expect(await fail(pin('4444', 'restaurant.table.transfer'))).toMatchObject({
      code: 'EMPLOYEE_NOT_AUTHORIZED',
    });
    expect(
      await fail(
        api.tables.transfer('tbl_T1', {
          toTableId: 'tbl_T2',
          verification: await pin('2222', 'restaurant.table.transfer'),
        }),
      ),
    ).toMatchObject({ details: { reason: 'TABLE_OCCUPIED' } });

    const moved = await api.tables.transfer('tbl_T1', {
      toTableId: 'tbl_B1',
      verification: await pin('2222', 'restaurant.table.transfer', 'CUSTOMER_REQUEST'),
    });
    expect(moved.table).toEqual({ id: 'tbl_B1', name: 'B1' });
    expect((await tableOf('T1')).status).toBe('FREE');
    expect((await tableOf('B1')).orders.map((o) => o.id)).toEqual([order.id]);
    expect(
      (await api.kots.list()).filter((k) => k.orderId === order.id).map((k) => k.table),
    ).toEqual(['B1', 'B1']);

    await signInAs('owner@pilot.demo');
    const [event] = (await api.audit.list({ action: 'restaurant.table.transfer' })).items;
    expect(event).toMatchObject({
      entityLabel: expect.stringContaining('T1 → B1'),
      employee: { fullName: 'Suresh Kumar' },
    });
  });

  it('moves one bill off a shared table, onto a table that already has one', async () => {
    await signInAs('waiter@pilot.demo');
    shareTables();
    const a = await dineIn('tbl_T1');
    const b = await dineIn('tbl_T1');
    const c = await dineIn('tbl_T2');
    const verification = () => pin('2222', 'restaurant.table.transfer', 'CUSTOMER_REQUEST');

    // Two bills on T1: which one moves must be said.
    expect(
      await fail(
        api.tables.transfer('tbl_T1', { toTableId: 'tbl_T2', verification: await verification() }),
      ),
    ).toMatchObject({ code: 'CONFLICT', details: { reason: 'ORDER_REQUIRED' } });
    expect(
      await fail(
        api.tables.transfer('tbl_T1', {
          toTableId: 'tbl_T1',
          orderId: b.id,
          verification: await verification(),
        }),
      ),
    ).toMatchObject({ details: { reason: 'SAME_TABLE' } });

    const moved = await api.tables.transfer('tbl_T1', {
      toTableId: 'tbl_T2',
      orderId: b.id,
      verification: await verification(),
    });
    expect(moved).toMatchObject({ id: b.id, table: { id: 'tbl_T2', name: 'T2' } });
    expect((await tableOf('T1')).orders.map((o) => o.id)).toEqual([a.id]);
    // Oldest first: b was opened before c.
    expect((await tableOf('T2')).orders.map((o) => o.id)).toEqual([b.id, c.id]);
  });

  it('merges another table into this bill (A-419): one bill, the other table free', async () => {
    await signInAs('waiter@pilot.demo');
    const a = await dineIn('tbl_T1');
    const b = await dineIn('tbl_T2');
    await api.orders.sendToKitchen(a.id);
    await api.orders.sendToKitchen(b.id);

    const res = await api.orders.merge(a.id, {
      sourceOrderIds: [b.id],
      verification: await pin('2222', 'restaurant.table.merge', 'CUSTOMER_REQUEST'),
    });
    // The same products add up; everything was sent already, so nothing goes again.
    expect(res.order.lines.map((l) => [l.code, l.quantity, l.sentQuantity, l.note])).toEqual([
      ['K01', 4, 4, 'Less spicy'],
      ['D02', 2, 2, undefined],
      ['S01', 6, 6, undefined],
    ]);
    expect(res.order.totals.total.amount).toBe(a.totals.total.amount + b.totals.total.amount);
    expect(res.merged).toEqual([
      { id: b.id, number: b.number, status: 'CANCELLED', mergedIntoOrderId: a.id },
    ]);
    expect(await api.orders.get(b.id)).toMatchObject({
      status: 'CANCELLED',
      mergedIntoOrderId: a.id,
      lines: [],
    });
    expect((await tableOf('T2')).status).toBe('FREE');
    expect((await tableOf('T1')).orders.map((o) => o.id)).toEqual([a.id]);
    // The other bill's kitchen tickets now belong to this one.
    expect((await api.kots.list()).filter((k) => k.orderId === b.id || k.table === 'T2')).toEqual(
      [],
    );
    expect(await fail(api.orders.sendToKitchen(a.id))).toMatchObject({
      details: { reason: 'NOTHING_TO_SEND' },
    });

    // A bill with a payment can't be merged; nor can a bill into itself.
    const c = await dineIn('tbl_T3');
    db.update((d) => {
      const row = d.orders.find((o) => o.id === c.id)!;
      row.payments.push({
        id: 'pay_part',
        method: 'CASH',
        amount: lkr(100),
        status: 'CAPTURED',
        kind: 'SALE',
        createdAt: new Date().toISOString(),
        createdBy: 'Test',
      });
    });
    expect(await fail(api.orders.merge(a.id, { sourceOrderIds: [c.id] }))).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'MERGE_HAS_PAYMENTS', number: c.number },
    });
    expect(await fail(api.orders.merge(a.id, { sourceOrderIds: [a.id] }))).toMatchObject({
      details: { reason: 'SAME_ORDER' },
    });

    await signInAs('owner@pilot.demo');
    const [event] = (await api.audit.list({ action: 'pos.order.merge' })).items;
    expect(event).toMatchObject({
      entityLabel: `${b.number} (T2) → ${a.number} (T1)`,
      employee: { fullName: 'Suresh Kumar' },
    });
  });

  it('splits chosen items to a new bill on the same table (A-419)', async () => {
    await signInAs('waiter@pilot.demo');
    const a = await dineIn('tbl_T1');
    const { order: sent } = await api.orders.sendToKitchen(a.id);
    const kottu = sent.lines.find((l) => l.code === 'K01')!;
    const bun = sent.lines.find((l) => l.code === 'S01')!;

    // Taking everything, or more than is on the bill, is refused.
    expect(
      await fail(
        api.orders.split(a.id, {
          lines: sent.lines.map((l) => ({ lineId: l.id, quantity: l.quantity })),
        }),
      ),
    ).toMatchObject({ status: 422, details: { reason: 'SPLIT_TAKES_EVERYTHING' } });
    expect(
      await fail(api.orders.split(a.id, { lines: [{ lineId: kottu.id, quantity: 3 }] })),
    ).toMatchObject({ code: 'VALIDATION_FAILED' });

    const { source, created } = await api.orders.split(a.id, {
      lines: [
        { lineId: kottu.id, quantity: 1 },
        { lineId: bun.id, quantity: 3 },
      ],
    });
    expect(source.lines.map((l) => [l.code, l.quantity, l.sentQuantity])).toEqual([
      ['K01', 1, 1],
      ['D02', 1, 1],
    ]);
    expect(created).toMatchObject({
      status: 'OPEN',
      type: 'DINE_IN',
      table: { id: 'tbl_T1', name: 'T1' },
      splitFromOrderId: a.id,
      payments: [],
    });
    expect(created.number).not.toBe(a.number);
    expect(created.lines.map((l) => [l.code, l.quantity, l.sentQuantity, l.note])).toEqual([
      ['K01', 1, 1, 'Less spicy'],
      ['S01', 3, 3, undefined],
    ]);
    // 900 + 3 × 120 = 1,260 + 10% service.
    expect(created.totals).toMatchObject({ subtotal: lkr(1260), total: lkr(1386) });
    expect(source.totals.subtotal.amount + created.totals.subtotal.amount).toBe(
      a.totals.subtotal.amount,
    );
    expect((await tableOf('T1')).orders.map((o) => o.id)).toEqual([a.id, created.id]);

    // The new bill is paid on its own; the first stays open on the table.
    await api.orders.pay(created.id, { method: 'CASH', tendered: lkr(2000) });
    expect((await tableOf('T1')).orders.map((o) => o.id)).toEqual([a.id]);

    db.update((d) => {
      d.orders
        .find((o) => o.id === a.id)!
        .payments.push({
          id: 'pay_part',
          method: 'CARD',
          amount: lkr(100),
          status: 'CAPTURED',
          kind: 'SALE',
          createdAt: new Date().toISOString(),
          createdBy: 'Test',
        });
    });
    expect(
      await fail(api.orders.split(a.id, { lines: [{ lineId: source.lines[0]!.id, quantity: 1 }] })),
    ).toMatchObject({ details: { reason: 'SPLIT_HAS_PAYMENTS' } });
  });
});

describe('mock restaurant: KOT', () => {
  it('sends one KOT per station, and each round only the new items', async () => {
    await signInAs('waiter@pilot.demo');
    const order = await dineIn();
    const { order: sent, kots } = await api.orders.sendToKitchen(order.id);
    expect(sent.lines.map((l) => [l.code, l.sentQuantity])).toEqual([
      ['K01', 2],
      ['D02', 1],
      ['S01', 3],
    ]);
    expect(
      kots.map((k) => [k.stationName, k.items.map((i) => [i.name, i.quantity, i.note])]),
    ).toEqual([
      ['Main Kitchen', [['Chicken Kottu', 2, 'Less spicy']]],
      ['Beverage Bar', [['Milk Tea', 1, undefined]]],
    ]);
    expect(kots[0]).toMatchObject({
      number: 'KOT-MAIN-000001',
      kind: 'SEND',
      orderType: 'DINE_IN',
      table: 'T4',
      status: 'NEW',
      createdBy: 'Kasun Perera',
    });

    // Nothing new → refused.
    expect(await fail(api.orders.sendToKitchen(order.id))).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'NOTHING_TO_SEND' },
    });

    // Round 2: one more kottu goes as a new ticket.
    await api.orders.updateLines(order.id, {
      lines: [{ ...ROUND_1[0]!, quantity: 3 }, ROUND_1[1]!, ROUND_1[2]!],
      adjustmentIds: [],
    });
    expect((await tableOf('T4')).orders[0]?.unsent).toBe(1);
    const round2 = await api.orders.sendToKitchen(order.id);
    expect(round2.kots).toHaveLength(1);
    expect(round2.kots[0]).toMatchObject({
      number: 'KOT-MAIN-000003',
      items: [{ name: 'Chicken Kottu', quantity: 1 }],
    });
  });

  it('moves tickets NEW → PREPARING → READY → COMPLETED for kitchen staff only', async () => {
    await signInAs('waiter@pilot.demo');
    const order = await dineIn();
    const {
      kots: [kitchen],
    } = await api.orders.sendToKitchen(order.id);
    // Waiters can see the board but not work it.
    expect(await fail(api.kots.start(kitchen!.id))).toMatchObject({ code: 'FORBIDDEN' });

    await signInAs('kitchen@pilot.demo', null);
    expect((await api.kots.list({ stationId: 'st_01KITCHEN' })).map((k) => k.id)).toEqual([
      kitchen!.id,
    ]);
    expect(await fail(api.kots.complete(kitchen!.id))).toMatchObject({ code: 'CONFLICT' });
    expect(await api.kots.start(kitchen!.id)).toMatchObject({
      status: 'PREPARING',
      startedAt: expect.any(String),
    });
    expect(await api.kots.ready(kitchen!.id)).toMatchObject({ status: 'READY' });
    expect(await api.kots.complete(kitchen!.id)).toMatchObject({ status: 'COMPLETED' });
    expect((await api.kots.list()).some((k) => k.id === kitchen!.id)).toBe(false);
    expect(
      (await api.kots.list({ includeCompleted: true })).some((k) => k.id === kitchen!.id),
    ).toBe(true);
  });

  it('cancelling sent food needs a disposition and sends a CANCEL ticket (SCN-004)', async () => {
    await signInAs('waiter@pilot.demo');
    const order = await dineIn();
    const { order: sent } = await api.orders.sendToKitchen(order.id);
    const kottu = sent.lines.find((l) => l.code === 'K01')!;

    expect(
      await fail(
        api.orders.cancelItem(order.id, kottu.id, {
          quantity: 1,
          verification: await pin('2222', 'pos.item.quantity.decrease', 'CUSTOMER_CHANGED'),
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION_FAILED' });

    const after = await api.orders.cancelItem(order.id, kottu.id, {
      quantity: 1,
      disposition: 'STAFF_MEAL',
      verification: await pin('2222', 'pos.item.quantity.decrease', 'CUSTOMER_CHANGED'),
    });
    expect(after.lines.find((l) => l.id === kottu.id)).toMatchObject({
      quantity: 1,
      sentQuantity: 1,
    });
    const cancel = (await api.kots.list()).find((k) => k.kind === 'CANCEL')!;
    expect(cancel).toMatchObject({
      stationName: 'Main Kitchen',
      items: [{ name: 'Chicken Kottu', quantity: 1, disposition: 'STAFF_MEAL' }],
    });

    // Unsent items cancel without a disposition or a ticket.
    const bun = after.lines.find((l) => l.code === 'S01')!;
    await api.orders.updateLines(order.id, {
      lines: [
        { productId: 'prd_01K01', quantity: 1, note: 'Less spicy' },
        ROUND_1[1]!,
        { productId: 'prd_01S01', quantity: 3 },
        { productId: 'prd_01K02', quantity: 1 },
      ],
      adjustmentIds: [],
    });
    const fresh = (await api.orders.get(order.id)).lines.find((l) => l.productId === 'prd_01K02')!;
    await api.orders.cancelItem(order.id, fresh.id, {
      quantity: 1,
      verification: await pin('2222', 'pos.item.remove'),
    });
    expect((await api.kots.list()).filter((k) => k.kind === 'CANCEL')).toHaveLength(1);
    expect(bun.sentQuantity).toBe(3);

    // CANCEL tickets are acknowledged straight away.
    await signInAs('kitchen@pilot.demo', null);
    expect(await api.kots.complete(cancel.id)).toMatchObject({ status: 'COMPLETED' });
  });

  it('cancelling a whole order with sent food needs one disposition for it all (A-230)', async () => {
    await signInAs('waiter@pilot.demo');
    const order = await dineIn();
    const { order: sent } = await api.orders.sendToKitchen(order.id);
    // Fish Bun has no station: it never reached the kitchen, so no disposition for it.
    const bun = sent.lines.find((l) => l.code === 'S01')!;
    await api.orders.cancelItem(order.id, bun.id, {
      quantity: 1,
      verification: await pin('2222', 'pos.item.quantity.decrease', 'CUSTOMER_CHANGED'),
    });

    expect(
      await fail(
        api.orders.cancel(order.id, {
          verification: await pin('2222', 'pos.order.cancel', 'CUSTOMER_CANCELLED'),
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(
      await api.orders.cancel(order.id, {
        disposition: 'WASTAGE',
        verification: await pin('2222', 'pos.order.cancel', 'CUSTOMER_CANCELLED'),
      }),
    ).toMatchObject({ status: 'CANCELLED' });
    const cancels = (await api.kots.list()).filter((k) => k.kind === 'CANCEL');
    expect(cancels.flatMap((k) => k.items.map((i) => [i.name, i.quantity, i.disposition]))).toEqual(
      expect.arrayContaining([
        ['Chicken Kottu', 2, 'WASTAGE'],
        ['Milk Tea', 1, 'WASTAGE'],
      ]),
    );
    expect(cancels.flatMap((k) => k.items)).toHaveLength(2);
  });
});

describe('mock restaurant: takeaway and delivery', () => {
  it('delivery needs an address, becomes PREPARING when sent and READY when the kitchen is done', async () => {
    await signInAs('cashier@pilot.demo');
    const base = { lines: ROUND_1, adjustmentIds: [], status: 'OPEN' as const };
    expect(await fail(api.orders.create({ ...base, type: 'DELIVERY' }))).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    const order = await api.orders.create({
      ...base,
      type: 'DELIVERY',
      delivery: { address: '12 Galle Road, Colombo 3', phone: '0771234567' },
    });
    expect(order.delivery).toMatchObject({ status: 'NEW', phone: '0771234567' });

    // The address is remembered on the customer for next time.
    await api.orders.create({
      ...base,
      type: 'DELIVERY',
      customerId: 'cus_03',
      delivery: { address: '7 Hill Street, Kandy', phone: '0773456789' },
    });
    expect((await api.customers.get('cus_03')).deliveryAddress).toBe('7 Hill Street, Kandy');

    const { order: sent, kots } = await api.orders.sendToKitchen(order.id);
    expect(sent.delivery?.status).toBe('PREPARING');
    expect(kots.every((k) => k.orderType === 'DELIVERY' && k.table === null)).toBe(true);

    await signInAs('kitchen@pilot.demo', null);
    await api.kots.ready(kots[0]!.id);
    await signInAs('cashier@pilot.demo');
    expect((await api.orders.get(order.id)).delivery?.status).toBe('PREPARING');
    await signInAs('kitchen@pilot.demo', null);
    await api.kots.ready(kots[1]!.id);

    await signInAs('cashier@pilot.demo');
    expect((await api.orders.get(order.id)).delivery?.status).toBe('READY');
    // Forward only.
    expect(await fail(api.orders.deliveryStatus(order.id, { status: 'PREPARING' }))).toMatchObject({
      code: 'CONFLICT',
    });
    // DEL-003: it can't leave without a rider.
    expect(
      await fail(api.orders.deliveryStatus(order.id, { status: 'OUT_FOR_DELIVERY' })),
    ).toMatchObject({ code: 'CONFLICT', details: { reason: 'RIDER_REQUIRED' } });
    await api.orders.deliveryAssign(order.id, { riderId: 'emp_10' });
    expect(
      (await api.orders.deliveryStatus(order.id, { status: 'OUT_FOR_DELIVERY' })).delivery?.status,
    ).toBe('OUT_FOR_DELIVERY');
  });

  it('takeaway sends to the kitchen without a table; retail stays retail', async () => {
    await signInAs('cashier@pilot.demo');
    const takeaway = await api.orders.create({
      lines: ROUND_1,
      adjustmentIds: [],
      status: 'OPEN',
      type: 'TAKEAWAY',
    });
    expect(takeaway).toMatchObject({ type: 'TAKEAWAY', table: null, delivery: null });
    expect((await api.orders.sendToKitchen(takeaway.id)).kots).toHaveLength(2);

    // Paying a takeaway sends whatever the kitchen hasn't seen yet.
    const quick = await api.orders.create({
      lines: ROUND_1,
      adjustmentIds: [],
      status: 'OPEN',
      type: 'TAKEAWAY',
    });
    const paid = await api.orders.pay(quick.id, { method: 'CARD' });
    expect(paid.lines.every((l) => l.sentQuantity === l.quantity)).toBe(true);
    expect((await api.kots.list()).filter((k) => k.orderId === quick.id)).toHaveLength(2);

    const retail = await api.orders.create({ lines: ROUND_1, adjustmentIds: [], status: 'OPEN' });
    expect(retail.type).toBe('RETAIL');
  });

  it('is off for tenants without the restaurant features', async () => {
    const { accessToken } = await api.auth.login({
      email: 'cashier@grocery.demo',
      password: 'demo1234',
    });
    useSessionStore.getState().signIn(accessToken);
    useSessionStore.getState().setLocation('loc_02TOWN');
    expect(await fail(api.tables.list())).toMatchObject({ code: 'FEATURE_NOT_ENABLED' });
    expect(await fail(api.kots.list())).toMatchObject({ code: 'FEATURE_NOT_ENABLED' });
  });
});

describe('mock restaurant: A-313 order-type prices', () => {
  const MAIN = 'loc_01MAIN';
  const milkTea = async () =>
    (await api.catalog.locationProducts.list()).find((p) => p.productId === 'prd_01D02')!;
  const priceOf = (order: {
    lines: { productId: string | null; unitPrice: { amount: number } }[];
  }) => order.lines.find((l) => l.productId === 'prd_01D02')!.unitPrice.amount;

  it('charges the dine-in price at a table and the standard price elsewhere', async () => {
    await signInAs('manager@pilot.demo');
    // Milk Tea is 120 everywhere; 170 at a table here.
    await api.catalog.prices.update({
      changes: [
        { productId: 'prd_01D02', locationId: MAIN, orderType: 'DINE_IN', price: lkr(170) },
      ],
    });
    expect(await milkTea()).toMatchObject({
      price: lkr(120),
      orderTypePrices: { DINE_IN: lkr(170) },
    });
    const grid = await api.catalog.prices.matrix({ search: 'Milk Tea' });
    expect(grid.items[0]!.orderTypePrices?.[MAIN]).toEqual({ DINE_IN: lkr(170) });

    const table = await dineIn('tbl_T5');
    expect(priceOf(table)).toBe(17000);
    const takeaway = await api.orders.create({
      lines: ROUND_1,
      adjustmentIds: [],
      status: 'OPEN',
      type: 'TAKEAWAY',
    });
    expect(priceOf(takeaway)).toBe(12000);

    // Items added to the table later are charged at the table price too.
    const more = await api.orders.updateLines(table.id, {
      lines: [...ROUND_1, { productId: 'prd_01D01', quantity: 1 }],
      adjustmentIds: [],
    });
    // Plain Tea: 80 standard, 100 at a table (seed).
    expect(more.lines.find((l) => l.productId === 'prd_01D01')!.unitPrice).toEqual(lkr(100));
  });

  it('treats removing an order-type price that cuts the price as a price override', async () => {
    await signInAs('manager@pilot.demo');
    // Plain Tea's dine-in 100 → standard 80 is a price cut: PIN needed.
    const clear = {
      productId: 'prd_01D01',
      locationId: MAIN,
      orderType: 'DINE_IN' as const,
      price: null,
    };
    expect(await fail(api.catalog.prices.update({ changes: [clear] }))).toMatchObject({
      code: 'VERIFICATION_REQUIRED',
    });
    await api.catalog.prices.update({
      changes: [clear],
      verification: await pin('2222', 'pos.price.override'),
    });
    const tea = (await api.catalog.locationProducts.list()).find(
      (p) => p.productId === 'prd_01D01',
    );
    expect(tea?.orderTypePrices).toBeUndefined();
  });

  it('needs a location for an order-type price', async () => {
    await signInAs('manager@pilot.demo');
    expect(
      await fail(
        api.catalog.prices.update({
          changes: [
            { productId: 'prd_01D02', locationId: null, orderType: 'DINE_IN', price: lkr(170) },
          ],
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('mock restaurant: A-399 table set-up', () => {
  it('lets menu managers add and change tables; names stay unique at the location', async () => {
    await signInAs('owner@pilot.demo');
    const added = await api.tables.create({ name: 'P1', area: 'Patio', seats: 6 });
    expect(added).toMatchObject({
      name: 'P1',
      area: 'Patio',
      seats: 6,
      status: 'FREE',
      orders: [],
    });
    expect(await tableOf('P1')).toMatchObject({ id: added.id });

    expect(await fail(api.tables.create({ name: 't1', area: 'Indoor', seats: 2 }))).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { fieldErrors: { name: 'validation.nameTaken' } },
    });
    expect(await fail(api.tables.update(added.id, { name: 'T2' }))).toMatchObject({
      code: 'VALIDATION_FAILED',
    });

    // A rename carries the table's open bill with it.
    const order = await dineIn('tbl_T4');
    const renamed = await api.tables.update('tbl_T4', { name: 'Window 4', seats: 3 });
    expect(renamed).toMatchObject({ name: 'Window 4', seats: 3, status: 'OCCUPIED' });
    expect((await api.orders.get(order.id)).table).toEqual({ id: 'tbl_T4', name: 'Window 4' });
    const [event] = (await api.audit.list({ action: 'restaurant.table.update' })).items;
    expect(event).toMatchObject({ before: { name: 'T4', seats: 2 }, after: { name: 'Window 4' } });
  });

  it("doesn't let waiters set tables up, though they work them", async () => {
    await signInAs('waiter@pilot.demo');
    expect(await fail(api.tables.create({ name: 'P2', area: 'Patio', seats: 2 }))).toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await fail(api.tables.update('tbl_T1', { seats: 9 }))).toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});

describe('mock restaurant: A-398 kitchen corrects cancelled food', () => {
  it('changes a CANCEL ticket item’s disposition for kitchen managers, audited', async () => {
    await signInAs('waiter@pilot.demo');
    const order = await dineIn();
    const { order: sent } = await api.orders.sendToKitchen(order.id);
    const kottu = sent.lines.find((l) => l.code === 'K01')!;
    await api.orders.cancelItem(order.id, kottu.id, {
      quantity: 1,
      disposition: 'NOT_PREPARED',
      verification: await pin('2222', 'pos.item.quantity.decrease', 'CUSTOMER_CHANGED'),
    });
    const tickets = await api.kots.list();
    const cancel = tickets.find((k) => k.kind === 'CANCEL')!;
    const send = tickets.find((k) => k.kind === 'SEND')!;
    const item = cancel.items[0]!;
    expect(item.id).toBeTruthy();
    // Waiters see tickets but don't manage them.
    expect(
      await fail(api.kots.setDisposition(cancel.id, item.id!, { disposition: 'WASTAGE' })),
    ).toMatchObject({ code: 'FORBIDDEN' });

    await signInAs('kitchen@pilot.demo', null);
    const updated = await api.kots.setDisposition(cancel.id, item.id!, { disposition: 'WASTAGE' });
    expect(updated.items[0]).toMatchObject({ disposition: 'WASTAGE', name: 'Chicken Kottu' });
    expect(
      await fail(api.kots.setDisposition(send.id, send.items[0]!.id!, { disposition: 'WASTAGE' })),
    ).toMatchObject({ code: 'CONFLICT' });

    await signInAs('owner@pilot.demo');
    const [event] = (await api.audit.list({ action: 'kot.item.disposition' })).items;
    expect(event).toMatchObject({
      entityId: order.id,
      before: { disposition: 'NOT_PREPARED' },
      after: { disposition: 'WASTAGE' },
    });
  });
  it('A-403 lists one sale’s tickets, finished ones too', async () => {
    await signInAs('waiter@pilot.demo');
    const a = await dineIn();
    await api.orders.sendToKitchen(a.id);
    const all = await api.kots.list({ includeCompleted: true });
    const mine = await api.kots.list({ orderId: a.id, includeCompleted: true });
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((k) => k.orderId === a.id)).toBe(true);
    expect(all.length).toBeGreaterThanOrEqual(mine.length);
    expect(await api.kots.list({ orderId: 'ord_none' })).toEqual([]);
  });
});

describe('mock restaurant: A-408 KOT prints', () => {
  it('records each print: the first is the kitchen’s ticket, later ones are COPYs, audited', async () => {
    await signInAs('waiter@pilot.demo');
    const order = await dineIn();
    const { kots } = await api.orders.sendToKitchen(order.id);
    const kot = kots[0]!;
    expect(kot.printCount ?? 0).toBe(0);

    const first = await api.kots.print(kot.id);
    expect(first).toMatchObject({ copy: false, kot: { id: kot.id, printCount: 1 } });
    expect(first.kot.printedAt).toBeTruthy();
    // Another till prints it again: the server knows it went out already.
    await signInAs('cashier@pilot.demo', 'dev_02');
    const again = await api.kots.print(kot.id);
    expect(again).toMatchObject({
      copy: true,
      kot: { printCount: 2, printedAt: first.kot.printedAt },
    });
    expect((await api.kots.get(kot.id)).printCount).toBe(2);

    await signInAs('owner@pilot.demo');
    expect((await api.audit.list({ action: 'kot.print' })).items[0]).toMatchObject({
      entityId: order.id,
      after: { copy: false },
    });
    expect((await api.audit.list({ action: 'kot.reprint' })).items[0]).toMatchObject({
      entityId: order.id,
      after: { copy: true },
    });
    expect(await fail(api.kots.print('kot_none'))).toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('mock restaurant: open items in the kitchen (A-418)', () => {
  it('sends an open item to the station chosen for it, and keeps one without a station out', async () => {
    await signInAs('cashier@pilot.demo');
    const order = await api.orders.create({
      lines: [
        {
          id: 'ln_cake',
          openItem: { name: 'Special curry', unitPrice: 90000, stationId: 'st_01KITCHEN' },
          quantity: 1,
        },
        { id: 'ln_gift', openItem: { name: 'Gift wrap', unitPrice: 20000 }, quantity: 1 },
      ],
      adjustmentIds: [],
      status: 'OPEN',
      type: 'DINE_IN',
      tableId: 'tbl_T5',
    });
    expect(order.lines.find((l) => l.id === 'ln_cake')).toMatchObject({
      stationId: 'st_01KITCHEN',
    });
    await api.orders.sendToKitchen(order.id);
    const kots = (await api.kots.list()).filter((k) => k.orderId === order.id);
    expect(kots).toHaveLength(1);
    expect(kots[0]).toMatchObject({
      stationId: 'st_01KITCHEN',
      items: [{ lineId: 'ln_cake', productId: null, name: 'Special curry', quantity: 1 }],
    });
  });
});
