/* eslint-disable no-console, @typescript-eslint/no-explicit-any -- release test harness reads raw server JSON */
/**
 * Release test helpers (2026-12-06, rerun 2026-12-07). LOCAL backend only: every server read-back goes to
 * http://localhost:3000 and the suite refuses to run against anything else.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { login as liveLogin, uiErrors, watch, type Problem } from '../live/live-fixtures';

export const BACKEND = 'http://localhost:3000/api/v1';
/** Output folder under qa/: RELEASE_DIR=release-2026-12-06 re-reads that run; default is this run. */
export const RELEASE_DIR = process.env.RELEASE_DIR ?? 'release-2026-12-07';
export const OUT = new URL(`../../../../qa/${RELEASE_DIR}/`, import.meta.url).pathname;
export const EVIDENCE = `${OUT}evidence/`;
mkdirSync(EVIDENCE, { recursive: true });
export const PASSWORD = 'demo1234';
export const OWNER = 'owner@pilot.demo';
export const MANAGER = 'manager@pilot.demo';
export const CASHIER = 'cashier@pilot.demo';
export const WAITER = 'waiter@pilot.demo';
export const MANAGER_PIN = '2222';
export const OWNER_PIN = '1111';
export const CASHIER_PIN = '3333';
export const LOCATION = 'loc_MAIN';
export const DEVICE = 'dev_MAIN_POS1';

