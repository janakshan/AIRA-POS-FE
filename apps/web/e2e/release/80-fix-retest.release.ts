/* eslint-disable @typescript-eslint/no-explicit-any -- release test harness reads raw server JSON */
/**
 * Retest of the fixes for F1–F6 (release test 2026-12-06), LOCAL backend only.
 * Run with RELEASE_STEPS=fix-retest.jsonl so the first run's steps.jsonl stays as it was:
 *   RELEASE_STEPS=fix-retest.jsonl VITE_API_PROXY_TARGET=http://localhost:3000 \
 *     pnpm --filter @rbp/web exec playwright test -c playwright.release.config.ts 80-fix-retest
 */
import { test } from '@playwright/test';
import { approve, continueSale, tap } from './pos-helpers';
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
  state,
  stepCheck,
} from './release-fixtures';

const TABLET = 'dev_MAIN_TAB1';

test('F1 retest: lost answer on Pay, the retry is the same request and the server replays it', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, CASHIER);
  await page.goto('/pos');
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tap(page, 'Bakery', 'Chocolate Bun', 2);
  const sent: { key: string; body: string; status: string }[] = [];
  let cut = 0;
  await page.route('**/api/v1/orders/*/payments', async (route) => {
    const r = route.request();
    const entry = {
      key: r.headers()['idempotency-key'] ?? '(none)',
      body: r.postData() ?? '',
      status: '',
    };
    sent.push(entry);
    if (cut === 0) {
      cut += 1;
      const res = await route.fetch(); // the server takes the payment…
      entry.status = `${res.status()} (answer cut)`;
      await route.abort('connectionreset'); // …and the answer never arrives
    } else {
      const res = await route.fetch();
      entry.status = String(res.status());
      await route.fulfill({ response: res });
    }
  });
  const before = await lastOrderNumber();
  await page.getByRole('button', { name: /^CASH/ }).click();
  const cash = page.getByRole('dialog', { name: 'Cash payment' });
  await cash.getByRole('button', { name: /^Exact/ }).click();
  await page.waitForTimeout(3000);
  const s1 = await shot(page, '80-F1-answer-lost');
  if (await cash.isVisible().catch(() => false)) {
    await cash.getByRole('button', { name: /^Exact/ }).click();
  }
  const paid = page.getByRole('dialog', { name: /^Paid/ });
  const paidShown = await paid
    .waitFor({ timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  const s2 = await shot(page, '80-F1-after-retry');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const num = await lastOrderNumber();
  saveState({ f1Order: num });
  const o = await orderByNumber(num);
  await stepCheck(page, info, {
    step: `F1: Pay → answer lost → Pay again on ${num}: same key and same body, server replays, one payment, PAID`,
    ok:
      num !== before &&
      sent.length >= 2 &&
      new Set(sent.map((s) => s.key)).size === 1 &&
      new Set(sent.map((s) => s.body)).size === 1 &&
      paidShown &&
      o.status === 'PAID' &&
      o.payments.length === 1,
    orders: [num],
    shots: [s1, s2],
    server: orderSummary(o),
    note: sent.map((s) => `${s.key.slice(0, 8)}… ${s.body} → ${s.status}`).join(' | '),
    areas: ['F1', 'A-412'],
  });
  if (paidShown) await paid.getByRole('button', { name: 'Close', exact: true }).first().click();
  await finish(page, info, p);
});

