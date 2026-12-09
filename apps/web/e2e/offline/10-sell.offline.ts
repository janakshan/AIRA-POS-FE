import { test } from '@playwright/test';
import { tap } from '../release/pos-helpers';
import {
  MANAGER_PIN,
  OWNER,
  TILL_A,
  cable,
  closePanel,
  device,
  finish,
  onTill,
  openPanel,
  orderByNumber,
  orderSummary,
  ordersOfTill,
  problemsOf,
  saveState,
  server,
  serverDown,
  shot,
  state,
  statusButton,
  stepCheck,
  waitOffline,
  badge,
  payExactCash,
  waitUploaded,
} from './offline-fixtures';

/** Problems these tests cause on purpose: the network is cut, the server answers 503. */
const PROVOKED = /ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|503 /;

function filtered(p: ReturnType<typeof problemsOf>) {
  return { ...p, all: () => p.all().filter((x) => !PROVOKED.test(x.text)) };
}

test('Sell: open the cash shift on Till A while online', async ({ page }, info) => {
  const p = problemsOf(page);
  await onTill(page, OWNER, TILL_A);
  await page.goto('/staff/shifts');
  const open = page.getByRole('button', { name: 'Open shift' });
  const already = page.getByRole('button', { name: /Close shift|Count and close/ });
  await Promise.race([open.waitFor(), already.first().waitFor()]).catch(() => {});
  if (await open.isVisible()) {
    await page.getByRole('textbox', { name: 'Opening float' }).fill('5000');
    await page.getByRole('textbox', { name: 'Your PIN' }).fill('1111');
    await open.click();
    await page.waitForTimeout(2500);
  }
  const cur = (
    await server('GET', '/staff/cash-shifts/current', undefined, { 'X-Device-Id': TILL_A })
  ).json;
  const shift = cur?.items?.[0] ?? cur;
  saveState({ shiftA: shift?.id });
  await stepCheck(page, info, {
    step: 'Cash shift open on Till A',
    ok: shift?.status === 'OPEN',
    server: { number: shift?.number, status: shift?.status, device: shift?.deviceId },
    shots: [await shot(page, '10-shift-open')],
  });
  await finish(page, info, p);
});

test('Sell: cable pulled → classic takeaway paid cash offline → uploads when back (OFFLINE-05)', async ({
  page,
  context,
}, info) => {
  const p = filtered(problemsOf(page));
  await onTill(page, OWNER, TILL_A);
  await page.waitForTimeout(3000);
  const beforeServer = (await ordersOfTill('93')).length;

  await cable(context, false);
  await waitOffline(page, true);
  const banner = await page
    .getByRole('status')
    .filter({ hasText: /Working offline/ })
    .innerText()
    .catch(() => '');
  await stepCheck(page, info, {
    step: 'Cable pulled: header says Offline and the "Working offline" banner shows',
    ok: /Offline/.test(await statusButton(page).innerText()) && /Working offline/.test(banner),
    note: banner,
    shots: [await shot(page, '10-offline-banner')],
    areas: ['OFFLINE-04'],
  });

  await tap(page, 'Kottu & Hoppers', 'Veg Kottu');
  await tap(page, 'Soft Drinks', 'Coca Cola 330ml', 2);
  const cartText = await page
    .getByRole('region', { name: 'Current sale' })
    .innerText()
    .catch(() => '');
  const paid = await payExactCash(page);
  const sPaid = await shot(page, '10-offline-paid');
  saveState({ offlineSale1: paid.number, offlineSale1Cart: cartText });
  await stepCheck(page, info, {
    step: 'Offline sale paid: number is the till’s own series MAIN-93-…, receipt prints',
    ok: /^MAIN-93-\d{6}$/.test(paid.number ?? '') && paid.printed.length > 0,
    note: `number ${paid.number}; paid: ${paid.text.replace(/\n/g, ' ¦ ').slice(0, 200)}; printed ${paid.printed.length}`,
    shots: [sPaid],
    areas: ['OFFLINE-05', 'OFFLINE-01'],
  });
  const receipt = paid.printed.join('\n---\n');
  await stepCheck(page, info, {
    step: 'Offline receipt says PAID · CASH and has the lines',
    ok: /Veg Kottu/.test(receipt) && /Coca Cola/.test(receipt) && /CASH/i.test(receipt),
    note: receipt.slice(0, 600),
    areas: ['OFFLINE-05'],
  });
  const waiting = await badge(page);
  await stepCheck(page, info, {
    step: 'Header badge counts the sale waiting to upload',
    ok: waiting >= 1,
    note: `badge ${waiting}`,
    areas: ['OFFLINE-05'],
  });

  await cable(context, true);
  const uploaded = await waitUploaded(page);
  const after = await ordersOfTill('93');
  const o = paid.number ? await orderByNumber(paid.number).catch(() => null) : null;
  await stepCheck(page, info, {
    step: 'Back online: uploads by itself; server has the sale PAID with one cash payment, no duplicate',
    ok:
      uploaded &&
      !!o &&
      o.status === 'PAID' &&
      after.filter((x) => x.number === paid.number).length === 1 &&
      after.length === beforeServer + 1,
    server: o ? orderSummary(o) : 'not on server',
    note: `uploaded ${uploaded}; till-93 orders before ${beforeServer} after ${after.length}`,
    shots: [await shot(page, '10-after-upload')],
    areas: ['OFFLINE-05', 'BACKEND-11'],
  });
  const panel = await openPanel(page);
  await stepCheck(page, info, {
    step: 'Panel: Everything is uploaded, no refused items',
    ok:
      /Everything is uploaded/.test(await panel.innerText()) &&
      !/refused/.test(await panel.innerText()),
    note: (await panel.innerText()).replace(/\n/g, ' ¦ ').slice(0, 400),
  });
  await closePanel(page);
  await finish(page, info, p);
});

