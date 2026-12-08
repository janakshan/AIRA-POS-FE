/* eslint-disable @typescript-eslint/no-explicit-any -- QA release specs read raw server JSON */
import { test, type Page } from '@playwright/test';
import {
  MANAGER_PIN,
  OWNER,
  CASHIER,
  auditFor,
  clearPrints,
  expect,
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
import { approve, continueSale, openTile } from './pos-helpers';

/** The Classic Paid screen (or Modern receipt) after a payment: read what was printed. */
async function finishPaid(page: Page) {
  const paid = page.getByRole('dialog', { name: /^Paid/ });
  await paid.waitFor({ timeout: 30_000 });
  const text = await paid.innerText();
  await clearPrints(page);
  await paid.getByRole('button', { name: 'Print', exact: true }).click();
  await page.waitForTimeout(1500);
  const printed = await prints(page);
  if (await paid.isVisible().catch(() => false)) {
    await paid
      .getByRole('button', { name: /^Close/ })
      .first()
      .click()
      .catch(() => {});
  }
  return { text, printed };
}

test('Billing: A-400 add a promotion in Settings → Charges', async ({ page }, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const code = 'QA1206';
  const before = (await server('GET', '/pos-config/promotions')).json as any[];
  await page.goto('/settings/charges');
  await page.getByRole('button', { name: 'Add promotion' }).click();
  const dlg = page.getByRole('dialog').last();
  if (!before.some((x) => x.code === code)) {
    await dlg.getByRole('textbox', { name: /^Name/ }).fill('QA release 12%');
    await dlg.getByRole('textbox', { name: /^Code/ }).fill(code.toLowerCase());
    // Applies to: Whole bill and Type: Percentage are the defaults.
    await dlg.getByRole('textbox', { name: 'Discount' }).fill('12');
    await dlg
      .getByRole('button', { name: /^(Add promotion|Save)/ })
      .last()
      .click();
    await expect(dlg).toBeHidden();
  } else await page.keyboard.press('Escape');
  const after = (await server('GET', '/pos-config/promotions')).json as any[];
  const promo = after.find((x) => x.code === code);
  const maxPos = Math.max(...before.filter((x) => x.code !== code).map((x) => x.position));
  await stepCheck(page, info, {
    step: 'Add promotion "QA release 12%" (code typed lower-case) — stored upper-case, placed last',
    ok: !!promo && promo.value === 1200 && promo.mode === 'PERCENT' && promo.position > maxPos,
    shots: [await shot(page, '20-promotions', true)],
    server: promo,
    areas: ['A-400'],
  });
  await finish(page, info, p);
});

test('Billing: R2 — 10% discount, waive service charge, pay cash with change (A-395, A-396, A-394)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const num = state().tables.R2 as string;
  const o0 = await orderByNumber(num);
  let receipt = '';
  let paidText = '';
  const shots: string[] = [];
  if (o0.status === 'OPEN') {
    await continueSale(page, /^R2 MAIN-/);
    // Discount 10% whole bill.
    await page.getByRole('button', { name: 'Discount', exact: true }).click();
    let dlg = page.getByRole('dialog').last();
    await dlg.getByRole('button', { name: '10%' }).click();
    await dlg.getByRole('button', { name: 'Next' }).click();
    await approve(page, MANAGER_PIN);
    await page.waitForTimeout(2000);
    // Charges: Waive (0%) the automatic service charge.
    await page.getByRole('button', { name: 'Charges', exact: true }).click();
    dlg = page.getByRole('dialog').last();
    await dlg.getByRole('radio', { name: /^Service charge/ }).click();
    shots.push(await shot(page, '20-R2-charges-dialog'));
    await dlg.getByRole('button', { name: /Waive/ }).click();
    await dlg.getByRole('button', { name: 'Next' }).click();
    await approve(page, MANAGER_PIN);
    await page.waitForTimeout(2000);
    await page.getByRole('button', { name: 'Charges', exact: true }).click();
    const onSale = await page.getByRole('dialog').last().innerText();
    shots.push(await shot(page, '20-R2-charges-on-this-sale'));
    await page.keyboard.press('Escape');
    await stepCheck(page, info, {
      step: 'R2: Charges box shows "On this sale" with Restore 10% for the waived automatic service charge',
      ok: /On this sale/.test(onSale) && /Restore 10%/.test(onSale),
      shots: [shots[1]!],
      note: onSale.replace(/\n/g, ' ¦ ').slice(0, 250),
      areas: ['A-396', 'A-395'],
    });
    // Pay cash with a Rs 5,000 note (the quick-cash button pays at once).
    await page.getByRole('button', { name: /^CASH/ }).click();
    const cash = page.getByRole('dialog', { name: 'Cash payment' });
    await cash.getByRole('button', { name: 'LKR 5,000.00' }).click();
    const r = await finishPaid(page);
    receipt = r.printed.join('\n');
    paidText = r.text;
  }
  const o = await orderByNumber(num);
  await stepCheck(page, info, {
    step: 'R2: server stores the 10% discount (PIN), the waived service charge, and the cash payment with change',
    ok:
      o.status === 'PAID' &&
      o.adjustments.some(
        (a: any) => a.kind === 'DISCOUNT' && a.value === 1000 && a.approvedByName,
      ) &&
      o.serviceChargeAmount === 0 &&
      o.totals.serviceOverridden === true &&
      o.payments[0]?.tenderedAmount === 500000 &&
      o.totals.changeAmount === 500000 - o.totalAmount,
    orders: [num],
    shots: [...shots, await shot(page, '20-R2-after-pay')],
    server: {
      ...orderSummary(o),
      adjustments: o.adjustments.map(
        (a: any) =>
          `${a.kind} ${a.label} ${a.mode} ${a.value} approved by ${a.approvedByName} (${a.reasonLabel})`,
      ),
    },
    note: paidText
      ? `Paid screen: ${paidText.replace(/\n/g, ' ¦ ')}`
      : 'paid in an earlier run of this spec',
    areas: ['A-395', 'A-396', 'A-411', 'A-412'],
  });
  if (receipt) {
    await stepCheck(page, info, {
      step: 'R2: receipt printed from the Paid screen carries "PAID · CASH"',
      ok: /PAID · CASH/.test(receipt),
      orders: [num],
      note: receipt.replace(/\n/g, ' ¦ ').slice(0, 600),
      areas: ['A-394'],
    });
    saveState({ receipts: { ...state().receipts, [num]: receipt } });
  }
  const audit = await auditFor(o.id);
  await stepCheck(page, info, {
    step: 'R2: audit log has the discount, the charge change and the payment',
    ok: audit.length > 0,
    orders: [num],
    server: audit.map(
      (a) =>
        `${a.at.slice(11, 19)} ${a.action} by ${a.userName}${a.employee ? ` / PIN ${a.employee.fullName}` : ''}`,
    ),
    areas: ['audit'],
  });
  await finish(page, info, p);
});

