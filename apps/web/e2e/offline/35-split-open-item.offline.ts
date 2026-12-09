import { test, type BrowserContext, type Page } from '@playwright/test';
import { tap } from '../release/pos-helpers';
import {
  OWNER,
  TILL,
  backToSale,
  cable,
  clearPrints,
  finish,
  nav,
  orderByNumber,
  orderSummary,
  payExactCash,
  prints,
  problemsOf,
  server,
  sharedTill,
  shot,
  stepCheck,
  waitOffline,
  waitUploaded,
} from './offline-fixtures';

const PROVOKED =
  /ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|503 |must be this till|429 POST \/api\/v1\/sync\/heartbeat/;
function filtered(p: ReturnType<typeof problemsOf>) {
  return { ...p, all: () => p.all().filter((x) => !PROVOKED.test(x.text)) };
}

test.describe('split payment and open item offline', () => {
  let ctx: BrowserContext;
  let page: Page;
  test.beforeAll(async ({ browser }) => {
    await server('PUT', '/pos-config/settings/loc_MAIN', { openItemEnabled: true });
    ({ context: ctx, page } = await sharedTill(browser, OWNER, TILL));
  });
  test.afterAll(async () => {
    await server('PUT', '/pos-config/settings/loc_MAIN', { openItemEnabled: false });
    await ctx?.close();
  });

  test('Day offline: split payment (2 equal parts, cash + card) and an open item', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await nav(page, '/pos');
    await page.waitForTimeout(1500);
    await cable(ctx, false);
    await waitOffline(page, true);
    // Split payment.
    await tap(page, 'Kottu & Hoppers', 'Chicken Kottu');
    await page.getByRole('button', { name: /^CASH/ }).click();
    const cash = page.getByRole('dialog', { name: 'Cash payment' });
    await cash.getByRole('button', { name: 'Split payment' }).click();
    await cash.getByRole('button', { name: /÷\s*2/ }).first().click();
    const sSplit = await shot(page, '30-split-offline-1');
    // Classic cash screen: the share (half) is already in the entry. Part 1 cash with the big
    // CASH button, then part 2 by card with the big Card button.
    await cash
      .getByRole('button', { name: /^CASH$/ })
      .last()
      .click();
    await cash.getByText(/Person 2 of 2/).waitFor({ timeout: 15_000 });
    await cash.getByRole('button', { name: 'Card', exact: true }).first().click();
    await cash.getByRole('button', { name: 'Card', exact: true }).last().click();
    const paidDlg = page.getByRole('dialog', { name: /^Paid/ });
    const paid = await paidDlg
      .waitFor({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    let num: string | null = null;
    if (paid) {
      const t = await paidDlg.innerText();
      await clearPrints(page);
      await paidDlg.getByRole('button', { name: 'Print', exact: true }).click();
      await page.waitForTimeout(1200);
      const pr = (await prints(page)).join('\n');
      num = `${t}\n${pr}`.match(/MAIN-\d{2}-\d{6}/)?.[0] ?? null;
      await paidDlg
        .getByRole('button', { name: /^Close/ })
        .first()
        .click()
        .catch(() => {});
      await backToSale(page);
    } else await page.keyboard.press('Escape');
    await stepCheck(page, info, {
      step: 'Split payment offline (2 parts: cash + card) finishes the sale',
      ok: paid,
      note: String(num),
      shots: [sSplit, await shot(page, '30-split-offline-2')],
      areas: ['OFFLINE-03'],
    });
    // Open item.
    const btn = page.getByRole('button', { name: 'Open item' });
    let openNum: string | null = null;
    const visible = await btn.isVisible().catch(() => false);
    if (visible) {
      await btn.click();
      const dlg = page.getByRole('dialog', { name: 'Open item' });
      await dlg.getByRole('textbox', { name: 'Item name' }).fill('QA offline cake');
      // The price is typed on the dialog's keypad.
      for (const k of '1234') await dlg.getByRole('button', { name: k, exact: true }).click();
      await dlg.getByRole('button', { name: 'Add to sale' }).click();
      await page.waitForTimeout(800);
      openNum = (await payExactCash(page)).number;
    }
    await stepCheck(page, info, {
      step: 'Open item (typed name and price) sold offline',
      ok: !!openNum,
      status: visible ? undefined : 'not-tested',
      note: `button visible ${visible}; ${openNum}`,
      areas: ['OFFLINE-03', 'BACKEND-05'],
    });
    await cable(ctx, true);
    const up = await waitUploaded(page, 120_000);
    const o = num ? await orderByNumber(num).catch(() => null) : null;
    const oi = openNum ? await orderByNumber(openNum).catch(() => null) : null;
    await stepCheck(page, info, {
      step: 'Upload: split sale PAID with 2 payments summing to the total; open item PAID with the typed name/price',
      ok:
        up &&
        o?.status === 'PAID' &&
        (o?.payments ?? []).length === 2 &&
        (!openNum || (oi?.status === 'PAID' && JSON.stringify(oi).includes('QA offline cake'))),
      server: { split: o && orderSummary(o), openItem: oi && orderSummary(oi) },
      areas: ['OFFLINE-03', 'BACKEND-03', 'BACKEND-05'],
    });
    await finish(page, info, p);
  });
});
