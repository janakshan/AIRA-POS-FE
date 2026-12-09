import { test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { OWNER, finish, problemsOf, shot, signIn, stepCheck } from './offline-fixtures';

for (const [w, h] of [
  [390, 844],
  [1024, 768],
] as const) {
  test.describe(`at ${w}px`, () => {
    test.use({ viewport: { width: w, height: h } });
    test(`Offline sync + Day end pages at ${w}px: no sideways scroll, no serious a11y issues`, async ({
      page,
    }, info) => {
      const p = problemsOf(page);
      await signIn(page, OWNER, null);
      for (const path of ['/settings/offline-sync', '/sales/day-end']) {
        await page.goto(path);
        await page.waitForTimeout(3000);
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
        const serious = axe.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        const text = await page
          .locator('main')
          .innerText()
          .catch(() => '');
        await stepCheck(page, info, {
          step: `${path} at ${w}px: page loads, no sideways scroll, no serious/critical axe issues`,
          ok: over <= 1 && !serious.length && !/Something went wrong/.test(text),
          note: `overflow ${over}px; axe: ${serious.map((v) => `${v.id}(${v.nodes.length})`).join(', ') || 'none'}; ${text.replace(/\n/g, ' ¦ ').slice(0, 300)}`,
          shots: [await shot(page, `45${path.replace(/\//g, '-')}-${w}`, true)],
          areas: ['responsive', 'a11y'],
        });
      }
      await finish(page, info, p);
    });
  });
}

test('Till panel and offline pages in Tamil / Sinhala: no raw keys', async ({ page }, info) => {
  await signIn(page, OWNER, null);
  const out: string[] = [];
  for (const lng of ['ta', 'si']) {
    await page.evaluate((l) => localStorage.setItem('i18nextLng', l), lng);
    await page.goto('/settings/offline-sync');
    await page.waitForTimeout(2500);
    const t = await page.locator('main').innerText();
    const raw = t.match(/\b(offline|tillReport|common)\.[a-zA-Z.]+/g) ?? [];
    out.push(`${lng}: raw ${raw.length ? raw.join(',') : 'none'}`);
    await shot(page, `45-offline-sync-${lng}`, true);
  }
  await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'));
  await stepCheck(page, info, {
    step: 'Offline sync page in ta / si shows no untranslated keys',
    ok: out.every((x) => /raw none/.test(x)),
    note: out.join(' | '),
    areas: ['i18n'],
  });
});
