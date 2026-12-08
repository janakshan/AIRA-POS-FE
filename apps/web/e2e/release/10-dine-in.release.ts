/* eslint-disable @typescript-eslint/no-explicit-any -- QA release specs read raw server JSON */
import { test } from '@playwright/test';
import {
  MANAGER_PIN,
  OWNER,
  WAITER,
  server,
  kotsOf,
  orderByNumber,
  orderSummary,
  problemsOf,
  prints,
  clearPrints,
  saveState,
  shot,
  signIn,
  state,
  stepCheck,
  finish,
} from './release-fixtures';
import { addItemsTo, addToTable, approve, continueSale, openTile, seat, tap } from './pos-helpers';

test('Dine-in: seat R1 and R2, Add to Table prints the KOT at once (A-314, A-407, A-408)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, WAITER);
  const made: Record<string, string> = {};
  for (const [table, items] of [
    [
      'R1',
      [
        ['Kottu & Hoppers', 'Chicken Kottu', 2],
        ['Beverages', 'Nescafe Coffee', 1],
      ],
    ],
    [
      'R2',
      [
        ['Rice Meals', 'Veg Rice Meal', 1],
        ['Grills & Mains', 'Grilled Chicken', 1],
        ['Juices', 'Fresh Mango Juice', 2],
      ],
    ],
    // O2 starts with 1 × Chicken Rice Meal sent; the next test adds Table + Parcel items to it.
    // (2026-12-06 used MAIN-000058, made by hand while exploring the till; a rerun needs its own.)
    ['O2', [['Rice Meals', 'Chicken Rice Meal', 1]]],
  ] as const) {
    await seat(page, table);
    for (const [cat, name, n] of items) await tap(page, cat, name, n);
    const r = await addToTable(page);
    const s = await shot(page, `10-${table}-added`);
    const o = r.number ? await orderByNumber(r.number) : null;
    const kots = o ? await kotsOf(o.id) : [];
    if (r.number) made[table] = r.number;
    await stepCheck(page, info, {
      step: `${table}: Add to Table saves the order and prints its KOT(s) at once, no Print/Skip question`,
      ok:
        !!o &&
        o.status === 'OPEN' &&
        o.tableName === table &&
        !r.promptShown &&
        r.printed.length === kots.length &&
        kots.length > 0 &&
        kots.every((k: any) => k.printCount >= 1),
      orders: r.number ? [r.number] : [],
      shots: [s],
      server: o && {
        ...orderSummary(o),
        kots: kots.map((k: any) => `${k.number} ${k.stationName} printCount=${k.printCount}`),
      },
      note: `${r.printed.length} print job(s); prompt shown=${r.promptShown}; printed: ${r.printed.join(' / ').slice(0, 300)}`,
      areas: ['A-314', 'A-407', 'A-408'],
    });
  }
  saveState({ tables: { ...state().tables, ...made } });
  await finish(page, info, p);
});

