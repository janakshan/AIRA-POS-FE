/* eslint-disable @typescript-eslint/no-explicit-any -- QA release specs read raw server JSON */
import { test } from '@playwright/test';
import {
  OWNER,
  expect,
  finish,
  problemsOf,
  server,
  shot,
  signIn,
  stepCheck,
} from './release-fixtures';

/** A-399: add and edit tables on the Tables page. Makes the tables the restaurant day uses. */
test('Tables page: add tables R1–R3, edit one (A-399)', async ({ page }, info) => {
  const p = problemsOf(page);
  await signIn(page, OWNER);
  await page.goto('/sales/tables');
  await page.getByRole('button', { name: 'Add table' }).waitFor();
  const before = (await server('GET', '/tables')).json as any[];
  const created: string[] = [];
  for (const name of ['R1', 'R2', 'R3']) {
    if (before.some((t) => t.name === name)) continue;
    await page.getByRole('button', { name: 'Add table' }).first().click();
    const dlg = page.getByRole('dialog', { name: 'Add a table' });
    await dlg.getByRole('textbox', { name: 'Table name' }).fill(name);
    await dlg.getByRole('button', { name: 'Add table' }).click();
    await expect(dlg).toBeHidden();
    created.push(name);
  }
  // Duplicate name is refused before saving (server answers a 500 otherwise).
  await page.getByRole('button', { name: 'Add table' }).first().click();
  const dup = page.getByRole('dialog', { name: 'Add a table' });
  await dup.getByRole('textbox', { name: 'Table name' }).fill('r1');
  await dup.getByRole('button', { name: 'Add table' }).click();
  await page.waitForTimeout(800);
  const dupText = await dup.innerText().catch(() => '');
  const sDup = await shot(page, '05-table-duplicate');
  const dupStillOpen = await dup.isVisible();
  await page.keyboard.press('Escape');

  // Edit: R3 gets 6 seats.
  await page.getByRole('button', { name: 'Edit tables' }).click();
  await page.getByRole('button', { name: /^Table R3/ }).click();
  const edit = page.getByRole('dialog').last();
  await edit.getByRole('spinbutton', { name: 'Seats' }).fill('6');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toBeHidden();
  await page
    .getByRole('button', { name: 'Done' })
    .click()
    .catch(() => {});
  const after = (await server('GET', '/tables')).json as any[];
  const r = after.filter((t) => /^R[123]$/.test(t.name));
  await stepCheck(page, info, {
    step: 'Add R1–R3 and change R3 to 6 seats on the Tables page; server has them',
    ok: r.length === 3 && r.find((t) => t.name === 'R3')?.seats === 6,
    shots: [await shot(page, '05-tables-after', true)],
    server: r.map((t) => `${t.id} ${t.name} ${t.area} seats=${t.seats} ${t.status}`),
    note: `created now: ${created.join(',') || 'none (already there)'}`,
    areas: ['A-399'],
  });
  await stepCheck(page, info, {
    step: 'Duplicate table name ("r1") is refused before saving',
    ok: dupStillOpen && after.filter((t) => t.name.toLowerCase() === 'r1').length === 1,
    shots: [sDup],
    note: dupText.replace(/\n/g, ' ¦ ').slice(0, 200),
    areas: ['A-399'],
  });
  await finish(page, info, p);
});