test('Sell: server down (503) with the network up → monitor goes offline, sale kept, uploads later', async ({
  page,
}, info) => {
  const p = filtered(problemsOf(page));
  await onTill(page, OWNER, TILL_A);
  await page.waitForTimeout(2000);
  await serverDown(page, 'error');
  // The monitor learns from failing requests and probes; poke it with a few reads.
  await page.goto('/pos').catch(() => {});
  const t0 = Date.now();
  await waitOffline(page, true).catch(() => {});
  const took = Date.now() - t0;
  const reason = await (await openPanel(page)).innerText();
  await closePanel(page);
  await stepCheck(page, info, {
    step: 'Server answers 503: till goes offline by itself ("Server not reachable")',
    ok:
      /Offline/.test(await statusButton(page).innerText()) &&
      /Server not reachable|unreachable/i.test(reason),
    note: `after ${took} ms; ${reason.split('\n').slice(0, 6).join(' ¦ ')}`,
    shots: [await shot(page, '10-server-down')],
    areas: ['OFFLINE-04'],
  });
  await tap(page, 'Juices', 'Fresh Mango Juice');
  const paid = await payExactCash(page);
  await stepCheck(page, info, {
    step: 'Sale while the server is down gets the next MAIN-93 number',
    ok: /^MAIN-93-\d{6}$/.test(paid.number ?? ''),
    note: `${paid.number} (first offline sale ${state().offlineSale1})`,
    areas: ['OFFLINE-01'],
  });
  await serverDown(page, 'off');
  const uploaded = await waitUploaded(page, 120_000);
  const o = paid.number ? await orderByNumber(paid.number).catch(() => null) : null;
  await stepCheck(page, info, {
    step: 'Server back: till comes online (probe) and uploads the sale',
    ok: uploaded && o?.status === 'PAID',
    server: o ? orderSummary(o) : 'not on server',
    areas: ['OFFLINE-04', 'OFFLINE-05'],
  });
  saveState({ offlineSale2: paid.number });
  await finish(page, info, p);
});

test('Sell: "Work offline" by choice, reload while offline opens the till from the copy (B1, SW)', async ({
  page,
  context,
}, info) => {
  const p = filtered(problemsOf(page));
  await onTill(page, OWNER, TILL_A);
  let panel = await openPanel(page);
  await panel.getByRole('switch').click();
  await closePanel(page);
  await waitOffline(page, true);
  await stepCheck(page, info, {
    step: '"Work offline" switch: till works offline at once',
    ok: /Offline/.test(await statusButton(page).innerText()),
    areas: ['OFFLINE-04'],
  });
  // Pull the cable too, and reload: the service worker serves the app, the copy serves the data.
  await cable(context, false);
  await page.reload().catch(() => {});
  const opened = await statusButton(page)
    .waitFor({ timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  const sReload = await shot(page, '10-reload-offline');
  const tiles = await page
    .getByRole('navigation', { name: 'Categories' })
    .isVisible()
    .catch(() => false);
  await stepCheck(page, info, {
    step: 'Reload with no network: the app opens (service worker) and the till shows the menu from the copy',
    ok: opened && tiles,
    shots: [sReload],
    note: `status button ${opened}, categories ${tiles}; url ${page.url()}`,
    areas: ['OFFLINE-04'],
  });
  let number: string | null = null;
  if (tiles) {
    await tap(page, 'Beverages', 'Nescafe Coffee');
    number = (await payExactCash(page)).number;
  }
  await stepCheck(page, info, {
    step: 'Sale after an offline reload gets a MAIN-93 number (numbers survive the reload)',
    ok: /^MAIN-93-\d{6}$/.test(number ?? ''),
    note: String(number),
    areas: ['OFFLINE-01', 'OFFLINE-05'],
  });
  await cable(context, true);
  panel = await openPanel(page);
  await panel.getByRole('switch').click();
  await closePanel(page);
  const uploaded = await waitUploaded(page, 120_000);
  const o = number ? await orderByNumber(number).catch(() => null) : null;
  await stepCheck(page, info, {
    step: 'Switch "Work offline" off: the sale uploads',
    ok: uploaded && o?.status === 'PAID',
    server: o ? orderSummary(o) : 'not on server',
  });
  saveState({ offlineSale3: number });
  const dev = await device(TILL_A);
  await stepCheck(page, info, {
    step: 'Server sees the till’s heartbeat (pending 0, last upload set)',
    ok: !!dev.lastHeartbeatAt && dev.pendingRecords === 0 && !!dev.lastUploadAt,
    server: {
      lastHeartbeatAt: dev.lastHeartbeatAt,
      pendingRecords: dev.pendingRecords,
      lastUploadAt: dev.lastUploadAt,
      offlineReady: dev.offlineReady,
      appVersion: dev.appVersion,
    },
    areas: ['OFFLINE-07', 'BACKEND-12'],
  });
  await finish(page, info, p);
});

void MANAGER_PIN;
