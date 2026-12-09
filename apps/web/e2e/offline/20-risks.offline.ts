/* eslint-disable @typescript-eslint/no-explicit-any -- QA specs read raw server JSON */
import { test, type BrowserContext, type Page } from '@playwright/test';
import { addToTable, approve, continueSale, seat, tap } from '../release/pos-helpers';
import {
  OWNER,
  TILL,
  TILL2,
  TILL_CODE,
  badge,
  cable,
  closePanel,
  device,
  finish,
  nav,
  openPanel,
  orderByNumber,
  orderSummary,
  payExactCash,
  problemsOf,
  saveState,
  server,
  setBusiness,
  setDevice,
  sharedTill,
  shot,
  signIn,
  statusButton,
  stepCheck,
  syncIssues,
  waitOffline,
  waitUploaded,
} from './offline-fixtures';

const PROVOKED =
  /ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|503 |must be this till|429 GET \/api\/v1\/sync\/snapshot/;
function filtered(p: ReturnType<typeof problemsOf>) {
  return { ...p, all: () => p.all().filter((x) => !PROVOKED.test(x.text)) };
}

test('F-04 repro: the snapshot is refused (429) on a fresh till, then the connection drops → Pay', async ({
  page,
  context,
}, info) => {
  const p = filtered(problemsOf(page));
  // Faked here, so the till's real snapshot budget is not spent.
  await page.route('**/api/v1/sync/snapshot', (r) =>
    r.fulfill({
      status: 429,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests from this till. Please wait a moment.',
          details: { retryAfterSeconds: 3500 },
        },
      }),
    }),
  );
  await signIn(page, OWNER, TILL2);
  await page.goto('/pos');
  await statusButton(page).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(6000);
  const panel = await openPanel(page);
  const before = await panel.innerText();
  await closePanel(page);
  await cable(context, false);
  await waitOffline(page, true);
  const banner = await page
    .getByRole('status')
    .filter({ hasText: /offline/i })
    .first()
    .innerText()
    .catch(() => '');
  await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
  await page.getByRole('button', { name: /^CASH/ }).click();
  await page
    .getByRole('dialog', { name: 'Cash payment' })
    .getByRole('button', { name: /^Exact/ })
    .click();
  const paid = await page
    .getByRole('dialog', { name: /^Paid/ })
    .waitFor({ timeout: 12_000 })
    .then(() => true)
    .catch(() => false);
  const toasts = await page.locator('[data-sonner-toast]').allInnerTexts();
  // The reason stays in the payment dialog (a toast alone is gone before it is read).
  const inDialog = await page
    .getByRole('dialog', { name: 'Cash payment' })
    .innerText()
    .catch(() => '');
  const sPay = await shot(page, '20-F04-pay-no-copy');
  await stepCheck(page, info, {
    step: 'No complete copy (snapshot refused) and offline: Pay either works or says clearly that it can’t',
    ok: paid || /no offline copy/i.test(`${inDialog} ${toasts.join(' ')}`),
    note: `paid ${paid}; toasts ${JSON.stringify(toasts)}; dialog says "${(inDialog.match(/[^\n]*no offline copy[^\n]*/i) ?? [''])[0]}"; banner "${banner}"; panel before: ${before.replace(/\n/g, ' ¦ ').slice(0, 400)}`,
    shots: [sPay],
    areas: ['OFFLINE-04', 'OFFLINE-05', 'F-04'],
  });
  await stepCheck(page, info, {
    step: 'Without a copy the till must not promise "sales go on" (banner / ready list)',
    ok: !/sales go on/.test(banner) && /no offline copy/i.test(banner),
    note: banner,
    areas: ['OFFLINE-04', 'F-04'],
  });
  await page.keyboard.press('Escape');
  await cable(context, true);
  await page.unroute('**/api/v1/sync/snapshot');
  await finish(page, info, p);
});

