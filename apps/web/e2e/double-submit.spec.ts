import { expect, openScreen, SCREENS, test } from './fixtures';

/**
 * Duplicate-submission guard (perf audit #5): on a slow server a cashier double-taps "Take …".
 * That must create one order and take one payment, whether the taps land in the same frame or
 * a moment apart.
 */
const MOCK_LATENCY_MS = 1500;

test.describe('double submit', () => {
  test.skip(
    ({ isMobile }) => isMobile,
    'desktop/tablet flow; the phone sheet is covered elsewhere',
  );

  for (const mode of ['same frame', '80 ms apart'] as const) {
    test(`double-tapping Take creates one order and one payment (${mode})`, async ({ page }) => {
      const screen = SCREENS.find((s) => s.name === 'pos-search');
      if (!screen) throw new Error('pos-search screen missing from fixtures');
      // No screen-id check: Main Restaurant renders the POS as REST-002 (the fixture still says POS-001).
      await openScreen(page, {
        ...screen,
        screenId: undefined,
        action: undefined,
        after: undefined,
      });

      // Slow mock server from here on (runs after openScreen's latency-0 init script).
      await page.addInitScript((latencyMs) => {
        localStorage.setItem(
          'rbp.mock.config',
          JSON.stringify({
            state: { latencyMs, failure: 'none', scenario: 'SCN-001' },
            version: 0,
          }),
        );
      }, MOCK_LATENCY_MS);
      await page.reload();
      await expect(page.getByText(/3,894\.00/).first()).toBeVisible({ timeout: 15_000 });

      const posts: string[] = [];
      page.on('request', (r) => {
        if (r.method() !== 'POST') return;
        const path = new URL(r.url()).pathname;
        if (/\/api\/v1\/orders(\/[^/]+\/payments)?$/.test(path)) posts.push(path);
      });

      await page.getByRole('button', { name: /^Pay ·/ }).click();
      await page.getByRole('button', { name: 'Exact' }).click();
      const take = page.getByRole('button', { name: /^Take / });
      await expect(take).toBeEnabled();

      if (mode === 'same frame') {
        // Two clicks in one task: no render can happen between them.
        await take.evaluate((el: HTMLElement) => {
          el.click();
          el.click();
        });
      } else {
        await take.click();
        await page.waitForTimeout(80);
        await take.click({ force: true, timeout: 1_000 }).catch(() => {});
      }

      await expect(page.getByRole('dialog', { name: /Receipt MAIN-/ })).toBeVisible({
        timeout: 20_000,
      });
      await page.waitForTimeout(MOCK_LATENCY_MS);
      expect(posts.filter((p) => p.endsWith('/orders'))).toHaveLength(1);
      expect(posts.filter((p) => p.endsWith('/payments'))).toHaveLength(1);
    });
  }
});
