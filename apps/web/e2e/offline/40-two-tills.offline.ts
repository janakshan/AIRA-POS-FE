import { test, type Page } from '@playwright/test';
import { tap } from '../release/pos-helpers';
import {
  OWNER,
  TILL,
  TILL2,
  TILL_CODE,
  TILL2_CODE,
  cable,
  device,
  finish,
  ordersOfTill,
  problemsOf,
  saveState,
  sharedTill,
  shot,
  signIn,
  stepCheck,
  syncIssues,
  waitOffline,
  waitUploaded,
  clearPrints,
  prints,
  backToSale,
} from './offline-fixtures';

const PROVOKED =
  /ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|503 |must be this till|429 POST \/api\/v1\/sync\/heartbeat/;
function filtered(p: ReturnType<typeof problemsOf>) {
  return { ...p, all: () => p.all().filter((x) => !PROVOKED.test(x.text)) };
}

/** One quick cash sale; returns the number and how long Pay took (Exact → Paid screen). */
async function quickSale(page: Page, product: [string, string]) {
  await tap(page, product[0], product[1]);
  await page.getByRole('button', { name: /^CASH/ }).click();
  const cash = page.getByRole('dialog', { name: 'Cash payment' });
  const t0 = Date.now();
  await cash.getByRole('button', { name: /^Exact/ }).click();
  const paid = page.getByRole('dialog', { name: /^Paid/ });
  await paid.waitFor({ timeout: 30_000 });
  const ms = Date.now() - t0;
  await clearPrints(page);
  await paid.getByRole('button', { name: 'Print', exact: true }).click();
  await page.waitForTimeout(400);
  const text = `${await paid.innerText().catch(() => '')}\n${(await prints(page)).join('\n')}`;
  await paid
    .getByRole('button', { name: /^Close/ })
    .first()
    .click()
    .catch(() => {});
  await backToSale(page);
  return { number: text.match(/MAIN-\d{2}-\d{6}(-D\d+)?/)?.[0] ?? null, ms };
}

const MENU: [string, string][] = [
  ['Soft Drinks', 'Coca Cola 330ml'],
  ['Juices', 'Fresh Mango Juice'],
  ['Kottu & Hoppers', 'Veg Kottu'],
];