if (!/^http:\/\/localhost:3000\//.test(BACKEND))
  throw new Error('release suite: local backend only');

/* ---------- shared state between spec files (serial run) ---------- */
const STATE = `${OUT}state.json`;
export function state(): Record<string, any> {
  return existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
}
export function saveState(patch: Record<string, unknown>) {
  writeFileSync(STATE, JSON.stringify({ ...state(), ...patch }, null, 2));
}

/* ---------- results log (one line per checked step, read by the report) ---------- */
export interface StepRecord {
  spec: string;
  step: string;
  status: 'pass' | 'fail' | 'not-tested' | 'info';
  orders?: string[];
  shots?: string[];
  server?: unknown;
  note?: string;
  problems?: Problem[];
  areas?: string[];
}
export function record(r: StepRecord) {
  appendFileSync(
    // RELEASE_STEPS: a retest writes its own log, leaving the first run's untouched.
    `${OUT}${process.env.RELEASE_STEPS ?? 'steps.jsonl'}`,
    `${JSON.stringify({ at: new Date().toISOString(), ...r })}\n`,
  );
}

/* ---------- server read-back ---------- */
let token: { email: string; value: string; at: number } | null = null;
export async function serverLogin(email = OWNER) {
  const res = await fetch(`${BACKEND}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const json = await res.json();
  if (json.tenant?.id !== 'ten_01PILOT') throw new Error(`unexpected tenant ${json.tenant?.id}`);
  return json.accessToken as string;
}
async function bearer() {
  if (!token || Date.now() - token.at > 10 * 60_000) {
    token = { email: OWNER, value: await serverLogin(OWNER), at: Date.now() };
  }
  return token.value;
}
export async function server(method: string, path: string, body?: unknown, headers = {}) {
  const res = await fetch(`${BACKEND}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await bearer()}`,
      'X-Location-Id': LOCATION,
      'X-Device-Id': DEVICE,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}
export async function orderByNumber(number: string) {
  // The list ignores q: page through the newest orders.
  for (let page = 1; page <= 5; page++) {
    const list = await server('GET', `/orders?page=${page}&pageSize=100`);
    const hit = list.json?.items?.find((o: any) => o.number === number);
    if (hit) return (await server('GET', `/orders/${hit.id}`)).json;
    if ((list.json?.items?.length ?? 0) < 100) break;
  }
  throw new Error(`order ${number} not on the server`);
}
export async function kotsOf(orderId: string) {
  return (await server('GET', `/kots?orderId=${orderId}`)).json as any[];
}
export async function auditFor(entityId: string) {
  // The server filters nothing but page / pageSize (the app filters in the browser too).
  const out: any[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await server('GET', `/audit-events?page=${page}&pageSize=100`);
    const items = (r.json?.items ?? []) as any[];
    out.push(...items.filter((a) => JSON.stringify(a).includes(entityId)));
    if (items.length < 100) break;
  }
  return out;
}
/** Short summary of an order as the server stores it (for the report). */
export function orderSummary(o: any) {
  return {
    number: o.number,
    type: o.type,
    status: o.status,
    table: o.tableName,
    total: o.totalAmount,
    serviceCharge: o.serviceChargeAmount,
    discount: o.discountTotalAmount,
    charges: o.chargesAmount,
    amountPaid: o.totals?.amountPaid,
    amountDue: o.totals?.amountDue,
    change: o.totals?.changeAmount,
    lines: (o.lines ?? []).map(
      (l: any) =>
        `${l.quantity}×${l.name}${l.serviceType ? ` [${l.serviceType}]` : ''}${l.cancelledQuantity ? ` (cancelled ${l.cancelledQuantity})` : ''}${l.returnedQuantity ? ` (returned ${l.returnedQuantity})` : ''} sent ${l.sentQuantity}`,
    ),
    payments: (o.payments ?? []).map(
      (p: any) =>
        `${p.method ?? p.methodCode ?? p.type} ${p.amount ?? p.amountMinor} ${p.status ?? ''}`,
    ),
  };
}

/* ---------- browser ---------- */
/** Replace window.print: keep what would have gone to the printer (KOT / receipt text). */
export async function capturePrints(page: Page) {
  await page.addInitScript(() => {
    (window as any).__prints = [];
    window.print = () => {
      const text = [...document.querySelectorAll('[data-print-root]')]
        .map((e) => (e as HTMLElement).innerText)
        .join('\n---\n');
      (window as any).__prints.push(text);
    };
  });
}
export async function prints(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).__prints ?? []);
}
export async function clearPrints(page: Page) {
  await page.evaluate(() => ((window as any).__prints = []));
}

/** Everything that went wrong in the browser while a test ran (console, page errors, API ≥ 400). */
export function problemsOf(page: Page) {
  const list = watch(page);
  const failed: Problem[] = [];
  page.on('requestfailed', (r) => {
    const u = new URL(r.url());
    // ERR_ABORTED = a query cancelled by navigation (TanStack Query), not a failure.
    if (u.pathname.startsWith('/api/') && !/ERR_ABORTED/.test(r.failure()?.errorText ?? ''))
      failed.push({
        kind: 'api',
        text: `FAILED ${r.method()} ${u.pathname} ${r.failure()?.errorText}`,
      });
  });
  return { all: () => [...list, ...failed], list, failed };
}

/** Sign in, pick Main Restaurant, and make this browser POS Terminal 1. */
export async function signIn(page: Page, email: string, device: string | null = DEVICE) {
  await capturePrints(page);
  await liveLogin(page, email, LOCATION);
  if (device) {
    await page.evaluate((d) => {
      const raw = localStorage.getItem('rbp.session');
      const s = raw ? JSON.parse(raw) : { state: {}, version: 0 };
      s.state.deviceId = d;
      localStorage.setItem('rbp.session', JSON.stringify(s));
    }, device);
  }
}

export async function shot(page: Page, name: string, fullPage = false) {
  const file = `${name}.png`;
  await page.screenshot({ path: `${EVIDENCE}${file}`, fullPage });
  return `evidence/${file}`;
}

/** Order number shown in the newest toast / page, e.g. MAIN-000061. */
export async function lastOrderNumber() {
  const r = await server('GET', '/orders?pageSize=1');
  return r.json.items[0].number as string;
}

export async function pinPad(page: Page, pin: string) {
  const dlg = page.getByRole('dialog').last();
  for (const d of pin) await dlg.getByRole('button', { name: d, exact: true }).click();
}

export async function stepCheck(
  page: Page,
  info: TestInfo,
  r: Omit<StepRecord, 'spec' | 'status'> & { ok: boolean; status?: StepRecord['status'] },
) {
  const ui = await uiErrors(page);
  record({
    spec: info.title,
    status: r.status ?? (r.ok ? 'pass' : 'fail'),
    ...r,
    note:
      [r.note, ui.length ? `UI: ${ui.join(' | ')}` : ''].filter(Boolean).join(' · ') || undefined,
  });
  console.log(`${r.ok ? '✓' : '✗'} ${r.step}${r.note ? ` — ${r.note}` : ''}`);
  expect.soft(r.ok, `${r.step}: ${r.note ?? ''}`).toBe(true);
}

/** Known, expected answers that are not findings (documented in the report). */
const EXPECTED = [
  /409 POST \/api\/v1\/orders\/[^/]+\/send-to-kitchen .*IDEMPOTENCY_IN_PROGRESS/,
  /404 GET \/api\/v1\/catalog\/quick-pad\/loc_MAIN\?deviceId=/,
  // The cut-connection checks break this answer on purpose.
  /FAILED POST \/api\/v1\/orders\/[^/]+\/payments net::ERR_CONNECTION_RESET/,
  // The void check types a wrong PIN, then the cashier's own PIN, on purpose.
  /422 POST \/api\/v1\/employee-verifications .*INVALID_PIN/,
  /403 POST \/api\/v1\/employee-verifications .*EMPLOYEE_NOT_AUTHORIZED/,
];

/** Record the console / network problems seen during a test as one step. */
export async function finish(_page: Page, info: TestInfo, p: ReturnType<typeof problemsOf>) {
  const all = p.all();
  const real = all.filter((x) => !EXPECTED.some((re) => re.test(x.text)));
  record({
    spec: info.title,
    step: 'No console errors / failed API calls during this test',
    status: real.length ? 'fail' : 'pass',
    problems: real,
    note:
      all.length - real.length
        ? `${all.length - real.length} expected (provoked on purpose, or the quick-pad 404 for a till with no own layout, A-406)`
        : undefined,
  });
  expect.soft(real, 'console / network problems').toEqual([]);
}

export { expect, uiErrors };
