/* eslint-disable @typescript-eslint/no-explicit-any -- QA release specs read raw server JSON */
import { test, type Page } from '@playwright/test';
import {
  CASHIER,
  clearPrints,
  finish,
  kotsOf,
  lastOrderNumber,
  orderByNumber,
  orderSummary,
  prints,
  problemsOf,
  saveState,
  shot,
  signIn,
  state,
  stepCheck,
} from './release-fixtures';
import { keypad, openTile, tap } from './pos-helpers';

async function payExactCash(page: Page) {
  await page.getByRole('button', { name: /^CASH/ }).click();
  const cash = page.getByRole('dialog', { name: 'Cash payment' });
  await cash.getByRole('button', { name: /^Exact/ }).click();
  const paid = page.getByRole('dialog', { name: /^Paid/ });
  await paid.waitFor({ timeout: 30_000 });
  return paid;
}

test('Takeaway paid at once: Close prints the KOT; KOT in Check Bills prints a COPY (A-408)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  await page.goto('/pos');
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tap(page, 'Kottu & Hoppers', 'Veg Kottu');
  await tap(page, 'Juices', 'Fresh Mango Juice');
  await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
  const paid = await payExactCash(page);
  const sPaid = await shot(page, '30-takeaway-paid');
  await clearPrints(page);
  // Close without printing the bill: the kitchen tickets must still print.
  await paid.getByRole('button', { name: 'Close', exact: true }).first().click();
  await page.waitForTimeout(2500);
  const printed = await prints(page);
  const num = await lastOrderNumber();
  const o = await orderByNumber(num);
  const kots = await kotsOf(o.id);
  saveState({ takeaway: num });
  await stepCheck(page, info, {
    step: `Takeaway ${num} paid cash; leaving the Paid screen with Close prints its KOT(s), not the bill`,
    ok:
      o.status === 'PAID' &&
      o.type === 'TAKEAWAY' &&
      kots.length > 0 &&
      printed.length === kots.length &&
      !/PAID/.test(printed.join('\n')) &&
      kots.every((k: any) => k.printCount >= 1),
    orders: [num],
    shots: [sPaid, await shot(page, '30-takeaway-after-close')],
    server: {
      ...orderSummary(o),
      kots: kots.map((k: any) => `${k.number} ${k.stationName} printCount=${k.printCount}`),
    },
    note: `print jobs: ${printed.length}: ${printed.join(' / ').replace(/\n/g, ' ¦ ').slice(0, 300)}`,
    areas: ['A-408'],
  });

  // Check Bills → KOT prints every ticket again, as COPY.
  await page.goto('/pos');
  await page.getByRole('button', { name: 'Tools' }).click();
  await page.getByRole('button', { name: 'Check Bills' }).click();
  const hist = page.getByRole('dialog').last();
  await hist.getByRole('searchbox').or(hist.getByRole('textbox')).first().fill(num);
  await page.waitForTimeout(1200);
  await clearPrints(page);
  await hist.getByRole('button', { name: `Print the kitchen tickets of ${num}` }).click();
  await page.waitForTimeout(2000);
  const again = await prints(page);
  const kots2 = await kotsOf(o.id);
  await stepCheck(page, info, {
    step: `${num}: KOT button in Check Bills prints every ticket again marked COPY; server counts the reprint`,
    ok:
      again.length === kots.length &&
      again.every((t) => /COPY/i.test(t)) &&
      kots2.every((k: any) => k.printCount >= 2),
    orders: [num],
    shots: [await shot(page, '30-check-bills-kot')],
    server: kots2.map((k: any) => `${k.number} printCount=${k.printCount}`),
    note: again.join(' / ').replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['A-408'],
  });
  await finish(page, info, p);
});

