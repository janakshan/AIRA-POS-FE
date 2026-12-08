/* eslint-disable @typescript-eslint/no-explicit-any -- QA release specs read raw server JSON */
import { test, type Page } from '@playwright/test';
import {
  CASHIER,
  MANAGER_PIN,
  OWNER,
  clearPrints,
  finish,
  kotsOf,
  lastOrderNumber,
  orderByNumber,
  orderSummary,
  prints,
  problemsOf,
  saveState,
  server,
  shot,
  signIn,
  stepCheck,
} from './release-fixtures';
import { approve, reasonStep } from './pos-helpers';

const TABLET = 'dev_MAIN_TAB1';

async function setScreenStyle(page: Page, style: RegExp) {
  await page.goto('/settings/devices');
  await page.getByRole('cell', { name: /^Waiter Tablet 1/ }).click();
  const dlg = page.getByRole('dialog').last();
  await dlg
    .getByRole('radiogroup', { name: 'Screen style' })
    .getByRole('radio', { name: style })
    .click();
  await dlg.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(1500);
  const dev = (await server('GET', '/settings/devices')).json.find((d: any) => d.id === TABLET);
  return dev?.uiMode ?? null;
}

async function tapModern(page: Page, category: string, product: string) {
  await page
    .getByRole('tab', { name: new RegExp(`^${category}`) })
    .first()
    .click();
  await page
    .getByRole('button', { name: new RegExp(`^${product}`) })
    .first()
    .click();
}

test('Modern mode: takeaway paid, receipt PAID stamp, New sale prints the KOT (A-394, A-408)', async ({
  page,
  browser,
}, info) => {
  const p = problemsOf(page);
  // Owner sets Waiter Tablet 1 to Modern (only that device; the shop stays Classic).
  await signIn(page, OWNER);
  const set = await setScreenStyle(page, /^Modern/);
  await stepCheck(page, info, {
    step: 'Waiter Tablet 1 screen style set to Modern',
    ok: set === 'modern',
    server: { uiMode: set },
    areas: ['ui-mode'],
  });

  const ctx = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    locale: 'en-LK',
    timezoneId: 'Asia/Colombo',
  });
  const tab = await ctx.newPage();
  const tp = problemsOf(tab);
  try {
    await signIn(tab, CASHIER, TABLET);
    await tab.goto('/pos');
    await tab.waitForTimeout(2500);
    const isModern = await tab
      .getByRole('radio', { name: 'Takeaway' })
      .isVisible()
      .catch(() => false);
    await tab.getByRole('radio', { name: 'Takeaway' }).click();
    await tapModern(tab, 'Kottu', 'Veg Kottu');
    await tapModern(tab, 'Beverages', 'Nescafe Coffee');
    const bar = tab.getByRole('button', { name: /View sale/ });
    if (await bar.isVisible().catch(() => false)) await bar.click();
    await tab.getByRole('button', { name: /^Pay ·/ }).click();
    await tab.getByRole('button', { name: 'Exact' }).click();
    await tab.getByRole('button', { name: /^Take / }).click();
    const rc = tab.getByRole('dialog', { name: /Receipt MAIN-/ });
    await rc.waitFor({ timeout: 30_000 });
    const rcText = await rc.innerText();
    const sRc = await shot(tab, '55-modern-receipt');
    await clearPrints(tab);
    await tab.getByRole('button', { name: 'New sale' }).click();
    await tab.waitForTimeout(2500);
    const printed = await prints(tab);
    const num = await lastOrderNumber();
    const o = await orderByNumber(num);
    const kots = await kotsOf(o.id);
    saveState({ modernTakeaway: num });
    await stepCheck(tab, info, {
      step: `Modern ${num}: takeaway paid cash; receipt shows PAID; New sale prints its KOT(s), not the bill`,
      ok:
        isModern &&
        o.status === 'PAID' &&
        /PAID/.test(rcText) &&
        kots.length > 0 &&
        printed.length === kots.length,
      orders: [num],
      shots: [sRc, await shot(tab, '55-modern-after-new-sale')],
      server: {
        ...orderSummary(o),
        kots: kots.map((k: any) => `${k.number} prints=${k.printCount}`),
      },
      note: `receipt: ${rcText.replace(/\n/g, ' ¦ ').slice(0, 250)} || KOT jobs: ${printed.length}`,
      areas: ['A-394', 'A-408', 'ui-mode'],
    });

    // Modern dine-in: Send to kitchen prints at once (no Print / Skip).
    await tab.getByRole('radio', { name: 'Dine-in' }).click();
    const tdlg = tab.getByRole('dialog');
    await tdlg
      .getByRole('button', { name: /Table R2 · Free|Table B2 · Free|Table O2 · Free/ })
      .first()
      .click();
    await tapModern(tab, 'Rice Meals', 'Veg Rice Meal');
    await clearPrints(tab);
    await tab.getByRole('button', { name: /^Send \d+ to kitchen/ }).click();
    await tab.waitForTimeout(2500);
    const sent = await prints(tab);
    const askShown = await tab
      .getByRole('dialog', { name: /Print kitchen tickets/ })
      .isVisible()
      .catch(() => false);
    const dineNum = await lastOrderNumber();
    saveState({ modernDineIn: dineNum });
    await stepCheck(tab, info, {
      step: `Modern dine-in ${dineNum}: Send to kitchen prints the KOT at once, no Print/Skip question`,
      ok: sent.length > 0 && !askShown,
      orders: [dineNum],
      shots: [await shot(tab, '55-modern-send-to-kitchen')],
      note: sent.join(' / ').replace(/\n/g, ' ¦ ').slice(0, 250),
      areas: ['A-408'],
    });
    // Pay it at once (exact cash) so the table is free again.
    const bar2 = tab.getByRole('button', { name: /View sale/ });
    if (await bar2.isVisible().catch(() => false)) await bar2.click();
    await tab.getByRole('button', { name: /^Pay ·/ }).click();
    await tab.getByRole('button', { name: 'Exact' }).click();
    await tab.getByRole('button', { name: /^Take / }).click();
    await tab.getByRole('dialog', { name: /Receipt MAIN-/ }).waitFor({ timeout: 30_000 });
    await tab.getByRole('button', { name: 'New sale' }).click();

    // Open drawer outside a sale: PIN + reason, then it shows in Reports → Drawer opens (A-401).
    const before = (await server('GET', '/pos-config/drawer-events?pageSize=5')).json;
    const n0 = (before?.items ?? before ?? []).length;
    await tab
      .getByRole('button', { name: /^Open drawer/ })
      .first()
      .click();
    await approve(tab, MANAGER_PIN);
    const why = tab.getByRole('dialog', { name: /Why open the drawer/ });
    if (
      await why
        .waitFor({ timeout: 8000 })
        .then(() => true)
        .catch(() => false)
    )
      await reasonStep(tab, /Other|Customer request|Manager/);
    await tab.waitForTimeout(2000);
    const after = (await server('GET', '/pos-config/drawer-events?pageSize=5')).json;
    const list = after?.items ?? after ?? [];
    await stepCheck(tab, info, {
      step: 'Modern: Open drawer (manager PIN + reason) is recorded as a drawer event',
      ok:
        list.length > n0 ||
        (list[0] && Date.now() - new Date(list[0].at ?? list[0].createdAt).getTime() < 60_000),
      shots: [await shot(tab, '55-modern-drawer')],
      server: list[0],
      areas: ['A-401'],
    });
    await finish(tab, info, tp);
  } finally {
    // Restore: Waiter Tablet 1 back to "Same as shop".
    const back = await setScreenStyle(page, /Same as the shop/);
    await stepCheck(page, info, {
      step: 'Waiter Tablet 1 screen style restored to "Same as shop"',
      ok: back === null,
      server: { uiMode: back },
      areas: ['ui-mode'],
    });
    await ctx.close();
  }
  await finish(page, info, p);
});

