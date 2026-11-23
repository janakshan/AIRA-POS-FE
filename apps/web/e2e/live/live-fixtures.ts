import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

export const LOCATION = process.env.LIVE_LOCATION ?? 'loc_MAIN';
export const PASSWORD = process.env.LIVE_PASSWORD ?? 'demo1234';
export const OUT = new URL('../../../../qa/e2e/', import.meta.url).pathname;
mkdirSync(`${OUT}shots`, { recursive: true });

export interface Problem {
  kind: 'console' | 'pageerror' | 'api' | 'ui';
  text: string;
}

/** Collect console errors, uncaught errors and failed /api calls while a page is used. */
export function watch(page: Page) {
  const problems: Problem[] = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // The browser logs every failed fetch; those are reported (with body) as 'api' below.
    if (/Failed to load resource/.test(text)) return;
    problems.push({ kind: 'console', text: text.slice(0, 400) });
  });
  page.on('pageerror', (e) => problems.push({ kind: 'pageerror', text: e.message.slice(0, 400) }));
  page.on('response', async (r) => {
    const url = new URL(r.url());
    if (!url.pathname.startsWith('/api/') || r.status() < 400) return;
    let body = '';
    try {
      body = (await r.text()).slice(0, 300);
    } catch {
      /* body gone */
    }
    problems.push({
      kind: 'api',
      text: `${r.status()} ${r.request().method()} ${url.pathname}${url.search} ${body}`,
    });
  });
  return problems;
}

/** Sign in through the real login form and pick the location. */
export async function login(page: Page, email: string, locationId = LOCATION) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  // The app may land on / first and redirect to the picker once /me loads.
  const picker = page.getByRole('heading', { name: 'Choose a location' });
  const shell = page.locator('[data-screen-id]:not([data-screen-id^="AUTH"])').first();
  await Promise.race([
    picker.waitFor({ timeout: 30_000 }),
    shell.waitFor({ timeout: 30_000 }),
  ]).catch(() => {});
  if (await picker.isVisible()) {
    const name = locationId === 'loc_BAKERY' ? 'Bakery Outlet' : 'Main Restaurant';
    await page.getByRole('radio', { name: new RegExp(name) }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/select-location'));
  }
}

/** Error UI the app shows when something broke. */
export const ERROR_UI =
  /Something went wrong|Unable to reach the server|is not available on the server yet|Internal server error|Access denied/;

export async function uiErrors(page: Page): Promise<string[]> {
  const found: string[] = [];
  const toasts = page.locator('[data-sonner-toast][data-type="error"], [role="alert"]');
  for (const t of await toasts.all()) {
    const text = (await t.innerText({ timeout: 2_000 }).catch(() => '')).trim();
    if (text) found.push(text.slice(0, 200));
  }
  const body = await page
    .locator('main')
    .innerText({ timeout: 5_000 })
    .catch(() => '');
  const m = body.match(ERROR_UI);
  if (m) found.push(`page shows "${m[0]}"`);
  return [...new Set(found)];
}

export function record(entry: Record<string, unknown>) {
  appendFileSync(`${OUT}findings.jsonl`, `${JSON.stringify(entry)}\n`);
}

export { expect };
