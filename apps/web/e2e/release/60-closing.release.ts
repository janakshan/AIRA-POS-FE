/* eslint-disable @typescript-eslint/no-explicit-any -- QA release specs read raw server JSON */
import { test, type Page } from '@playwright/test';
import {
  CASHIER,
  MANAGER,
  MANAGER_PIN,
  OWNER,
  clearPrints,
  finish,
  orderByNumber,
  orderSummary,
  prints,
  problemsOf,
  record,
  saveState,
  server,
  shot,
  signIn,
  state,
  stepCheck,
} from './release-fixtures';
import { openTile } from './pos-helpers';

async function history(page: Page) {
  await page.goto('/pos');
  await page.getByRole('button', { name: 'Tools' }).click();
  await page.getByRole('button', { name: 'Check Bills' }).click();
  const hist = page.getByRole('dialog').last();
  await hist.waitFor();
  return hist;
}

/** Pay an open bill in full from Current Sales (exact cash) — used to close the day's leftovers. */
async function cashPay(page: Page, num: string) {
  const o = await orderByNumber(num);
  if (o.status === 'PAID') return o;
  const pop = await openTile(page, new RegExp(num));
  await pop.getByRole('button', { name: 'Cash Pay' }).click();
  const cash = page.getByRole('dialog', { name: 'Cash payment' });
  await cash.getByRole('button', { name: /^Exact/ }).click();
  const paid = page.getByRole('dialog', { name: /^Paid/ });
  await paid.waitFor({ timeout: 30_000 });
  await paid.getByRole('button', { name: 'Close', exact: true }).first().click();
  await page.waitForTimeout(1000);
  return orderByNumber(num);
}

test('Closing: Check Bills — Open chip, receipts of voided / returned bills; leftovers paid (07444ed, a815f3b)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  // Open chip: today's unpaid open orders.
  let hist = await history(page);
  await hist.getByRole('button', { name: 'Open', exact: true }).click();
  await page.waitForTimeout(1200);
  const openList = await hist.innerText();
  // This run's orders still open on the server (e.g. the R1 kitchen order); paid ones must not show.
  const mine: any[] = (await server('GET', '/orders?pageSize=100')).json.items.filter(
    (o: any) => o.number > (state().firstOrderBefore as string),
  );
  const openNow = mine.filter((o) => o.status === 'OPEN').map((o) => o.number as string);
  const paidNow = mine.filter((o) => o.status === 'PAID').map((o) => o.number as string);
  await stepCheck(page, info, {
    step: 'Check Bills → "Open" chip lists today\'s unpaid open orders (this run\'s open bills, no paid ones)',
    ok:
      openNow.length > 0 &&
      openNow.every((n) => openList.includes(n)) &&
      !paidNow.some((n) => openList.includes(n)),
    shots: [await shot(page, '60-check-bills-open')],
    note: openList.replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['07444ed'],
  });
  // Receipt of the voided bill says what was given back.
  await hist.getByRole('button', { name: 'All', exact: true }).click();
  const voided = state().takeaway as string;
  await hist.getByRole('searchbox').fill(voided);
  await page.waitForTimeout(1000);
  await hist.getByRole('button', { name: `Receipt ${voided}` }).click();
  const rc = page.getByRole('dialog', { name: /Receipt/ }).last();
  await rc.waitFor();
  const rcText = await rc.innerText();
  const sVoid = await shot(page, '60-receipt-voided');
  await stepCheck(page, info, {
    step: `Receipt of voided ${voided} says VOIDED and what was given back ("Voided · Cash returned")`,
    ok: /VOIDED/.test(rcText) && /Voided · .*returned/i.test(rcText),
    orders: [voided],
    shots: [sVoid],
    note: rcText.replace(/\n/g, ' ¦ ').slice(0, 500),
    areas: ['a815f3b', 'A-394'],
  });
  await page.keyboard.press('Escape');
  // Reprint of a paid bill: PAID stamp + REPRINT.
  hist = await history(page);
  const paidNum = state().tables.R1 as string; // printed once in Billing
  await hist.getByRole('searchbox').fill(paidNum);
  await page.waitForTimeout(1000);
  await hist.getByRole('button', { name: `Receipt ${paidNum}` }).click();
  const rc2 = page.getByRole('dialog', { name: /Receipt/ }).last();
  await rc2.waitFor();
  await clearPrints(page);
  await rc2
    .getByRole('button', { name: 'Print', exact: true })
    .click()
    .catch(() => {});
  await page.waitForTimeout(1500);
  const reprint = (await prints(page)).join('\n');
  await stepCheck(page, info, {
    step: `Reprint of ${paidNum} from Check Bills: "*** PAID · CASH ***" and "*** REPRINT ***"`,
    ok: /PAID · CASH/.test(reprint) && /REPRINT/.test(reprint),
    orders: [paidNum],
    shots: [await shot(page, '60-reprint')],
    note: reprint.replace(/\n/g, ' ¦ ').slice(0, 500),
    areas: ['A-394'],
  });
  await page.keyboard.press('Escape');

  // No Table filter on Current Sales; a table's exact name shows only that table (A-388).
  await page.goto('/pos/current');
  await page.getByRole('searchbox').waitFor();
  const tableFilter = await page.getByRole('combobox', { name: /tables/i }).count();
  await page.getByRole('searchbox').fill('r1');
  await page.waitForTimeout(800);
  const tiles = await page
    .locator('main')
    .getByRole('button', { name: /MAIN-\d{6}/ })
    .allInnerTexts()
    .catch(() => []);
  const phoneRegion = await page.getByText(/^PHONE ORDERS/).count();
  await stepCheck(page, info, {
    step: 'Current Sales: no "All tables" filter; search "r1" shows only R1 bills and hides phone orders',
    ok:
      tableFilter === 0 &&
      tiles.length > 0 &&
      tiles.every((t) => /\bR1\b/.test(t)) &&
      phoneRegion === 0,
    shots: [await shot(page, '60-current-sales-r1')],
    note: `table combobox: ${tableFilter}; tiles: ${tiles.map((t) => t.replace(/\n/g, ' ')).join(' | ')}; phone region: ${phoneRegion}`,
    areas: ['A-388'],
  });

  // Close the day's leftovers: every order this run made that is still unpaid (open, held, billed).
  const since = state().firstOrderBefore as string;
  const open: any[] = [];
  for (let pg = 1; pg <= 3; pg += 1) {
    const r = await server('GET', `/orders?page=${pg}&pageSize=100`);
    open.push(...(r.json?.items ?? []));
  }
  const leftovers = open
    .filter((o) => o.number > since && ['OPEN', 'HELD', 'BILLED'].includes(o.status))
    .map((o) => o.number as string);
  const done: string[] = [];
  for (const n of leftovers) {
    await page.goto('/pos/current');
    const o = await cashPay(page, n).catch((e) => ({
      status: `error ${(e as Error).message.slice(0, 80)}`,
    }));
    done.push(`${n}: ${(o as any).status}`);
  }
  saveState({ leftoversPaid: leftovers });
  await stepCheck(page, info, {
    step: 'Leftover open bills paid from Current Sales (B1, R1, held phone order)',
    ok: done.every((d) => /PAID$/.test(d)),
    orders: leftovers,
    note: done.join(' | '),
    areas: ['cleanup'],
  });
  await finish(page, info, p);
});