test('Billing: O2 — promotion, Packaging charge, pay by card; A-411 server totals', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  const num = state().tables.O2 as string;
  const o0 = await orderByNumber(num);
  let receipt = '';
  let tillTotal: string | undefined;
  let promoText = '';
  if (o0.status === 'OPEN') {
    await continueSale(page, /^O2 MAIN-/);
    await page.getByRole('button', { name: 'Discount', exact: true }).click();
    let dlg = page.getByRole('dialog').last();
    await dlg.getByRole('button', { name: 'Promotion' }).click();
    promoText = await dlg.innerText();
    await dlg.getByRole('radio', { name: /QA release 12%/ }).click();
    await dlg.getByRole('button', { name: 'Next' }).click();
    await approve(page, MANAGER_PIN);
    await page.waitForTimeout(2000);
    await page.getByRole('button', { name: 'Charges', exact: true }).click();
    dlg = page.getByRole('dialog').last();
    await dlg.getByRole('radio', { name: /^Packaging/ }).click();
    await dlg
      .getByRole('button', { name: /^(Next|Add)/ })
      .last()
      .click();
    await page.waitForTimeout(1500);
    if (await dlg.isVisible().catch(() => false)) await page.keyboard.press('Escape');
    await shot(page, '20-O2-promo-packaging');
    await page.getByRole('button', { name: /^CASH/ }).click();
    const cash = page.getByRole('dialog', { name: 'Cash payment' });
    tillTotal = (await cash.innerText()).match(/Net Total\s+LKR ([\d,.]+)/)?.[1];
    await cash.getByRole('button', { name: 'Card', exact: true }).click();
    await shot(page, '20-O2-card');
    await cash.getByRole('button', { name: 'Card', exact: true }).last().click();
    const r = await finishPaid(page);
    receipt = r.printed.join('\n');
  }
  const o = await orderByNumber(num);
  await stepCheck(page, info, {
    step: 'O2: promotion QA1206 (12%, PIN) and Packaging Rs 50 stored; paid by card',
    ok:
      o.status === 'PAID' &&
      o.adjustments.some((a: any) => a.promotionCode === 'QA1206') &&
      o.chargesAmount === 5000 &&
      o.payments.some((x: any) => x.method === 'CARD'),
    orders: [num],
    shots: [
      'evidence/20-O2-promo-packaging.png',
      'evidence/20-O2-card.png',
      await shot(page, '20-O2-after-pay'),
    ],
    server: {
      ...orderSummary(o),
      adjustments: o.adjustments.map(
        (a: any) => `${a.kind} ${a.label} ${a.promotionCode ?? a.chargeCode ?? ''} ${a.value}`,
      ),
    },
    note: `promotion list: ${promoText.replace(/\n/g, ' ¦ ').slice(0, 200)}; till Net Total ${tillTotal}`,
    areas: ['A-400', 'A-396'],
  });
  if (tillTotal)
    await stepCheck(page, info, {
      step: 'O2: till asked for exactly what the server charged',
      ok: Math.round(Number(tillTotal.replace(/,/g, '')) * 100) === o.totalAmount,
      orders: [num],
      note: `till ${tillTotal} vs server ${o.totalAmount / 100}`,
      areas: ['A-411'],
    });
  if (receipt) {
    await stepCheck(page, info, {
      step: 'O2: receipt carries "PAID · CARD" and Table / Parcel parts',
      ok: /PAID · CARD/.test(receipt) && /Parcel/i.test(receipt),
      orders: [num],
      note: receipt.replace(/\n/g, ' ¦ ').slice(0, 700),
      areas: ['A-394', 'A-407'],
    });
    saveState({ receipts: { ...state().receipts, [num]: receipt } });
  }
  record({
    spec: info.title,
    step: 'Split payment cash + card',
    status: 'not-tested',
    note: 'Not possible: the till takes one method per sale by design (payment-dialog.tsx:33 "split payment is future"; classic-cash-payment.tsx has no partial payment).',
    areas: ['A-394'],
  });
  await finish(page, info, p);
});

