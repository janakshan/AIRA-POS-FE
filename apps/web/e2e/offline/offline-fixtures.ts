/* eslint-disable @typescript-eslint/no-explicit-any -- QA harness reads raw server JSON */
/**
 * Offline selling QA (2026-12-09). LOCAL backend only (release-fixtures refuses anything else).
 * Two QA tills of their own (Till A = 93, Till B = 94 at loc_MAIN) so the user's own till 11 is
 * never shared.
 */
import { readFileSync } from 'node:fs';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { clearPrints, prints, server, signIn } from '../release/release-fixtures';

export * from '../release/release-fixtures';

const DEVICES = JSON.parse(
  readFileSync(new URL('../../../../qa/offline-2026-12-09/devices.json', import.meta.url), 'utf8'),
) as Record<string, string>;
export const TILL_A = DEVICES['93']!;
export const TILL_B = DEVICES['94']!;

/** A new pairing code for a device (what Settings → Devices shows). */
export async function pairingCode(deviceId: string): Promise<string> {
  const r = await server('POST', `/settings/devices/${deviceId}/pairing-code`);
  if (r.status >= 300) throw new Error(`pairing-code ${r.status} ${JSON.stringify(r.json)}`);
  return String(r.json.code);
}

export async function device(deviceId: string) {
  const all = (await server('GET', '/settings/devices')).json as any[];
  return all.find((d) => d.id === deviceId);
}

export async function setDevice(deviceId: string, patch: Record<string, unknown>) {
  const r = await server('PATCH', `/settings/devices/${deviceId}`, patch);
  if (r.status >= 300) throw new Error(`device ${r.status} ${JSON.stringify(r.json)}`);
}

export async function setBusiness(patch: Record<string, unknown>) {
  const cur = (await server('GET', '/settings/business')).json;
  const r = await server('PATCH', '/settings/business', patch);
  if (r.status >= 300) {
    const p = await server('PUT', '/settings/business', { ...cur, ...patch });
    if (p.status >= 300)
      throw new Error(`business ${r.status}/${p.status} ${JSON.stringify(p.json)}`);
  }
}

export const statusButton = (page: Page) =>
  page.getByRole('button', { name: 'Offline selling: connection and uploads' });

/** Open the sync panel (header button). */
export async function openPanel(page: Page) {
  await statusButton(page).click();
  const panel = page.getByRole('dialog', { name: 'Offline selling' });
  await panel.waitFor();
  return panel;
}

export async function closePanel(page: Page) {
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Offline selling' }).waitFor({ state: 'hidden' });
}

/** Sign in on a QA till and open the till. */
export async function onTill(page: Page, email: string, deviceId: string) {
  await signIn(page, email, deviceId);
  await page.goto('/pos');
  await statusButton(page).waitFor({ timeout: 30_000 });
  await waitCopy(page);
}

/** Wait until the till's local copy is complete (F-04: offline before that, Pay does nothing). */
export async function waitCopy(page: Page, ms = 60_000) {
  // A loop, not waitForFunction: an async predicate's promise counts as "true" there at once.
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const whole = await page
      .evaluate(async () => {
        if (!(await indexedDB.databases()).some((d) => d.name === 'rbp-offline-till')) return false;
        const db: IDBDatabase = await new Promise((ok, no) => {
          const r = indexedDB.open('rbp-offline-till');
          r.onsuccess = () => ok(r.result);
          r.onerror = () => no(r.error);
        });
        if (!db.objectStoreNames.contains('whole')) return false;
        const keys = (store: string): Promise<string[]> =>
          new Promise((ok) => {
            const r = db.transaction(store).objectStore(store).getAllKeys();
            r.onsuccess = () => ok(r.result as string[]);
          });
        const whole = await keys('whole');
        const meta = await keys('meta');
        db.close();
        return (
          whole.includes('me') &&
          whole.includes('posSettings') &&
          whole.includes('till') &&
          meta.includes('generatedAt') &&
          meta.includes('lastPullAt')
        );
      })
      .catch(() => false);
    if (whole) return;
    await page.waitForTimeout(1000);
  }
  throw new Error('The till has no whole offline copy (snapshot refused or not taken)');
}

/** The till's own view of its sync state (the persisted UI store + IndexedDB outbox). */
export async function tillState(page: Page) {
  return page.evaluate(async () => {
    const ui = JSON.parse(localStorage.getItem('rbp.offline') ?? '{}');
    const dbs = (await indexedDB.databases?.()) ?? [];
    return { ui: ui.state, dbs: dbs.map((d) => d.name) };
  });
}

/** Cut the network for the whole browser context (what a pulled cable looks like). */
export async function cable(context: BrowserContext, connected: boolean) {
  await context.setOffline(!connected);
}

