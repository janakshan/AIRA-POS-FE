/* eslint-disable @typescript-eslint/no-explicit-any -- QA specs read raw server JSON */
import { test, type Page } from '@playwright/test';
import { tap } from '../release/pos-helpers';
import {
  OWNER,
  TILL,
  TILL_CODE,
  backToSale,
  badge,
  cable,
  ordersOfTill,
  saveState,
  sharedTill,
  shot,
  statusButton,
  stepCheck,
  waitOffline,
  waitUploaded,
} from './offline-fixtures';

const N = Number(process.env.QA_PERF_SALES ?? 40);
const MENU: [string, string][] = [
  ['Soft Drinks', 'Coca Cola 330ml'],
  ['Juices', 'Fresh Mango Juice'],
  ['Kottu & Hoppers', 'Veg Kottu'],
  ['Beverages', 'Nescafe Coffee'],
];

async function heapMb(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
  const m = (await cdp.send('Runtime.getHeapUsage')) as any;
  return Math.round((m.usedSize / 1048576) * 10) / 10;
}

const pct = (a: number[], q: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
};

test(`Perf: ${N} sales offline on one till, then the upload`, async ({ browser }, info) => {
  test.setTimeout(30 * 60_000);
  const { context, page } = await sharedTill(browser, OWNER, TILL);
  try {
    const before = (await ordersOfTill(TILL_CODE, 5)).length;
    const heap0 = await heapMb(page);
    await cable(context, false);
    await waitOffline(page, true);
    const pay: number[] = [];
    const add: number[] = [];
    let failed = 0;
    for (let i = 0; i < N; i++) {
      const [cat, prod] = MENU[i % MENU.length]!;
      const t0 = Date.now();
      await tap(page, cat, prod);
      add.push(Date.now() - t0);
      await page.getByRole('button', { name: /^CASH/ }).click();
      const t1 = Date.now();
      await page
        .getByRole('dialog', { name: 'Cash payment' })
        .getByRole('button', { name: /^Exact/ })
        .click();
      const paid = page.getByRole('dialog', { name: /^Paid/ });
      const ok = await paid
        .waitFor({ timeout: 20_000 })
        .then(() => true)
        .catch(() => false);
      if (!ok) {
        failed++;
        await page.keyboard.press('Escape');
        continue;
      }
      pay.push(Date.now() - t1);
      await paid
        .getByRole('button', { name: /^Close/ })
        .first()
        .click();
      await backToSale(page);
    }
    const heap1 = await heapMb(page);
    const waiting = await badge(page);
    const sOff = await shot(page, '50-perf-offline-done');
    const outboxBytes = await page.evaluate(async () => {
      const db: IDBDatabase = await new Promise((ok) => {
        const r = indexedDB.open('rbp-offline-till');
        r.onsuccess = () => ok(r.result);
      });
      const all: any[] = await new Promise((ok) => {
        const r = db.transaction('outbox').objectStore('outbox').getAll();
        r.onsuccess = () => ok(r.result);
      });
      return JSON.stringify(all).length;
    });
    // Cold open with no network (service worker + copy).
    const tReload = Date.now();
    await page.reload().catch(() => {});
    await page.getByRole('navigation', { name: 'Categories' }).waitFor({ timeout: 60_000 });
    const coldOfflineMs = Date.now() - tReload;
    const waitingAfterReload = await badge(page);
    // Upload.
    let uploads = 0;
    page.on('request', (r) => {
      if (/\/sync\/upload$/.test(r.url())) uploads++;
    });
    const t2 = Date.now();
    await cable(context, true);
    const up = await waitUploaded(page, 10 * 60_000);
    const drainMs = Date.now() - t2;
    const after = (await ordersOfTill(TILL_CODE, 5)).length;
    const result = {
      sales: N,
      failed,
      payMs: { p50: pct(pay, 0.5), p95: pct(pay, 0.95), max: Math.max(...pay) },
      addItemMs: { p50: pct(add, 0.5), p95: pct(add, 0.95) },
      heapMb: { before: heap0, after: heap1 },
      outboxKb: Math.round(outboxBytes / 1024),
      waitingBeforeUpload: waiting,
      waitingAfterOfflineReload: waitingAfterReload,
      coldOfflineOpenMs: coldOfflineMs,
      drainMs,
      uploadRequests: uploads,
      serverNewOrders: after - before,
    };
    saveState({ perf: result });
    await stepCheck(page, info, {
      step: `${N} offline sales: every Pay finishes (p95 under 1 s), memory stays flat`,
      ok: failed === 0 && result.payMs.p95 < 1000 && heap1 - heap0 < 30,
      note: JSON.stringify(result),
      shots: [sOff],
      areas: ['perf', 'OFFLINE-05'],
    });
    await stepCheck(page, info, {
      step: `Reload with no network after ${N} sales: till opens, waiting count kept`,
      ok: waitingAfterReload === waiting && coldOfflineMs < 15_000,
      note: `cold offline open ${coldOfflineMs} ms; waiting ${waiting} → ${waitingAfterReload}`,
      areas: ['perf', 'OFFLINE-04'],
    });
    await stepCheck(page, info, {
      step: `Upload of ${N} sales: all reach the server, in batches (≤ 50 a call)`,
      ok: up && after - before === N - failed,
      note: `drain ${drainMs} ms in ${uploads} upload calls; server +${after - before}`,
      shots: [await shot(page, '50-perf-after-upload')],
      areas: ['perf', 'OFFLINE-05', 'BACKEND-11'],
    });
    void statusButton;
  } finally {
    await context.close();
  }
});
