import type { CurrencyCode, Money, Paginated, SensitiveActionContext } from '@rbp/types';
import type { ApiClient, QueryValue } from '../client';
import { API_PREFIX } from '../endpoints';
import { ApiError } from '../errors';

export const p = (path: string) => `${API_PREFIX}${path}`;
export const enc = encodeURIComponent;

/** The backend answers 400 for any key its DTO doesn't declare: send only these. */
export function pick<T extends object>(obj: T | undefined, keys: readonly string[]) {
  const out: Record<string, QueryValue> = {};
  if (!obj) return out;
  for (const key of keys) {
    const value = (obj as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value as QueryValue;
  }
  return out;
}

/** Drop undefined values from a request body. */
export function compact<T extends Record<string, unknown>>(body: T): T {
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as T;
}

export const money = (amount: number | null | undefined, currency: string): Money => ({
  amount: amount ?? 0,
  currency: currency as CurrencyCode,
});

/** The backend takes the approval as flat body fields. */
export const flatVerification = (v: SensitiveActionContext) =>
  compact({
    verificationId: v.verificationId,
    reasonCode: v.reasonCode,
    reasonComment: v.reasonComment,
  });

export const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value ?? '');

export const isoOrUndefined = (value: unknown): string | undefined =>
  value === null || value === undefined ? undefined : iso(value);

/**
 * What the real API can't do yet; the UI hides the action in real mode. A `reason` becomes
 * `details.reason`, so the screen can say which action is missing (common `errorReasons`).
 */
export function unsupported(name: string, reason?: string): never {
  throw new ApiError(
    'NOT_SUPPORTED',
    `${name} is not available on the server yet`,
    501,
    reason ? { details: { reason } } : {},
  );
}

/** Page a plain array on the client, for endpoints that return everything. */
export function asPage<T>(items: T[], page = 1, pageSize = 25): Paginated<T> {
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), page, pageSize, total: items.length };
}

/** Unwrap `{items}` from a paginated response that the frontend treats as a plain list. */
export const itemsOf = <T>(res: { items: T[] } | T[]): T[] =>
  Array.isArray(res) ? res : res.items;

/** Walk every page of a backend list (pageSize is capped at 100 server-side). */
export async function fetchAllPages<T>(
  load: (
    page: number,
    pageSize: number,
  ) => Promise<{ items: T[]; total?: number; hasMore?: boolean }>,
  max = 50,
): Promise<T[]> {
  const pageSize = 100;
  const first = await load(1, pageSize);
  // With a total, the remaining pages are known up front: fetch them in parallel instead of one
  // round trip after another (each costs ~300 ms to the backend).
  if (first.total !== undefined) {
    const pages = Math.min(max, Math.ceil(first.total / pageSize));
    const rest = await pool(
      Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2),
      6,
      (page) => load(page, pageSize),
    );
    return [first, ...rest].flatMap((res) => res.items);
  }
  const all: T[] = [...first.items];
  if (!(first.hasMore ?? first.items.length === pageSize) || first.items.length === 0) return all;
  for (let page = 2; page <= max; page++) {
    const res = await load(page, pageSize);
    all.push(...res.items);
    const more =
      res.hasMore ??
      (res.total !== undefined ? all.length < res.total : res.items.length === pageSize);
    if (!more || res.items.length === 0) break;
  }
  return all;
}

/** Run `fn` over `items` with at most `limit` in flight. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Resolves null instead of throwing for a 404. */
export async function orNull<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export type Client = ApiClient;
// The backend's rows are untyped JSON as far as the frontend is concerned.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = any;