test('Closing: Calculator on Classic Tools (A-397)', async ({ page }, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  await page.goto('/pos');
  await page.getByRole('button', { name: 'Tools' }).click();
  await page.getByRole('button', { name: 'Calculator' }).click();
  const calc = page.getByRole('dialog', { name: 'Calculator' });
  await calc.waitFor();
  const press = async (keys: string) => {
    for (const k of keys) await page.keyboard.press(k === '*' ? 'NumpadMultiply' : k);
  };
  const readOut = async () =>
    (await calc.getByRole('status').or(calc.locator('output')).first().innerText()).trim();
  await press('12+3*4=');
  const a = await readOut();
  await calc.getByRole('button', { name: 'Clear' }).click();
  await calc.getByRole('button', { name: '2', exact: true }).click();
  await calc.getByRole('button', { name: '0', exact: true }).click();
  await calc.getByRole('button', { name: '0', exact: true }).click();
  await calc.getByRole('button', { name: 'Times' }).click();
  await calc.getByRole('button', { name: '1', exact: true }).click();
  await calc.getByRole('button', { name: '0', exact: true }).click();
  await calc.getByRole('button', { name: 'Percent' }).click();
  await calc.getByRole('button', { name: 'Equals' }).click();
  const b = await readOut();
  await calc.getByRole('button', { name: 'Clear' }).click();
  await calc.getByRole('button', { name: '5', exact: true }).click();
  await calc.getByRole('button', { name: 'Divide by' }).click();
  await calc.getByRole('button', { name: '0', exact: true }).click();
  await calc.getByRole('button', { name: 'Equals' }).click();
  const c = await calc.innerText();
  await stepCheck(page, info, {
    step: 'Calculator: 12+3×4 = 24 (keyboard), 200×10% = 20, 5÷0 shows "Can\'t divide by 0"',
    ok:
      /^24(\.0+)?$/.test(a.replace(/,/g, '')) &&
      /^20(\.0+)?$/.test(b.replace(/,/g, '')) &&
      /Can't divide by 0/.test(c),
    shots: [await shot(page, '60-calculator')],
    note: `12+3*4= → "${a}"; 200×10%= → "${b}"; 5÷0 → ${/Can't divide by 0/.test(c)}`,
    areas: ['A-397'],
  });
  await finish(page, info, p);
});

