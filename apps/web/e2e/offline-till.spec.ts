import { expect, openScreen, test } from './fixtures';

/**
 * Offline selling end to end in mock mode (FRONTEND_TICKET_OFFLINE_04/05): an offline till that
 * goes offline sells from its own copy with its own receipt numbers, keeps the sale to upload,
 * and uploads it when it is back online. "Work offline" stands in for a lost connection: the
 * same path the connection monitor takes, without cutting the mock server off.
 */
const cart = JSON.stringify({
  state: {
    carts: {
      'ten_01PILOT:loc_01MAIN:dev_01': {
        lines: [
          {
            lineId: 'ln_K02',
            productId: 'prd_01K02',
            quantity: 1,
            addedAt: 0,
            snapshot: {
              name: 'Cheese Kottu',
              nameTranslations: {},
              code: 'K02',
              price: { amount: 110_000, currency: 'LKR' },
            },
          },
        ],
        selectedId: null,
        lastTouchedId: null,
      },
    },
  },
  version: 0,
});

test.describe('offline till', () => {
  // D15: offline tills are desktop computers.
  test.beforeEach(({ isMobile }, info) => {
    test.skip(isMobile || info.project.name !== 'desktop', 'offline tills are desktops (D15)');
  });

  test('sells offline with the till’s own numbers, then uploads', async ({ page }) => {
    await openScreen(page, { name: 'offline-till', path: '/login', as: 'owner@pilot.demo' });

    // The shop sells offline, and Counter POS 1 is till 01 (Settings → Business / Devices).
    await page.evaluate(async () => {
      const session = JSON.parse(localStorage.getItem('rbp.session') ?? '{}');
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.state.accessToken as string}`,
        'X-Location-Id': 'loc_01MAIN',
      };
      const business = await (await fetch('/api/v1/settings/business', { headers })).json();
      const saved = await fetch('/api/v1/settings/business', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ ...business, offlineSelling: true }),
      });
      if (!saved.ok) throw new Error(`business: ${saved.status} ${await saved.text()}`);
      const devices = (await (await fetch('/api/v1/settings/devices', { headers })).json()) as {
        id: string;
        name: string;
        type: string;
        locationId: string;
        isActive: boolean;
      }[];
      const d = devices.find((x) => x.id === 'dev_01');
      if (!d) throw new Error('dev_01 missing');
      const put = await fetch('/api/v1/settings/devices/dev_01', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          name: d.name,
          type: d.type,
          locationId: d.locationId,
          isActive: d.isActive,
          tillCode: '01',
          offlineTill: true,
        }),
      });
      if (!put.ok) throw new Error(`device: ${put.status} ${await put.text()}`);
      localStorage.setItem(
        'rbp.session',
        JSON.stringify({ ...session, state: { ...session.state, deviceId: 'dev_01' } }),
      );
    });
    await page.evaluate((c) => localStorage.setItem('rbp.pos.carts', c), cart);
    await page.goto('/pos');

    const status = page.getByRole('button', { name: 'Offline selling: connection and uploads' });
    await expect(status).toBeVisible({ timeout: 15_000 });

    // Lose the connection.
    await status.click();
    const panel = page.getByRole('dialog', { name: 'Offline selling' });
    await panel.getByRole('switch').click();
    await page.keyboard.press('Escape');
    await expect(page.getByText(/Working offline: sales go on/)).toBeVisible();

    // Sell: the receipt number is the till's own series.
    await page.getByRole('button', { name: /^Pay ·/ }).click();
    await page.getByRole('button', { name: 'Exact' }).click();
    await page.getByRole('button', { name: /^Take / }).click();
    await expect(page.getByRole('dialog', { name: /^Receipt MAIN-01-\d{6}/ })).toBeVisible({
      timeout: 15_000,
    });
    await page.keyboard.press('Escape');
    await expect(status).toContainText('1');

    // Back online: it uploads.
    await status.click();
    await expect(panel.getByText('1 item waiting')).toBeVisible();
    await panel.getByRole('switch').click();
    await panel.getByRole('button', { name: 'Sync now' }).click();
    await expect(panel.getByText('Everything is uploaded')).toBeVisible({ timeout: 20_000 });
  });
});
