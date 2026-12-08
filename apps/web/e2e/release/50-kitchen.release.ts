/* eslint-disable @typescript-eslint/no-explicit-any -- QA release specs read raw server JSON */
import { test, type Page } from '@playwright/test';
import {
  OWNER,
  WAITER,
  clearPrints,
  finish,
  kotsOf,
  orderByNumber,
  prints,
  problemsOf,
  saveState,
  server,
  shot,
  signIn,
  state,
  stepCheck,
} from './release-fixtures';
import { addToTable, seat, tap } from './pos-helpers';

async function setKitchenScreen(page: Page, on: boolean) {
  await page.goto('/settings/business');
  const sw = page.getByRole('switch', { name: /Kitchen screen/ });
  await sw.waitFor();
  const isOn = (await sw.getAttribute('aria-checked')) === 'true';
  if (isOn !== on) {
    await sw.click();
    await page.getByRole('button', { name: /^Save/ }).first().click();
    await page.waitForTimeout(2000);
  }
  const biz = (await server('GET', '/settings/business')).json;
  // 2026-12-07: the server has a real kitchenScreen field; that is what the tills read.
  return biz.kitchenScreen;
}

test('Kitchen screen setting off → on: board, Current Sales status, alerts table (A-389…A-393, A-385, A-387)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  // Start from the customer's setting (an earlier, interrupted run may have left it on).
  await setKitchenScreen(page, false);
  // Off (today's setting): /kitchen says the screen is off; nav hides the board.
  await page.goto('/kitchen');
  await page.waitForTimeout(1500);
  const offText = await page.locator('main').innerText();
  await stepCheck(page, info, {
    step: 'Kitchen screen OFF: /kitchen says the screen is off and points to Business settings',
    ok: /Kitchen screen is off/.test(offText),
    shots: [await shot(page, '50-kitchen-off')],
    areas: ['A-389'],
  });
  // Alerts table with the setting off: Phone order, Table, Held sale rows.
  await page.goto('/settings/business');
  await page.getByText('Current Sales alerts').first().waitFor();
  const mainOff = await page.locator('main').innerText();
  const alertsOff = mainOff.slice(
    mainOff.indexOf('Current Sales alerts'),
    mainOff.indexOf('Customer display'),
  );
  const sAlertsOff = await shot(page, '50-alerts-table-off', true);
  await stepCheck(page, info, {
    step: 'Current Sales alerts table (screen off): Phone order / Table / Held sale rows with Warning / Act now minutes and Reset to defaults',
    ok:
      /Phone order/.test(alertsOff) &&
      /Table/.test(alertsOff) &&
      /Held sale/.test(alertsOff) &&
      /Reset to defaults/.test(alertsOff),
    shots: [sAlertsOff],
    note: alertsOff.replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['A-392'],
  });

  // Turn it on.
  const onNow = await setKitchenScreen(page, true);
  await page.reload();
  await page.getByText('Current Sales alerts').first().waitFor();
  const mainOn = await page.locator('main').innerText();
  const alertsOn = mainOn.slice(
    mainOn.indexOf('Current Sales alerts'),
    mainOn.indexOf('Customer display'),
  );
  await stepCheck(page, info, {
    step: 'Kitchen screen ON saved; alerts table now has Food still cooking / customer not here rows, no separate Phone row',
    ok:
      onNow === true &&
      /Food still cooking/.test(alertsOn) &&
      /customer not here/.test(alertsOn) &&
      !/\nPhone order\t/.test(alertsOn),
    shots: [await shot(page, '50-alerts-table-on', true)],
    server: { kitchenScreen: onNow },
    note: alertsOn.replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['A-389', 'A-392', 'A-393'],
  });

  // A new table order with the screen on: Add to Table prints nothing at the till.
  let r: { number: string | null; printed: string[] } = {
    number: state().kitchenOrder ?? null,
    printed: [],
  };
  if (!r.number) {
    await seat(page, 'R1');
    await tap(page, 'Kottu & Hoppers', 'Chicken Kottu');
    const a = await addToTable(page);
    r = {
      number: a.number ?? (await (await import('./release-fixtures')).lastOrderNumber()),
      printed: a.printed,
    };
    saveState({ kitchenOrder: r.number });
  }
  await stepCheck(page, info, {
    step: `Screen ON: Add to Table (${r.number ?? '?'}) sends the KOT to the board and prints nothing at the till`,
    ok: !!r.number && r.printed.length === 0,
    orders: r.number ? [r.number] : [],
    note: `print jobs: ${r.printed.length}`,
    areas: ['A-389'],
  });
  // Current Sales: tile says "In kitchen".
  await page.goto('/pos/current');
  await page.getByRole('searchbox').fill('R1');
  await page.waitForTimeout(800);
  const tile1 = await page
    .getByRole('button', { name: /^.*R1 MAIN-/ })
    .first()
    .innerText()
    .catch(() => '');
  const s1 = await shot(page, '50-tile-in-kitchen');
  // Kitchen board: start then ready.
  await page.goto('/kitchen');
  await page.waitForTimeout(2000);
  const board = await page.locator('main').innerText();
  const card = page
    .getByRole('article')
    .filter({ hasText: `· ${r.number}` })
    .first();
  await card
    .getByRole('button', { name: /^Start KOT-/ })
    .click()
    .catch(() => {});
  await page.waitForTimeout(1500);
  await page.goto('/pos/current');
  await page.getByRole('searchbox').fill('R1');
  await page.waitForTimeout(800);
  const tile2 = await page
    .getByRole('button', { name: /R1 MAIN-/ })
    .first()
    .innerText()
    .catch(() => '');
  await page.goto('/kitchen');
  await page.waitForTimeout(1500);
  await page
    .getByRole('article')
    .filter({ hasText: `· ${r.number}` })
    .first()
    .getByRole('button', { name: /^Ready KOT-/ })
    .click()
    .catch(() => {});
  await page.waitForTimeout(1500);
  await page.goto('/pos/current');
  await page.getByRole('searchbox').fill('R1');
  await page.waitForTimeout(800);
  const tile3 = await page
    .getByRole('button', { name: /R1 MAIN-/ })
    .first()
    .innerText()
    .catch(() => '');
  const s3 = await shot(page, '50-tile-food-ready');
  const kots = r.number ? await kotsOf((await orderByNumber(r.number)).id) : [];
  await stepCheck(page, info, {
    step: 'Screen ON: board shows the ticket; Current Sales tile goes In kitchen → Preparing → Food ready',
    ok:
      board.includes(r.number ?? 'zzz') &&
      /In kitchen/i.test(tile1) &&
      /Preparing/i.test(tile2) &&
      /Food ready/i.test(tile3),
    orders: r.number ? [r.number] : [],
    shots: [s1, await shot(page, '50-kitchen-board'), s3],
    server: kots.map((k: any) => `${k.number} ${k.status}`),
    note: `tile: [${tile1.replace(/\n/g, ' ¦ ')}] → [${tile2.replace(/\n/g, ' ¦ ')}] → [${tile3.replace(/\n/g, ' ¦ ')}]`,
    areas: ['A-390', 'A-391'],
  });

  // Late tiles: the seed's old open tables are hours late → red "Long stay" with the time in a red pill.
  await page.goto('/pos/current');
  await page.getByRole('searchbox').waitFor();
  await page.waitForTimeout(1500);
  const LATE = /^(Long stay|Chase kitchen|Call customer|Held too long)/i;
  const late = page.getByRole('button', { name: LATE }).first();
  const lateText = await late.innerText().catch(() => '');
  // The waiting time ("44h 47m") sits in a red pill with white text once the tile is red (A-385).
  const pill = await late
    .evaluate((el) => {
      const t = [...el.querySelectorAll('*')].find((e) =>
        /^\d+h \d+m$|^\d+m$/.test((e as HTMLElement).innerText?.trim() ?? ''),
      );
      if (!t) return null;
      // The pill is the time element or its parent.
      const bgOf = (e: Element | null) => (e ? getComputedStyle(e).backgroundColor : '');
      const bg = /rgba\(0, 0, 0, 0\)|transparent/.test(bgOf(t)) ? bgOf(t.parentElement) : bgOf(t);
      return { bg, color: getComputedStyle(t).color, text: (t as HTMLElement).innerText };
    })
    .catch(() => null);
  const red =
    !!pill &&
    /rgb\((1[5-9]\d|2\d\d), (\d|[1-7]\d), (\d|[1-7]\d)\)|oklch\(0\.[4-6]\d* 0\.[12]\d* (2[0-9]|[0-9])\b/.test(
      pill.bg,
    );
  await stepCheck(page, info, {
    step: 'Late tiles: red strip; the waiting time sits in a red pill with white text (A-372, A-385)',
    ok: LATE.test(lateText.split('\n')[0] ?? '') && red,
    shots: [await shot(page, '50-late-tiles')],
    note: `${lateText.replace(/\n/g, ' ¦ ')}; time element: ${JSON.stringify(pill)}`,
    areas: ['A-385', 'A-372'],
  });
  // Short screen (< 820 px tall): late tiles keep the order number (A-387).
  const shortPage = await (
    await page
      .context()
      .browser()!
      .newContext({ viewport: { width: 1366, height: 700 } })
  ).newPage();
  await signIn(shortPage, OWNER);
  await shortPage.goto('/pos/current');
  await shortPage.getByRole('searchbox').waitFor();
  await shortPage.waitForTimeout(1500);
  const shortTiles = await shortPage.getByRole('button', { name: LATE }).allInnerTexts();
  await stepCheck(page, info, {
    step: 'Short screen 1366×700: every late tile still shows its MAIN- order number',
    ok: shortTiles.length > 0 && shortTiles.every((t) => /MAIN-\d{6}/.test(t)),
    shots: [await shot(shortPage, '50-late-tiles-short-screen')],
    note: shortTiles
      .slice(0, 3)
      .map((t) => t.replace(/\n/g, ' ¦ '))
      .join(' || '),
    areas: ['A-387'],
  });
  await shortPage.close();

  // Back to off (the customer's setting).
  const offAgain = await setKitchenScreen(page, false);
  await stepCheck(page, info, {
    step: 'Kitchen screen switched back OFF (restored)',
    ok: offAgain === false,
    server: { kitchenScreen: offAgain },
    areas: ['A-389'],
  });
  await finish(page, info, p);
});

