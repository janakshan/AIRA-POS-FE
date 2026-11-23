import { test, type Page } from '@playwright/test';
import { expect, login, OUT, record, uiErrors, watch } from './live-fixtures';

/** Release-1 screens (nav-config.ts without `release: 2`) plus detail pages from the seed. */
const OWNER_SCREENS = [
  '/',
  '/dashboard/locations',
  '/pos',
  '/sales/restaurant',
  '/sales/orders',
  '/sales/tables',
  '/kitchen',
  '/sales/deliveries',
  '/catalog/products',
  '/catalog/products/prd_BEV_TEA',
  '/catalog/products/new',
  '/catalog/categories',
  '/catalog/categories/cat_BEV',
  '/catalog/location-products',
  '/catalog/quick-pad',
  '/customers',
  '/customers/cus_CORP',
  '/customers/cus_CORP/orders',
  '/customers/cus_CORP/balance',
  '/customers/new',
  '/inventory/stock',
  '/inventory/stock/prd_BEV_TEA',
  '/inventory/movements',
  '/inventory/adjustments',
  '/inventory/low-stock',
  '/staff/employees',
  '/staff/employees/emp_02',
  '/staff/shifts',
  '/staff/meals',
  '/reports/sales',
  '/reports/products',
  '/reports/locations',
  '/reports/inventory',
  '/reports/voids',
  '/reports/audit',
  '/settings/business',
  '/settings/locations',
  '/settings/users',
  '/settings/roles',
  '/settings/roles/rol_CASHIER_T1',
  '/settings/devices',
  '/settings/payments',
  '/settings/printers',
  '/settings/languages',
  '/settings/features',
  '/settings/api-integration',
];

/** What each role should and should not reach. */
const ROLE_SCREENS: Record<string, { allowed: string[]; denied: string[] }> = {
  'manager@pilot.demo': {
    allowed: ['/', '/pos', '/reports/sales', '/staff/employees'],
    denied: [],
  },
  'cashier@pilot.demo': {
    allowed: ['/pos', '/sales/orders', '/customers'],
    denied: ['/settings/users', '/reports/sales'],
  },
  'waiter@pilot.demo': { allowed: ['/sales/tables', '/pos'], denied: ['/settings/users'] },
  'kitchen@pilot.demo': { allowed: ['/kitchen'], denied: ['/pos', '/settings/users'] },
  'rider@pilot.demo': { allowed: ['/sales/deliveries'], denied: ['/settings/users'] },
};

const BAD_TEXT = /\bNaN\b|\bundefined\b|Invalid Date|\[object Object\]|LKR\s*NaN/;

async function visit(page: Page, user: string, path: string, expectDenied = false) {
  const problems = watch(page);
  await page.goto(path);
  await page
    .locator('[data-screen-id]')
    .first()
    .waitFor({ timeout: 20_000 })
    .catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(600);
  const screenId = await page
    .locator('[data-screen-id]')
    .first()
    .getAttribute('data-screen-id', { timeout: 2_000 })
    .catch(() => null);
  const main = await page
    .locator('main')
    .innerText({ timeout: 5_000 })
    .catch(() => '');
  const bad = main.match(BAD_TEXT)?.[0];
  const ui = await uiErrors(page);
  const denied =
    /Access denied/.test(main) || /\/login|\/select-location/.test(new URL(page.url()).pathname);
  const name = `${user.split('@')[0]}${path.replace(/\//g, '_') || '_root'}`;
  await page.screenshot({ path: `${OUT}shots/${name}.png`, fullPage: true });
  const entry = {
    suite: 'screens',
    user,
    path,
    url: new URL(page.url()).pathname,
    screenId,
    expectDenied,
    denied,
    badText: bad ?? null,
    ui: expectDenied ? ui.filter((u) => !/Access denied/.test(u)) : ui,
    problems: problems.filter(
      (p) => !(expectDenied && p.kind === 'api' && p.text.startsWith('403')),
    ),
    shot: `shots/${name}.png`,
  };
  const ok =
    (expectDenied ? denied : !denied && !!screenId) &&
    !entry.badText &&
    entry.ui.length === 0 &&
    entry.problems.length === 0;
  record({ ...entry, ok });
  return { ...entry, ok };
}

test.describe('screen sweep (real API)', () => {
  test('owner: unconnected modules run on demo data, or hide with the toggle', async ({ page }) => {
    await login(page, 'owner@pilot.demo');
    const failed: string[] = [];
    page.on('response', (r) => {
      if (new URL(r.url()).pathname.startsWith('/api/') && r.status() >= 400)
        failed.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });

    // Default (demo): the real screen with a Needs API banner, on sample data.
    await page.goto('/purchasing/suppliers');
    await expect(page.getByText('Needs API — showing demo data')).toBeVisible();
    await expect(page.getByText('Perera & Sons Bakery Supplies').first()).toBeVisible();
    await page.screenshot({ path: `${OUT}shots/demo_suppliers.png`, fullPage: true });
    await page.goto('/production/recipes');
    await expect(page.getByText('Needs API — showing demo data')).toBeVisible();
    await page.screenshot({ path: `${OUT}shots/demo_recipes.png`, fullPage: true });
    expect(failed, 'demo screens must not hit server errors').toEqual([]);

    // Toggle on: unconnected modules are hidden.
    await page.goto('/settings/api-integration');
    await page.screenshot({ path: `${OUT}shots/api_integration.png`, fullPage: true });
    await page.getByRole('switch', { name: /Show only API-integrated modules/ }).click();
    await page.goto('/');
    await expect(page.getByText(/Suppliers/)).toHaveCount(0);
    await page.goto('/purchasing/suppliers');
    await expect(page.getByText('Not connected to the server yet')).toBeVisible();
    await page.screenshot({ path: `${OUT}shots/only_connected_suppliers.png` });

    // Back to the demo view for the next runs.
    await page.goto('/settings/api-integration');
    await page.getByRole('switch', { name: /Show only API-integrated modules/ }).click();
  });

  test('owner: every release-1 screen renders without errors', async ({ page }) => {
    test.setTimeout(15 * 60_000);
    await login(page, 'owner@pilot.demo');
    const failed: string[] = [];
    for (const path of OWNER_SCREENS) {
      const r = await visit(page, 'owner@pilot.demo', path);
      if (!r.ok) failed.push(path);
    }
    expect.soft(failed, `screens with problems: ${failed.join(', ')}`).toEqual([]);
  });

  for (const [user, { allowed, denied }] of Object.entries(ROLE_SCREENS)) {
    test(`${user.split('@')[0]}: allowed and denied screens`, async ({ page }) => {
      test.setTimeout(5 * 60_000);
      await login(page, user);
      const failed: string[] = [];
      for (const path of allowed)
        if (!(await visit(page, user, path)).ok) failed.push(`allowed ${path}`);
      for (const path of denied)
        if (!(await visit(page, user, path, true)).ok) failed.push(`denied ${path}`);
      // Nav must not offer what the role can't open.
      const navLinks = await page
        .locator('aside a[href]')
        .evaluateAll((as) => as.map((a) => a.getAttribute('href')));
      const leaked = navLinks.filter((h) => denied.includes(h ?? ''));
      record({ suite: 'nav', user, navLinks, leaked, ok: leaked.length === 0 });
      expect.soft(leaked, 'denied screens in nav').toEqual([]);
      expect.soft(failed, failed.join(', ')).toEqual([]);
    });
  }
});
