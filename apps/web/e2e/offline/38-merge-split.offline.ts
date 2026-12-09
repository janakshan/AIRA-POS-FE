import { test, type BrowserContext, type Page } from '@playwright/test';
import { addToTable, approve, continueSale, reasonStep, seat, tap } from '../release/pos-helpers';
import {
  OWNER,
  TILL,
  cable,
  finish,
  orderByNumber,
  orderSummary,
  problemsOf,
  server,
  sharedTill,
  shot,
  stepCheck,
  waitOffline,
} from './offline-fixtures';

/**
 * FRONTEND_TICKET_OFFLINE_03: merge bills and split a bill (A-419) on an offline till. Both need
 * the internet (FRONTEND_TICKET_OFFLINE_21 #1): online they work, offline they say so.
 * Uses two free B / O tables of the Pilot seed.
 */

const PROVOKED =
  /ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|503 |must be this till|429 POST \/api\/v1\/sync\/heartbeat/;
function filtered(p: ReturnType<typeof problemsOf>) {
  return { ...p, all: () => p.all().filter((x) => !PROVOKED.test(x.text)) };
}

/** The open bill on a table, from the server. */
async function openOn(table: string) {
  const items = (await server('GET', '/orders?status=OPEN&pageSize=100')).json.items as {
    number: string;
    tableName?: string | null;
  }[];
  return items.find((o) => o.tableName === table)?.number ?? null;
}

/** Two tables with no open or held bill (B / O tables of the Pilot seed). */
async function twoFreeTables(): Promise<[string, string]> {
  const busy = new Set<string>();
  for (const status of ['OPEN', 'HELD'])
    for (const o of (await server('GET', `/orders?status=${status}&pageSize=100`)).json.items as {
      tableName?: string | null;
    }[])
      if (o.tableName) busy.add(o.tableName);
  const free = ['B1', 'B2', 'B3', 'O1', 'O2', 'O3', 'O4'].filter((t) => !busy.has(t));
  if (free.length < 2) throw new Error(`need two free tables, have ${free.join(', ') || 'none'}`);
  return [free[0]!, free[1]!];
}

test.describe('merge and split bills on an offline till', () => {
  test.describe.configure({ mode: 'serial' });
  let ctx: BrowserContext;
  let page: Page;
  let target: string | null = null;
  let A = 'B2';
  let B = 'B3';
  test.beforeAll(async ({ browser }) => {
    ({ context: ctx, page } = await sharedTill(browser, OWNER, TILL));
    [A, B] = await twoFreeTables();
  });
  test.afterAll(async () => {
    await ctx?.close();
  });

  test('Merge: one table joins another with a manager PIN; one bill with both items', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await seat(page, A);
    await tap(page, 'Rice Meals', 'Chicken Rice Meal');
    await addToTable(page);
    const source = await openOn(A);
    await seat(page, B);
    await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
    await addToTable(page);
    target = await openOn(B);
    await continueSale(page, new RegExp(`^${B} ${target}`));
    const sale = page.getByRole('region', { name: 'Current sale' });
    await page.getByRole('button', { name: 'Merge', exact: true }).click();
    const pick = page.getByRole('dialog', { name: `Merge a table into ${B}` });
    await pick.getByRole('button', { name: new RegExp(`^Table ${A} · Occupied`) }).click();
    await approve(page, '2222');
    await reasonStep(page);
    const merged = await page
      .getByText(`Merged ${A} into ${B}`)
      .waitFor({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    const t = target ? await orderByNumber(target).catch(() => null) : null;
    const s = source ? await orderByNumber(source).catch(() => null) : null;
    await stepCheck(page, info, {
      step: `Merge ${A} into ${B}: the till says so, ${B} has both items, ${A} is closed as merged`,
      ok:
        merged &&
        (t?.lines ?? []).length >= 2 &&
        s?.status === 'CANCELLED' &&
        (await sale.innerText()).includes('Chicken Rice Meal'),
      server: { target: t && orderSummary(t), source: s && orderSummary(s) },
      shots: [await shot(page, '38-merged')],
      areas: ['OFFLINE-03', 'BACKEND-04'],
    });
    await finish(page, info, p);
  });

  test('Split bill: one item moves to a new bill on the same table', async ({}, info) => {
    const p = filtered(problemsOf(page));
    test.skip(!target, 'the merge test made no bill to split');
    await continueSale(page, new RegExp(`^${B} ${target}`));
    await page.getByRole('button', { name: 'Split bill', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: `Split ${target}` });
    await dlg.getByRole('button', { name: 'Increase Coca Cola 330ml' }).click();
    await dlg.getByRole('button', { name: 'Move 1 item' }).click();
    const done = page.getByRole('dialog', { name: /^New bill / });
    const shown = await done
      .waitFor({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    const created = shown
      ? ((await done.innerText()).match(/MAIN-\d{2}-\d{6}/)?.[0] ?? null)
      : null;
    const first = await orderByNumber(target!).catch(() => null);
    const second = created ? await orderByNumber(created).catch(() => null) : null;
    await stepCheck(page, info, {
      step: `Split: the new bill has the Coca Cola, the first keeps the Chicken Rice Meal, both on ${B}`,
      ok:
        shown &&
        JSON.stringify(second?.lines ?? []).includes('Coca Cola') &&
        !JSON.stringify(first?.lines ?? []).includes('Coca Cola') &&
        second?.tableName === B,
      server: { first: first && orderSummary(first), second: second && orderSummary(second) },
      shots: [await shot(page, '38-split')],
      areas: ['OFFLINE-03', 'BACKEND-04'],
    });
    await page.keyboard.press('Escape');
    await finish(page, info, p);
  });

  test('Offline: Merge and Split bill say they need the internet', async ({}, info) => {
    const p = filtered(problemsOf(page));
    test.skip(!target, 'no bill');
    await continueSale(page, new RegExp(`^${B} ${target}`));
    // Two items, so one may move (a bill keeps at least one).
    await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
    await cable(ctx, false);
    await waitOffline(page, true);
    await page.getByRole('button', { name: 'Split bill', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: `Split ${target}` });
    const opened = await dlg
      .waitFor({ timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (opened) {
      await dlg
        .getByRole('button', { name: /^Increase / })
        .first()
        .click()
        .catch(() => {});
      await dlg
        .getByRole('button', { name: /^Move 1 item/ })
        .click()
        .catch(() => {});
    }
    await page.waitForTimeout(1500);
    const toasts = (await page.locator('[data-sonner-toast]').allInnerTexts()).join(' | ');
    const said = `${toasts} ${opened ? await dlg.innerText().catch(() => '') : ''}`;
    await stepCheck(page, info, {
      step: 'Split bill offline: a clear "needs the internet", nothing changed on the till',
      ok: /internet|connection|online/i.test(said) && !/Something went wrong/.test(said),
      note: said.replace(/\n/g, ' ¦ ').slice(0, 300),
      shots: [await shot(page, '38-split-offline')],
      areas: ['OFFLINE-03', 'OFFLINE-21#1'],
    });
    await page.keyboard.press('Escape');
    await cable(ctx, true);
    await waitOffline(page, false);
    await finish(page, info, p);
  });
});
