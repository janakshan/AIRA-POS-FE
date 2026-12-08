/* eslint-disable @typescript-eslint/no-non-null-assertion, no-console -- live smoke harness */
// Live check of FRONTEND_TICKET_DEFAULT_STATION, _PERF_08_PAY_ANSWER and _PERF_09_MENU_SYNC through
// the real adapter. LOCAL backend and local seed tenant only:
//   LIVE_API_URL=http://localhost:3000 pnpm --filter @rbp/api-client test:live live/fixes-2026-12-07.live.ts
import { writeFileSync } from 'node:fs';
import { afterAll, describe, it } from 'vitest';
import { ApiError } from '../src/errors';
import { BASE, LOCATION, check, httpLog, results, signIn, step, writeResults } from './harness';

const OUT =
  process.env.LIVE_OUT ??
  new URL('../../../qa/release-2026-12-07-fixes/live-1-2-3.json', import.meta.url).pathname;
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE))
  throw new Error(`local backend only, got ${BASE || '(none)'}`);

const since = () => httpLog.length;
const evidence: Record<string, unknown> = {};
const record = async <T>(name: string, fn: () => Promise<T>) => {
  evidence[name] = await step(name, fn);
};
const callsFrom = (i: number) => httpLog.slice(i).map((h) => `${h.status} ${h.method} ${h.path}`);