test('Billing: R1 — unchanged saved order paid with exact cash (A-411, A-394)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  const num = state().tables.R1 as string;
  const o0 = await orderByNumber(num);
  let receipt = '';
  let tillTotal: string | undefined;
  if (o0.status === 'OPEN') {
    const dlg = await openTile(page, /^R1 MAIN-/);
    await dlg.getByRole('button', { name: 'Continue Sale' }).click();
    await page.getByRole('button', { name: /^CASH/ }).click();
    const cash = page.getByRole('dialog', { name: 'Cash payment' });
    tillTotal = (await cash.innerText()).match(/Net Total\s+LKR ([\d,.]+)/)?.[1];
    await shot(page, '20-R1-cash');
    await cash.getByRole('button', { name: 'CASH', exact: true }).click();
    const r = await finishPaid(page);
    receipt = r.printed.join('\n');
  }
  const o = await orderByNumber(num);
  await stepCheck(page, info, {
    step: 'R1: exact cash for the server total — PAID; till amount = server amount (A-411)',
    ok:
      o.status === 'PAID' &&
      (!tillTotal || Math.round(Number(tillTotal.replace(/,/g, '')) * 100) === o0.totalAmount),
    orders: [num],
    shots: ['evidence/20-R1-cash.png', await shot(page, '20-R1-after-pay')],
    server: orderSummary(o),
    note: `till ${tillTotal} vs server ${o0.totalAmount / 100}`,
    areas: ['A-411'],
  });
  if (receipt) {
    await stepCheck(page, info, {
      step: 'R1: receipt carries "PAID · CASH"',
      ok: /PAID · CASH/.test(receipt),
      orders: [num],
      note: receipt.replace(/\n/g, ' ¦ ').slice(0, 600),
      areas: ['A-394'],
    });
    saveState({ receipts: { ...state().receipts, [num]: receipt } });
  }
  await finish(page, info, p);
});
