import { test } from '@playwright/test';
import {
  BACKEND,
  CASHIER,
  OWNER,
  finish,
  problemsOf,
  shot,
  signIn,
  stepCheck,
} from './release-fixtures';

test('Every API request carries X-App-Version; errors show a Ref (A-402)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  const seen: { url: string; v: string | undefined }[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/')) seen.push({ url: r.url(), v: r.headers()['x-app-version'] });
  });
  await signIn(page, OWNER);
  await page.goto('/pos');
  await page.waitForTimeout(2000);
  await page.goto('/catalog/products');
  await page.waitForTimeout(1500);
  const missing = seen.filter((s) => !s.v && !/\/auth\//.test(s.url));
  await stepCheck(page, info, {
    step: 'Every API request (after sign-in) carries X-App-Version',
    ok: seen.length > 5 && missing.length === 0,
    note: `requests: ${seen.length}; version: ${seen.find((s) => s.v)?.v}; without it: ${missing
      .slice(0, 5)
      .map((m) => m.url.replace(/.*\/api\/v1/, ''))
      .join(', ')}`,
    areas: ['A-402'],
  });
  // An error from the server shows its Ref: a sale on an unknown order id.
  await page.goto('/orders/ord_DOESNOTEXIST0000000000000');
  await page.waitForTimeout(2500);
  const txt = await page.locator('main').innerText();
  await stepCheck(page, info, {
    step: 'An unknown order shows a clear message (no crash)',
    ok: !/Something went wrong/i.test(txt) || /Ref [A-Z0-9]{8}/.test(txt),
    shots: [await shot(page, '70-unknown-order')],
    note: txt.replace(/\n/g, ' ¦ ').slice(0, 250),
    areas: ['A-402'],
  });
  void p;
});

test('Real mode: screens the server lacks show "Needs API"; no demo data (A-410)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  const screens = [
    ['/purchasing/orders', 'Purchasing'],
    ['/production/recipes', 'Recipes'],
    ['/wholesale/routes', 'Wholesale'],
    ['/inventory/transfers', 'Transfers'],
    ['/staff/attendance', 'Attendance'],
    ['/purchasing/suppliers', 'Suppliers'],
  ];
  const out: string[] = [];
  let ok = true;
  for (const [path, name] of screens as [string, string][]) {
    await page.goto(path);
    await page.waitForTimeout(1500);
    const t = await page
      .locator('main')
      .innerText()
      .catch(() => '');
    const needs = /Needs API|not on the server|isn't connected|needs the server/i.test(t);
    const demo = /demo data|Sample|SUP-0|PO-0|WHC-0/i.test(t) && !needs;
    if (!needs || demo) ok = false;
    out.push(`${name}: needsApi=${needs} demo=${demo} «${t.replace(/\n/g, ' ').slice(0, 80)}»`);
  }
  await stepCheck(page, info, {
    step: 'Purchasing / Recipes / Wholesale / Transfers / Attendance show the Needs API page, no demo rows',
    ok,
    shots: [await shot(page, '70-needs-api')],
    note: out.join(' || '),
    areas: ['A-410'],
  });
  await finish(page, info, p);
});

test('Service worker: retired sw-demo.js is served and removes itself (A-410)', async ({
  page,
  request,
}, info) => {
  const r = await request.get('/sw-demo.js');
  const body = await r.text();
  await stepCheck(page, info, {
    step: '/sw-demo.js still exists and its only job is to unregister itself',
    ok: r.status() === 200 && /unregister/.test(body),
    note: body.replace(/\s+/g, ' ').slice(0, 300),
    areas: ['A-410', 'service-worker'],
  });
});

test('Cashier on a phone (390×844) and tablet (1024×768): till and Current Sales fit (A-387)', async ({
  browser,
}, info) => {
  for (const vp of [
    { width: 390, height: 844, name: 'phone' },
    { width: 1024, height: 768, name: 'tablet' },
  ]) {
    const ctx = await browser.newContext({
      viewport: vp,
      locale: 'en-LK',
      timezoneId: 'Asia/Colombo',
    });
    const page = await ctx.newPage();
    const p = problemsOf(page);
    await signIn(page, CASHIER);
    const res: string[] = [];
    for (const path of ['/pos', '/pos/current']) {
      await page.goto(path);
      await page.waitForTimeout(2500);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      res.push(`${path}: horizontal overflow ${overflow}px`);
      await shot(page, `70-${vp.name}-${path.replace(/\//g, '-').slice(1)}`);
    }
    await stepCheck(page, info, {
      step: `${vp.name} ${vp.width}×${vp.height}: till and Current Sales have no sideways scroll`,
      ok: res.every((r) => / 0px$|-\d+px$/.test(r)),
      shots: [`evidence/70-${vp.name}-pos.png`, `evidence/70-${vp.name}-pos-current.png`],
      note: res.join('; '),
      areas: ['viewports'],
    });
    await finish(page, info, p);
    await ctx.close();
  }
});

test('Tamil and Sinhala: the till and a receipt show translated text', async ({ page }, info) => {
  await signIn(page, CASHIER);
  const out: string[] = [];
  for (const lng of ['ta', 'si']) {
    await page.evaluate((l) => {
      const k = 'rbp.ui';
      const v = JSON.parse(localStorage.getItem(k) ?? '{"state":{},"version":0}');
      v.state.language = l;
      localStorage.setItem(k, JSON.stringify(v));
    }, lng);
    await page.goto('/pos');
    await page.waitForTimeout(2500);
    const t = await page.locator('body').innerText();
    const english = ['Next Customer', 'Current Sales', 'Tools', 'Add to Table'].filter((w) =>
      t.includes(w),
    );
    out.push(`${lng}: English left on till: ${english.join(', ') || 'none'}`);
    await shot(page, `70-till-${lng}`);
  }
  await page.evaluate(() => {
    const v = JSON.parse(localStorage.getItem('rbp.ui') ?? '{"state":{},"version":0}');
    v.state.language = null;
    localStorage.setItem('rbp.ui', JSON.stringify(v));
  });
  await stepCheck(page, info, {
    step: 'Till in Tamil and Sinhala: main buttons translated',
    ok: out.every((o) => /none$/.test(o)),
    shots: ['evidence/70-till-ta.png', 'evidence/70-till-si.png'],
    note: out.join(' | '),
    areas: ['i18n'],
  });
  void BACKEND;
});
