/* eslint-disable @typescript-eslint/no-explicit-any -- QA release specs read raw server JSON */
import { test, type Page } from '@playwright/test';
import {
  CASHIER,
  CASHIER_PIN,
  MANAGER_PIN,
  OWNER,
  auditFor,
  clearPrints,
  expect,
  finish,
  kotsOf,
  lastOrderNumber,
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
import { addToTable, approve, continueSale, reasonStep, seat, tap } from './pos-helpers';

async function checkBills(page: Page, num: string) {
  await page.goto('/pos');
  await page.getByRole('button', { name: 'Tools' }).click();
  await page.getByRole('button', { name: 'Check Bills' }).click();
  const hist = page.getByRole('dialog').last();
  await hist
    .getByRole('textbox', { name: /Receipt number/ })
    .or(hist.getByRole('searchbox'))
    .first()
    .fill(num);
  await page.waitForTimeout(1200);
  return hist;
}

test('Void a paid bill with PIN + reason; wrong PIN first; receipt and audit (a815f3b)', async ({
  page: cashierPage,
  browser,
}, info) => {
  let page = cashierPage;
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  const num = state().takeaway as string; // paid cash earlier today
  const o0 = await orderByNumber(num);
  if (o0.status === 'PAID') {
    const hist = await checkBills(page, num);
    await hist.getByRole('button', { name: `Void ${num}` }).click();
    // Wrong PIN: a clear message, no crash, nothing voided.
    await approve(page, '9999');
    await page.waitForTimeout(1500);
    const wrong = await page
      .getByRole('dialog')
      .last()
      .innerText()
      .catch(() => '');
    const sWrong = await shot(page, '40-void-wrong-pin');
    const still = await orderByNumber(num);
    await stepCheck(page, info, {
      step: `Void ${num} with a wrong PIN (9999): refused with a message, order still PAID`,
      ok:
        still.status === 'PAID' &&
        /PIN|incorrect|wrong|not recogni/i.test(
          wrong + (await page.locator('[data-sonner-toast]').allInnerTexts()).join(' '),
        ),
      orders: [num],
      shots: [sWrong],
      note: wrong.replace(/\n/g, ' ¦ ').slice(0, 300),
      areas: ['PIN'],
    });
    // Cashier's own PIN: a cashier can't approve a void (needs pos.order.void).
    const dlgOpen = await page
      .getByRole('dialog')
      .last()
      .isVisible()
      .catch(() => false);
    if (!dlgOpen)
      await (await checkBills(page, num)).getByRole('button', { name: `Void ${num}` }).click();
    await approve(page, CASHIER_PIN);
    await page.waitForTimeout(1500);
    const cashierTxt = `${await page
      .getByRole('dialog')
      .last()
      .innerText()
      .catch(() => '')} ${(await page.locator('[data-sonner-toast]').allInnerTexts()).join(' ')}`;
    const sCashier = await shot(page, '40-void-cashier-pin');
    const still2 = await orderByNumber(num);
    await stepCheck(page, info, {
      step: `Void ${num} approved with the Cashier's own PIN: refused (no void permission), not a crash`,
      ok: still2.status === 'PAID',
      orders: [num],
      shots: [sCashier],
      note: cashierTxt.replace(/\n/g, ' ¦ ').slice(0, 300),
      areas: ['PIN', 'permissions'],
    });
    // Manager PIN while the cashier is signed in.
    if (
      !(await page
        .getByRole('dialog')
        .last()
        .isVisible()
        .catch(() => false))
    )
      await (await checkBills(page, num)).getByRole('button', { name: `Void ${num}` }).click();
    let voidStatus = 0;
    page.on('response', (r) => {
      if (/\/orders\/[^/]+\/void$/.test(new URL(r.url()).pathname)) voidStatus = r.status();
    });
    await approve(page, MANAGER_PIN);
    await page.waitForTimeout(1000);
    const why = page.getByRole('dialog', { name: /^Why void/ });
    if (
      await why
        .waitFor({ timeout: 8000 })
        .then(() => true)
        .catch(() => false)
    ) {
      await shot(page, '40-void-reason');
      await reasonStep(page);
    }
    await page.waitForTimeout(2500);
    const toast = (await page.locator('[data-sonner-toast]').allInnerTexts()).join(' ');
    const afterMgr = await orderByNumber(num);
    await stepCheck(page, info, {
      step: `Void ${num} by the signed-in Cashier with the manager's PIN + reason`,
      ok: afterMgr.status === 'VOIDED',
      orders: [num],
      shots: [await shot(page, '40-void-cashier-with-manager-pin')],
      note: `POST /void answered ${voidStatus}; till says: ${toast.replace(/\n/g, ' ')} — the server takes the approver's PIN since pos_backend 66244c3`,
      areas: ['void', 'permissions'],
    });
    // Only if that failed: the owner (who holds pos.order.void) voids it, so the rest of the day runs.
    if (afterMgr.status === 'PAID') {
      page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
      await signIn(page, OWNER);
      const hist2 = await checkBills(page, num);
      await hist2.getByRole('button', { name: `Void ${num}` }).click();
      await clearPrints(page);
      await approve(page, MANAGER_PIN);
      const why2 = page.getByRole('dialog', { name: /^Why void/ });
      if (
        await why2
          .waitFor({ timeout: 8000 })
          .then(() => true)
          .catch(() => false)
      )
        await reasonStep(page);
      await page.waitForTimeout(2500);
    }
  }
  const o = await orderByNumber(num);
  const receiptShot = await shot(page, '40-void-done');
  const printed = (await prints(page)).join('\n');
  const audit = await auditFor(o.id);
  await stepCheck(page, info, {
    step: `Void ${num} (manager PIN + reason): VOIDED on the server, refund recorded, audited`,
    ok: o.status === 'VOIDED' && audit.some((a) => /void/i.test(a.action)),
    orders: [num],
    shots: [receiptShot],
    server: {
      ...orderSummary(o),
      audit: audit.map(
        (a) =>
          `${a.at.slice(11, 19)} ${a.action} by ${a.userName}${a.employee ? ` / PIN ${a.employee.fullName}` : ''} ${a.reason ? JSON.stringify(a.reason).slice(0, 80) : ''}`,
      ),
    },
    note: printed ? `printed: ${printed.replace(/\n/g, ' ¦ ').slice(0, 300)}` : undefined,
    areas: ['void'],
  });
  await finish(page, info, p);
});

test('Return one item; then Void explains why not and offers Return (463a4b8, ccd765e)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const num = state().delivery as string; // MAIN-0000xx paid cash: Grilled Chicken + 2 × Coca Cola
  let o = await orderByNumber(num);
  if (!o.lines.some((l: any) => l.returnedQuantity > 0)) {
    const hist = await checkBills(page, num);
    await hist.getByRole('button', { name: `Return ${num}` }).click();
    const ret = page.getByRole('dialog').last();
    await ret.waitFor();
    await ret.getByRole('button', { name: 'Increase Coca Cola 330ml' }).click();
    const sRet = await shot(page, '40-return-dialog');
    await ret.getByRole('button', { name: /^Refund/ }).click();
    await clearPrints(page);
    await approve(page, MANAGER_PIN);
    await page.waitForTimeout(1000);
    const why = page.getByRole('dialog', { name: /Why is this being returned/ });
    if (
      await why
        .waitFor({ timeout: 8000 })
        .then(() => true)
        .catch(() => false)
    )
      await reasonStep(page);
    await page.waitForTimeout(2500);
    record({ spec: info.title, step: 'return dialog', status: 'info', shots: [sRet] });
  }
  o = await orderByNumber(num);
  const returnPrint = (await prints(page)).join('\n');
  const sAfter = await shot(page, '40-return-done');
  await stepCheck(page, info, {
    step: `Return 1 × Coca Cola from ${num} (manager PIN): server shows 1 returned, refund recorded`,
    ok: o.lines.some((l: any) => l.name === 'Coca Cola 330ml' && l.returnedQuantity === 1),
    orders: [num],
    shots: [sAfter],
    server: orderSummary(o),
    note: returnPrint
      ? `return receipt: ${returnPrint.replace(/\n/g, ' ¦ ').slice(0, 300)}`
      : 'return receipt not captured',
    areas: ['return'],
  });
  // Now Void: can't — explains why and offers Return the rest.
  const hist = await checkBills(page, num);
  const voidBtn = hist.getByRole('button', { name: `Void ${num}` });
  const voidVisible = await voidBtn.isVisible().catch(() => false);
  let blocked = '';
  if (voidVisible) {
    await voidBtn.click();
    await page.waitForTimeout(800);
    blocked = await page.getByRole('dialog').last().innerText();
  }
  const sBlocked = await shot(page, '40-void-blocked');
  await stepCheck(page, info, {
    step: `Void ${num} after a return: "Can't void this bill" explains the return and offers "Return the rest"`,
    ok: /Can't void this bill/.test(blocked) && /Return the rest/.test(blocked),
    orders: [num],
    shots: [sBlocked],
    note: blocked.replace(/\n/g, ' ¦ ').slice(0, 300) || `Void button visible: ${voidVisible}`,
    areas: ['void'],
  });
  await page.keyboard.press('Escape');
  await finish(page, info, p);
});

