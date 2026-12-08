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