test('Dine-in: more items later go to the kitchen alone; Table | Parcel on one bill (A-407)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, WAITER);
  // O2 already has 1 × Chicken Rice Meal sent (seated in the test above).
  await continueSale(page, /^O2 MAIN-/);
  await tap(page, 'Rice Meals', 'Fish Rice Meal');
  await addItemsTo(page, 'Parcel');
  await tap(page, 'Kottu & Hoppers', 'Veg Kottu');
  await tap(page, 'Beverages', 'Nescafe Coffee');
  const sCart = await shot(page, '10-O2-table-and-parcel-cart');
  const r = await addToTable(page);
  const o2 = state().tables.O2 as string;
  const o = await orderByNumber(o2);
  const kots = await kotsOf(o.id);
  const text = r.printed.join('\n');
  const newOnly = /Fish Rice Meal/.test(text) && !/Chicken Rice Meal/.test(text);
  const parcelOnKot = /Parcel/i.test(text);
  const parcelLines = (o.lines ?? []).filter((l: any) => l.serviceType === 'TAKEAWAY' || l.parcel);
  await stepCheck(page, info, {
    step: 'O2: items added later — only the new items print on the new KOT(s)',
    ok: newOnly && r.printed.length >= 1 && !r.promptShown,
    orders: [o2],
    shots: [sCart, await shot(page, '10-O2-after-second-send')],
    server: {
      ...orderSummary(o),
      kots: kots.map(
        (k: any) =>
          `${k.number} ${k.kind} ${k.stationName} items=${k.items.map((i: any) => `${i.quantity}×${i.name}${i.parcel ? ' (parcel)' : ''}`).join(',')} prints=${k.printCount}`,
      ),
    },
    note: `printed: ${text.replace(/\n/g, ' ¦ ').slice(0, 400)}`,
    areas: ['A-407', 'A-408'],
  });
  await stepCheck(page, info, {
    step: 'O2: "Add items to: Parcel" lines are stored as parcel (takeaway) lines and marked Parcel on the KOT',
    ok: parcelLines.length >= 2 && parcelOnKot,
    orders: [o2],
    server: {
      parcelLines: parcelLines.map((l: any) => `${l.quantity}×${l.name} ${l.serviceType}`),
    },
    areas: ['A-407'],
  });

  // Bill popup on Current Sales shows Table / Parcel parts.
  const dlg = await openTile(page, /^O2 MAIN-/);
  const popup = await dlg.innerText();
  const sPopup = await shot(page, '10-O2-bill-popup-parcel');
  await stepCheck(page, info, {
    step: 'O2: bill popup labels Table and Parcel parts',
    ok: /Parcel/i.test(popup) && /\bTable\b/i.test(popup.replace(/^O2\s+Table/, '')),
    shots: [sPopup],
    note: popup.replace(/\n/g, ' ¦ ').slice(0, 400),
    areas: ['A-407'],
  });
  await page.keyboard.press('Escape');
  await finish(page, info, p);
});