/** The server is down but the network is up: every /api answer is a 503 (or a hang). */
export async function serverDown(page: Page, how: 'error' | 'abort' | 'off' = 'error') {
  await page.unroute('**/api/**').catch(() => {});
  if (how === 'off') return;
  await page.route('**/api/**', (route) =>
    how === 'abort'
      ? route.abort('connectionrefused')
      : route.fulfill({ status: 503, body: 'Service Unavailable' }),
  );
}

export async function waitOffline(page: Page, offline = true) {
  const re = offline ? /Offline|Working offline/i : /Online/i;
  await page.waitForFunction(
    (want) => {
      const s = JSON.parse(localStorage.getItem('rbp.offline') ?? '{}');
      void s;
      const b = [...document.querySelectorAll('button')].find(
        (x) => x.getAttribute('aria-label') === 'Offline selling: connection and uploads',
      );
      return b ? new RegExp(want, 'i').test(b.textContent ?? '') : false;
    },
    re.source,
    { timeout: 60_000 },
  );
}

/** Server read-back: orders made by a till (newest first). */
export async function ordersOfTill(tillCode: string, pages = 3) {
  const out: any[] = [];
  for (let page = 1; page <= pages; page++) {
    const r = await server('GET', `/orders?page=${page}&pageSize=100`);
    const items = (r.json?.items ?? []) as any[];
    out.push(...items.filter((o) => new RegExp(`^MAIN-${tillCode}-`).test(o.number)));
    if (items.length < 100) break;
  }
  return out;
}

export async function syncIssues() {
  return ((await server('GET', '/sync/issues?pageSize=100')).json?.items ?? []) as any[];
}

export async function payExactCash(page: Page) {
  await page.getByRole('button', { name: /^CASH/ }).click();
  const cash = page.getByRole('dialog', { name: 'Cash payment' });
  await cash.getByRole('button', { name: /^Exact/ }).click();
  const paid = page.getByRole('dialog', { name: /^Paid/ });
  await paid.waitFor({ timeout: 30_000 });
  const text = await paid.innerText();
  await clearPrints(page);
  await paid.getByRole('button', { name: 'Print', exact: true }).click();
  await page.waitForTimeout(1200);
  const printed = await prints(page);
  const number = `${text}\n${printed.join('\n')}`.match(/MAIN-\d{2}-\d{6}|MAIN-\d{6}/)?.[0] ?? null;
  if (await paid.isVisible().catch(() => false))
    await paid
      .getByRole('button', { name: /^Close/ })
      .first()
      .click()
      .catch(() => {});
  await backToSale(page);
  return { text, printed, number };
}

export async function badge(page: Page) {
  const t = await statusButton(page).innerText();
  return Number(t.match(/(\d+)\s*$/)?.[1] ?? 0);
}

/** Wait until the till says everything is uploaded (or time out). */
export async function waitUploaded(page: Page, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await badge(page)) === 0) return true;
    await page.waitForTimeout(2000);
  }
  return false;
}

/** Classic goes to Current Sales after a sale: back to the sale screen without reloading the app. */
export async function backToSale(page: Page) {
  const cats = page.getByRole('navigation', { name: 'Categories' });
  const next = page.getByRole('button', { name: /^Next Customer/ });
  for (let i = 0; i < 40; i++) {
    if (await next.isVisible().catch(() => false)) {
      await next.click().catch(() => {});
      await page.waitForTimeout(300);
    }
    if ((await cats.isVisible().catch(() => false)) && !(await next.isVisible().catch(() => false)))
      return;
    await page.waitForTimeout(250);
  }
}

/** The QA till the suite sells on (QA_TILL=93|94); Till A's snapshot budget may be spent. */
export const TILL_CODE = process.env.QA_TILL ?? '96';
export const TILL = DEVICES[TILL_CODE]!;
/** A second till for two-tills-at-once tests. */
export const TILL2_CODE = process.env.QA_TILL2 ?? '97';
export const TILL2 = DEVICES[TILL2_CODE]!;

/** Move inside the app without reloading it (a reload takes a new snapshot: 12 an hour per till). */
export async function nav(page: Page, path: string) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await page.waitForTimeout(1500);
}

/** One browser session for a whole spec file (a reload costs one of the till's 12 snapshots an hour). */
export async function sharedTill(browser: Browser, email: string, deviceId: string) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    locale: 'en-LK',
    timezoneId: 'Asia/Colombo',
    serviceWorkers: 'allow',
    baseURL: 'http://localhost:5176',
  });
  const page = await context.newPage();
  await onTill(page, email, deviceId);
  return { context, page };
}