test('F2 + F5 retest: CANCEL tickets print at the till; phone search with spaces', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  await page.goto('/pos');
  await page.getByRole('radio', { name: 'Takeaway' }).click();
  await tap(page, 'Kottu & Hoppers', 'Veg Kottu');
  await tap(page, 'Kottu & Hoppers', 'Chicken Kottu');
  await page.getByRole('button', { name: 'Add to Phone Order' }).click();
  const dlg = page.getByRole('dialog', { name: 'Phone order' });
  await dlg.getByRole('textbox', { name: 'Phone' }).fill('0777591299');
  await dlg.getByRole('button', { name: 'Print KOT' }).click();
  await page.waitForURL(/\/pos\/current/, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const num = await lastOrderNumber();

  // F5: the number typed with spaces finds the order held under it without spaces.
  const search = page.getByRole('searchbox', { name: /Search customer, table/ });
  await search.fill('077 759 1299');
  await page.waitForTimeout(800);
  const foundSpaced = await page
    .getByRole('button', { name: new RegExp(num) })
    .first()
    .isVisible();
  const sSearch = await shot(page, '80-F5-search-spaced');
  await search.fill('0777591299');
  await page.waitForTimeout(800);
  const foundPlain = await page
    .getByRole('button', { name: new RegExp(num) })
    .first()
    .isVisible();
  await stepCheck(page, info, {
    step: `F5: Current Sales finds phone order ${num} by "077 759 1299" and by "0777591299"`,
    ok: foundSpaced && foundPlain,
    orders: [num],
    shots: [sSearch],
    note: `with spaces: ${foundSpaced}; without: ${foundPlain}`,
    areas: ['F5', 'A-386'],
  });

  // F2 a) remove one sent item: its CANCEL ticket prints at once.
  await continueSale(page, /^0777591299/);
  const sale = page.getByRole('region', { name: 'Current sale' });
  await clearPrints(page);
  await sale.getByRole('button', { name: 'Veg Kottu' }).first().click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await approve(page, MANAGER_PIN, { food: 'Not prepared' });
  await page.waitForTimeout(3000);
  const afterRemove = await prints(page);
  const sRemove = await shot(page, '80-F2-remove-printed');
  let o = await orderByNumber(num);
  let kots = await kotsOf(o.id);
  const cancel1 = kots.filter((k: any) => k.kind === 'CANCEL');
  await stepCheck(page, info, {
    step: `F2: remove the sent Veg Kottu on ${num} → its CANCEL ticket prints at the till (kitchen screen off)`,
    ok:
      cancel1.length === 1 &&
      afterRemove.some((t) => /cancel/i.test(t) && /Veg Kottu/.test(t)) &&
      (cancel1[0].printCount ?? 0) >= 1,
    orders: [num],
    shots: [sRemove],
    server: { kots: kots.map((k: any) => `${k.number} ${k.kind} printCount=${k.printCount}`) },
    note: afterRemove.join(' / ').replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['F2', 'A-398', 'A-408'],
  });

  // F2 b) cancel the whole order: the CANCEL ticket for the rest prints too.
  await clearPrints(page);
  await page
    .getByRole('navigation', { name: 'Actions' })
    .getByRole('button', { name: 'Cancel Sale' })
    .click();
  await approve(page, MANAGER_PIN, { food: 'Not prepared' });
  await page.waitForTimeout(3000);
  const afterCancel = await prints(page);
  const sCancel = await shot(page, '80-F2-cancel-printed');
  o = await orderByNumber(num);
  kots = await kotsOf(o.id);
  const cancel2 = kots.filter((k: any) => k.kind === 'CANCEL');
  await stepCheck(page, info, {
    step: `F2: Cancel Sale on ${num} → CANCELLED, the CANCEL ticket for Chicken Kottu prints at the till`,
    ok:
      o.status === 'CANCELLED' &&
      cancel2.length === 2 &&
      afterCancel.some((t) => /cancel/i.test(t) && /Chicken Kottu/.test(t)),
    orders: [num],
    shots: [sCancel],
    server: {
      status: o.status,
      kots: kots.map((k: any) => `${k.number} ${k.kind} printCount=${k.printCount}`),
    },
    note: afterCancel.join(' / ').replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['F2', 'A-374'],
  });
  await finish(page, info, p);
});

test('F3 retest: a delivery charge already on the sale is not offered again', async ({
  page,
}, info) => {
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
  await tap(page, 'Soft Drinks', 'Coca Cola 330ml');
  await page.getByRole('button', { name: 'Charges', exact: true }).click();
  const ch = page.getByRole('dialog').last();
  await ch.waitFor();
  const text = await ch.innerText();
  const delivery = ch.getByRole('radio', { name: /Delivery/ });
  const disabled = await delivery.isDisabled().catch(() => false);
  const sCh = await shot(page, '80-F3-charges-box');
  await page.keyboard.press('Escape');
  await stepCheck(page, info, {
    step: 'F3: Delivery sale → Charges box: Delivery shows "On this sale" and cannot be picked again',
    ok: /On this sale/.test(text) && disabled,
    shots: [sCh],
    note: `Delivery radio disabled: ${disabled} · ${text.replace(/\n/g, ' ¦ ').slice(0, 300)}`,
    areas: ['F3', 'A-278'],
  });
  // Leave nothing behind: clear the unsaved sale.
  const clear = page.getByRole('button', { name: 'Clear', exact: true }).first();
  if (await clear.isVisible().catch(() => false)) {
    await clear.click();
    const confirm = page.getByRole('alertdialog');
    if (await confirm.isVisible({ timeout: 2000 }).catch(() => false))
      await confirm.getByRole('button', { name: 'Clear' }).click();
  }
  await finish(page, info, p);
});