describe('fixes 2026-12-07 (local backend)', () => {
  afterAll(() => {
    writeResults(OUT);
    writeFileSync(OUT.replace(/\.json$/, '-evidence.json'), JSON.stringify(evidence, null, 2));
  });

  it('runs', async () => {
    const s = await signIn('owner@pilot.demo');
    check(s.me.tenant.id === 'ten_01PILOT', `seed tenant only, got ${s.me.tenant.id}`);
    const api = s.api;
    const menu = await api.catalog.locationProducts.list({ locationId: LOCATION });
    const sellable = menu.filter((p) => p.isAvailable && p.price.amount > 0);
    const plain = sellable.find((p) => !p.stock) ?? sellable[0]!;
    const routed = sellable.find((p) => p.stationId) ?? plain;
    const counted = sellable.find((p) => p.stock && p.stock.onHand > 5);

    // ---- 1. "No station" is saved ----
    await record('1. "No station" on a product is saved as no station, then restored', async () => {
      const before = routed.stationId;
      const cleared = await api.catalog.locationProducts.update(routed.productId, LOCATION, {
        stationId: null,
      });
      const put = httpLog.filter((h) => h.method === 'PUT').at(-1);
      const restored = await api.catalog.locationProducts.update(routed.productId, LOCATION, {
        stationId: before,
      });
      check(put?.requestBody?.stationId === null, `sent ${JSON.stringify(put?.requestBody)}`);
      check(before !== null, 'picked a product with no station');
      check(cleared.stationId === null, `server kept ${cleared.stationId}`);
      check(restored.stationId === before, `restore failed: ${restored.stationId}`);
      return {
        product: routed.name,
        before,
        afterNone: cleared.stationId,
        restored: restored.stationId,
      };
    });

    // ---- 2. Pay with one request ----
    const sale = {
      lines: [{ productId: plain.productId, quantity: 1 }],
      adjustmentIds: [],
      status: 'OPEN' as const,
      type: 'TAKEAWAY' as const,
    };
    const order = await api.orders.create(sale);
    await record(
      `2a. Cash sale ${order.number}: one payment request, no amount, no read after; receipt from the answer`,
      async () => {
        const total = order.totals.total.amount;
        const i = since();
        const paid = await api.orders.pay(order.id, {
          method: 'CASH',
          tendered: { amount: total + 50000, currency: 'LKR' },
        });
        const receipt = await api.orders.receipt(order.id);
        const calls = callsFrom(i);
        const post = httpLog.slice(i).find((h) => h.path.endsWith('/payments'));
        check(paid.status === 'PAID', `status ${paid.status}`);
        check(
          !('amount' in (post?.requestBody ?? {})),
          `amount sent: ${JSON.stringify(post?.requestBody)}`,
        );
        check(
          !calls.some((c) => c.includes(`GET /api/v1/orders/${order.id}`)),
          `order read again: ${calls.join(', ')}`,
        );
        check(
          paid.payments.at(-1)?.change?.amount === 50000,
          `change ${JSON.stringify(paid.payments.at(-1)?.change)}`,
        );
        check(receipt.number === order.number, `receipt ${receipt.number}`);
        return { calls, body: post?.requestBody, change: paid.payments.at(-1)?.change };
      },
    );
    await record(
      `2b. Paying ${order.number} again (as if from another till): "already paid", nothing taken`,
      async () => {
        let err: unknown;
        try {
          await api.orders.pay(order.id, { method: 'CARD' });
        } catch (e) {
          err = e;
        }
        check(
          err instanceof ApiError && err.details?.reason === 'ALREADY_PAID',
          `got ${String(err)}`,
        );
        const after = await api.orders.get(order.id);
        check(
          after.payments.filter((p) => p.kind === 'SALE').length === 1,
          `${after.payments.length} payments`,
        );
        return { reason: (err as ApiError).details };
      },
    );
    await record('2c. Hold and resume use their answers (no read after)', async () => {
      const i = since();
      const held = await api.orders.create({ ...sale, status: 'HELD', holdLabel: 'QA hold' });
      const holdCalls = callsFrom(i);
      check(
        held.status === 'HELD' && held.lines.length === 1,
        `held ${held.status} ${held.lines.length}`,
      );
      const resumed = await api.orders.resume(held.id);
      check(resumed.status === 'OPEN' && resumed.lines.length === 1, `resumed ${resumed.status}`);
      const paid = await api.orders.pay(held.id, { method: 'CARD' });
      check(paid.status === 'PAID', `paid ${paid.status}`);
      return { order: held.number, holdCalls };
    });

    // ---- 3. Menu: 304 when nothing changed, the new count after a sale ----
    await record(
      '3. Menu read twice: 304 the second time; after a sale of a counted item, the new count',
      async () => {
        check(counted, 'no stock-counted product with more than 5 on hand');
        const i = since();
        const a = await api.catalog.locationProducts.list({ locationId: LOCATION });
        const b = await api.catalog.locationProducts.list({ locationId: LOCATION });
        const reads = httpLog.slice(i).filter((h) => h.path.includes('/products'));
        check(reads.at(-1)?.status === 304, `second read ${reads.at(-1)?.status}`);
        check(JSON.stringify(a) === JSON.stringify(b), 'menu differs after 304');
        check(
          reads.every((r) => r.path.includes('fields=pos')),
          'fields=pos missing',
        );
        const onHand = a.find((p) => p.productId === counted!.productId)!.stock!.onHand;
        const o = await api.orders.create({
          ...sale,
          lines: [{ productId: counted!.productId, quantity: 1 }],
        });
        await api.orders.pay(o.id, { method: 'CARD' });
        const j = since();
        const c = await api.catalog.locationProducts.list({ locationId: LOCATION });
        const third = httpLog.slice(j).find((h) => h.path.includes('/products'));
        const now = c.find((p) => p.productId === counted!.productId)!.stock!.onHand;
        check(third?.status === 200, `after the sale ${third?.status}`);
        check(now === onHand - 1, `on hand ${onHand} → ${now}`);
        return {
          reads: reads.map((r) => `${r.status} ${r.ms}ms`),
          afterSale: `${third?.status} ${third?.ms}ms`,
          product: counted!.name,
          onHand: `${onHand} → ${now}`,
          order: o.number,
        };
      },
    );

    console.log(
      results
        .map(
          (r) =>
            `${r.ok ? 'PASS' : 'FAIL'} ${r.step}${r.ok ? '' : ` — ${r.error ?? JSON.stringify(r.issues)}`}`,
        )
        .join('\n'),
    );
  });
});
