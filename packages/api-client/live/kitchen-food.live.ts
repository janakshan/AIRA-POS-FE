/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion, no-console -- live smoke harness */
/**
 * Live check of BACKEND_TICKET_KITCHEN_FOOD_STOCK parts 1–5 through the frontend's real adapter:
 * Resell + the prepared queue, Who ate it?, corrections that move stock, one sale's KOTs, Track stock.
 * Run against a test backend only (never production):
 *   LIVE_API_URL=http://localhost:3000 pnpm --filter @rbp/api-client exec vitest run -c vitest.live.config.ts live/kitchen-food.live.ts
 * Writes ../../qa/kitchen-food-results.json. Leaves no open orders behind.
 */
import { afterAll, describe, it } from 'vitest';
import type { Order, SensitiveActionCode } from '@rbp/types';
import {
  BASE,
  LOCATION,
  MANAGER_PIN,
  RUN,
  check,
  expectError,
  results,
  signIn,
  step,
  writeResults,
  type Session,
} from './harness';

const OUT = new URL('../../../qa/kitchen-food-results.json', import.meta.url).pathname;

async function approve(s: Session, action: SensitiveActionCode, pin = MANAGER_PIN) {
  const v = await s.api.identity.verifyEmployee({ pin, action });
  return {
    verificationId: v.verificationId,
    reasonCode: 'MANAGER_INSTRUCTION',
    reasonComment: `QA ${RUN}`,
  };
}

