/* Live-API test harness: a real client + createRealApi per login, with an HTTP log. */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApiClient } from '../src/client';
import { createRealApi } from '../src/real';
import type { RbpApi } from '../src/endpoints';
import { ApiError } from '../src/errors';

export const BASE = (process.env.LIVE_API_URL ?? '').replace(/\/$/, '');
export const PASSWORD = process.env.LIVE_PASSWORD ?? 'demo1234';
export const LOCATION = process.env.LIVE_LOCATION ?? 'loc_MAIN';
export const DEVICE = process.env.LIVE_DEVICE ?? 'dev_MAIN_POS1';
export const MANAGER_PIN = process.env.LIVE_MANAGER_PIN ?? '2222';
export const OWNER_PIN = process.env.LIVE_OWNER_PIN ?? '1111';
export const CASHIER_PIN = process.env.LIVE_CASHIER_PIN ?? '3333';
export const RUN = Date.now().toString(36).toUpperCase().slice(-5);
/** Everything the suite creates carries this tag. */
export const QA = (s: string) => `QA-${RUN}-${s}`;

export interface HttpEntry {
  step: string;
  user: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  requestBody?: unknown;
  error?: unknown;
}
export interface StepResult {
  step: string;
  ok: boolean;
  skipped?: string;
  error?: string;
  code?: string;
  status?: number;
  details?: unknown;
  issues?: string[];
}

export const httpLog: HttpEntry[] = [];
export const results: StepResult[] = [];
let currentStep = '';

export type Session = Awaited<ReturnType<typeof signIn>>;

export async function signIn(
  email: string,
  locationId = LOCATION,
  deviceId = DEVICE,
  password = PASSWORD,
) {
  const state: { accessToken: string | null; locationId: string; deviceId: string } = {
    accessToken: null,
    locationId,
    deviceId,
  };
  let cookie = '';
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (cookie) headers.set('Cookie', cookie);
    const t0 = Date.now();
    const res = await fetch(url, { ...init, headers });
    const setCookies = res.headers.getSetCookie?.() ?? [];
    for (const c of setCookies) {
      const pair = c.split(';')[0] ?? '';
      if (pair.startsWith('rbp_rt=')) cookie = pair.endsWith('=') ? '' : pair;
    }
    const clone = res.clone();
    let error: unknown;
    if (!res.ok) error = await clone.text().then((t) => t.slice(0, 800));
    const u = new URL(url);
    httpLog.push({
      step: currentStep,
      user: email,
      method: init?.method ?? 'GET',
      path: u.pathname + u.search,
      status: res.status,
      ms: Date.now() - t0,
      requestBody: init?.body ? safeJson(String(init.body)) : undefined,
      error,
    });
    return res;
  };
  // eslint-disable-next-line prefer-const
  let api: RbpApi;
  const client = createApiClient({
    baseUrl: BASE,
    fetchImpl,
    getContext: () => ({ ...state, language: 'en' }),
    refresh: async () => {
      const r = await api.auth.refresh();
      state.accessToken = r.accessToken;
      return true;
    },
  });
  api = createRealApi(client);
  const login = await api.auth.login({ email, password });
  state.accessToken = login.accessToken;
  const me = await api.identity.me();
  return { api, state, me, email, login, getCookie: () => cookie };
}

function safeJson(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** Something the UI would render wrongly: NaN, "undefined", bad dates, Money without currency. */
export function audit(value: unknown, label = 'result'): string[] {
  const issues: string[] = [];
  const seen = new Set<unknown>();
  const walk = (v: unknown, path: string, depth: number) => {
    if (depth > 8 || issues.length > 20) return;
    if (typeof v === 'number' && !Number.isFinite(v)) issues.push(`${path} = ${v}`);
    else if (typeof v === 'string') {
      if (/^(undefined|NaN|null|Invalid Date|\[object Object\])$/.test(v))
        issues.push(`${path} = "${v}"`);
      if (/(At|Date)$/.test(path.split('.').pop() ?? '') && v && Number.isNaN(Date.parse(v)))
        issues.push(`${path} not a date: "${v}"`);
    } else if (v && typeof v === 'object') {
      if (seen.has(v)) return;
      seen.add(v);
      const o = v as Record<string, unknown>;
      if ('amount' in o && 'currency' in o) {
        if (typeof o.amount !== 'number' || !Number.isFinite(o.amount))
          issues.push(`${path}.amount = ${String(o.amount)}`);
        if (!o.currency) issues.push(`${path}.currency missing`);
        return;
      }
      for (const [k, child] of Object.entries(o)) walk(child, `${path}.${k}`, depth + 1);
    }
  };
  walk(value, label, 0);
  return issues;
}

export class Skip extends Error {}

/** Run one step: record pass/fail, the error code and any shape issues. Never throws. */
export async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  currentStep = name;
  try {
    const value = await fn();
    const issues = value === undefined ? [] : audit(value);
    results.push({ step: name, ok: issues.length === 0, ...(issues.length ? { issues } : {}) });
    return value;
  } catch (e) {
    if (e instanceof Skip) {
      results.push({ step: name, ok: true, skipped: e.message });
      return undefined;
    }
    const err = e as Error;
    results.push({
      step: name,
      ok: false,
      error: err.message,
      ...(e instanceof ApiError
        ? {
            code: e.code,
            status: e.status,
            details: (e as ApiError & { details?: unknown }).details,
          }
        : { error: `${err.name}: ${err.message}`, details: err.stack?.split('\n').slice(0, 4) }),
    });
    return undefined;
  } finally {
    currentStep = '';
  }
}

/** Expect the call to fail with this error code (negative checks). */
export async function expectError(
  name: string,
  code: string | string[],
  fn: () => Promise<unknown>,
) {
  const codes = Array.isArray(code) ? code : [code];
  currentStep = name;
  try {
    await fn();
    results.push({ step: name, ok: false, error: `expected ${codes.join('|')}, call succeeded` });
  } catch (e) {
    const got = e instanceof ApiError ? e.code : (e as Error).name;
    results.push({
      step: name,
      ok: codes.includes(got),
      ...(codes.includes(got)
        ? {}
        : { error: `expected ${codes.join('|')}, got ${got}: ${(e as Error).message}` }),
    });
  } finally {
    currentStep = '';
  }
}

export function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`Check failed: ${message}`);
}

export function writeResults(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  const failed = results.filter((r) => !r.ok);
  writeFileSync(
    file,
    JSON.stringify(
      {
        base: BASE,
        run: RUN,
        at: new Date().toISOString(),
        summary: {
          steps: results.length,
          passed: results.filter((r) => r.ok && !r.skipped).length,
          skipped: results.filter((r) => r.skipped).length,
          failed: failed.length,
          httpCalls: httpLog.length,
          httpErrors: httpLog.filter((h) => h.status >= 400).length,
        },
        results,
        http: httpLog,
      },
      null,
      2,
    ),
  );
}