test('Restore: Waiter Tablet 1 screen style back to "Same as shop"', async ({ page }, info) => {
  await signIn(page, OWNER);
  const back = await setScreenStyle(page, /Same as the shop/);
  await stepCheck(page, info, {
    step: 'Waiter Tablet 1 screen style restored to "Same as shop"',
    ok: back === null,
    server: { uiMode: back },
    areas: ['ui-mode'],
  });
});

test('Modern: Open drawer outside a sale (PIN + reason) is listed in Reports → Drawer opens (A-401)', async ({
  page,
  browser,
}, info) => {
  await signIn(page, OWNER);
  await setScreenStyle(page, /^Modern/);
  const ctx = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    locale: 'en-LK',
    timezoneId: 'Asia/Colombo',
  });
  const tab = await ctx.newPage();
  const tp = problemsOf(tab);
  try {
    await signIn(tab, CASHIER, TABLET);
    await tab.goto('/pos');
    await tab
      .getByRole('button', { name: /^Open drawer/ })
      .first()
      .click();
    await approve(tab, MANAGER_PIN);
    const why = tab.getByRole('dialog', { name: /Why open the drawer/ });
    if (
      await why
        .waitFor({ timeout: 8000 })
        .then(() => true)
        .catch(() => false)
    ) {
      await why.getByRole('radio').first().click();
      await why
        .getByRole('button', { name: /^(Open|Confirm|Continue|Save|OK)/ })
        .last()
        .click();
    }
    await tab.waitForTimeout(2000);
    const sTill = await shot(tab, '55-modern-drawer');
    const list = (await server('GET', '/pos-config/drawer-events?pageSize=5')).json?.items ?? [];
    await page.goto('/reports/drawer');
    await page.waitForTimeout(2500);
    const rep = await page.locator('main').innerText();
    await stepCheck(tab, info, {
      step: 'Modern: Open drawer (manager PIN + reason) is saved and shows in Reports → Drawer opens',
      ok: list.length > 0 && /Suresh Perera|Fathima Nizar/.test(rep),
      shots: [sTill, await shot(page, '55-drawer-report', true)],
      server: list[0],
      note: rep.replace(/\n/g, ' ¦ ').slice(0, 300),
      areas: ['A-401'],
    });
    await finish(tab, info, tp);
  } finally {
    await ctx.close();
    await setScreenStyle(page, /Same as the shop/).catch(() => {});
  }
});