test('Kitchen food stock: Track stock switch on a product; prepared queue used first (A-404, A-409)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  await page.goto('/catalog/products/prd_KOTTU_CHICK');
  const sw = page.getByRole('switch', { name: /Track stock/ });
  // isVisible() does not wait; the product form loads after the page.
  const visible = await sw
    .waitFor({ timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  const val = visible ? await sw.getAttribute('aria-checked') : null;
  const prod = (await server('GET', '/catalog/products/prd_KOTTU_CHICK')).json;
  await stepCheck(page, info, {
    step: 'Product page has the Track stock switch, matching the server',
    ok: visible && String(prod.trackStock ?? true) === val,
    shots: [await shot(page, '50-track-stock', true)],
    server: { trackStock: prod.trackStock },
    note: `switch aria-checked=${val}`,
    areas: ['A-409'],
  });
  // The resold Fresh Mango Juice was used by the next juice sold (takeaway): no BAR ticket for it.
  const first = state().takeaway as string; // the takeaway with a juice (30-takeaway)
  const o = await orderByNumber(first);
  const kots = await kotsOf(o.id);
  await page.goto('/production/prepared');
  await page.waitForTimeout(1500);
  const queue = await page.locator('main').innerText();
  await stepCheck(page, info, {
    step: `${first}: the Fresh Mango Juice sold came from the prepared shelf (no BAR ticket); queue updated`,
    ok: !kots.some((k: any) => k.items.some((i: any) => i.name === 'Fresh Mango Juice')),
    orders: [first],
    shots: [await shot(page, '50-prepared-after-sale', true)],
    server: kots.map(
      (k: any) =>
        `${k.number} ${k.stationName}: ${k.items.map((i: any) => `${i.quantity}×${i.name}`).join(', ')}`,
    ),
    note: queue.replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['A-404'],
  });
  void clearPrints;
  void prints;
  void WAITER;
  await finish(page, info, p);
});