describe.skipIf(!BASE)('live: kitchen food stock', () => {
  afterAll(() => {
    writeResults(OUT);
    const failed = results.filter((r) => !r.ok);
    console.log(
      `\n${results.length - failed.length}/${results.length} steps passed` +
        failed
          .map((f) => `\n  ✗ ${f.step}: ${f.error ?? ''} ${f.code ?? ''} ${f.issues ?? ''}`)
          .join(''),
    );
  });

  it('runs', { timeout: 10 * 60_000 }, async () => {
    const owner = (await step('login owner', () => signIn('owner@pilot.demo')))!;
    check(owner, 'owner login');
    const api = owner.api;
    const open: Order[] = [];

    // A kitchen dish that keeps stock, and a second one for Track stock.
    const products = await api.catalog.locationProducts.list();
    const dishes = products.filter((p) => p.enabled && p.stationId && p.stock);
    const dish = dishes[0];
    const other = dishes[1];
    check(dish && other, `two kitchen dishes with stock (found ${dishes.length})`);
    const onHand = async (code: string) =>
      (await api.inventory.list({ search: code })).items.find((i) => i.code === code)?.onHand;
    const freeTables = async () =>
      (await api.tables.list()).filter((t: any) => !t.orders?.length).map((t) => t.id);

    const sale = async (productId: string, quantity: number) => {
      const [tableId] = await freeTables();
      check(tableId, 'a free table');
      const order = await api.orders.create({
        type: 'DINE_IN',
        tableId,
        lines: [{ productId, quantity }],
        adjustmentIds: [],
        status: 'OPEN',
      });
      open.push(order);
      return order;
    };
    const lineOf = (o: Order, productId: string) => o.lines.find((l) => l.productId === productId)!;

    // ── 1. Resell: the next sale of the dish takes it instead of the kitchen ──
    const first = await step('resell: sale A sent to the kitchen', async () => {
      const o = await sale(dish!.productId, 2);
      const r = await api.orders.sendToKitchen(o.id);
      check(r.kots.length > 0, 'a KOT');
      return r.order;
    });
    if (first) {
      await step('resell: remove 1 as Resell', async () =>
        api.orders.cancelItem(first.id, lineOf(first, dish!.productId).id, {
          quantity: 1,
          disposition: 'RESALE',
          verification: await approve(owner, 'pos.item.quantity.decrease'),
        }),
      );
      const queued = await step('resell: it waits in the prepared queue', async () => {
        const items = await api.preparedItems.list({ status: 'AVAILABLE' });
        const item = items.find((p) => p.source.orderId === first.id);
        check(item, `queue has the item from ${first.number}`);
        check(item.remaining === 1 && item.productId === dish!.productId, JSON.stringify(item));
        return item;
      });
      const second = await step('resell: sale B takes it, the kitchen gets nothing', async () => {
        const o = await sale(dish!.productId, 1);
        const r = await api.orders.sendToKitchen(o.id);
        check(
          r.fromPrepared?.some((x) => x.preparedItemId === queued?.id && x.quantity === 1),
          `fromPrepared=${JSON.stringify(r.fromPrepared)}`,
        );
        const toKitchen = r.kots
          .flatMap((k) => k.items)
          .filter((i) => i.productId === dish!.productId);
        check(toKitchen.length === 0, `kitchen got ${JSON.stringify(toKitchen)}`);
        return r;
      });
      await step('resell: the prepared item is used by sale B', async () => {
        const item = (await api.preparedItems.list({})).find((p) => p.id === queued?.id);
        check(item?.status === 'USED' && item.remaining === 0, `status=${item?.status}`);
        check(
          item.uses.some((u) => u.orderId === second?.order.id),
          `uses=${JSON.stringify(item.uses)}`,
        );
        return item;
      });

      // ── 5. One sale's tickets; 1. a resold item can't be changed ──
      const kots = await step("kots: one sale's tickets only (orderId)", async () => {
        const list = await api.kots.list({ orderId: first.id });
        check(list.length >= 2, `SEND + CANCEL, got ${list.length}`);
        check(
          list.every((k) => k.orderId === first.id),
          'all of sale A',
        );
        return list;
      });
      const cancelKot = kots?.find((k) => k.kind === 'CANCEL');
      if (cancelKot) {
        await expectError('correction: resold food → PREPARED_ITEM_USED', 'CONFLICT', () =>
          api.kots.setDisposition(cancelKot.id, cancelKot.items[0]!.id, { disposition: 'WASTAGE' }),
        );
        await step('correction: the 409 keeps its reason (worded in the UI)', async () => {
          try {
            await api.kots.setDisposition(cancelKot.id, cancelKot.items[0]!.id, {
              disposition: 'WASTAGE',
            });
          } catch (e: any) {
            check(
              e.details?.reason === 'PREPARED_ITEM_USED',
              `details=${JSON.stringify(e.details)}`,
            );
            return { reason: e.details.reason };
          }
          throw new Error('expected a 409');
        });
      }
    }

    // ── 2. Who ate it? ──
    const employees = await api.employees.list(LOCATION);
    const approver = await api.identity.verifyEmployee({
      pin: MANAGER_PIN,
      action: 'pos.order.cancel',
    });
    const eater = employees.find((e) => e.id !== approver.employee?.id);
    check(eater, 'an employee other than the approver');
    await step('who ate it: cancel a sent sale as Staff meal for another employee', async () => {
      const o = await sale(dish!.productId, 1);
      await api.orders.sendToKitchen(o.id);
      const before = await onHand(dish!.code);
      await api.orders.cancel(o.id, {
        verification: await approve(owner, 'pos.order.cancel'),
        disposition: 'STAFF_MEAL',
        staffMealEmployeeId: eater!.id,
      });
      open.splice(open.indexOf(o), 1);
      const meals = await api.staff.meals.list({});
      const meal = meals.find((m) => m.employeeId === eater!.id && m.source === 'POS');
      check(meal, `a POS staff meal for ${eater!.fullName}`);
      check(
        meal.lines.some((l) => l.productId === dish!.productId && l.quantity === 1),
        'its line',
      );
      const after = await onHand(dish!.code);
      check(after === (before ?? 0) - 1, `stock ${before} → ${after}`);
      const moves = (await api.stockMovements.list({ productId: dish!.productId })).items.filter(
        (m) => m.type === 'STAFF_MEAL' && m.reference.id === meal.id,
      );
      check(moves.length === 1, `${moves.length} STAFF_MEAL movements for the meal`);
      return meal;
    });

    // ── 1. Corrections move stock and are audited ──
    await step(
      'correction: Not prepared → Wastage → Not prepared, stock back where it was',
      async () => {
        const o = await sale(dish!.productId, 1);
        const sent = (await api.orders.sendToKitchen(o.id)).order;
        await api.orders.cancelItem(o.id, lineOf(sent, dish!.productId).id, {
          quantity: 1,
          disposition: 'NOT_PREPARED',
          verification: await approve(owner, 'pos.item.remove'),
        });
        const start = await onHand(dish!.code);
        const kot = (await api.kots.list({ orderId: o.id })).find((k) => k.kind === 'CANCEL')!;
        check(kot, 'a CANCEL ticket');
        const item = kot.items[0]!;
        await api.kots.setDisposition(kot.id, item.id, { disposition: 'WASTAGE' });
        const wasted = await onHand(dish!.code);
        await api.kots.setDisposition(kot.id, item.id, { disposition: 'NOT_PREPARED' });
        const end = await onHand(dish!.code);
        check(wasted === (start ?? 0) - 1, `Wastage: ${start} → ${wasted}`);
        check(end === start, `back: ${start} → ${end}`);
        const audit = await api.audit.list({ action: 'kot.item.disposition', entityId: o.id });
        check(audit.items.length >= 2, `${audit.items.length} audit entries`);
        return { start, wasted, end, audit: audit.items.length };
      },
    );

    // ── 3. Track stock ──
    await step('track stock: off → left out of stock, a sale moves nothing', async () => {
      const saved = await api.catalog.products.update(other!.productId, { trackStock: false });
      check(saved.trackStock === false, `trackStock=${saved.trackStock}`);
      try {
        const listed = (await api.inventory.list({ search: other!.code })).items.some(
          (i) => i.code === other!.code,
        );
        check(!listed, 'still on the stock list');
        const tile = (await api.catalog.locationProducts.list()).find(
          (p) => p.productId === other!.productId,
        );
        check(tile?.stock === null, `till stock=${JSON.stringify(tile?.stock)}`);
        const moves = async () =>
          (await api.stockMovements.list({ productId: other!.productId, pageSize: 200 })).total;
        const before = await moves();
        const o = await api.orders.create({
          type: 'RETAIL',
          lines: [{ productId: other!.productId, quantity: 1 }],
          adjustmentIds: [],
          status: 'OPEN',
        });
        await api.orders.pay(o.id, { method: 'CARD' });
        const after = await moves();
        check(after === before, `movements ${before} → ${after}`);
        return { before, after };
      } finally {
        await api.catalog.products.update(other!.productId, { trackStock: true });
      }
    });

    // Leave no open orders: cancel what is left (nothing was cooked).
    for (const o of open) {
      await step(`cleanup: cancel ${o.number}`, async () =>
        api.orders.cancel(o.id, {
          verification: await approve(owner, 'pos.order.cancel'),
          disposition: 'NOT_PREPARED',
        }),
      );
    }
  });
});
