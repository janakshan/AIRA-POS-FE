/** Classic till actions shared by the release specs. */
import { expect, type Page } from '@playwright/test';
import { clearPrints, prints } from './release-fixtures';

export async function tap(page: Page, category: string, product: string, times = 1) {
  await page
    .getByRole('navigation', { name: 'Categories' })
    .getByRole('button', { name: category })
    .click();
  for (let i = 0; i < times; i++) {
    await page.getByRole('button', { name: new RegExp(`^${product},`) }).click();
  }
}

export async function seat(page: Page, table: string) {
  await page.goto('/pos');
  await page.getByRole('radio', { name: 'Dine-in' }).click();
  await page.getByRole('button', { name: 'Choose table' }).click();
  await page.getByRole('button', { name: new RegExp(`^Table ${table} · Free`) }).click();
  await expect(page.getByText(`Table ${table}`).first()).toBeVisible();
}

export async function addItemsTo(page: Page, where: 'Table' | 'Parcel') {
  await page
    .getByRole('radiogroup', { name: 'Add items to' })
    .getByRole('radio', { name: where })
    .click();
}

/** Press Add to Table; returns what went to the printer and the order number the KOT names. */
export async function addToTable(page: Page) {
  await clearPrints(page);
  await page.getByRole('button', { name: 'Add to Table', exact: true }).click();
  await page.waitForURL(/\/pos\/current/, { timeout: 30_000 });
  await page.waitForTimeout(1200);
  const printed = await prints(page);
  const promptShown = await page
    .getByRole('dialog', { name: /Print kitchen tickets/ })
    .isVisible()
    .catch(() => false);
  const number = printed.join('\n').match(/Bill: (MAIN-\d{6})/)?.[1] ?? null;
  return { printed, number, promptShown };
}

/** Current Sales → the tile of a table / phone order → bill popup. */
export async function openTile(page: Page, label: RegExp) {
  if (!/\/pos\/current/.test(page.url())) await page.goto('/pos/current');
  const search = page.getByRole('searchbox', { name: /Search customer, table/ });
  await search.waitFor();
  // Tiles are paged; the search box narrows them (a table's exact name shows only it, A-388).
  const term = label.source
    .replace(/^\^/, '')
    .split(' ')[0]!
    .replace(/\\/g, '')
    .replace(/[()|.*]/g, '');
  await search.fill(term);
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: label }).first().click();
  return page.getByRole('dialog').first();
}

export async function continueSale(page: Page, label: RegExp) {
  const dlg = await openTile(page, label);
  await dlg.getByRole('button', { name: 'Continue Sale' }).click();
  await page.waitForURL((u) => u.pathname === '/pos');
  await page.getByRole('region', { name: 'Current sale' }).waitFor();
}

/** Approval dialog: food choice (optional), who ate it (optional), reason, PIN. */
export async function approve(
  page: Page,
  pin: string,
  opts: { food?: string; whoAte?: string; reason?: RegExp } = {},
) {
  const dlg = page.getByRole('dialog').last();
  await dlg.waitFor();
  if (opts.food) {
    // Only items with a kitchen station ask what happens to the food.
    const food = dlg.getByRole('radio', { name: new RegExp(`^${opts.food}`) });
    if (await food.isVisible({ timeout: 1500 }).catch(() => false)) await food.click();
  }
  if (opts.whoAte) {
    const who = dlg.getByRole('combobox', { name: /Who ate it/ });
    if (await who.isVisible().catch(() => false)) {
      await who.click();
      await page.getByRole('option', { name: new RegExp(opts.whoAte) }).click();
    }
  }
  await page.waitForTimeout(300);
  const reasons = dlg.getByRole('radiogroup', { name: /Why/ }).getByRole('radio');
  if (await reasons.count()) {
    const r = opts.reason ? dlg.getByRole('radio', { name: opts.reason }) : reasons.first();
    await r.click();
    if ((await r.getAttribute('aria-checked')) !== 'true') await r.click();
  }
  for (const d of pin) await dlg.getByRole('button', { name: d, exact: true }).click();
}

/** Classic cash screen: pick method, type an amount, finish. */
export async function cashScreen(page: Page) {
  const dlg = page.getByRole('dialog', { name: 'Cash payment' });
  await dlg.waitFor();
  return dlg;
}

export async function keypad(dlg: ReturnType<Page['getByRole']>, amount: string) {
  for (const c of amount) await dlg.getByRole('button', { name: c, exact: true }).click();
}

/** After a PIN-first approval (void, return): pick the reason and confirm. */
export async function reasonStep(page: Page, reason = /Customer request/) {
  const dlg = page.getByRole('dialog').last();
  await dlg.getByRole('radio', { name: reason }).first().click();
  await dlg
    .getByRole('button', { name: /^(Void|Confirm|Continue|Refund|Return|Save|OK)/ })
    .last()
    .click();
}