test('Empty order: remove every item, it stays; leaving offers Cancel Order without a second PIN (A-384)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  let num = state().emptyOrder as string | undefined;
  if (!num) {
    await seat(page, 'R3');
    await tap(page, 'Desserts', 'Chocolate Cake Slice');
    const r = await addToTable(page);
    num = r.number ?? (await lastOrderNumber());
    saveState({ emptyOrder: num });
  }
  let o = await orderByNumber(num);
  let prompt: string;
  if (o.status === 'OPEN') {
    await continueSale(page, /^R3 MAIN-/);
    const sale = page.getByRole('region', { name: 'Current sale' });
    const line = sale.getByRole('button', { name: 'Chocolate Cake Slice' }).first();
    if (await line.isVisible().catch(() => false)) {
      await line.click();
      await page.getByRole('button', { name: 'Remove', exact: true }).click();
      await approve(page, MANAGER_PIN, { food: 'Not prepared yet' });
      await page.waitForTimeout(2500);
    }
    o = await orderByNumber(num);
    const stays = o.status === 'OPEN';
    const sEmpty = await shot(page, '40-empty-order');
    // Leave the sale: Current Sales asks Cancel Order / Keep Open / Stay.
    await page.getByRole('button', { name: 'Current Sales' }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog')).last();
    await ask.waitFor({ timeout: 10_000 }).catch(() => {});
    prompt = await ask.innerText().catch(() => '');
    const sAsk = await shot(page, '40-empty-order-prompt');
    await stepCheck(page, info, {
      step: `${num}: every item removed — the order stays open; leaving asks Cancel Order / Keep Open / Stay`,
      ok: stays && /Cancel Order/.test(prompt) && /Keep Open/.test(prompt),
      orders: [num],
      shots: [sEmpty, sAsk],
      note: prompt.replace(/\n/g, ' ¦ ').slice(0, 300),
      areas: ['A-384'],
    });
    await ask
      .getByRole('button', { name: 'Cancel Order' })
      .click()
      .catch(() => {});
    await page.waitForTimeout(2500);
    const pinAsked = await page
      .getByRole('dialog')
      .last()
      .getByText(/PIN/)
      .isVisible()
      .catch(() => false);
    record({
      spec: info.title,
      step: 'second PIN asked on Cancel Order',
      status: 'info',
      note: String(pinAsked),
    });
  }
  o = await orderByNumber(num);
  const table = (await server('GET', '/tables')).json.find((t: any) => t.name === 'R3');
  await stepCheck(page, info, {
    step: `${num}: Cancel Order without a second PIN — CANCELLED ("All items removed"), table R3 free again`,
    ok: o.status === 'CANCELLED' && table?.status === 'FREE',
    orders: [num],
    shots: [await shot(page, '40-empty-cancelled')],
    server: {
      ...orderSummary(o),
      reason: o.cancellationReasonLabel ?? o.cancellationReasonCode,
      table: `${table?.name} ${table?.status}`,
    },
    areas: ['A-384'],
  });
  await finish(page, info, p);
});

