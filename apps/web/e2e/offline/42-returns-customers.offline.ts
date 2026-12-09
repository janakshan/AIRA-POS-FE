/* eslint-disable @typescript-eslint/no-explicit-any -- QA harness reads raw server JSON */
/**
 * FRONTEND_TICKET_OFFLINE_06, run live: a return, a new customer and a payment on account, all
 * made while the till is offline, then uploaded once each. One till, one browser (a reload takes
 * a snapshot: 12 an hour per till).
 */
import { test, type BrowserContext, type Page } from '@playwright/test';
import { approve, reasonStep, tap } from '../release/pos-helpers';
import {
  MANAGER_PIN,
  OWNER,
  TILL,
  badge,
  cable,
  clearPrints,
  finish,
  nav,
  orderByNumber,
  payExactCash,
  problemsOf,
  prints,
  server,
  sharedTill,
  shot,
  stepCheck,
  waitOffline,
  waitUploaded,
} from './offline-fixtures';

const PROVOKED = /ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|503 /;
const filtered = (p: ReturnType<typeof problemsOf>) => ({
  ...p,
  all: () => p.all().filter((x) => !PROVOKED.test(x.text)),
});

test.describe.configure({ mode: 'serial' });

test.describe('returns and customers offline (OFFLINE-06)', () => {
  let ctx: BrowserContext;
  let page: Page;
  const made: {
    sale?: string | null;
    phone?: string;
    payee?: string;
    before?: number;
    listInfo?: string;
  } = {};

  test.beforeAll(async ({ browser }) => {
    ({ context: ctx, page } = await sharedTill(browser, OWNER, TILL));
    // A shift must be open to sell and to take money.
    await nav(page, '/staff/shifts');
    const open = page.getByRole('button', { name: 'Open shift' });
    const close = page.getByRole('button', { name: /Close shift/ });
    await Promise.race([open.waitFor(), close.first().waitFor()]).catch(() => {});
    if (await open.isVisible()) {
      await page.getByRole('textbox', { name: 'Opening float' }).fill('5000');
      await page.getByRole('textbox', { name: 'Your PIN' }).fill('1111');
      await open.click();
      await close.first().waitFor();
    }
    // A customer who owes money, picked online so the server's balance is known.
    const list = await server('GET', '/customers?page=1&pageSize=100');
    // A ULID id: the server refuses references to seed ids like cus_CORP (BACKEND_TICKET_OFFLINE_18).
    const owes = (list.json?.items ?? []).find(
      (c: any) => /^cus_[0-9A-HJKMNP-TV-Z]{26}$/.test(c.id) && (c.outstandingMinor ?? 0) >= 10_000,
    );
    const owing = (list.json?.items ?? []).filter((c: any) => (c.outstandingMinor ?? 0) > 0);
    made.listInfo = `${list.json?.total} customers; owing: ${owing.map((c: any) => c.id).join(', ')}`;
    made.payee = owes?.id;
    made.before = owes ? owes.outstandingMinor : undefined;
  });
  test.afterAll(async () => {
    await cable(ctx, true).catch(() => {});
    await ctx?.close();
  });

  test('Return offline: a sale made offline is returned with a manager PIN', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await cable(ctx, false);
    await waitOffline(page);
    await nav(page, '/pos');
    await tap(page, 'Kottu & Hoppers', 'Veg Kottu');
    const sale = await payExactCash(page);
    made.sale = sale.number;

    await page.getByRole('button', { name: 'Tools' }).click();
    await page.getByRole('button', { name: 'Check Bills' }).click();
    const hist = page.getByRole('dialog').last();
    await hist
      .getByRole('textbox', { name: /Receipt number/ })
      .or(hist.getByRole('searchbox'))
      .first()
      .fill(sale.number ?? '');
    await page.waitForTimeout(1200);
    await hist.getByRole('button', { name: `Return ${sale.number}` }).click();
    const ret = page.getByRole('dialog').last();
    await ret.waitFor();
    await ret.getByRole('button', { name: /^Increase Veg Kottu/ }).click();
    await ret.getByRole('button', { name: /^Refund/ }).click();
    await clearPrints(page);
    await approve(page, MANAGER_PIN);
    const why = page.getByRole('dialog', { name: /Why is this being returned/ });
    if (
      await why.waitFor({ timeout: 8000 }).then(
        () => true,
        () => false,
      )
    )
      await reasonStep(page);
    const receipt = page.getByRole('dialog', { name: /^Return receipt/ });
    await receipt.waitFor({ timeout: 15_000 }).catch(() => {});
    const sReceipt = await shot(page, '42-return-offline');
    await receipt
      .getByRole('button', { name: 'Print', exact: true })
      .click()
      .catch(() => {});
    await page.waitForTimeout(1200);
    const printed = (await prints(page)).join('\n');
    await stepCheck(page, info, {
      step: `Return of ${sale.number} made offline: return receipt printed from the till`,
      ok: /RTN-MAIN-/.test(printed) && printed.includes(sale.number ?? '?'),
      note: printed.replace(/\n/g, ' ¦ ').slice(0, 400) || 'nothing printed',
      shots: [sReceipt],
      areas: ['OFFLINE-06', 'return'],
    });
    await page.keyboard.press('Escape').catch(() => {});
    await finish(page, info, p);
  });

  test('New customer offline: saved and found by phone at once', async ({}, info) => {
    const p = filtered(problemsOf(page));
    made.phone = `077${String(Date.now()).slice(-7)}`;
    await nav(page, '/customers/new');
    await page.getByLabel(/^Name/).fill(`QA Offline ${made.phone.slice(-4)}`);
    await page.getByLabel(/Phone 1/).fill(made.phone);
    await page.getByRole('button', { name: 'Save customer' }).click();
    await page.waitForTimeout(2000);
    const sSaved = await shot(page, '42-customer-saved');
    const afterSave = (await page.locator('main').innerText()).replace(/\n+/g, ' ¦ ').slice(0, 300);
    await nav(page, '/customers');
    await page.getByRole('searchbox', { name: 'Search customers' }).fill(made.phone);
    await page.waitForTimeout(1500);
    const found = page.getByRole('cell', {
      name: new RegExp(`QA Offline ${made.phone.slice(-4)}`),
    });
    await stepCheck(page, info, {
      step: 'Customer created offline is in the list search straight away',
      ok: await found.isVisible().catch(() => false),
      note: `phone ${made.phone}; after save: ${afterSave}`,
      shots: [sSaved, await shot(page, '42-customer-offline')],
      areas: ['OFFLINE-06', 'customer'],
    });
    await finish(page, info, p);
  });

  test('Payment on account offline: the balance drops at once', async ({}, info) => {
    test.skip(!made.payee, `No customer owes money on this tenant: ${made.listInfo}`);
    const p = filtered(problemsOf(page));
    await nav(page, `/customers/${made.payee}/balance`);
    await page.getByRole('button', { name: 'Receive payment' }).click();
    const dlg = page.getByRole('dialog').last();
    for (const key of '100') await dlg.getByRole('button', { name: key, exact: true }).click();
    await dlg.getByRole('button', { name: /^Receive LKR/ }).click();
    await page.waitForTimeout(2000);
    const text = await page.locator('main').innerText();
    await stepCheck(page, info, {
      step: 'Rs 100.00 received on account offline (keypad 1 0 0): shown on the customer straight away',
      ok: !(await dlg.isVisible().catch(() => false)),
      note: text.replace(/\n+/g, ' ¦ ').slice(0, 300),
      shots: [await shot(page, '42-payment-offline')],
      areas: ['OFFLINE-06', 'customerPayment'],
    });
    await finish(page, info, p);
  });

  test('Back online: the return, the customer and the payment upload once each', async ({}, info) => {
    const p = filtered(problemsOf(page));
    const waiting = await badge(page);
    await cable(ctx, true);
    const uploaded = await waitUploaded(page);
    let refused = '';
    if (!uploaded) {
      const left = await page.evaluate(
        () =>
          new Promise<string>((done) => {
            const req = indexedDB.open('rbp-offline-till');
            req.onsuccess = () => {
              const all = req.result.transaction('outbox').objectStore('outbox').getAll();
              all.onsuccess = () =>
                done(
                  JSON.stringify(
                    all.result.map((e: any) => ({
                      kind: e.kind,
                      status: e.status,
                      attempts: e.attempts,
                      error: e.error ?? e.lastError,
                      data: e.record?.data,
                    })),
                  ),
                );
            };
          }),
      );
      refused += `outbox: ${left.slice(0, 700)} ¦ `;
      await nav(page, '/settings/offline-sync');
      await page.waitForTimeout(2000);
      refused += (await page.locator('main').innerText()).replace(/\n+/g, ' ¦ ').slice(0, 600);
    }

    const order = made.sale ? await orderByNumber(made.sale) : null;
    const returned = order?.lines?.find((l: any) => /Veg Kottu/.test(l.name))?.returnedQuantity;
    await stepCheck(page, info, {
      step: `Return of ${made.sale} on the server: 1 returned`,
      ok: uploaded && returned === 1,
      note: `waiting before ${waiting}; uploaded ${uploaded}; status ${order?.status}; returned ${returned}${refused ? `; sync page: ${refused}` : ''}`,
      areas: ['OFFLINE-06', 'return'],
    });

    // The server keeps numbers as +94…: compare without the leading 0.
    const local = made.phone!.replace(/^0/, '');
    const found = await server('GET', `/customers?search=${local}&page=1&pageSize=20`);
    const hits = (found.json?.items ?? []).filter((c: any) => JSON.stringify(c).includes(local));
    await stepCheck(page, info, {
      step: 'Customer made offline is on the server once',
      ok: hits.length === 1,
      note: `${hits.length} with ${made.phone}; ${found.status} ${JSON.stringify(found.json).slice(0, 200)}`,
      areas: ['OFFLINE-06', 'customer'],
    });

    if (made.payee) {
      const after = (await server('GET', `/customers/${made.payee}`)).json;
      const now = after?.outstandingMinor;
      await stepCheck(page, info, {
        step: 'Payment on account on the server: balance down by Rs 100.00 once',
        ok: made.before !== undefined && made.before - Number(now) === 10_000,
        note: `before ${made.before}; after ${now}`,
        areas: ['OFFLINE-06', 'customerPayment'],
      });
    }
    await finish(page, info, p);
  });
});