test('Two tills offline at once: own numbers, both upload, no duplicates (D4)', async ({
  browser,
}, info) => {
  const a = await sharedTill(browser, OWNER, TILL);
  const b = await sharedTill(browser, OWNER, TILL2);
  const pa = filtered(problemsOf(a.page));
  const pb = filtered(problemsOf(b.page));
  try {
    const beforeA = (await ordersOfTill(TILL_CODE)).length;
    const beforeB = (await ordersOfTill(TILL2_CODE)).length;
    await cable(a.context, false);
    await cable(b.context, false);
    await waitOffline(a.page, true);
    await waitOffline(b.page, true);
    const numsA: string[] = [];
    const numsB: string[] = [];
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const [x, y] = await Promise.all([
        quickSale(a.page, MENU[i]!),
        quickSale(b.page, MENU[(i + 1) % 3]!),
      ]);
      if (x.number) numsA.push(x.number);
      if (y.number) numsB.push(y.number);
      times.push(x.ms, y.ms);
    }
    saveState({ twoTillsA: numsA, twoTillsB: numsB, offlinePayMs: times });
    await stepCheck(a.page, info, {
      step: `Both tills sell offline with their own series (MAIN-${TILL_CODE}-… / MAIN-${TILL2_CODE}-…), no shared number`,
      ok:
        numsA.length === 3 &&
        numsB.length === 3 &&
        numsA.every((n) => n.startsWith(`MAIN-${TILL_CODE}-`)) &&
        numsB.every((n) => n.startsWith(`MAIN-${TILL2_CODE}-`)) &&
        new Set([...numsA, ...numsB]).size === 6,
      note: `A ${numsA.join(', ')} | B ${numsB.join(', ')} | offline Pay ms ${times.join(', ')}`,
      shots: [await shot(a.page, '40-till-a-offline'), await shot(b.page, '40-till-b-offline')],
      areas: ['OFFLINE-01', 'OFFLINE-05'],
    });
    // Both come back at once.
    const t0 = Date.now();
    await Promise.all([cable(a.context, true), cable(b.context, true)]);
    const [upA, upB] = await Promise.all([
      waitUploaded(a.page, 120_000),
      waitUploaded(b.page, 120_000),
    ]);
    const drainMs = Date.now() - t0;
    const afterA = await ordersOfTill(TILL_CODE);
    const afterB = await ordersOfTill(TILL2_CODE);
    const dupIssues = (await syncIssues()).filter(
      (i) => [TILL, TILL2].includes(i.deviceId) && i.code === 'NUMBER_DUPLICATE',
    );
    saveState({ twoTillsDrainMs: drainMs });
    await stepCheck(a.page, info, {
      step: 'Both tills upload together: 3 + 3 new PAID orders, numbers as printed, no NUMBER_DUPLICATE',
      ok:
        upA &&
        upB &&
        afterA.length - beforeA === 3 &&
        afterB.length - beforeB === 3 &&
        numsA.every((n) => afterA.some((o) => o.number === n && o.status === 'PAID')) &&
        numsB.every((n) => afterB.some((o) => o.number === n && o.status === 'PAID')) &&
        !dupIssues.length,
      note: `drain ${drainMs} ms; A ${beforeA}→${afterA.length}, B ${beforeB}→${afterB.length}`,
      server: { dupIssues: dupIssues.map((i) => i.recordNumber) },
      areas: ['OFFLINE-05', 'BACKEND-11'],
    });
    await finish(a.page, info, pa);
    await finish(b.page, info, pb);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test('Offline sync page: tills listed with waiting counts; "To check" issues can be marked checked', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER, null);
  await page.goto('/settings/offline-sync');
  await page.waitForTimeout(3000);
  const text = await page.locator('main').innerText();
  const s1 = await shot(page, '40-offline-sync-page', true);
  await stepCheck(page, info, {
    step: 'Offline sync page lists the offline tills (with till code, last seen, waiting, ready)',
    ok: /QA E2E Till/.test(text) && /Offline tills/.test(text),
    note: text.replace(/\n/g, ' ¦ ').slice(0, 600),
    shots: [s1],
    areas: ['OFFLINE-07'],
  });
  const dev = await device(TILL);
  await stepCheck(page, info, {
    step: 'Info: what the server knows of a QA till (heartbeat / ready / last upload)',
    ok: true,
    status: 'info',
    server: {
      lastHeartbeatAt: dev.lastHeartbeatAt,
      pendingRecords: dev.pendingRecords,
      lastUploadAt: dev.lastUploadAt,
      offlineReady: dev.offlineReady,
    },
  });
  const issuesBefore = (await syncIssues()).filter((i) => i.status === 'OPEN');
  const mark = page.getByRole('button', { name: 'Checked' }).first();
  let resolved = false;
  if (await mark.isVisible().catch(() => false)) {
    await mark.click();
    const dlg = page.getByRole('dialog').last();
    if (await dlg.isVisible({ timeout: 2000 }).catch(() => false)) {
      const note = dlg.getByRole('textbox').first();
      if (await note.isVisible().catch(() => false)) await note.fill('QA 2026-12-09 checked');
      await dlg
        .getByRole('button', { name: /Checked|Mark|Save|Confirm/ })
        .last()
        .click();
    }
    await page.waitForTimeout(2500);
    resolved =
      (await syncIssues()).filter((i) => i.status === 'OPEN').length === issuesBefore.length - 1;
  }
  await stepCheck(page, info, {
    step: '"Checked" on a To-check issue resolves it on the server',
    ok: resolved,
    status: issuesBefore.length ? undefined : 'not-tested',
    note: `open before ${issuesBefore.length}`,
    shots: [await shot(page, '40-offline-sync-after-check', true)],
    areas: ['OFFLINE-07', 'BACKEND-11'],
  });
  // Day end page (preview only: the day is NOT closed on the local database).
  await page.goto('/sales/day-end');
  await page.waitForTimeout(3000);
  const de = await page.locator('main').innerText();
  await stepCheck(page, info, {
    step: 'Day end page loads (preview: shifts still open / tills to upload are named)',
    ok: !/Something went wrong/.test(de) && /Day end/i.test(de),
    note: de.replace(/\n/g, ' ¦ ').slice(0, 600),
    shots: [await shot(page, '40-day-end-preview', true)],
    areas: ['OFFLINE-06', 'BACKEND-06'],
  });
  await finish(page, info, p);
});