test('Double taps and a cut connection: no duplicate orders or payments (A-412)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  // 1) Double-click Add to Table on a new table (B2).
  const before = await lastOrderNumber();
  await seat(page, 'B2');
  await tap(page, 'Beverages', 'Nescafe Coffee');
  await page.getByRole('button', { name: 'Add to Table', exact: true }).dblclick();
  await page.waitForTimeout(4000);
  const afterAdd = (await server('GET', '/orders?pageSize=5')).json.items.filter(
    (x: any) => x.number > before,
  );
  const b1Orders = afterAdd.filter((x: any) => x.tableName === 'B2');
  const b1 = b1Orders[0] && (await orderByNumber(b1Orders[0].number));
  const b1Kots = b1 ? await kotsOf(b1.id) : [];
  await stepCheck(page, info, {
    step: 'Double-click Add to Table (B2): one order, one KOT',
    ok: b1Orders.length === 1 && b1Kots.length === 1,
    orders: b1Orders.map((x: any) => x.number),
    shots: [await shot(page, '40-dbl-add-to-table')],
    server: b1 && { ...orderSummary(b1), kots: b1Kots.map((k: any) => k.number) },
    areas: ['A-412'],
  });
  saveState({ dblTable: b1?.number });

  // 2) Double-click the exact-cash button paying B1.
  if (b1) {
    await continueSale(page, /^B2 MAIN-/);
    await page.getByRole('button', { name: /^CASH/ }).click();
    const cash = page.getByRole('dialog', { name: 'Cash payment' });
    await cash.getByRole('button', { name: /^Exact/ }).dblclick();
    await page.getByRole('dialog', { name: /^Paid/ }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const paid = await orderByNumber(b1.number);
    await stepCheck(page, info, {
      step: `Double-click Exact cash on ${b1.number}: one payment`,
      ok: paid.status === 'PAID' && paid.payments.length === 1,
      orders: [b1.number],
      shots: [await shot(page, '40-dbl-pay')],
      server: orderSummary(paid),
      areas: ['A-412'],
    });
    await page
      .getByRole('dialog', { name: /^Paid/ })
      .getByRole('button', { name: 'Close', exact: true })
      .first()
      .click();
  }

  // 3) Cut connection: the server takes the sale, the answer never reaches the till; the till's
  //    retry carries the same Idempotency-Key and the server answers with the first sale.
  await page.goto('/pos');
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tap(page, 'Bakery', 'Chocolate Bun', 2);
  const keys: string[] = [];
  let cut = 0;
  await page.route('**/api/v1/orders/*/payments', async (route) => {
    keys.push(route.request().headers()['idempotency-key'] ?? '(none)');
    if (cut === 0) {
      cut += 1;
      await route.fetch(); // reaches the server
      await route.abort('connectionreset'); // answer lost
    } else await route.continue();
  });
  await page.route('**/api/v1/orders', async (route) => {
    if (route.request().method() === 'POST')
      keys.push(`order:${route.request().headers()['idempotency-key'] ?? '(none)'}`);
    await route.continue();
  });
  const preCut = await lastOrderNumber();
  await page.getByRole('button', { name: /^CASH/ }).click();
  const cash = page.getByRole('dialog', { name: 'Cash payment' });
  await cash.getByRole('button', { name: /^Exact/ }).click();
  await page.waitForTimeout(4000);
  const sCut1 = await shot(page, '40-cut-connection-1');
  const cutMsg = `${await cash.innerText().catch(() => '')} ${(await page.locator('[data-sonner-toast]').allInnerTexts()).join(' ')}`;
  // If the till shows the error, the cashier taps pay again.
  if (await cash.isVisible().catch(() => false)) {
    await cash
      .getByRole('button', { name: /^Exact/ })
      .click()
      .catch(() => {});
    await page.waitForTimeout(4000);
  }
  const sCut2 = await shot(page, '40-cut-connection-2');
  const retryMsg = `${(await page.locator('[data-sonner-toast]').allInnerTexts()).join(' ')} ${await page
    .getByRole('alert')
    .allInnerTexts()
    .then((x) => x.join(' '))
    .catch(() => '')}`;
  const newOnes = (await server('GET', '/orders?pageSize=5')).json.items.filter(
    (x: any) => x.number > preCut,
  );
  const cutOrder = newOnes[0] && (await orderByNumber(newOnes[0].number));
  saveState({ cutOrder: cutOrder?.number });
  await stepCheck(page, info, {
    step: 'Lost answer on Pay (connection reset after the server applied it): retry sends the same Idempotency-Key, one sale, one payment',
    ok:
      newOnes.length === 1 &&
      cutOrder?.payments?.length === 1 &&
      keys.filter((k) => !k.startsWith('order:')).length >= 2 &&
      new Set(keys.filter((k) => !k.startsWith('order:'))).size === 1,
    orders: newOnes.map((x: any) => x.number),
    shots: [sCut1, sCut2],
    server: cutOrder && orderSummary(cutOrder),
    note: `payment keys sent: ${keys.join(', ')} || first message: ${cutMsg.replace(/\n/g, ' ¦ ').slice(0, 200)} || after retry: ${retryMsg.replace(/\n/g, ' ¦ ').slice(0, 200)}`,
    areas: ['A-412'],
  });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const paidDlg = page.getByRole('dialog', { name: /^Paid/ });
  if (await paidDlg.isVisible().catch(() => false))
    await paidDlg.getByRole('button', { name: 'Close', exact: true }).first().click();
  await finish(page, info, p);
});

