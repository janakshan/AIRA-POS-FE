/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion, no-console -- live smoke harness */
/**
 * Live check of the backend changes of 2026-12-03 (FRONTEND_GUIDE_2026-12-03 §4) through the
 * frontend's own client and real adapter: Idempotency-Key replay and double tap, PAYMENT_EXCEEDS_DUE,
 * paid / due / change, the cash shift view and its cap, stock at sale, INSUFFICIENT_STOCK, KOT prints
 * (also by a Cashier). Local backend only (never production):
 *   LIVE_API_URL=http://localhost:3000 pnpm --filter @rbp/api-client exec vitest run -c vitest.live.config.ts live/guide-2026-12-03.live.ts
 * Every order it makes is paid, so nothing stays open. A shift it had to open is closed again.
 */
import { afterAll, describe, it } from 'vitest';
import type { Order } from '@rbp/types';
import {
  BASE,
  DEVICE,
  LOCATION,
  MANAGER_PIN,
  QA,
  RUN,
  check,
  expectError,
  results,
  signIn,
  step,
  writeResults,
  type Session,
} from './harness';
import { ApiError } from '../src/errors';

const OUT =
  process.env.LIVE_OUT ??
  new URL('../../../qa/guide-2026-12-03-results.json', import.meta.url).pathname;
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE);

