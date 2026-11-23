/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion, no-console -- live smoke harness */
/**
 * Live smoke of every Phase-1 endpoint through the frontend's own real-API mappers.
 * Run: LIVE_API_URL=http://host:8080 pnpm --filter @rbp/api-client test:live
 * Writes ../../qa/live-results.json. Creates QA-<run>-* records on the target server.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { SensitiveActionCode } from '@rbp/types';
import {
  BASE,
  DEVICE,
  CASHIER_PIN,
  LOCATION,
  MANAGER_PIN,
  QA,
  RUN,
  Skip,
  check,
  expectError,
  results,
  signIn,
  step,
  writeResults,
  type Session,
} from './harness';

const OUT = new URL('../../../qa/live-results.json', import.meta.url).pathname;
const today = new Date().toISOString().slice(0, 10);
const monthAgo = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
const LKR = (amount: number) => ({ amount, currency: 'LKR' as const });

async function approve(s: Session, action: SensitiveActionCode, pin = MANAGER_PIN) {
  const v = await s.api.identity.verifyEmployee({ pin, action });
  return {
    verificationId: v.verificationId,
    reasonCode: 'MANAGER_INSTRUCTION',
    reasonComment: `QA ${RUN}`,
  };
}

describe.skipIf(!BASE)('live API', () => {
  afterAll(() => writeResults(OUT));

  it('runs every flow', { timeout: 15 * 60_000 }, async () => {
    // ── 1. Auth & identity ────────────────────────────────────────────────
    const owner = (await step('auth: owner login + me', () => signIn('owner@pilot.demo')))!;
    check(owner, 'owner login is required for the rest of the suite');
    const api = owner.api;

    await step('auth: /me has current location', async () => {
      check(
        owner.me.currentLocation?.id === LOCATION,
        `currentLocation=${owner.me.currentLocation?.id}`,
      );
      check(owner.me.permissions.length > 10, 'permissions mapped');
      return owner.me;
    });
    await expectError(
      'auth: wrong password → error',
      ['INVALID_CREDENTIALS', 'UNAUTHENTICATED'],
      () => api.auth.login({ email: 'owner@pilot.demo', password: 'wrong-pass' }),
    );
    // login() above replaced the remembered /me; restore it
    await step('identity: me (again)', () => api.identity.me());
    await step('auth: refresh with cookie', async () => {
      check(owner.getCookie(), 'refresh cookie captured from login');
      const r = await api.auth.refresh();
      check(r.accessToken, 'new access token');
      owner.state.accessToken = r.accessToken;
      return { ok: true };
    });
    await step('identity: locations', () => api.identity.locations());
    await step('identity: devices', () => api.identity.devices(LOCATION));
    await step('identity: employees', () => api.employees.list(LOCATION));
    await step('identity: reasons (all)', () => api.reasons.list());
    await step('identity: reasons (pos.order.void)', () => api.reasons.list('pos.order.void'));
    await step('identity: verify PIN (manager)', () =>
      api.identity.verifyEmployee({ pin: MANAGER_PIN, action: 'pos.invoice.void' }),
    );
    await expectError(
      'identity: wrong PIN rejected',
      [
        'INVALID_PIN',
        'PIN_INVALID',
        'VERIFICATION_FAILED',
        'UNAUTHENTICATED',
        'FORBIDDEN',
        'PIN_LOCKED',
      ],
      () => api.identity.verifyEmployee({ pin: '9898', action: 'pos.invoice.void' }),
    );
    await expectError('identity: cashier PIN cannot approve void', 'EMPLOYEE_NOT_AUTHORIZED', () =>
      api.identity.verifyEmployee({ pin: CASHIER_PIN, action: 'pos.invoice.void' }),
    );
    await step('identity: save preferences (classic)', async () => {
      const me = await api.identity.savePreferences({ uiMode: 'classic' });
      check(
        (me as any).tenantUser?.uiMode === 'classic',
        `uiMode=${(me as any).tenantUser?.uiMode}`,
      );
      return me;
    });
    await step('identity: save preferences (reset)', () =>
      api.identity.savePreferences({ uiMode: null }),
    );
    await step('audit: list', () => api.audit.list({ page: 1, pageSize: 20 }));

    // ── 2. Catalog ─────────────────────────────────────────────────────────
    const cats = await step('catalog: categories list', () =>
      api.catalog.categories.list({ pageSize: 100 }),
    );
    await step('catalog: categories tree', () => api.catalog.categories.tree({}));
    const prods = await step('catalog: products list', () =>
      api.catalog.products.list({ pageSize: 100 }),
    );
    await step('catalog: products search', () =>
      api.catalog.products.list({ search: 'a', pageSize: 10 }),
    );
    const sellable = (prods?.items ?? []).filter((p: any) => p.isActive !== false);
    const p1 = sellable[0];
    const p2 = sellable[1] ?? sellable[0];
    if (p1) await step('catalog: product get', () => api.catalog.products.get(p1.id));
    const cat = await step('catalog: category create', () =>
      api.catalog.categories.create({ code: QA('C'), name: QA('Category'), color: '#3366ff' }),
    );
    if (cat) {
      await step('catalog: category update', () =>
        api.catalog.categories.update(cat.id, { name: QA('Category 2'), color: '#22aa66' } as any),
      );
    }
    const newProd = await step('catalog: product create', async () => {
      const categoryId = cat?.id ?? cats?.items[0]?.id;
      check(categoryId, 'a category');
      return api.catalog.products.create({
        categoryId,
        code: QA('P'),
        name: QA('Product'),
        basePrice: LKR(12500),
        taxMode: 'INCLUSIVE' as any,
        showOnQuickPad: true,
      });
    });
    if (newProd) {
      await step('catalog: product update', () =>
        api.catalog.products.update(newProd.id, {
          name: QA('Product 2'),
          basePrice: LKR(13000),
        } as any),
      );
      await step('catalog: location product update', () =>
        api.catalog.locationProducts.update(newProd.id, LOCATION, {
          enabled: true,
          isAvailable: true,
        }),
      );
    }
    await step('catalog: location products list', () =>
      api.catalog.locationProducts.list({ locationId: LOCATION, pageSize: 50 } as any),
    );
    const pad = await step('catalog: quick pad get', () =>
      api.catalog.quickPad.get(LOCATION, null),
    );
    if (pad) {
      await step('catalog: quick pad save (unchanged)', () =>
        api.catalog.quickPad.update(LOCATION, {
          categoryOrder: pad.categoryOrder,
          categoryColors: pad.categoryColors,
          productOrder: pad.productOrder,
        }),
      );
    }
    const stations = await step('catalog: kitchen stations', () =>
      api.catalog.kitchenStations.list(LOCATION),
    );

    // ── 3. POS config ──────────────────────────────────────────────────────
    await step('pos: settings', () => api.pos.settings());
    await step('pos: payment methods', () => api.pos.paymentMethods());
    await step('pos: charge types', () => api.pos.chargeTypes());
    await step('pos: promotions', () => api.pos.promotions());
    await step('pos: open drawer', async () =>
      api.pos.openDrawer({ verification: await approve(owner, 'pos.drawer.open') }),
    );

    // ── 4. Retail sale lifecycle ──────────────────────────────────────────
    check(p1, 'at least one product to sell');
    const sale = await step('orders: create retail (OPEN)', () =>
      api.orders.create({
        type: 'RETAIL',
        lines: [{ productId: p1.id, quantity: 2 }],
        adjustmentIds: [],
        status: 'OPEN',
      }),
    );
    if (sale) {
      await step('orders: totals are consistent', async () => {
        const o = await api.orders.get(sale.id);
        check(o.lines.length === 1, `lines=${o.lines.length}`);
        check(o.lines[0]!.quantity === 2, `qty=${o.lines[0]!.quantity}`);
        check((o as any).totals?.total?.amount > 0 || (o as any).total?.amount > 0, 'total > 0');
        return o;
      });
      await step('orders: update lines (qty 3)', () =>
        api.orders.updateLines(sale.id, {
          lines: [{ productId: p1.id, quantity: 3 }],
          adjustmentIds: [],
        }),
      );
      await step('orders: hold via updateLines', () =>
        api.orders.updateLines(sale.id, {
          lines: [{ productId: p1.id, quantity: 3 }],
          adjustmentIds: [],
          status: 'HELD',
          holdLabel: QA('hold'),
        }),
      );
      await step('orders: resume', () => api.orders.resume(sale.id));
      await step('orders: cancel 1 item (PIN)', async () => {
        const o = await api.orders.get(sale.id);
        return api.orders.cancelItem(sale.id, o.lines[0]!.id, {
          quantity: 1,
          verification: await approve(owner, 'pos.item.quantity.decrease'),
        });
      });
      await step('orders: print bill (open order)', () => api.orders.print(sale.id));
      await step('orders: pay part cash', async () => {
        const o = await api.orders.pay(sale.id, { method: 'CASH', tendered: LKR(100) });
        check(
          o.status !== 'PAID' && o.status !== 'COMPLETED',
          `status after part pay = ${o.status}`,
        );
        return o;
      });
      const paid = await step('orders: pay remainder card', async () => {
        const o = await api.orders.pay(sale.id, { method: 'CARD' });
        check(['PAID', 'COMPLETED'].includes(o.status), `status after full pay = ${o.status}`);
        return o;
      });
      await step('orders: receipt matches order total', async () => {
        const [r, o] = await Promise.all([api.orders.receipt(sale.id), api.orders.get(sale.id)]);
        const rt = (r as any).totals?.total?.amount ?? (r as any).total?.amount;
        const ot = (o as any).totals?.total?.amount ?? (o as any).total?.amount;
        check(rt === ot, `receipt ${rt} vs order ${ot}`);
        return r;
      });
      await step('orders: print receipt', () => api.orders.print(sale.id));
      await step('orders: reprint shows REPRINT', async () => {
        const r = await api.orders.print(sale.id);
        check(r.copy === 'REPRINT', `copy=${r.copy}`);
        return r;
      });
      if (paid) {
        await step('orders: return 1 (CASH refund)', async () => {
          const o = await api.orders.get(sale.id);
          return api.orders.createReturn(sale.id, {
            lines: [{ lineId: o.lines[0]!.id, quantity: 1 }],
            refundMethod: 'CASH',
            restock: true,
            verification: await approve(owner, 'pos.return'),
          });
        });
        await step('orders: void paid order', async () =>
          api.orders.void(sale.id, { verification: await approve(owner, 'pos.invoice.void') }),
        );
      }
    }
    await step('orders: cash overpay gives change', async () => {
      const o = await api.orders.create({
        type: 'RETAIL',
        lines: [{ productId: p2.id, quantity: 1 }],
        adjustmentIds: [],
        status: 'OPEN',
      });
      const r = await api.orders.pay(o.id, { method: 'CASH', tendered: LKR(10_000_000) });
      check(['PAID', 'COMPLETED'].includes(r.status), `status=${r.status}`);
      return r;
    });
    await step('orders: bank transfer with reference', async () => {
      const o = await api.orders.create({
        type: 'RETAIL',
        lines: [{ productId: p2.id, quantity: 1 }],
        adjustmentIds: [],
        status: 'OPEN',
      });
      return api.orders.pay(o.id, { method: 'BANK_TRANSFER' as any, reference: QA('ref') });
    });
    await step('orders: create HELD then cancel order (PIN)', async () => {
      const o = await api.orders.create({
        type: 'RETAIL',
        lines: [{ productId: p1.id, quantity: 1 }],
        adjustmentIds: [],
        status: 'HELD',
        holdLabel: QA('held'),
      });
      check(o.status === 'HELD', `status=${o.status}`);
      return api.orders.cancel(o.id, { verification: await approve(owner, 'pos.order.cancel') });
    });
    await step('orders: list', () => api.orders.list({ page: 1, pageSize: 20 }));
    await step('orders: list HELD', () => api.orders.list({ status: 'HELD' as any }));
    await step('orders: list search', () => api.orders.list({ search: 'MAIN' }));
    await step('orders: list date range', () =>
      api.orders.list({ from: monthAgo, to: today } as any),
    );
    await expectError('orders: get unknown → NOT_FOUND', 'NOT_FOUND', () =>
      api.orders.get('ord_does_not_exist'),
    );
    await expectError(
      'orders: empty lines → validation',
      ['VALIDATION_FAILED', 'VALIDATION_ERROR', 'BAD_REQUEST'],
      () => api.orders.create({ type: 'RETAIL', lines: [], adjustmentIds: [], status: 'OPEN' }),
    );

    // ── 5. Restaurant: tables, KOT ────────────────────────────────────────
    const kotProduct = sellable.find((x: any) => /KOTTU|RICE|GRILL/.test(x.code ?? x.id)) ?? p1;
    await step('catalog: route product to kitchen station', async () => {
      check(stations?.[0], 'a kitchen station');
      const lp = await api.catalog.locationProducts.update(kotProduct.id, LOCATION, {
        stationId: stations![0]!.id,
      });
      check((lp as any).stationId === stations![0]!.id, `stationId=${(lp as any).stationId}`);
      return lp;
    });
    const tables = await step('tables: list', () => api.tables.list());
    const free = (tables ?? []).filter((t: any) => !t.orders?.length);
    const dine = await step('orders: create dine-in', async () => {
      check(free[0], 'a free table');
      return api.orders.create({
        type: 'DINE_IN',
        tableId: free[0].id,
        lines: [
          { productId: kotProduct.id, quantity: 2 },
          { productId: p2.id, quantity: 1 },
        ],
        adjustmentIds: [],
        status: 'OPEN',
      });
    });
    if (dine) {
      await step('orders: open a table order (resume OPEN)', async () => {
        const o = await api.orders.resume(dine.id);
        check(o.status === 'OPEN', `status=${o.status}`);
        return o;
      });
      await step('tables: summary counts items', async () => {
        const t = (await api.tables.list()).find((x: any) => x.id === free[0].id) as any;
        check(t?.orders?.[0]?.itemCount > 0, `itemCount=${t?.orders?.[0]?.itemCount}`);
        check(t?.orders?.[0]?.unsent > 0, `unsent=${t?.orders?.[0]?.unsent}`);
        return t;
      });
      const sent = await step('orders: send to kitchen', async () => {
        const r = await api.orders.sendToKitchen(dine.id);
        check(r.kots.length > 0, 'send-to-kitchen returned no KOT');
        return r;
      });
      await step('tables: transfer table (PIN)', async () => {
        check(free[1], 'a second free table');
        return api.tables.transfer(free[0].id, {
          toTableId: free[1].id,
          orderId: dine.id,
          verification: await approve(owner, 'restaurant.table.transfer'),
        });
      });
      const kotList = await step('kots: list', () => api.kots.list({}));
      await step('kots: list incl. completed', () =>
        api.kots.list({ includeCompleted: true } as any),
      );
      if (stations?.[0])
        await step('kots: list by station', () =>
          api.kots.list({ stationId: stations[0].id } as any),
        );
      const kot = sent?.kots?.[0] ?? kotList?.find((k: any) => k.orderId === dine.id);
      if (kot) {
        await step('kots: get', () => api.kots.get(kot.id));
        await step('kots: start', () => api.kots.start(kot.id));
        await step('kots: ready', () => api.kots.ready(kot.id));
        await step('kots: complete', () => api.kots.complete(kot.id));
      } else {
        await step('kots: a KOT exists for the dine-in order', async () => {
          throw new Error('no KOT returned or listed');
        });
      }
      await step('orders: cancel sent item needs disposition', async () => {
        const o = await api.orders.get(dine.id);
        const ln = o.lines.find((l) => l.productId === kotProduct.id)!;
        return api.orders.cancelItem(dine.id, ln.id, {
          quantity: 1,
          disposition: 'WASTE' as any,
          verification: await approve(owner, 'pos.item.remove'),
        });
      });
      await step('orders: bill (table)', () => api.orders.bill(dine.id));
      await step('orders: pay dine-in', () => api.orders.pay(dine.id, { method: 'CARD' }));
      await step('orders: release table', () => api.orders.release(dine.id));
    }

    // ── 6. Customers ──────────────────────────────────────────────────────
    await step('customers: list', () => api.customers.list({ page: 1, pageSize: 20 }));
    await step('customers: search', () => api.customers.list({ search: 'a' }));
    const phone = `+9477${String(Date.now()).slice(-7)}`;
    const cust = await step('customers: create', () =>
      api.customers.create({ name: QA('Customer'), phone, address: '1 QA Street' }),
    );
    if (cust) {
      await step('customers: update', () =>
        api.customers.update(cust.id, { notes: QA('note'), deliveryAddress: '2 QA Road' }),
      );
      await step('customers: get', () => api.customers.get(cust.id));
      const bal = async () =>
        Number(
          ((await api.customers.get(cust.id)) as any).outstanding?.amount ??
            ((await api.customers.get(cust.id)) as any).balance?.amount ??
            NaN,
        );
      const bal0 = await bal();
      await step('customers: credit sale', async () => {
        const o = await api.orders.create({
          type: 'RETAIL',
          customerId: cust.id,
          lines: [{ productId: p1.id, quantity: 1 }],
          adjustmentIds: [],
          status: 'OPEN',
        });
        return api.orders.pay(o.id, { method: 'CREDIT' as any });
      });
      await step('customers: orders', () => api.customers.orders(cust.id, {}));
      await step('customers: ledger', () => api.customers.ledger(cust.id));
      await step('customers: receive payment', () =>
        api.customers.receivePayment(cust.id, {
          amount: LKR(100),
          method: 'CASH' as any,
          note: QA('pay'),
        }),
      );
      await step('customers: balance = credit sale − payment', async () => {
        const d = await api.customers.get(cust.id);
        const credit = (await api.customers.orders(cust.id, {})).items.reduce(
          (t: number, o: any) => t + (o.total?.amount ?? o.totals?.total?.amount ?? 0),
          0,
        );
        const now = await bal();
        check(now - bal0 === credit - 100, `balance ${bal0} → ${now}, credit ${credit}, paid 100`);
        return d;
      });
    }
    await expectError(
      'customers: duplicate phone rejected',
      ['CONFLICT', 'DUPLICATE', 'PHONE_EXISTS', 'CUSTOMER_PHONE_EXISTS', 'VALIDATION_FAILED'],
      () => api.customers.create({ name: QA('Dup'), phone }),
    );

    // ── 7. Delivery ───────────────────────────────────────────────────────
    const riders = await step('delivery: riders', () => api.deliveries.riders());
    await step('delivery: list', () => api.deliveries.list({}));
    const del = await step('orders: create delivery', () =>
      api.orders.create({
        type: 'DELIVERY',
        customerId: cust?.id ?? null,
        delivery: { address: '3 QA Lane', phone: phone, instructions: 'Gate 2' },
        lines: [{ productId: p1.id, quantity: 1 }],
        adjustmentIds: [],
        status: 'OPEN',
      }),
    );
    if (del) {
      await step('delivery: get', () => api.deliveries.get(del.id));
      await step('delivery: assign rider', async () => {
        check(riders?.[0], 'a rider');
        return api.orders.deliveryAssign(del.id, { riderId: riders![0]!.id } as any);
      });
      await step('delivery: status OUT_FOR_DELIVERY', () =>
        api.orders.deliveryStatus(del.id, { status: 'OUT_FOR_DELIVERY' as any }),
      );
      await step('delivery: DELIVERED with cash collect', () =>
        api.orders.deliveryStatus(del.id, {
          status: 'DELIVERED' as any,
          payment: { method: 'CASH', tendered: LKR(10_000_000) },
        }),
      );
    }

    // ── 8. Inventory ──────────────────────────────────────────────────────
    const inv = await step('inventory: list', () =>
      api.inventory.list({ locationId: LOCATION, pageSize: 50 } as any),
    );
    await step('inventory: list low filter', () =>
      api.inventory.list({ locationId: LOCATION, status: 'LOW' } as any),
    );
    await step('inventory: low stock', () => api.inventory.lowStock());
    const invItem = (inv as any)?.items?.[0];
    if (invItem) {
      const pid = invItem.productId ?? invItem.id;
      await step('inventory: get item', () => api.inventory.get(pid));
      await step('inventory: set min stock', () =>
        api.inventory.setMinStock(pid, LOCATION, { minStock: 5 }),
      );
      await step('inventory: adjustment create (PIN) moves stock +3', async () => {
        const before = (await api.inventory.get(pid)) as any;
        const lv = (x: any) =>
          Number(
            (x.levels ?? x.locations ?? []).find((l: any) => l.locationId === LOCATION)?.onHand ??
              x.onHand ??
              NaN,
          );
        const adj = await api.stockAdjustments.create({
          locationId: LOCATION,
          productId: pid,
          kind: 'ADD' as any,
          quantity: 3,
          note: QA('adj'),
          verification: await approve(owner, 'inventory.adjust'),
        });
        const after = (await api.inventory.get(pid)) as any;
        check(lv(after) - lv(before) === 3, `onHand ${lv(before)} → ${lv(after)}`);
        return adj;
      });
    }
    await step('inventory: movements', () =>
      api.stockMovements.list({ locationId: LOCATION } as any),
    );
    await step('inventory: adjustments list', () => api.stockAdjustments.list({}));

    // ── 9. Staff ──────────────────────────────────────────────────────────
    const emps = await step('staff: employees', () => api.staff.employees.list({}));
    if (emps?.[0]) await step('staff: employee get', () => api.staff.employees.get(emps[0]!.id));
    const emp = await step('staff: employee create', () =>
      api.staff.employees.create({
        fullName: QA('Employee'),
        jobTitle: 'QA',
        locationIds: [LOCATION],
        pin: String(4000 + Math.floor(Math.random() * 5999)),
        monthlyFoodAllowance: 500000,
      }),
    );
    if (emp) {
      await step('staff: employee update', () =>
        api.staff.employees.update(emp.id, {
          fullName: QA('Employee 2'),
          jobTitle: 'QA2',
          locationIds: [LOCATION],
          monthlyFoodAllowance: 600000,
        }),
      );
    }
    await step('staff: cash shifts list', () => api.staff.cashShifts.list(LOCATION));
    let shift = await step('staff: current shift', () => api.staff.cashShifts.current());
    if (!shift) {
      shift = await step('staff: open shift', () =>
        api.staff.cashShifts.open({ pin: MANAGER_PIN, openingFloat: 500000 }),
      );
    }
    if (shift) {
      await step('staff: shift cash-in', () =>
        api.staff.cashShifts.event(shift!.id, { type: 'CASH_IN', amount: 10000, note: QA('in') }),
      );
      await step('staff: shift cash-out', () =>
        api.staff.cashShifts.event(shift!.id, { type: 'CASH_OUT', amount: 5000, note: QA('out') }),
      );
      await step('staff: close shift', () =>
        api.staff.cashShifts.close(shift!.id, {
          pin: MANAGER_PIN,
          countedCash: 505000,
          note: QA('close'),
        }),
      );
      await step('staff: reopen shift for UI tests', () =>
        api.staff.cashShifts.open({ pin: MANAGER_PIN, openingFloat: 500000 }),
      );
    }
    await step('staff: meals list', () => api.staff.meals.list({}));
    const meal = await step('staff: meal create (PIN)', async () => {
      check(emps?.[0], 'an employee');
      return api.staff.meals.create({
        employeeId: emps![0]!.id,
        lines: [{ productId: p1.id, quantity: 1 }],
        source: 'POS',
        verification: await approve(owner, 'staff.meal'),
      });
    });
    if (meal) {
      await step('staff: meal void (PIN)', async () =>
        api.staff.meals.void(meal.id, { verification: await approve(owner, 'staff.meal.void') }),
      );
    }

    // ── 10. Reports & dashboard ───────────────────────────────────────────
    const range = { from: monthAgo, to: today };
    await step('dashboard: summary', () => api.dashboard.summary());
    await step('dashboard: locations', () => api.dashboard.locations());
    await step('reports: sales', () => api.reports.sales(range as any));
    await step('reports: sales (location)', () =>
      api.reports.sales({ ...range, locationId: LOCATION } as any),
    );
    await step('reports: products', () => api.reports.products(range as any));
    await step('reports: locations', () => api.reports.locations(range as any));
    await step('reports: stock', () => api.reports.stock({ locationId: LOCATION } as any));
    await step('reports: voids', () => api.reports.voids(range as any));

    // ── 11. Settings ──────────────────────────────────────────────────────
    const biz = await step('settings: business get', () => api.settings.business.get());
    if (biz)
      await step('settings: business save (unchanged)', () =>
        api.settings.business.save(biz as any),
      );
    await step('settings: features', () => api.settings.features.get());
    const locs = await step('settings: locations list', () => api.settings.locations.list());
    const myLoc = locs?.find((l: any) => l.id === LOCATION);
    if (myLoc)
      await step('settings: location update (unchanged)', () =>
        api.settings.locations.update(myLoc.id, myLoc as any),
      );
    await step('settings: location create', async () => {
      check(myLoc, 'template location');
      return api.settings.locations.create({
        ...(myLoc as any),
        id: undefined,
        code: `QA_${RUN.replace(/[^A-Z]/g, 'X')}`,
        name: QA('Location'),
        isActive: false,
      });
    });
    const devs = await step('settings: devices list', () => api.settings.devices.list());
    const dev = await step('settings: device create', () =>
      api.settings.devices.create({
        name: QA('Device'),
        type: 'POS_TERMINAL' as any,
        locationId: LOCATION,
      }),
    );
    if (dev)
      await step('settings: device update', () =>
        api.settings.devices.update(dev.id, {
          name: QA('Device 2'),
          type: 'POS_TERMINAL' as any,
          locationId: LOCATION,
          isActive: false,
        }),
      );
    void devs;
    const pays = await step('settings: payments get', () => api.settings.payments.get());
    if (pays)
      await step('settings: payments save (unchanged)', () =>
        api.settings.payments.save({ methods: pays as any }),
      );
    await step('settings: printers get', () => api.settings.printers.get(LOCATION));
    if (stations?.[0]) {
      const s0: any = stations[0];
      await step('settings: station update (unchanged)', () =>
        api.settings.stations.update(s0.id, {
          locationId: LOCATION,
          code: s0.code,
          name: s0.name,
          printerName: s0.printerName ?? s0.printer ?? 'Kitchen',
        }),
      );
    }
    await step('settings: station create', () =>
      api.settings.stations.create({
        locationId: LOCATION,
        code: QA('S').slice(-8),
        name: QA('Station'),
        printerName: 'QA Printer',
      }),
    );
    await step('settings: languages get', () => api.settings.languages.get());
    const roles = await step('settings: roles list', () => api.settings.roles.list());
    await step('settings: role create (name with digits)', () =>
      api.settings.roles.create({
        name: `Cashier 2 ${RUN}`,
        permissions: ['pos.sale.create'] as any,
      }),
    );
    const role = await step('settings: role create', () =>
      api.settings.roles.create({
        name: `QA Role ${RUN.replace(/[^A-Z]/g, 'X')}`,
        permissions: ['pos.sale.create', 'pos.sale.view'] as any,
      }),
    );
    if (role)
      await step('settings: role update', () =>
        api.settings.roles.update(role.id, {
          name: QA('Role 2'),
          permissions: ['pos.sale.create', 'pos.sale.view', 'customer.view'] as any,
        }),
      );
    await step('settings: users list', () => api.settings.users.list({}));
    const user = await step('settings: user create', async () => {
      const roleId = role?.id ?? roles?.find((r: any) => r.code === 'CASHIER')?.id;
      check(roleId, 'a role');
      return api.settings.users.create({
        email: `qa-${RUN.toLowerCase()}@pilot.demo`,
        displayName: QA('User'),
        roleIds: [roleId],
        locationIds: [LOCATION],
        password: 'demo12345',
      });
    });
    if (user) {
      await step('settings: user update', () =>
        api.settings.users.update(user.id, {
          email: user.email,
          displayName: QA('User 2'),
          roleIds: user.roleIds ?? (user as any).roles?.map((r: any) => r.id),
          locationIds: [LOCATION],
        } as any),
      );
      await step('settings: new user can sign in', () =>
        signIn(user.email, LOCATION, DEVICE, 'demo12345').then((s) => s.me),
      );
    }

    // ── 12. Role-based access ─────────────────────────────────────────────
    for (const who of ['manager', 'cashier', 'waiter', 'kitchen', 'rider']) {
      const s = await step(`roles: ${who} login + me`, () => signIn(`${who}@pilot.demo`));
      if (!s) continue;
      if (who === 'cashier') {
        await step('roles: cashier can sell', async () => {
          const o = await s.api.orders.create({
            type: 'RETAIL',
            lines: [{ productId: p1.id, quantity: 1 }],
            adjustmentIds: [],
            status: 'OPEN',
          });
          return s.api.orders.pay(o.id, { method: 'CASH', tendered: LKR(10_000_000) });
        });
        await expectError(
          'roles: cashier denied sales report',
          ['FORBIDDEN', 'PERMISSION_DENIED', 'INSUFFICIENT_PERMISSION'],
          () => s.api.reports.sales({ from: monthAgo, to: today } as any),
        );
        await expectError(
          'roles: cashier denied settings users',
          ['FORBIDDEN', 'PERMISSION_DENIED', 'INSUFFICIENT_PERMISSION'],
          () => s.api.settings.users.list({}),
        );
      }
      if (who === 'kitchen') {
        await step('roles: kitchen sees KOTs', () => s.api.kots.list({}));
        await expectError(
          'roles: kitchen denied orders create',
          ['FORBIDDEN', 'PERMISSION_DENIED', 'INSUFFICIENT_PERMISSION'],
          () =>
            s.api.orders.create({
              type: 'RETAIL',
              lines: [{ productId: p1.id, quantity: 1 }],
              adjustmentIds: [],
              status: 'OPEN',
            }),
        );
      }
      if (who === 'waiter') await step('roles: waiter sees tables', () => s.api.tables.list());
      if (who === 'rider')
        await step('roles: rider sees deliveries', () => s.api.deliveries.list({}));
      if (who === 'manager')
        await step('roles: manager sees dashboard', () => s.api.dashboard.summary());
    }

    // ── 13. Session end ───────────────────────────────────────────────────
    await step('auth: logout', () => api.auth.logout().then(() => ({ ok: true })));
    await expectError(
      'auth: refresh after logout fails',
      ['UNAUTHENTICATED', 'INVALID_REFRESH_TOKEN', 'REFRESH_TOKEN_INVALID'],
      () => api.auth.refresh(),
    );

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length} steps, ${failed.length} failed`);
    for (const f of failed)
      console.log(`  ✗ ${f.step}: ${f.code ?? ''} ${f.error ?? ''} ${f.issues?.join('; ') ?? ''}`);
    expect(results.length).toBeGreaterThan(0);
    void Skip;
  });
});