test.describe('risks on one till session', () => {
  let ctx: BrowserContext;
  let page: Page;
  test.beforeAll(async ({ browser }) => {
    ({ context: ctx, page } = await sharedTill(browser, OWNER, TILL));
  });
  test.afterAll(async () => {
    await ctx?.close();
  });

  test('Risk: table opened online (KOT sent), more added and paid offline → no false CONFLICT (X2)', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await seat(page, 'B1');
    await tap(page, 'Rice Meals', 'Chicken Rice Meal');
    const sent = await addToTable(page);
    const number =
      sent.number ??
      ((await server('GET', '/orders?pageSize=10')).json.items as any[]).find(
        (o) => o.tableName === 'B1' && o.status === 'OPEN',
      )?.number;
    await cable(ctx, false);
    await waitOffline(page, true);
    await continueSale(page, new RegExp(`^B1 ${number}`));
    await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
    const paid = await payExactCash(page);
    await stepCheck(page, info, {
      step: `Table B1 (${number}, sent to kitchen online) gets one more item and is paid offline`,
      ok: /Paid/.test(paid.text),
      note: paid.text.replace(/\n/g, ' ¦ ').slice(0, 200),
      shots: [await shot(page, '20-b1-paid-offline')],
    });
    await cable(ctx, true);
    const up = await waitUploaded(page, 120_000);
    const o = number ? await orderByNumber(number).catch(() => null) : null;
    const issues = (await syncIssues()).filter((i) => i.recordNumber === number);
    saveState({ conflictOrder: number });
    await stepCheck(page, info, {
      step: 'Upload: the order is PAID with both lines, and no false CONFLICT issue',
      ok:
        up &&
        o?.status === 'PAID' &&
        (o?.lines ?? []).length >= 2 &&
        !issues.some((i) => i.code === 'CONFLICT'),
      server: {
        order: o ? orderSummary(o) : null,
        issues: issues.map(
          (i) => `${i.code} ${i.severity} ${JSON.stringify(i.detail).slice(0, 200)}`,
        ),
      },
      areas: ['OFFLINE-05', 'BACKEND-11', 'X2'],
    });
    await finish(page, info, p);
  });

  test('Risk: sale made offline, back online but upload blocked → Check Bills / reprint (bug 4)', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await cable(ctx, false);
    await waitOffline(page, true);
    await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
    const paid = await payExactCash(page);
    await page.route('**/api/v1/sync/upload', (r) => r.abort('connectionrefused'));
    await cable(ctx, true);
    await page.waitForTimeout(12_000);
    await nav(page, '/pos/tools');
    await page
      .getByRole('button', { name: /^Check Bills/ })
      .first()
      .click();
    await page.waitForTimeout(3000);
    const search = page.getByRole('searchbox').first();
    if (await search.isVisible().catch(() => false)) await search.fill(paid.number ?? '');
    await page.waitForTimeout(1500);
    const sList = await shot(page, '20-check-bills-before-upload');
    const row = page.getByText(paid.number ?? 'none').first();
    const seen = await row.isVisible().catch(() => false);
    let msg = '';
    let detail = '';
    if (seen) {
      await row.click();
      await page.waitForTimeout(2000);
      detail = await page
        .getByRole('dialog')
        .last()
        .innerText()
        .catch(() => '');
      const rep = page.getByRole('button', { name: /Reprint|^Print/ }).first();
      if (await rep.isVisible().catch(() => false)) {
        await rep.click();
        await page.waitForTimeout(2500);
      }
      msg = (await page.locator('[data-sonner-toast]').allInnerTexts()).join(' | ');
      await page.keyboard.press('Escape');
    }
    await stepCheck(page, info, {
      step: 'Online again, sale still waiting to upload: it shows in Check Bills and reprints (no "not found")',
      ok: seen && !/not found|Something went wrong/i.test(`${msg} ${detail}`),
      note: `number ${paid.number}; listed ${seen}; toasts: ${msg}; detail: ${detail.replace(/\n/g, ' ¦ ').slice(0, 200)}`,
      shots: [sList, await shot(page, '20-reprint-before-upload')],
      areas: ['OFFLINE-05', 'FE-bug-4'],
    });
    await page.unroute('**/api/v1/sync/upload');
    const panel = await openPanel(page);
    await panel.getByRole('button', { name: 'Sync now' }).click();
    await closePanel(page);
    const up = await waitUploaded(page, 120_000);
    await stepCheck(page, info, { step: 'Once uploads go through again the sale uploads', ok: up });
    await nav(page, '/pos');
    await finish(page, info, p);
  });

  test('Risk: shop turns Offline selling off while a till still has a sale waiting (D2)', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await cable(ctx, false);
    await waitOffline(page, true);
    await tap(page, 'Juices', 'Fresh Mango Juice');
    const paid = await payExactCash(page);
    await setBusiness({ offlineSelling: false });
    let o: any;
    try {
      await cable(ctx, true);
      await page.waitForTimeout(25_000);
      o = paid.number ? await orderByNumber(paid.number).catch(() => null) : null;
      const visible = await statusButton(page)
        .isVisible()
        .catch(() => false);
      await stepCheck(page, info, {
        step: 'Offline selling turned off: the sale already made still reaches the server',
        ok: !!o,
        server: o ? orderSummary(o) : 'not on server',
        note: `${paid.number}; header button still shown: ${visible}; badge ${visible ? await badge(page) : 'n/a'}`,
        shots: [await shot(page, '20-offline-off-pending')],
        areas: ['BACKEND-11', 'BACKEND-12', 'D2'],
      });
    } finally {
      await setBusiness({ offlineSelling: true });
    }
    if (!o) {
      const panel = await openPanel(page).catch(() => null);
      if (panel) {
        await panel
          .getByRole('button', { name: 'Sync now' })
          .click()
          .catch(() => {});
        await closePanel(page);
      }
      const up = await waitUploaded(page, 120_000);
      await stepCheck(page, info, { step: 'Offline selling back on: the sale uploads', ok: up });
    }
    await finish(page, info, p);
  });

  test('Risk (modern): offline sale + drawer opened offline → both upload, nothing refused (bug 1)', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await setDevice(TILL, { uiMode: 'modern' });
    try {
      // The screen style comes with /me: one reload (one snapshot).
      await page.reload();
      await statusButton(page).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(5000);
      await cable(ctx, false);
      await waitOffline(page, true);
      await page
        .getByRole('radio', { name: 'Takeaway' })
        .click()
        .catch(() => {});
      await page
        .getByRole('tab', { name: /^Kottu/ })
        .first()
        .click();
      await page
        .getByRole('button', { name: /^Veg Kottu/ })
        .first()
        .click();
      const bar = page.getByRole('button', { name: /View sale/ });
      if (await bar.isVisible().catch(() => false)) await bar.click();
      let tried = false;
      const btn = page.getByRole('button', { name: /Open drawer/ }).first();
      if (await btn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await btn.click();
        await approve(page, '2222');
        const why = page.getByRole('dialog', { name: /Why open the drawer/ });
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
        await page.waitForTimeout(2000);
        tried = true;
      }
      await page.getByRole('button', { name: /^Pay ·/ }).click();
      await page.getByRole('button', { name: 'Exact' }).click();
      await page.getByRole('button', { name: /^Take / }).click();
      const rc = page.getByRole('dialog', { name: /Receipt MAIN-/ });
      const shown = await rc
        .waitFor({ timeout: 20_000 })
        .then(() => true)
        .catch(() => false);
      const number = (shown ? await rc.innerText() : '').match(/MAIN-\d{2}-\d{6}/)?.[0] ?? null;
      await stepCheck(page, info, {
        step: 'Modern till offline: takeaway paid, receipt with the till number',
        ok: shown && new RegExp(`MAIN-${TILL_CODE}-`).test(number ?? ''),
        note: String(number),
        shots: [await shot(page, '20-modern-offline-receipt')],
        areas: ['OFFLINE-05', 'modern'],
      });
      if (shown)
        await page
          .getByRole('button', { name: 'New sale' })
          .click()
          .catch(() => {});
      const offlineCount = await badge(page);
      const toasts = await page.locator('[data-sonner-toast]').allInnerTexts();
      await cable(ctx, true);
      await page.waitForTimeout(20_000);
      // Read the header badge before the panel opens: the open panel hides the header.
      const waitingAfter = await badge(page);
      const panel = await openPanel(page);
      const text = await panel.innerText();
      await stepCheck(page, info, {
        step: 'Drawer opened offline: after the connection returns nothing is left refused (badge 0)',
        ok: tried && !/refused/.test(text) && waitingAfter === 0,
        status: tried ? undefined : 'not-tested',
        note: `tried ${tried}; waiting while offline ${offlineCount}; toasts ${toasts.join(' | ')}; panel: ${text.replace(/\n/g, ' ¦ ').slice(0, 450)}`,
        shots: [await shot(page, '20-drawer-offline-panel')],
        areas: ['OFFLINE-06', 'FE-bug-1'],
      });
      await closePanel(page);
      const o = number ? await orderByNumber(number).catch(() => null) : null;
      await stepCheck(page, info, {
        step: 'Modern offline sale uploaded PAID',
        ok: o?.status === 'PAID',
        server: o ? orderSummary(o) : 'not on server',
      });
      if ((await badge(page)) > 0) {
        await page
          .getByRole('button', { name: /Sign out/ })
          .first()
          .click()
          .catch(() => {});
        const dlg = page.getByRole('dialog').last();
        const t = await dlg.innerText().catch(() => '');
        await stepCheck(page, info, {
          step: 'Sign out with items not uploaded warns how many stay on the till',
          ok: /hasn't uploaded|haven't uploaded/.test(t),
          note: t.replace(/\n/g, ' ¦ ').slice(0, 300),
          shots: [await shot(page, '20-signout-guard')],
          areas: ['OFFLINE-07'],
        });
        await page.keyboard.press('Escape');
      }
      await page.evaluate(async () => {
        const db: IDBDatabase = await new Promise((ok) => {
          const q = indexedDB.open('rbp-offline-till');
          q.onsuccess = () => ok(q.result);
        });
        const s = db.transaction('outbox', 'readwrite').objectStore('outbox');
        const all: any[] = await new Promise((ok) => {
          const q = s.getAll();
          q.onsuccess = () => ok(q.result);
        });
        for (const e of all) if (e.kind === 'drawerOpen') s.delete(e.id);
      });
    } finally {
      await setDevice(TILL, { uiMode: null });
    }
    await finish(page, info, p);
  });

  test('Risk: till switched off as an offline till (Devices) → button and local copy go', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await setDevice(TILL, { offlineTill: false });
    try {
      await page.reload();
      await page.waitForTimeout(8000);
      const shown = await statusButton(page)
        .isVisible()
        .catch(() => false);
      const rows = await page.evaluate(async () => {
        const db: IDBDatabase = await new Promise((ok) => {
          const r = indexedDB.open('rbp-offline-till');
          r.onsuccess = () => ok(r.result);
        });
        return await new Promise<number>((ok) => {
          const r = db.transaction('whole').objectStore('whole').count();
          r.onsuccess = () => ok(r.result);
        });
      });
      await stepCheck(page, info, {
        step: 'Not an offline till any more: header button hidden, local copy (customers) cleared',
        ok: !shown && rows === 0,
        note: `button ${shown}; whole rows left ${rows}`,
        areas: ['OFFLINE-07'],
      });
    } finally {
      await setDevice(TILL, { offlineTill: true });
    }
    const d = await device(TILL);
    await stepCheck(page, info, {
      step: 'Switching "Offline till" off and on keeps the pairing (info)',
      ok: true,
      status: 'info',
      server: { paired: d.paired, offlineTill: d.offlineTill },
    });
    await finish(page, info, p);
  });
});