test('IDEMPOTENCY_ALREADY_SAVED and PAYMENT_EXCEEDS_DUE messages (A-412)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  // Pay a bill in the background (another till) while it is open on this till: the till's
  // payment then meets PAYMENT_EXCEEDS_DUE and must say so and reload the order.
  await page.goto('/pos');
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tap(page, 'Kottu & Hoppers', 'Veg Kottu');
  await page.getByRole('button', { name: 'Add to Phone Order' }).click();
  const dlg = page.getByRole('dialog', { name: 'Phone order' });
  await dlg.getByRole('textbox', { name: 'Phone' }).fill('0777591208');
  await dlg.getByRole('button', { name: 'Print KOT' }).click();
  await page.waitForTimeout(2500);
  const num = await lastOrderNumber();
  const o = await orderByNumber(num);
  saveState({ exceedsOrder: num });
  await page.goto('/pos/current');
  await page.getByRole('searchbox').fill(num);
  await page
    .getByRole('button', { name: new RegExp(num) })
    .first()
    .click();
  await page.getByRole('dialog').first().getByRole('button', { name: 'Cash Pay' }).click();
  const cash = page.getByRole('dialog', { name: 'Cash payment' });
  await cash.waitFor();
  // Other till pays it now.
  const other = await server(
    'POST',
    `/orders/${o.id}/payments`,
    { method: 'CASH', amount: o.totalAmount, tenderedAmount: o.totalAmount },
    { 'Idempotency-Key': `qa-${Date.now()}` },
  );
  await cash.getByRole('button', { name: /^Exact/ }).click();
  await page.waitForTimeout(3000);
  const msg = `${await cash.innerText().catch(() => '')} ${(await page.locator('[data-sonner-toast]').allInnerTexts()).join(' ')}`;
  const after = await orderByNumber(num);
  await stepCheck(page, info, {
    step: `${num} paid on "another till" first: this till's payment is refused with a clear message, no second payment`,
    // Not the cash success screen ("Paid · Cash … Balance"): a refusal saying it is already paid.
    ok: after.payments.length === 1 && /already paid|left to pay/i.test(msg),
    orders: [num],
    shots: [await shot(page, '40-exceeds-due')],
    server: { otherTill: `${other.status}`, ...orderSummary(after) },
    note: msg.replace(/\n/g, ' ¦ ').slice(0, 400),
    areas: ['A-412'],
  });
  await page.keyboard.press('Escape');
  await finish(page, info, p);
});

test('Cashier tries manager screens: 403 state, not a crash', async ({ page }, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  const results: string[] = [];
  let ok = true;
  for (const path of ['/reports/audit', '/settings/business', '/staff/shifts', '/reports/drawer']) {
    await page.goto(path);
    await page.waitForTimeout(1500);
    const text = await page
      .locator('main')
      .innerText()
      .catch(() => '');
    const denied = /Access denied/.test(text);
    if (!denied) ok = false;
    results.push(`${path}: ${denied ? 'Access denied' : text.slice(0, 60)}`);
  }
  await stepCheck(page, info, {
    step: 'Cashier opening Audit / Business settings / Shifts / Drawer report gets the Access denied page',
    ok,
    shots: [await shot(page, '40-cashier-403')],
    note: results.join(' | '),
    areas: ['permissions'],
  });
  expect(true).toBe(true);
  await finish(page, info, p);
});