test('F4 retest: Sales report "All locations" = the sum of every location', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());
  const me = (await server('GET', '/me')).json;
  const locations: { id: string; name: string }[] = me.locations ?? [];
  const per: Record<string, number> = {};
  for (const l of locations)
    per[l.id] =
      (await server('GET', `/reports/sales?from=${today}&to=${today}&locationId=${l.id}`)).json
        ?.summary?.totalAmount ?? 0;
  const sum = Object.values(per).reduce((a, b) => a + b, 0);
  const shown = (sum / 100).toLocaleString('en-LK', { minimumFractionDigits: 2 });
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/reports/sales')) sent.push(new URL(r.url()).search);
  });
  await page.goto('/reports/sales');
  await page.waitForTimeout(3500);
  const txt = await page.locator('main').innerText();
  const s = await shot(page, '80-F4-sales-all-locations', true);
  await stepCheck(page, info, {
    step: `F4: Sales report (Today, "All locations") shows LKR ${shown}, the sum of ${locations.length} locations`,
    ok: txt.includes(shown) && !sent.some((q) => /locationId=all/.test(q)),
    shots: [s],
    server: { perLocation: per, sum },
    note: `requests: ${sent.join(' ; ')} · screen: ${(txt.match(/Net sales\s*\n\s*LKR [\d,.]+/) ?? [''])[0].replace(/\n/g, ' ')}`,
    areas: ['F4', 'reports'],
  });
  await finish(page, info, p);
});

test('F6 retest: a device set back to "Same as the shop" is saved as null', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const set = async (style: RegExp) => {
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
  };
  const modern = await set(/^Modern/);
  const back = await set(/Same as the shop/);
  await stepCheck(page, info, {
    step: 'F6: Waiter Tablet 1 → Modern, then back to "Same as the shop": the server stores null',
    ok: modern?.toUpperCase() === 'MODERN' && back === null,
    shots: [await shot(page, '80-F6-devices')],
    server: { afterModern: modern, afterSameAsShop: back },
    areas: ['F6', 'ui-mode'],
  });
  await finish(page, info, p);
});

test('B1 retest: a cashier gets the PIN pad for Void (server takes the manager PIN since 66244c3)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  const num = state().f1Order as string; // paid by the cashier in the F1 retest
  await signIn(page, CASHIER);
  const voidCalls: string[] = [];
  page.on('request', (r) => {
    if (/\/orders\/[^/]+\/void$/.test(r.url())) voidCalls.push(r.url());
  });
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
  await hist.getByRole('button', { name: `Void ${num}` }).click();
  const pinPad = await page
    .getByRole('dialog', { name: /Employee verification/ })
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  const blocked = await page
    .getByText(/needs a manager signed in on this till/)
    .isVisible()
    .catch(() => false);
  const s = await shot(page, '80-B1-cashier-void-pin-pad');
  // Close the PIN pad: this order stays paid (the void itself is tested in 40-mistakes).
  await page.keyboard.press('Escape');
  const o = await orderByNumber(num);
  await stepCheck(page, info, {
    step: `B1: cashier presses Void on ${num} → the manager PIN pad opens (no "manager must sign in" block); cancelled, still PAID`,
    ok: pinPad && !blocked && voidCalls.length === 0 && o.status === 'PAID',
    orders: [num],
    shots: [s],
    server: { status: o.status },
    note: `PIN pad shown: ${pinPad} · old block message shown: ${blocked}`,
    areas: ['B1', 'FRONTEND_TICKET_VOID_RETURN_MANAGER_PIN'],
  });
  await finish(page, info, p);
});