test('Phone order: held under the number without spaces, KOT printed, customer pays later (A-386, A-393)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  // A rerun reuses the phone order of the first run while it is still open.
  const prev = state().phone as string | undefined;
  let num = prev ?? '';
  if (!prev || (await orderByNumber(prev)).status !== 'OPEN') {
    await page.goto('/pos');
    await page.getByRole('radio', { name: 'Takeaway' }).click();
    await tap(page, 'Rice Meals', 'Chicken Rice Meal', 2);
    await tap(page, 'Beverages', 'Nescafe Coffee');
    await page.getByRole('button', { name: 'Add to Phone Order' }).click();
    const dlg = page.getByRole('dialog', { name: 'Phone order' });
    await dlg.waitFor();
    const phone = dlg.getByRole('textbox', { name: 'Phone' });
    if (await phone.isVisible().catch(() => false)) await phone.fill('077 759 1206');
    else await keypad(dlg, '0777591206');
    const name = dlg.getByRole('textbox', { name: /^Name/ });
    if (await name.isVisible().catch(() => false)) await name.fill('QA Ravi');
    const sDlg = await shot(page, '30-phone-order-dialog');
    const dlgText = await dlg.innerText();
    await clearPrints(page);
    // Kitchen screen off: the dialog's action is Print KOT (sends and prints).
    await dlg.getByRole('button', { name: 'Print KOT' }).click();
    await page.waitForTimeout(3000);
    const printed = await prints(page);
    num = await lastOrderNumber();
    const o = await orderByNumber(num);
    const kots = await kotsOf(o.id);
    saveState({ phone: num });
    await stepCheck(page, info, {
      step: `Phone order ${num}: held with label "0777591206 · QA Ravi" (no spaces), KOT printed at the till`,
      ok:
        /^0777591206/.test(o.holdLabel ?? '') &&
        !/ /.test((o.holdLabel ?? '').split('·')[0].trim()) &&
        kots.length > 0 &&
        printed.length > 0 &&
        /0777591206/.test(printed.join('\n')),
      orders: [num],
      shots: [sDlg, await shot(page, '30-phone-order-saved')],
      server: {
        ...orderSummary(o),
        holdLabel: o.holdLabel,
        kots: kots.map((k: any) => `${k.number} printCount=${k.printCount}`),
      },
      note: `dialog: ${dlgText.replace(/\n/g, ' ¦ ').slice(0, 250)} || KOT: ${printed.join(' / ').replace(/\n/g, ' ¦ ').slice(0, 250)}`,
      areas: ['A-386', 'A-393'],
    });
  }
  // Current Sales: found by either form of the number; the customer comes and pays.
  await page.goto('/pos/current');
  const search = page.getByRole('searchbox', { name: /Search customer, table/ });
  await search.fill('077 759 1206');
  await page.waitForTimeout(800);
  const foundSpaced = await page.getByRole('button', { name: new RegExp(`${num}`) }).isVisible();
  const sSpaced = await shot(page, '30-phone-search-spaced');
  await search.fill('0777591206');
  await page.waitForTimeout(800);
  const foundPlain = await page.getByRole('button', { name: new RegExp(`${num}`) }).isVisible();
  const tile = await page
    .getByRole('button', { name: new RegExp(`${num}`) })
    .first()
    .innerText()
    .catch(() => '(no tile)');
  await stepCheck(page, info, {
    step: `Phone order ${num}: Current Sales search finds it by the number typed without spaces and with spaces`,
    ok: foundPlain && foundSpaced,
    orders: [num],
    shots: [sSpaced],
    note: `found by "0777591206": ${foundPlain}; by "077 759 1206": ${foundSpaced}`,
    areas: ['A-386'],
  });
  const sTile = await shot(page, '30-phone-tile');
  const pop = await openTile(page, new RegExp(`${num}`));
  const popText = await pop.innerText();
  await pop.getByRole('button', { name: 'Cash Pay' }).click();
  const cash = page.getByRole('dialog', { name: 'Cash payment' });
  await cash.getByRole('button', { name: /^Exact/ }).click();
  const paid = page.getByRole('dialog', { name: /^Paid/ });
  await paid.waitFor({ timeout: 30_000 });
  await clearPrints(page);
  await paid.getByRole('button', { name: 'Close', exact: true }).first().click();
  await page.waitForTimeout(2000);
  const reprinted = await prints(page);
  const o2 = await orderByNumber(num);
  await stepCheck(page, info, {
    step: `Phone order ${num}: customer comes, Cash Pay from the popup; KOT not printed twice`,
    ok: o2.status === 'PAID' && reprinted.length === 0,
    orders: [num],
    shots: [sTile, await shot(page, '30-phone-paid')],
    server: orderSummary(o2),
    note: `tile: ${String(tile).replace(/\n/g, ' ¦ ')} || popup: ${popText.replace(/\n/g, ' ¦ ').slice(0, 250)} || prints on Close: ${reprinted.length}`,
    areas: ['A-386', 'A-393', 'A-408'],
  });
  await finish(page, info, p);
});