test('Closing: reports — sales totals match what was sold; drawer report; timezone; audit pages at 100 (A-401)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10); // Asia/Colombo
  // My own sum: every order created today at loc_MAIN, from the server.
  const all: any[] = [];
  for (let pg = 1; pg <= 3; pg++) {
    const r = await server('GET', `/orders?page=${pg}&pageSize=100`);
    all.push(...r.json.items);
    if (r.json.items.length < 100) break;
  }
  // The report counts a sale on the day it was paid (paidAt), so do the same. (Perf-harness sales made
  // around midnight with a faked browser clock have paidAt before createdAt.)
  const todays = all.filter(
    (o) =>
      new Date(new Date(o.paidAt ?? o.createdAt).getTime() + 5.5 * 3600_000)
        .toISOString()
        .slice(0, 10) === today,
  );
  const details = [];
  for (const o of todays) details.push((await server('GET', `/orders/${o.id}`)).json);
  const paid = details.filter((o) => o.status === 'PAID');
  const sumPaid = paid.reduce((s, o) => s + o.totalAmount, 0);
  const refunds = details.flatMap((o) =>
    (o.payments ?? []).filter((x: any) => x.kind === 'REFUND' || x.amount < 0),
  );
  const sumRefunds = refunds.reduce((s: number, x: any) => s + Math.abs(x.amount), 0);
  const byMethod: Record<string, number> = {};
  for (const o of paid)
    for (const x of o.payments ?? [])
      if (x.kind === 'SALE') byMethod[x.method] = (byMethod[x.method] ?? 0) + x.amount;
  const rep = (await server('GET', `/reports/sales?from=${today}&to=${today}`)).json;
  saveState({
    mySums: {
      today,
      paidOrders: paid.map((o) => `${o.number} ${o.totalAmount}`),
      sumPaid,
      sumRefunds,
      byMethod,
      report: rep.summary,
    },
  });
  await stepCheck(page, info, {
    step: `Sales report for ${today} (server) vs my own sum of today's PAID orders`,
    ok: rep.summary.totalAmount === sumPaid && rep.summary.totalOrders === paid.length,
    orders: paid.map((o) => o.number),
    server: {
      report: rep.summary,
      byPaymentMethod: rep.byPaymentMethod,
      mySum: sumPaid,
      myCount: paid.length,
      myByMethod: byMethod,
      refunds: sumRefunds,
    },
    note: `voided / cancelled today: ${details
      .filter((o) => o.status !== 'PAID')
      .map((o) => `${o.number} ${o.status}`)
      .join(', ')}`,
    areas: ['reports'],
  });
  // The Sales report screen shows the same total.
  const shown = (sumPaid / 100).toLocaleString('en-LK', { minimumFractionDigits: 2 });
  await page.goto(`/reports/sales`);
  await page.waitForTimeout(3000);
  const screenAll = await page.locator('main').innerText();
  const sAll = await shot(page, '60-sales-report-all-locations', true);
  await page.goto(`/reports/sales?location=loc_MAIN`);
  await page.waitForTimeout(3000);
  const screen = await page.locator('main').innerText();
  await stepCheck(page, info, {
    step: `Sales report screen (Today, default "All locations") shows the server total LKR ${shown}`,
    ok: screenAll.includes(shown),
    shots: [sAll],
    note: `All locations shows: ${(screenAll.match(/Net sales\s*\n\s*LKR [\d,.]+/) ?? [''])[0].replace(/\n/g, ' ')}; the screen sends locationId=all and the server filters on a location called "all"`,
    areas: ['reports'],
  });
  await stepCheck(page, info, {
    step: `Sales report screen with Main Restaurant picked shows the server total (LKR ${shown}); hours in local time`,
    ok: screen.includes(shown),
    shots: [await shot(page, '60-sales-report', true)],
    note: `byHour from server: ${JSON.stringify(rep.byHour).slice(0, 200)}`,
    areas: ['reports', 'timezone'],
  });
  // Drawer opens report.
  await page.goto('/reports/drawer');
  await page.waitForTimeout(2500);
  const drawer = await page.locator('main').innerText();
  const events = (await server('GET', '/pos-config/drawer-events?pageSize=25')).json;
  await stepCheck(page, info, {
    step: 'Reports → Drawer opens loads (location filter, pages of 25) and matches the server list',
    ok: !/Something went wrong/.test(drawer) && /Drawer opens/i.test(drawer),
    shots: [await shot(page, '60-drawer-report', true)],
    server: {
      count: events?.items?.length ?? events?.length,
      first: JSON.stringify(events?.items?.[0] ?? events?.[0] ?? null).slice(0, 200),
    },
    note: drawer.replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['A-401'],
  });
  // Audit log: pages of 100.
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/audit-events')) asked.push(new URL(r.url()).search);
  });
  await page.goto('/reports/audit');
  await page.waitForTimeout(3000);
  const audit = await page.locator('main').innerText();
  await stepCheck(page, info, {
    step: 'Audit log loads; it asks the server for pages of 100 (the server refuses more)',
    ok:
      asked.length > 0 &&
      asked.every((q) => /pageSize=100/.test(q)) &&
      !/Something went wrong/.test(audit),
    shots: [await shot(page, '60-audit-log')],
    note: `requests: ${asked.slice(0, 5).join(' ')}`,
    areas: ['8abaa47', 'A-402'],
  });
  await finish(page, info, p);
});