/** A raw request with the session's headers, to read status and headers the adapter hides. */
async function raw(s: Session, method: string, path: string, body?: unknown, headers = {}) {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${s.state.accessToken}`,
      'X-Location-Id': LOCATION,
      'X-Device-Id': DEVICE,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
}

/** Call through the adapter and hand back the ApiError it threw. */
async function errorOf(fn: () => Promise<unknown>): Promise<ApiError> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error('the call succeeded');
}

describe.skipIf(!BASE || !LOCAL)('live: backend changes of 2026-12-03', () => {
  afterAll(() => {
    writeResults(OUT);
    const failed = results.filter((r) => !r.ok);
    console.log(
      `\n${results.length - failed.length}/${results.length} steps passed` +
        results
          .map(
            (r) =>
              `\n  ${r.ok ? '✓' : '✗'} ${r.step}${r.skipped ? ` (skipped: ${r.skipped})` : ''}${
                r.ok
                  ? ''
                  : `: ${r.error ?? ''} ${r.code ?? ''} ${JSON.stringify(r.details ?? r.issues ?? '')}`
              }`,
          )
          .join(''),
    );
  });

  it('runs', { timeout: 10 * 60_000 }, async () => {
    const owner = (await step('login owner (local seed)', () => signIn('owner@pilot.demo')))!;
    check(owner, 'owner login');
    const api = owner.api;
    console.log(`tenant ${owner.me.tenant.id} at ${BASE}, run ${RUN}`);

    const products = await api.catalog.locationProducts.list();
    const kitchen = products.filter((p: any) => p.enabled && p.stationId);
    const tracked = products.filter((p: any) => p.enabled && p.stock && p.trackStock !== false);
    const item = kitchen[0] ?? products.find((p: any) => p.enabled);
    check(item, 'a product to sell');
    const toPay: Order[] = [];
    const retail = (quantity = 1) => ({
      type: 'RETAIL' as const,
      lines: [{ productId: item.productId, quantity }],
      adjustmentIds: [],
      status: 'OPEN' as const,
    });

    // ── IDEMPOTENCY ──
    await step('idempotency: same key twice → same order, Idempotent-Replayed', async () => {
      const key = `qa-${RUN}-${Date.now()}`;
      const body = { type: 'RETAIL', lines: [{ productId: item.productId, quantity: 1 }] };
      const a = await raw(owner, 'POST', '/orders', body, { 'Idempotency-Key': key });
      const b = await raw(owner, 'POST', '/orders', body, { 'Idempotency-Key': key });
      check(a.status < 300 && b.status < 300, `status ${a.status} / ${b.status}`);
      check(a.json.id === b.json.id, `ids ${a.json.id} / ${b.json.id}`);
      check(
        b.headers.get('Idempotent-Replayed') === 'true',
        `Idempotent-Replayed=${b.headers.get('Idempotent-Replayed')}`,
      );
      toPay.push(await api.orders.get(a.json.id));
      return { id: a.json.id, number: a.json.number };
    });
    await step('idempotency: same key, other body → 422 IDEMPOTENCY_KEY_REUSED', async () => {
      const key = `qa-${RUN}-reuse`;
      const line = (quantity: number) => ({
        type: 'RETAIL',
        lines: [{ productId: item.productId, quantity }],
      });
      const a = await raw(owner, 'POST', '/orders', line(1), { 'Idempotency-Key': key });
      check(a.status < 300, `first: ${a.status} ${JSON.stringify(a.json)}`);
      toPay.push(await api.orders.get(a.json.id));
      const b = await raw(owner, 'POST', '/orders', line(2), { 'Idempotency-Key': key });
      check(
        b.status === 422 && b.json.error.code === 'IDEMPOTENCY_KEY_REUSED',
        JSON.stringify(b.json),
      );
      return b.json.error;
    });
    await step('idempotency: double tap through the app client → one order', async () => {
      const body = { ...retail(1), holdLabel: QA('double') };
      const [a, b] = await Promise.all([api.orders.create(body), api.orders.create(body)]);
      check(a.id === b.id, `two orders: ${a.number} / ${b.number}`);
      toPay.push(a);
      return { number: a.number };
    });

    // ── CASH_SHIFT (before the cash sale, to see it counted) ──
    let shift = await step('shift: current shift on this till', () =>
      api.staff.cashShifts.current(),
    );
    let openedHere = false;
    if (!shift) {
      shift = await step('shift: open one for the test', () =>
        api.staff.cashShifts.open({ pin: MANAGER_PIN, openingFloat: 500000 }),
      );
      openedHere = !!shift;
    }
    await step('shift: answers have events and expected cash', async () => {
      check(shift, 'a shift');
      const row = (await raw(owner, 'GET', '/staff/cash-shifts/current')).json;
      for (const k of [
        'events',
        'cashSalesMinor',
        'cashRefundsMinor',
        'cashInsMinor',
        'cashOutsMinor',
        'expectedCashMinor',
      ])
        check(k in row, `missing ${k}`);
      const byId = (await raw(owner, 'GET', `/staff/cash-shifts/${shift.id}`)).json;
      check(byId.expectedCashMinor === row.expectedCashMinor, 'GET /:id agrees');
      return { expected: row.expectedCashMinor };
    });

    // ── OVERPAYMENT ──
    const bill = await step('pay: a retail bill to pay', async () => api.orders.create(retail(2)));
    if (bill) {
      const due = bill.totals.total.amount;
      await step('pay: more than is owed → 409 PAYMENT_EXCEEDS_DUE, nothing saved', async () => {
        const r = await raw(owner, 'POST', `/orders/${bill.id}/payments`, {
          method: 'CARD',
          amount: due + 100,
        });
        check(r.status === 409, `status ${r.status}`);
        check(
          r.json.error.code === 'PAYMENT_EXCEEDS_DUE' && r.json.error.details?.amountDue === due,
          JSON.stringify(r.json.error),
        );
        const after = await api.orders.get(bill.id);
        check(after.payments.length === 0, 'no payment saved');
        return r.json.error;
      });
      const before = shift ? await api.staff.cashShifts.current() : null;
      const paid = await step('pay: cash with change → server change / paid / due', async () => {
        const o = await api.orders.pay(bill.id, {
          method: 'CASH',
          tendered: { amount: due + 50000, currency: 'LKR' },
        });
        check(o.status === 'PAID', `status ${o.status}`);
        check(
          o.payments[0]?.change?.amount === 50000,
          `change ${JSON.stringify(o.payments[0]?.change)}`,
        );
        check(
          o.totals.amountPaid?.amount === due,
          `amountPaid ${JSON.stringify(o.totals.amountPaid)}`,
        );
        check(o.totals.amountDue?.amount === 0, `amountDue ${JSON.stringify(o.totals.amountDue)}`);
        return o;
      });
      if (paid && before) {
        await step('shift: the cash sale counts on this till', async () => {
          const now = (await api.staff.cashShifts.current())!;
          check(
            now.expectedCash.amount - before.expectedCash.amount === due,
            `expected ${before.expectedCash.amount} → ${now.expectedCash.amount}, sale ${due}`,
          );
          return { expected: now.expectedCash.amount };
        });
      }
    }

    if (shift) {
      await step('shift: cash out above the drawer → CASH_OUT_EXCEEDS_DRAWER', async () => {
        const cur = (await api.staff.cashShifts.current())!;
        const e = await errorOf(() =>
          api.staff.cashShifts.event(cur.id, {
            type: 'CASH_OUT',
            amount: cur.expectedCash.amount + 100,
            note: QA('too much'),
          }),
        );
        check(e.code === 'VALIDATION_FAILED', `code ${e.code}`);
        check(e.details?.reason === 'CASH_OUT_EXCEEDS_DRAWER', JSON.stringify(e.details));
        check(e.details?.expectedCash === cur.expectedCash.amount, JSON.stringify(e.details));
        check(
          (e.details?.fieldErrors as any)?.amount === 'validation.moreThanInDrawer',
          'fieldErrors.amount',
        );
        return e.details;
      });
      await step('shift: cash in / out answer is the whole shift', async () => {
        const cur = (await api.staff.cashShifts.current())!;
        const a = await api.staff.cashShifts.event(cur.id, {
          type: 'CASH_IN',
          amount: 10000,
          note: QA('in'),
        });
        check(a.expectedCash.amount === cur.expectedCash.amount + 10000, 'cash in counted');
        const b = await api.staff.cashShifts.event(cur.id, {
          type: 'CASH_OUT',
          amount: 10000,
          note: QA('out'),
        });
        check(b.expectedCash.amount === cur.expectedCash.amount, 'cash out counted');
        check(
          b.events.some((x) => x.note === QA('in')) && b.events.some((x) => x.note === QA('out')),
          'events',
        );
        return { events: b.events.length };
      });
      await expectError(
        'shift: note under 3 characters → VALIDATION_FAILED',
        'VALIDATION_FAILED',
        () => api.staff.cashShifts.event(shift!.id, { type: 'CASH_IN', amount: 100, note: 'x' }),
      );
    }

    // ── STOCK_AT_SALE ──
    const rule = await step('stock: setting on GET /pos-config/settings', async () => {
      const s = await api.pos.settings();
      check(s.stockAtSale === 'BLOCK' || s.stockAtSale === 'WARN', `stockAtSale=${s.stockAtSale}`);
      return s.stockAtSale;
    });
    const short = tracked[0] as any;
    const onHand = short
      ? (await api.inventory.list({ search: short.code })).items.find(
          (i: any) => i.code === short.code,
        )?.onHand
      : undefined;
    if (short && typeof onHand === 'number') {
      const tooMany = Math.max(0, onHand) + 5;
      if (rule === 'BLOCK') {
        await step(
          'stock: BLOCK, selling more than on hand → OUT_OF_STOCK with the item',
          async () => {
            const e = await errorOf(() =>
              api.orders.create({
                ...retail(),
                lines: [{ productId: short.productId, quantity: tooMany }],
              }),
            );
            const items = e.details?.items as any[];
            check(
              e.code === 'CONFLICT' && e.details?.reason === 'OUT_OF_STOCK',
              `${e.code} ${JSON.stringify(e.details)}`,
            );
            check(items?.[0]?.name && typeof items[0].onHand === 'number', JSON.stringify(items));
            return e.details;
          },
        );
      } else {
        await step(
          'stock: WARN, selling more than on hand → saved with stockWarnings',
          async () => {
            const r = await raw(owner, 'POST', '/orders', {
              type: 'RETAIL',
              lines: [{ productId: short.productId, quantity: tooMany }],
            });
            check(r.status < 300, `status ${r.status} ${JSON.stringify(r.json)}`);
            toPay.push(await api.orders.get(r.json.id));
            check(
              Array.isArray(r.json.stockWarnings) && r.json.stockWarnings.length > 0,
              'stockWarnings',
            );
            return r.json.stockWarnings;
          },
        );
      }
      await step(
        'stock: adjustment below zero → INSUFFICIENT_STOCK with name / onHand',
        async () => {
          const v = await api.identity.verifyEmployee({
            pin: MANAGER_PIN,
            action: 'inventory.adjust',
          });
          const e = await errorOf(() =>
            api.stockAdjustments.create({
              locationId: LOCATION,
              productId: short.productId,
              kind: 'REMOVE',
              quantity: tooMany,
              note: QA('below zero'),
              verification: {
                verificationId: v.verificationId,
                reasonCode: 'MANAGER_INSTRUCTION',
                reasonComment: QA('adj'),
              },
            }),
          );
          check(
            e.code === 'CONFLICT' && e.details?.reason === 'INSUFFICIENT_STOCK',
            `${e.code} ${JSON.stringify(e.details)}`,
          );
          check(
            e.details?.name && typeof e.details?.onHand === 'number',
            JSON.stringify(e.details),
          );
          return e.details;
        },
      );
    } else {
      results.push({ step: 'stock: a product that keeps stock', ok: true, skipped: 'none found' });
    }

    // ── KOT_PRINTS ──
    const takeaway = await step('kot: pay a takeaway (server makes its KOT)', async () => {
      check(kitchen[0], 'a product with a kitchen station');
      const o = await api.orders.create({ ...retail(), type: 'TAKEAWAY' });
      return api.orders.pay(o.id, { method: 'CARD' });
    });
    if (takeaway) {
      const kots = await step('kot: the sale has its tickets', async () => {
        const list = await api.kots.list({ orderId: takeaway.id, includeCompleted: true });
        check(list.length > 0, 'no KOT');
        return list;
      });
      const kot = kots?.[0];
      if (kot) {
        await step('kot: first print → copy false; again → copy true; printCount', async () => {
          const a = await api.kots.print(kot.id);
          const b = await api.kots.print(kot.id);
          check(a.copy === false && b.copy === true, `copy ${a.copy} / ${b.copy}`);
          check((b.kot.printCount ?? 0) >= 2, `printCount ${b.kot.printCount}`);
          return { printCount: b.kot.printCount };
        });
        const cashier = await step('login cashier', () => signIn('cashier@pilot.demo'));
        if (cashier) {
          await step("kot: a Cashier lists and prints the sale's KOTs (COPY)", async () => {
            const list = await cashier.api.kots.list({
              orderId: takeaway.id,
              includeCompleted: true,
            });
            check(
              list.some((k) => k.id === kot.id),
              'cashier sees the KOT',
            );
            const r = await cashier.api.kots.print(kot.id);
            check(r.copy === true, `copy ${r.copy}`);
            return { copy: r.copy };
          });
        }
      }
    }

    // ── Clean up: pay what this run left open; close a shift it opened ──
    for (const o of toPay) {
      await step(`cleanup: pay ${o.number}`, async () => {
        const cur = await api.orders.get(o.id);
        if (cur.status === 'PAID') return { status: cur.status };
        return api.orders.pay(o.id, { method: 'CARD' }).then((p) => ({ status: p.status }));
      });
    }
    if (openedHere && shift) {
      await step('cleanup: close the shift this run opened', async () => {
        const cur = (await api.staff.cashShifts.current())!;
        return api.staff.cashShifts.close(cur.id, {
          pin: MANAGER_PIN,
          countedCash: cur.expectedCash.amount,
          note: QA('close'),
        });
      });
    }
  });
});