test('Delivery with a delivery charge, paid cash', async ({ page }, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  await page.goto('/pos');
  await page.getByRole('radio', { name: 'Delivery' }).click();
  const det = page.getByRole('dialog', { name: 'Delivery details' });
  if (await det.isVisible({ timeout: 3000 }).catch(() => false)) {
    await det.getByLabel('Phone').fill('0777591207');
    await page.waitForTimeout(1200);
    await det.getByLabel('Address').fill('12 QA Lane, Colombo 05');
    await det.getByRole('button', { name: 'Save' }).click();
  }
  await tap(page, 'Grills & Mains', 'Grilled Chicken');
  await tap(page, 'Soft Drinks', 'Coca Cola 330ml', 2);
  const add = page.getByRole('button', { name: 'Add delivery address' });
  if (await add.isVisible().catch(() => false)) {
    await add.click();
    const d2 = page.getByRole('dialog', { name: 'Delivery details' });
    await d2.getByLabel('Phone').fill('0777591207');
    await page.waitForTimeout(1200);
    await d2.getByLabel('Address').fill('12 QA Lane, Colombo 05');
    await d2.getByRole('button', { name: 'Save' }).click();
  }
  // A-278: the delivery charge is added by itself. The Charges box should show it on the sale.
  await page.getByRole('button', { name: 'Charges', exact: true }).click();
  const ch = page.getByRole('dialog').last();
  await ch.getByText('Add a charge').waitFor();
  await page.waitForTimeout(400); // let the opening animation finish before the screenshot
  const chText = await ch.innerText();
  // F3 fix (2026-12-06): the Delivery option stays listed, greyed out and marked "On this sale".
  const option = ch.getByRole('radio', { name: /Delivery/ });
  const optionDisabled = (await option.count()) === 0 || (await option.first().isDisabled());
  const sCh = await shot(page, '30-delivery-charges-box');
  await page.keyboard.press('Escape');
  await stepCheck(page, info, {
    step: 'Delivery: Charges box shows the automatic Delivery charge "On this sale" and does not offer to add it again',
    ok:
      /On this sale[\s\S]*Delivery/.test(chText) &&
      optionDisabled &&
      (!/Delivery/.test(chText.split('Add a charge')[1] ?? '') ||
        /Delivery\s+On this sale/.test(chText.split('Add a charge')[1] ?? '')),
    shots: [sCh],
    note: `${chText.replace(/\n/g, ' ¦ ').slice(0, 300)} — Delivery option disabled: ${optionDisabled}`,
    areas: ['A-396', 'A-278'],
  });
  const sCart = await shot(page, '30-delivery-cart');
  const paid = await payExactCash(page);
  await clearPrints(page);
  await paid.getByRole('button', { name: 'Close', exact: true }).first().click();
  await page.waitForTimeout(2000);
  const printed = await prints(page);
  const num = await lastOrderNumber();
  const o = await orderByNumber(num);
  saveState({ delivery: num });
  await stepCheck(page, info, {
    step: `Delivery ${num}: address saved, automatic Delivery charge Rs 500 once, paid cash; KOT printed on Close`,
    ok: o.type === 'DELIVERY' && o.status === 'PAID' && o.chargesAmount === 50000 && !!o.delivery,
    orders: [num],
    shots: [sCart, await shot(page, '30-delivery-after')],
    server: {
      ...orderSummary(o),
      delivery:
        o.delivery &&
        `${o.delivery.address ?? ''} ${o.delivery.phone ?? ''} ${o.delivery.status ?? ''}`,
    },
    note: `prints on Close: ${printed.length}`,
    areas: ['delivery', 'A-408'],
  });
  saveState({ dayOrders: [...(state().dayOrders ?? []), num] });
  await finish(page, info, p);
});
