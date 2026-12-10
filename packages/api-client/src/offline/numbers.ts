import type { NumberScope } from '@rbp/types';

/**
 * Per-till document numbers (plan §6, D4): `MAIN-01-000045`. The location code keeps numbers
 * unique per location, the till code per till, so no till waits for another to number a sale.
 */
const PREFIX: Record<NumberScope, string> = {
  ORDER: '',
  KOT: 'KOT-',
  RETURN: 'RTN-',
  CUSTOMER_PAYMENT: 'PAY-',
  CASH_SHIFT: 'SFT-',
};

export function formatTillNumber(
  scope: NumberScope,
  locationCode: string,
  tillCode: string,
  n: number,
): string {
  return `${PREFIX[scope]}${locationCode}-${tillCode}-${String(n).padStart(6, '0')}`;
}

/** `"01"`…`"99"`. */
export const isTillCode = (code: string | null | undefined): code is string =>
  !!code && /^(0[1-9]|[1-9][0-9])$/.test(code);

/**
 * The scope and count of one of this till's numbers (`MAIN-07-000012` → ORDER 12), or null when
 * it is another till's, another location's, or not a till number (FRONTEND_TICKET_OFFLINE_10).
 * A server-renamed duplicate (`…-000012-D1`) is not one of the till's own numbers.
 */
export function parseTillNumber(
  number: string,
  locationCode: string,
  tillCode: string,
): { scope: NumberScope; n: number } | null {
  for (const scope of Object.keys(PREFIX) as NumberScope[]) {
    const head = `${PREFIX[scope]}${locationCode}-${tillCode}-`;
    if (!number.startsWith(head)) continue;
    const rest = number.slice(head.length);
    if (/^\d{6,}$/.test(rest)) return { scope, n: Number(rest) };
  }
  return null;
}

/** One numbering at a time on this device: the Web Locks API across tabs, else in this tab. */
let localNumbering: Promise<unknown> = Promise.resolve();
export function numbersLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks) return locks.request('rbp-offline-numbers', work) as Promise<T>;
  const run = localNumbering.then(work, work);
  localNumbering = run.catch(() => undefined);
  return run;
}
