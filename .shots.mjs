import { chromium } from '@playwright/test';
const out = process.argv[2];
const base = 'http://localhost:5179';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
const persisted = (state) => JSON.stringify({ state, version: 0 });
await page.addInitScript(
  ([c]) => localStorage.setItem('rbp.mock.config', c),
  [persisted({ latencyMs: 0, failure: 'none', scenario: 'SCN-001' })],
);
await page.goto(base + '/login');
await page.getByRole('heading', { name: 'Sign in' }).waitFor();
const token = await page.evaluate(async () => {
  const res = await fetch('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner@pilot.demo', password: 'demo1234' }),
  });
  const { accessToken } = await res.json();
  const h = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };
  const b = await (await fetch('/api/v1/settings/business', { headers: h })).json();
  delete b.currency;
  const r = await fetch('/api/v1/settings/business', {
    method: 'PUT',
    headers: h,
    body: JSON.stringify({ ...b, uiMode: 'classic', allowStaffUiChoice: true }),
  });
  if (!r.ok) throw new Error(await r.text());
  return accessToken;
});
await page.evaluate(
  (s) => localStorage.setItem('rbp.session', s),
  persisted({ accessToken: token, locationId: 'loc_01MAIN', deviceId: 'dev_01' }),
);
const shot = async (path, name, act) => {
  await page.goto(base + path);
  await page.waitForTimeout(1500);
  if (act) await act();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/${name}.png` });
};
await page.evaluate(() => {
  const db = JSON.parse(localStorage.getItem('rbp.mock.db'));
  const svg = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#f4c27a"/><circle cx="20" cy="22" r="12" fill="#b5651d"/><circle cx="15" cy="17" r="3" fill="#3a7d2c"/></svg>',
  );
  for (const p of db.products) {
    if (p.name === 'Chicken Biriyani' || p.name === 'Chicken Rice & Curry')
      p.imageUrl = 'data:image/svg+xml,' + svg;
    if (p.name === 'Seafood Fried Rice') p.name = 'Seafood Fried Rice (Large, extra spicy)';
  }
  localStorage.setItem('rbp.mock.db', JSON.stringify(db));
});
await shot('/pos', 'rice', async () => {
  await page
    .getByRole('navigation', { name: 'Categories' })
    .getByRole('button', { name: 'Rice & Curry' })
    .click();
  const items = page.getByRole('region', { name: 'Items' });
  await items.getByRole('button', { name: /^Chicken Biriyani/ }).click();
  await items.getByRole('button', { name: /^Egg Fried Rice/ }).click();
  await items.getByRole('button', { name: /^Egg Fried Rice/ }).click();
});
await browser.close();
