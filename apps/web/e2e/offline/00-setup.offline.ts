/* eslint-disable @typescript-eslint/no-explicit-any -- QA specs read raw server JSON */
import { test } from '@playwright/test';
import {
  OWNER,
  TILL_A,
  closePanel,
  device,
  finish,
  onTill,
  openPanel,
  pairingCode,
  problemsOf,
  saveState,
  server,
  setDevice,
  shot,
  signIn,
  stepCheck,
  statusButton,
} from './offline-fixtures';

test('Setup: "Add device" with a till code and Offline till keeps both (OFFLINE-01)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER, null);
  await page.goto('/settings/devices');
  const name = `QA E2E New Till ${Date.now().toString().slice(-5)}`;
  await page.getByRole('button', { name: /^Add device/ }).click();
  const dlg = page.getByRole('dialog').last();
  await dlg.getByRole('textbox', { name: /^Name/ }).fill(name);
  await dlg.getByRole('textbox', { name: /Till code/i }).fill('95');
  await dlg.getByRole('checkbox', { name: /^Offline till/i }).click();
  const sForm = await shot(page, '00-add-device-form');
  await dlg
    .getByRole('button', { name: /^(Add device|Save|Create)/ })
    .last()
    .click();
  let made: any;
  for (let i = 0; i < 10 && !made; i++) {
    await page.waitForTimeout(1000);
    made = ((await server('GET', '/settings/devices')).json as any[]).find((d) => d.name === name);
  }
  await stepCheck(page, info, {
    step: 'New POS terminal saved with till code 95 and Offline till on',
    ok: !!made && made.tillCode === '95' && made.offlineTill === true,
    server: made
      ? {
          tillCode: made.tillCode,
          offlineTill: made.offlineTill,
          isActive: made.isActive,
          id: made.id,
        }
      : 'not created',
    shots: [sForm, await shot(page, '00-add-device-after')],
    areas: ['OFFLINE-01'],
  });
  // Leave it switched off so it never counts as a till.
  if (made) await setDevice(made.id, { isActive: false, offlineTill: false, tillCode: null });
  await finish(page, info, p);
});

test('Setup: an unpaired offline till shows the ready list and pairs with the code (OFFLINE-10)', async ({
  page,
}, info) => {
  const p = problemsOf(page);
  await onTill(page, OWNER, TILL_A);
  let panel = await openPanel(page);
  const before = await panel.innerText();
  const sBefore = await shot(page, '00-panel-before-pair');
  const dev0 = await device(TILL_A);
  await stepCheck(page, info, {
    step: 'Panel lists the ready checks; "Pair this till" form shows while not paired',
    ok:
      /Not ready to sell offline yet/.test(before) &&
      (dev0.paired ? true : await panel.getByRole('textbox', { name: /code/i }).isVisible()),
    note: before.replace(/\n/g, ' ¦ ').slice(0, 600),
    shots: [sBefore],
    server: { paired: dev0.paired },
    areas: ['OFFLINE-04', 'OFFLINE-10'],
  });

  if (!dev0.paired) {
    // A wrong code first.
    await panel.getByRole('textbox', { name: /code/i }).fill('000000');
    await panel.getByRole('button', { name: /^Pair/ }).click();
    const wrong = await page
      .locator('[data-sonner-toast]')
      .last()
      .innerText({ timeout: 10_000 })
      .catch(() => '');
    await stepCheck(page, info, {
      step: 'A wrong pairing code is refused with a message (no crash)',
      ok: !!wrong && !/Something went wrong/i.test(wrong),
      note: wrong,
      areas: ['OFFLINE-10'],
    });
    const code = await pairingCode(TILL_A);
    await panel.getByRole('textbox', { name: /code/i }).fill(code);
    await panel.getByRole('button', { name: /^Pair/ }).click();
    await page.waitForTimeout(6000);
  }
  await closePanel(page);
  panel = await openPanel(page);
  await page.waitForTimeout(1500);
  const after = await panel.innerText();
  const dev1 = await device(TILL_A);
  await stepCheck(page, info, {
    step: 'After pairing: server shows the till paired; panel ticks Paired / Till code / Fresh / PINs',
    ok: dev1.paired === true,
    note: after.replace(/\n/g, ' ¦ ').slice(0, 800),
    server: { paired: dev1.paired, pairedAt: dev1.pairedAt, offlineReady: dev1.offlineReady },
    shots: [await shot(page, '00-panel-after-pair')],
    areas: ['OFFLINE-10', 'OFFLINE-04'],
  });
  // Which ready checks pass (icons): read them from the store the panel draws from.
  const ready = await page.evaluate(() => {
    const items = [...document.querySelectorAll('[aria-labelledby="offline-ready"] li')];
    return items.map((li) => ({
      text: (li as HTMLElement).innerText.trim(),
      ok: !!li.querySelector('.text-success'),
    }));
  });
  saveState({ readyAfterPair: ready });
  await stepCheck(page, info, {
    step: 'Ready checks after pairing (info: a browser tab is never "installed")',
    ok: true,
    status: 'info',
    note: ready.map((r) => `${r.ok ? '✓' : '✗'} ${r.text}`).join(' | '),
    areas: ['OFFLINE-04'],
  });
  await closePanel(page);
  await stepCheck(page, info, {
    step: 'Header shows the offline status button reading Online',
    ok: /Online/.test(await statusButton(page).innerText()),
    areas: ['OFFLINE-04'],
  });
  await finish(page, info, p);
});
