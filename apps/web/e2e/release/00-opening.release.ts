import { test } from '@playwright/test';
import {
  MANAGER,
  MANAGER_PIN,
  OWNER,
  expect,
  problemsOf,
  saveState,
  server,
  shot,
  signIn,
  stepCheck,
  finish,
} from './release-fixtures';

test('Opening: manager picks the till and opens the cash shift', async ({ page }, info) => {
  const p = problemsOf(page);
  // Baseline for the end-of-day sums.
  const before = await server('GET', '/orders?pageSize=1');
  saveState({
    firstOrderBefore: before.json.items[0]?.number,
    startedAt: new Date().toISOString(),
  });

  // The seed's Cashier role has neither pos.shift.open nor staff.manage (the Shifts screen's
  // permission), so a manager opens the drawer. Pick the till in Settings → Devices like a person does.
  await signIn(page, MANAGER, null);
  await page.goto('/settings/devices');
  const use = page.getByRole('button', { name: 'Use on this browser: POS Terminal 1' });
  if (await use.isVisible({ timeout: 10_000 }).catch(() => false)) await use.click();
  else {
    // Manager may not see Settings → Devices: set the till like the owner would.
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('rbp.session') ?? '{"state":{},"version":0}');
      s.state.deviceId = 'dev_MAIN_POS1';
      localStorage.setItem('rbp.session', JSON.stringify(s));
    });
  }
  await page.goto('/staff/shifts');
  const open = page.getByText('Open the cash drawer on POS Terminal 1');
  const already = page.getByRole('button', { name: /Close shift|Count and close/ });
  await Promise.race([open.waitFor(), already.first().waitFor()]).catch(() => {});
  if (await open.isVisible()) {
    await page.getByRole('textbox', { name: 'Opening float' }).fill('5000');
    await page.getByRole('textbox', { name: 'Your PIN' }).fill(MANAGER_PIN);
    await page.getByRole('button', { name: 'Open shift' }).click();
    await page.waitForTimeout(2000);
  }
  const s1 = await shot(page, '00-shift-open');
  const shift = await server('GET', '/staff/cash-shifts/current', undefined, {});
  const cur = shift.json?.items?.[0] ?? shift.json;
  saveState({ shift: cur?.id, shiftNumber: cur?.number, openingFloat: cur?.openingFloatMinor });
  await stepCheck(page, info, {
    step: 'Pick till POS Terminal 1, open cash shift with float Rs 5,000 (manager PIN)',
    ok: cur?.status === 'OPEN' && cur?.openingFloatMinor === 500000,
    shots: [s1],
    server: {
      number: cur?.number,
      status: cur?.status,
      float: cur?.openingFloatMinor,
      by: cur?.openedByName,
    },
    areas: ['shift'],
  });
  await finish(page, info, p);
});

test('Opening: the menu loads on the till; out-of-stock warns / blocks (A-405, A-406)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const t0 = Date.now();
  await page.goto('/pos');
  await expect(page.getByRole('button', { name: /^Veg Rice Meal,/ })).toBeVisible({
    timeout: 30_000,
  });
  const ms = Date.now() - t0;
  await page.getByRole('button', { name: 'Beverages' }).click();
  const tea = page.getByRole('button', { name: /^Ceylon Tea,/ });
  const teaLabel = await tea.getAttribute('aria-label').catch(() => null);
  const warnName = (await tea.textContent()) ?? '';
  const s1 = await shot(page, '00-menu-warn');
  const settings = (await server('GET', '/pos-config/settings/loc_MAIN')).json;
  await stepCheck(page, info, {
    step: `Menu loads on the till (${ms} ms) and shows tiles`,
    ok: true,
    shots: [s1],
    areas: ['A-406'],
  });
  await stepCheck(page, info, {
    step: 'Out of stock, location set to WARN: tile tappable with "Out of stock" chip',
    ok:
      settings.stockAtSale === 'WARN' && /Out of stock/.test(warnName) && !(await tea.isDisabled()),
    note: `server stockAtSale=${settings.stockAtSale}; tile "${teaLabel ?? warnName}"`,
    shots: [s1],
    areas: ['A-405'],
  });

  // Block: switch the location to Block in Settings → Locations, check the tile, switch back.
  await page.goto('/settings/locations');
  await page.getByRole('cell', { name: /Main Restaurant/ }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('combobox', { name: 'When an item is out of stock' }).click();
  await page.getByRole('option', { name: 'Block the sale' }).click();
  await dlg.getByRole('button', { name: /^Save/ }).click();
  await expect(dlg).toBeHidden();
  const blocked = (await server('GET', '/pos-config/settings/loc_MAIN')).json.stockAtSale;
  await page.goto('/pos');
  await page.getByRole('button', { name: 'Beverages' }).click();
  const teaB = page.getByRole('button', { name: /^Ceylon Tea,/ });
  await teaB.waitFor();
  const disabled =
    (await teaB.isDisabled()) || (await teaB.getAttribute('aria-disabled')) === 'true';
  await teaB.click({ force: true }).catch(() => {});
  const cartHasTea = await page
    .getByRole('region', { name: 'Current sale' })
    .getByRole('button', { name: 'Ceylon Tea' })
    .isVisible()
    .catch(() => false);
  const s2 = await shot(page, '00-menu-block');
  // restore WARN
  await page.goto('/settings/locations');
  await page.getByRole('cell', { name: /Main Restaurant/ }).click();
  await dlg.getByRole('combobox', { name: 'When an item is out of stock' }).click();
  await page.getByRole('option', { name: 'Warn and allow' }).click();
  await dlg.getByRole('button', { name: /^Save/ }).click();
  await expect(dlg).toBeHidden();
  const restored = (await server('GET', '/pos-config/settings/loc_MAIN')).json.stockAtSale;
  await stepCheck(page, info, {
    step: 'Out of stock, location set to BLOCK: tile greyed, cannot be added; setting restored to WARN',
    ok: blocked === 'BLOCK' && (disabled || !cartHasTea) && restored === 'WARN',
    note: `server after save=${blocked}, tile disabled=${disabled}, added to cart=${cartHasTea}, restored=${restored}`,
    shots: [s2],
    areas: ['A-405'],
  });
  await finish(page, info, p);
});
