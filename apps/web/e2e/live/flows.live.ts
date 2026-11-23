import { test, type Page } from '@playwright/test';
import { expect, login, OUT, record, uiErrors, watch } from './live-fixtures';

const RUN = Date.now().toString(36).toUpperCase().slice(-5);

/** Run a UI flow; record problems and a screenshot whatever happens. */
async function flow(page: Page, name: string, body: () => Promise<void>) {
  const problems = watch(page);
  let error: string | null = null;
  try {
    await body();
  } catch (e) {
    error = (e as Error).message.split('\n').slice(0, 3).join(' ');
  }
  const ui = await uiErrors(page);
  await page.screenshot({ path: `${OUT}shots/flow_${name}.png`, fullPage: true });
  const ok = !error && ui.length === 0 && problems.length === 0;
  record({ suite: 'flows', flow: name, ok, error, ui, problems, shot: `shots/flow_${name}.png` });
  expect
    .soft(ok, `${name}: ${error ?? ''} ${ui.join('; ')} ${problems.map((p) => p.text).join('; ')}`)
    .toBe(true);
}

/** Quick pad: open the category, then tap the product tile. */
async function addProduct(page: Page, category: string, name: RegExp) {
  await page
    .getByRole('tab', { name: new RegExp(`^${category}`) })
    .first()
    .click();
  await page.getByRole('button', { name }).first().click();
}

async function payExactCash(page: Page) {
  const bar = page.getByRole('button', { name: /View sale/ });
  if (await bar.isVisible().catch(() => false)) await bar.click();
  await page.getByRole('button', { name: /^Pay ·/ }).click();
  await page.getByRole('button', { name: 'Exact' }).click();
  await page.getByRole('button', { name: /^Take / }).click();
  await expect(page.getByRole('dialog', { name: /Receipt MAIN-/ })).toBeVisible({
    timeout: 30_000,
  });
}

test.describe('UI flows (real API)', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, 'owner@pilot.demo');
  });

  test('retail sale: add items, pay cash, receipt', async ({ page }) => {
    await flow(page, 'retail-cash-sale', async () => {
      await page.goto('/pos');
      const takeaway = page.getByRole('radio', { name: 'Takeaway' });
      if (await takeaway.isVisible().catch(() => false)) await takeaway.click();
      await addProduct(page, 'Beverages', /Ceylon Tea/);
      await addProduct(page, 'Beverages', /Ceylon Tea/);
      await addProduct(page, 'Beverages', /Nescafe Coffee/);
      await payExactCash(page);
      const receipt = page.getByRole('dialog', { name: /Receipt MAIN-/ });
      await expect(receipt.getByText(/Ceylon Tea/)).toBeVisible();
      await expect(receipt.getByText(/Thank you/)).toBeVisible();
      await page.getByRole('button', { name: 'New sale' }).click();
    });
  });

  test('sales history: open the last sale', async ({ page }) => {
    await flow(page, 'orders-list-detail', async () => {
      await page.goto('/sales/orders');
      await expect(page.getByText(/MAIN-\d+/).first()).toBeVisible();
      await page
        .getByText(/MAIN-\d+/)
        .first()
        .click();
      await page.waitForLoadState('networkidle');
      await expect(page.locator('main')).toContainText(/MAIN-\d+/);
    });
  });

  test('hold and resume a sale', async ({ page }) => {
    await flow(page, 'hold-resume', async () => {
      await page.goto('/pos');
      const takeaway = page.getByRole('radio', { name: 'Takeaway' });
      if (await takeaway.isVisible().catch(() => false)) await takeaway.click();
      await addProduct(page, 'Beverages', /Ceylon Tea/);
      await page.getByRole('button', { name: /^Hold/ }).first().click();
      const dlg = page.getByRole('dialog');
      await dlg.getByRole('textbox').first().fill(`QA ${RUN}`);
      await dlg.getByRole('button', { name: 'Hold sale' }).click();
      await page.waitForLoadState('networkidle');
      await page.getByRole('button', { name: /Held/ }).first().click();
      const held = page.getByRole('dialog');
      await expect(held.getByText(`QA ${RUN}`)).toBeVisible();
      const row = held.locator('div', { hasText: `QA ${RUN}` }).last();
      await expect(row, 'held list counts items (backend itemCount)').not.toContainText(
        /^0 items|\b0 items/,
      );
      await held.getByRole('button', { name: 'Resume' }).first().click();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('button', { name: /^Pay ·/ })).toBeVisible();
      // Change quantity on the resumed (saved) order, then pay: exercises PUT /orders/:id/lines.
      await addProduct(page, 'Beverages', /Ceylon Tea/);
      await payExactCash(page);
      await page.getByRole('button', { name: 'New sale' }).click();
    });
  });

  test('dine-in: table, send to kitchen, kitchen screen', async ({ page }) => {
    await flow(page, 'dine-in-kitchen', async () => {
      await page.goto('/pos');
      await page.getByRole('radio', { name: 'Dine-in' }).click();
      const dlg = page.getByRole('dialog');
      await dlg.waitFor();
      const free = dlg.getByRole('button', { name: /T[3-8]\b/ }).first();
      const tableName = ((await free.innerText()).match(/T\d/) ?? ['T?'])[0];
      await free.click();
      await addProduct(page, 'Beverages', /Ceylon Tea/);
      await page.getByRole('button', { name: /^Send \d+ to kitchen/ }).click();
      await expect(page.getByRole('button', { name: 'All sent' })).toBeVisible();
      await page.goto('/kitchen');
      await page.waitForLoadState('networkidle');
      await expect(page.locator('main')).toContainText(tableName);
      await page.goto('/sales/tables');
      await page.waitForLoadState('networkidle');
      await expect(page.locator('main')).toContainText(tableName);
    });
  });

  test('customer: create from the form', async ({ page }) => {
    await flow(page, 'customer-create', async () => {
      await page.goto('/customers/new');
      await page.getByLabel(/^Name/).first().fill(`QA ${RUN} Customer`);
      await page
        .getByLabel(/Phone/)
        .first()
        .fill(`077${String(Date.now()).slice(-7)}`);
      await page
        .getByRole('button', { name: /^(Save|Create)/ })
        .first()
        .click();
      await page.waitForLoadState('networkidle');
      await expect(page.locator('main')).toContainText(`QA ${RUN} Customer`);
    });
  });

  test('settings: edit and save business settings', async ({ page }) => {
    await flow(page, 'settings-business-save', async () => {
      await page.goto('/settings/business');
      const tax = page.getByLabel('Tax registration number');
      await tax.waitFor();
      const before = await tax.inputValue();
      await tax.fill(`QA${RUN}`);
      await page.getByRole('button', { name: /^Save/ }).first().click();
      await expect(page.getByText('Business details saved').first()).toBeVisible();
      await page.reload();
      await expect(page.getByLabel('Tax registration number')).toHaveValue(`QA${RUN}`);
      await page.getByLabel('Tax registration number').fill(before);
      await page.getByRole('button', { name: /^Save/ }).first().click();
      await expect(page.getByText('Business details saved').first()).toBeVisible();
    });
  });

  test('quick pad designer: opens with the layout', async ({ page }) => {
    await flow(page, 'quick-pad-open', async () => {
      await page.goto('/catalog/quick-pad');
      await expect(page.getByText('Live preview').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
    });
  });
});