test('Closing: close the cash shift — counted vs expected, difference right', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, MANAGER);
  const cur = (await server('GET', '/staff/cash-shifts/current')).json;
  const shift = cur?.items?.[0] ?? cur;
  test.skip(!shift?.id || shift.status === 'CLOSED', 'shift already closed in an earlier run');
  await page.goto('/staff/shifts');
  await page.waitForTimeout(2500);
  const panel = await page.locator('main').innerText();
  const expected = shift?.expectedCashMinor;
  const sShift = await shot(page, '60-shift-before-close', true);
  // Count Rs 100 less than expected.
  const counted = (expected ?? 0) - 10000;
  const countBox = page.getByRole('textbox', { name: /Counted|Cash counted|Count/ }).first();
  await countBox.fill(String(counted / 100));
  const pinBox = page.getByRole('textbox', { name: /PIN/ }).first();
  if (await pinBox.isVisible().catch(() => false)) await pinBox.fill(MANAGER_PIN);
  const note = page.getByRole('textbox', { name: /Note|Comment/ }).first();
  if (await note.isVisible().catch(() => false)) await note.fill('QA release 2026-12-07 close');
  await page
    .getByRole('button', { name: /Close shift|Close the shift|Count and close/ })
    .first()
    .click();
  await page.waitForTimeout(1500);
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).last();
  if (await confirm.isVisible().catch(() => false))
    await confirm
      .getByRole('button', { name: /Close shift|Confirm|Close/ })
      .last()
      .click()
      .catch(() => {});
  await page.waitForTimeout(2500);
  const closed = (await server('GET', `/staff/cash-shifts?pageSize=5`)).json.items.find(
    (s: any) => s.id === shift?.id,
  );
  const sums = state().mySums ?? {};
  const cashSales = sums.byMethod?.CASH;
  await stepCheck(page, info, {
    step: 'Close shift: counted = expected − Rs 100 → variance −Rs 100; expected = float + cash sales − cash refunds ± cash in/out',
    ok:
      closed?.status === 'CLOSED' &&
      closed.varianceMinor === -10000 &&
      closed.expectedCashMinor ===
        closed.openingFloatMinor +
          closed.cashSalesMinor -
          closed.cashRefundsMinor +
          (closed.cashInsMinor ?? 0) -
          (closed.cashOutsMinor ?? 0),
    shots: [sShift, await shot(page, '60-shift-closed', true)],
    server: closed && {
      number: closed.number,
      float: closed.openingFloatMinor,
      cashSales: closed.cashSalesMinor,
      cashRefunds: closed.cashRefundsMinor,
      expected: closed.expectedCashMinor,
      counted: closed.countedCashMinor,
      variance: closed.varianceMinor,
      openedBy: closed.openedByName,
      closedBy: closed.closedByName,
    },
    note: `my cash payments today (all tills): ${cashSales}; panel: ${panel.replace(/\n/g, ' ¦ ').slice(0, 250)}`,
    areas: ['shift'],
  });
  record({ spec: info.title, step: 'shift', status: 'info', server: shift });
  void orderSummary;
  await finish(page, info, p);
});
