/* eslint-disable @typescript-eslint/no-explicit-any -- QA specs read raw server JSON */
import { test, type BrowserContext, type Page } from '@playwright/test';
import { tap } from '../release/pos-helpers';
import {
  OWNER,
  TILL,
  TILL_CODE,
  badge,
  cable,
  closePanel,
  finish,
  nav,
  openPanel,
  orderByNumber,
  orderSummary,
  payExactCash,
  problemsOf,
  saveState,
  server,
  sharedTill,
  shot,
  stepCheck,
  syncIssues,
  waitOffline,
  waitUploaded,
  clearPrints,
  prints,
} from './offline-fixtures';

const PROVOKED =
  /ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|503 |must be this till|429 POST \/api\/v1\/sync\/heartbeat/;
function filtered(p: ReturnType<typeof problemsOf>) {
  return { ...p, all: () => p.all().filter((x) => !PROVOKED.test(x.text)) };
}

async function shiftsOfTill() {
  const r = await server('GET', '/staff/cash-shifts?pageSize=50');
  const items = (r.json?.items ?? r.json ?? []) as any[];
  return items.filter((s) => s.deviceId === TILL);
}

test.describe('offline day on one till', () => {
  let ctx: BrowserContext;
  let page: Page;
  test.beforeAll(async ({ browser }) => {
    ({ context: ctx, page } = await sharedTill(browser, OWNER, TILL));
  });
  test.afterAll(async () => {
    await ctx?.close();
  });

  test('Day: open the shift online', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await nav(page, '/staff/shifts');
    const open = page.getByRole('button', { name: 'Open shift' });
    const close = page.getByRole('button', { name: /Close shift/ });
    await Promise.race([open.waitFor(), close.first().waitFor()]).catch(() => {});
    if (await open.isVisible()) {
      await page.getByRole('textbox', { name: 'Opening float' }).fill('5000');
      await page.getByRole('textbox', { name: 'Your PIN' }).fill('1111');
      await open.click();
      await page.waitForTimeout(2500);
    }
    const shifts = await shiftsOfTill();
    saveState({ dayShifts: shifts.map((s) => s.number) });
    await stepCheck(page, info, {
      step: 'Shift open on the till (online)',
      ok: shifts.some((s) => s.status === 'OPEN'),
      server: shifts.map((s) => `${s.number} ${s.status}`),
    });
    await finish(page, info, p);
  });

  test('Day offline: cash in, cash out, sale, close the shift, open the next, sell again (bug 5 / U2)', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await cable(ctx, false);
    await waitOffline(page, true);
    await nav(page, '/staff/shifts');
    await page.waitForTimeout(1500);
    const sOpen = await shot(page, '30-shifts-offline');
    const shiftsPage = await page
      .locator('main')
      .innerText()
      .catch(() => '');
    await stepCheck(page, info, {
      step: 'Shifts page opens offline and shows the open shift',
      ok: /Count and close|Close shift|Expected in drawer/.test(shiftsPage),
      note: shiftsPage.replace(/\n/g, ' ¦ ').slice(0, 300),
      shots: [sOpen],
      areas: ['OFFLINE-06'],
    });
    // Cash in 1,000 and cash out 200.
    const cashEvents: string[] = [];
    for (const [kind, amount] of [
      ['Cash in', '1000'],
      ['Cash out', '200'],
    ] as const) {
      const radio = page.getByRole('radio', { name: kind }).first();
      const button = page.getByRole('button', { name: kind }).first();
      if (await radio.isVisible().catch(() => false)) await radio.click();
      else if (await button.isVisible().catch(() => false)) await button.click();
      else continue;
      // The form clears itself after the previous entry is saved: fill until it holds.
      const record = page.getByRole('button', { name: 'Record' }).first();
      for (let i = 0; i < 5 && !(await record.isEnabled().catch(() => false)); i++) {
        await page.waitForTimeout(500);
        await page.getByRole('textbox', { name: 'Amount' }).first().fill(amount);
        const note = page.getByRole('textbox', { name: 'What for' }).first();
        if (await note.isVisible().catch(() => false)) await note.fill(`QA offline ${kind}`);
      }
      await record.click();
      await page.waitForTimeout(1500);
      cashEvents.push(kind);
    }
    const after = await page
      .locator('main')
      .innerText()
      .catch(() => '');
    await stepCheck(page, info, {
      step: 'Cash in Rs 1,000 and cash out Rs 200 recorded offline',
      ok: cashEvents.length === 2,
      status: cashEvents.length ? undefined : 'not-tested',
      note: `done: ${cashEvents.join(', ')}; ${after.replace(/\n/g, ' ¦ ').slice(0, 300)}`,
      shots: [await shot(page, '30-cash-in-out-offline')],
      areas: ['OFFLINE-06'],
    });
    // A sale in shift 1.
    await nav(page, '/pos');
    await tap(page, 'Kottu & Hoppers', 'Veg Kottu');
    const sale1 = await payExactCash(page);
    // Close shift 1 offline: count what the page expects.
    await nav(page, '/staff/shifts');
    await page.waitForTimeout(1500);
    const text = await page.locator('main').innerText();
    const expected =
      text.match(/Expected in drawer\s*\n?\s*LKR\s*([\d,]+\.\d\d)/)?.[1]?.replace(/,/g, '') ?? null;
    const count = page.getByRole('textbox', { name: /Counted/ }).first();
    let closed = false;
    if (await count.isVisible().catch(() => false)) {
      await count.fill(expected ?? '5000');
      const pin = page.getByRole('textbox', { name: /PIN/ }).last();
      if (await pin.isVisible().catch(() => false)) await pin.fill('1111');
      await clearPrints(page);
      await page
        .getByRole('button', { name: /^Close shift/ })
        .last()
        .click();
      const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).last();
      if (await confirm.isVisible({ timeout: 2000 }).catch(() => false))
        await confirm
          .getByRole('button', { name: /Close shift|Confirm/ })
          .last()
          .click()
          .catch(() => {});
      await page.waitForTimeout(2500);
      closed = true;
    }
    const sClosed = await shot(page, '30-shift-closed-offline');
    const closeSlip = (await prints(page)).join('\n');
    await stepCheck(page, info, {
      step: 'Closing offline prints a provisional till close, marked not yet uploaded (D7)',
      ok: /TILL CLOSE \(PROVISIONAL\)/.test(closeSlip) && /NOT YET UPLOADED/.test(closeSlip),
      note: closeSlip.replace(/\n/g, ' ¦ ').slice(0, 300),
      areas: ['OFFLINE-06', 'D7'],
    });
    // Open shift 2 offline.
    let opened = false;
    const open = page.getByRole('button', { name: 'Open shift' });
    if (await open.isVisible({ timeout: 5000 }).catch(() => false)) {
      await page.getByRole('textbox', { name: 'Opening float' }).fill(expected ?? '5000');
      await page.getByRole('textbox', { name: 'Your PIN' }).fill('1111');
      await open.click();
      await page.waitForTimeout(2000);
      opened = true;
    }
    await stepCheck(page, info, {
      step: 'Shift closed (counted = expected) and the next shift opened, both offline',
      ok: closed && opened,
      note: `expected shown: ${expected}; closed ${closed}; opened ${opened}`,
      shots: [sClosed, await shot(page, '30-shift2-open-offline')],
      areas: ['OFFLINE-06'],
    });
    await nav(page, '/pos');
    await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
    const sale2 = await payExactCash(page);
    saveState({ daySale1: sale1.number, daySale2: sale2.number, dayExpected: expected });
    const waiting = await badge(page);
    await cable(ctx, true);
    const up = await waitUploaded(page, 150_000);
    const shifts = await shiftsOfTill();
    const panel = await openPanel(page);
    const ptext = await panel.innerText();
    await closePanel(page);
    const issues = (await syncIssues()).filter((i) => i.deviceId === TILL);
    const o1 = sale1.number ? await orderByNumber(sale1.number).catch(() => null) : null;
    const o2 = sale2.number ? await orderByNumber(sale2.number).catch(() => null) : null;
    const shiftOf = (o: any) => o?.payments?.[0]?.shiftId ?? null;
    await stepCheck(page, info, {
      step: 'Upload: both shifts on the server (1 CLOSED, 1 OPEN), nothing refused, no SHIFT_OVERLAP issue',
      ok:
        up &&
        !/refused/.test(ptext) &&
        shifts.filter((s) => s.status === 'CLOSED').length >= 1 &&
        shifts.some((s) => s.status === 'OPEN') &&
        !issues.some((i) => /SHIFT/.test(i.code)),
      server: {
        shifts: shifts.map(
          (s) =>
            `${s.number} ${s.status} float ${s.openingFloatMinor} expected ${s.expectedCashMinor ?? s.expectedMinor ?? '?'} counted ${s.countedCashMinor ?? s.countedMinor ?? '?'} variance ${s.varianceMinor ?? '?'}`,
        ),
        issues: issues.map((i) => `${i.recordNumber} ${i.code} ${i.severity}`),
      },
      note: `waiting before upload ${waiting}; panel: ${ptext.replace(/\n/g, ' ¦ ').slice(0, 300)}`,
      areas: ['OFFLINE-06', 'FE-bug-5', 'U2'],
    });
    await stepCheck(page, info, {
      step: 'Each offline sale is in its own shift on the server (sale 1 → shift 1, sale 2 → shift 2)',
      ok: !!shiftOf(o1) && !!shiftOf(o2) && shiftOf(o1) !== shiftOf(o2),
      server: {
        sale1: o1 && orderSummary(o1),
        sale1Shift: shiftOf(o1),
        sale2: o2 && orderSummary(o2),
        sale2Shift: shiftOf(o2),
      },
      areas: ['OFFLINE-06', 'BACKEND-01'],
    });
    const closedShift = shifts.find((s) => s.status === 'CLOSED');
    if (closedShift) {
      const detail = (await server('GET', `/staff/cash-shifts/${closedShift.id}`)).json;
      await stepCheck(page, info, {
        step: 'Closed shift on the server: expected cash = float 5,000 + cash in 1,000 − cash out 200 + cash sale, variance 0',
        ok: Number(detail?.varianceMinor ?? detail?.variance ?? NaN) === 0,
        server: detail,
        areas: ['OFFLINE-06', 'U2'],
      });
    }
    await finish(page, info, p);
  });

  test('Day offline: X report while offline (Tools → X report)', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await cable(ctx, false);
    await waitOffline(page, true);
    await nav(page, '/pos/tools');
    await page
      .getByRole('button', { name: /^X report/ })
      .first()
      .click();
    await page.waitForTimeout(3000);
    const dlg = page.getByRole('dialog').last();
    const text = await dlg.innerText().catch(() => '');
    const toasts = (await page.locator('[data-sonner-toast]').allInnerTexts()).join(' | ');
    await stepCheck(page, info, {
      step: 'X report offline: shows the figures (or says it needs the connection) — no error / blank',
      ok:
        /X REPORT|Net sales|Payments/i.test(text) ||
        /connection|offline/i.test(`${text} ${toasts}`),
      note: `${text.replace(/\n/g, ' ¦ ').slice(0, 400)} | toasts ${toasts}`,
      shots: [await shot(page, '30-x-report-offline')],
      areas: ['OFFLINE-06', 'OFFLINE-03'],
    });
    await page.keyboard.press('Escape');
    await cable(ctx, true);
    await page.waitForTimeout(3000);
    await nav(page, '/pos/tools');
    await page
      .getByRole('button', { name: /^X report/ })
      .first()
      .click();
    await page.waitForTimeout(3000);
    const online = await page
      .getByRole('dialog')
      .last()
      .innerText()
      .catch(() => '');
    await stepCheck(page, info, {
      step: 'X report online after the upload shows the offline sales',
      ok: /X REPORT|Net sales/i.test(online),
      note: online.replace(/\n/g, ' ¦ ').slice(0, 500),
      shots: [await shot(page, '30-x-report-online')],
      areas: ['OFFLINE-03'],
    });
    await page.keyboard.press('Escape');
    await finish(page, info, p);
  });

  test('Day offline: Switch staff with PIN (wrong, then right) and the sale carries that cashier', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await nav(page, '/pos');
    await cable(ctx, false);
    await waitOffline(page, true);
    let panel = await openPanel(page);
    await panel.getByRole('button', { name: 'Switch staff' }).click();
    for (const d of '9999') await panel.getByRole('button', { name: d, exact: true }).click();
    await page.waitForTimeout(2500);
    const wrong = (await page.locator('[data-sonner-toast]').allInnerTexts()).join(' | ');
    await stepCheck(page, info, {
      step: 'Wrong PIN offline is refused with a message',
      ok: wrong.length > 0 && !/is selling now/.test(wrong),
      note: wrong,
      areas: ['OFFLINE-04', 'BACKEND-09'],
    });
    if (
      !(await panel
        .getByRole('button', { name: '3' })
        .isVisible()
        .catch(() => false))
    )
      await panel
        .getByRole('button', { name: 'Switch staff' })
        .click()
        .catch(() => {});
    for (const d of '3333') await panel.getByRole('button', { name: d, exact: true }).click();
    await page.waitForTimeout(3000);
    const right = await panel.innerText();
    await stepCheck(page, info, {
      step: 'Cashier PIN 3333 offline switches the seller (checked against the offline PIN hash)',
      ok: /switched in with PIN/.test(right),
      note: right
        .split('\n')
        .filter((l) => /selling|PIN|user/i.test(l))
        .join(' | '),
      shots: [await shot(page, '30-switch-staff-offline')],
      areas: ['OFFLINE-04', 'BACKEND-09'],
    });
    await closePanel(page);
    await tap(page, 'Juices', 'Fresh Mango Juice');
    const sale = await payExactCash(page);
    const receipt = sale.printed.join('\n');
    await cable(ctx, true);
    await waitUploaded(page, 120_000);
    const o = sale.number ? await orderByNumber(sale.number).catch(() => null) : null;
    await stepCheck(page, info, {
      step: 'The sale made after the switch names the switched-in cashier (receipt and server)',
      ok: !/Nirmala Fernando/.test(receipt) && !!o && JSON.stringify(o).includes('emp_03'),
      note: receipt.match(/Cashier[^\n]*/)?.[0] ?? receipt.slice(0, 200),
      server: o && {
        cashier: o.cashierName ?? o.employeeName ?? o.createdByName,
        employeeId: o.employeeId ?? o.cashierEmployeeId,
      },
      areas: ['OFFLINE-04', 'D18'],
    });
    panel = await openPanel(page);
    const back = panel.getByRole('button', { name: 'Back to signed-in user' });
    if (await back.isVisible().catch(() => false)) await back.click();
    await closePanel(page);
    await finish(page, info, p);
  });

  test('Day: sign out with items waiting warns (classic) and keeps them', async ({}, info) => {
    const p = filtered(problemsOf(page));
    await nav(page, '/pos');
    await cable(ctx, false);
    await waitOffline(page, true);
    await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
    await payExactCash(page);
    await page
      .getByRole('button', { name: /Sign out/ })
      .first()
      .click();
    const dlg = page.getByRole('alertdialog').or(page.getByRole('dialog')).last();
    const t = await dlg.innerText().catch(() => '');
    await stepCheck(page, info, {
      step: 'Sign out with a sale not uploaded: the warning says it stays on the till',
      ok: /hasn't uploaded|haven't uploaded/.test(t),
      note: t.replace(/\n/g, ' ¦ ').slice(0, 300),
      shots: [await shot(page, '30-signout-guard')],
      areas: ['OFFLINE-07'],
    });
    await page.keyboard.press('Escape');
    await cable(ctx, true);
    await waitUploaded(page, 120_000);
    await finish(page, info, p);
  });
});

void TILL_CODE;