test('Dine-in: remove sent items — Staff meal (who ate it) and Resell (A-398, A-403, A-404, A-409)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const tables = state().tables as Record<string, string>;

  // R1: take one Chicken Kottu off, given to staff (Kasun).
  await continueSale(page, /^R1 MAIN-/);
  const sale = page.getByRole('region', { name: 'Current sale' });
  // A rerun finds the line already removed by the first run: then only the server checks run.
  const kottu = sale.getByRole('button', { name: 'Chicken Kottu' }).first();
  let sDlg = 'evidence/10-R1-remove-dialog.png';
  let dlgText = '(removed in an earlier run of this spec)';
  await clearPrints(page);
  if (await kottu.isVisible({ timeout: 3000 }).catch(() => false)) {
    await kottu.click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    sDlg = await shot(page, '10-R1-remove-dialog');
    dlgText = await page.getByRole('dialog').last().innerText();
    await approve(page, MANAGER_PIN, { food: 'Staff meal', whoAte: 'Kasun' });
    await page.waitForTimeout(2500);
  }
  const cancelPrint = await prints(page);
  const b1 = await orderByNumber(tables.R1!);
  const b1Kots = await kotsOf(b1.id);
  const cancelKot = b1Kots.find((k: any) => k.kind === 'CANCEL');
  const meals = (await server('GET', '/staff/meals?pageSize=20')).json?.items ?? [];
  const meal = meals.find((m: any) => m.sourceOrderId === b1.id);
  await stepCheck(page, info, {
    step: 'R1: the CANCEL kitchen ticket is printed at the till (kitchen screen off) so the kitchen knows',
    ok: cancelPrint.length > 0 && (cancelKot?.printCount ?? 0) > 0,
    orders: [tables.R1!],
    note: `till print jobs after the remove: ${cancelPrint.length}; server ${cancelKot?.number} printCount=${cancelKot?.printCount}`,
    areas: ['A-398', 'A-389'],
  });
  await stepCheck(page, info, {
    step: 'R1: remove the sent Chicken Kottu line (×2) as Staff meal for Kasun (PIN) — server records it',
    ok:
      cancelKot?.items?.[0]?.disposition === 'STAFF_MEAL' &&
      !b1.lines.some((l: any) => l.name === 'Chicken Kottu' && l.quantity > 0) &&
      meal?.employeeName === 'Kasun Silva',
    orders: [tables.R1!],
    shots: [sDlg, await shot(page, '10-R1-after-remove')],
    server: {
      ...orderSummary(b1),
      staffMeal:
        meal &&
        `${meal.number} ${meal.employeeName} value=${meal.valueMinor} approved by ${meal.approvedByName}`,
      cancelKot: cancelKot && {
        number: cancelKot.number,
        items: cancelKot.items.map(
          (i: any) =>
            `${i.quantity}×${i.name} ${i.disposition ?? ''} ${i.staffMealId ?? ''} ${i.eatenByName ?? i.eatenBy ?? ''}`,
        ),
      },
    },
    note: `dialog: ${dlgText.replace(/\n/g, ' ¦ ').slice(0, 300)}; cancel print: ${cancelPrint.join(' / ').slice(0, 200)}`,
    areas: ['A-398', 'A-409'],
  });
  // Leave R1 back on its table.
  await page.goto('/pos/current');

  // R2: take one Fresh Mango Juice off as Resell.
  await continueSale(page, /^R2 MAIN-/);
  const juice = sale.getByRole('button', { name: 'Fresh Mango Juice' }).first();
  if (await juice.isVisible({ timeout: 3000 }).catch(() => false)) {
    await juice.click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await approve(page, MANAGER_PIN, { food: 'Resell' });
    await page.waitForTimeout(2500);
  }
  const b2 = await orderByNumber(tables.R2!);
  const b2Cancel = (await kotsOf(b2.id)).find((k: any) => k.kind === 'CANCEL');
  await stepCheck(page, info, {
    step: 'R2: remove the sent Fresh Mango Juice line (×2) as Resell (PIN)',
    ok: b2Cancel?.items?.[0]?.disposition === 'RESALE',
    orders: [tables.R2!],
    shots: [await shot(page, '10-R2-after-remove')],
    server: {
      ...orderSummary(b2),
      cancelKot:
        b2Cancel &&
        b2Cancel.items.map((i: any) => `${i.quantity}×${i.name} ${i.disposition ?? ''}`),
    },
    areas: ['A-398', 'A-404'],
  });
  await page.goto('/pos/current');

  // Resell shows in Production → Prepared items.
  await page.goto('/production/prepared');
  await page.waitForLoadState('networkidle');
  const prepared = await page.locator('main').innerText();
  await stepCheck(page, info, {
    step: 'Resold Fresh Mango Juice appears in the prepared-items queue',
    ok: /Fresh Mango Juice/.test(prepared),
    shots: [await shot(page, '10-prepared-items', true)],
    note: prepared.replace(/\n/g, ' ¦ ').slice(0, 300),
    areas: ['A-404'],
  });

  // Sale page: "Taken back from the kitchen" (A-403).
  await page.goto(`/sales/orders/${b1.id}`);
  await page.waitForLoadState('networkidle');
  const detail = await page.locator('main').innerText();
  await stepCheck(page, info, {
    step: 'R1 sale page lists the item under "Taken back from the kitchen" with its food choice',
    ok: /Taken back from the kitchen/i.test(detail) && /Staff meal/i.test(detail),
    shots: [await shot(page, '10-R1-sale-page', true)],
    note: detail.match(/Taken back from the kitchen[\s\S]{0,200}/i)?.[0]?.replace(/\n/g, ' ¦ '),
    areas: ['A-403'],
  });
  await finish(page, info, p);
});
