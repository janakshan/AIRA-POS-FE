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

/** Rows the server used to cap a page at; `max` below still counts in these. */
export const LEGACY_PAGE = 100;
/** Largest page the server serves since BACKEND_TICKET_PAGE_SIZE (2026-11-28). */
const MAX_PAGE = 1000;

/**
 * Walk every page of a backend list. `max` is in 100-row pages (so `5` = the newest 500 rows),
 * but they're asked for in one request of up to 1000. A list the server still caps lower answers
 * with fewer rows than asked: the rest is then paged at the size it actually gave. A list that
 * refuses a larger page instead (400) passes its own `maxPage`.
 */
export async function fetchAllPages<T>(
  load: (
    page: number,
    pageSize: number,
  ) => Promise<{ items: T[]; total?: number; hasMore?: boolean; pageSize?: number }>,
  max = 50,
  maxPage = MAX_PAGE,
): Promise<T[]> {
  const limit = max * LEGACY_PAGE;
  const asked = Math.min(maxPage, limit);
  const first = await load(1, asked);
  const got = first.items.length;
  const capped =
    got > 0 &&
    got < asked &&
    (first.hasMore === true ||
      (first.total !== undefined && first.total > got) ||
      (first.total === undefined && first.hasMore === undefined && got === LEGACY_PAGE));
  const size = first.pageSize && first.pageSize < asked ? first.pageSize : capped ? got : asked;
  // With a total, the remaining pages are known up front: fetch them in parallel instead of one
  // round trip after another.
  if (first.total !== undefined) {
    const pages = Math.ceil(Math.min(limit, first.total) / size);
    const rest = await pool(
      Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2),
      6,
      (page) => load(page, size),
    );
    return [first, ...rest].flatMap((res) => res.items).slice(0, limit);
  }
  const all: T[] = [...first.items];
  if (!(first.hasMore ?? got === size) || got === 0) return all;
  for (let page = 2; all.length < limit; page++) {
    const res = await load(page, size);
    all.push(...res.items);
    const more =
      res.hasMore ?? (res.total !== undefined ? all.length < res.total : res.items.length === size);
    if (!more || res.items.length === 0) break;
  }
  return all.slice(0, limit);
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
