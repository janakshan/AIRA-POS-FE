import { type CustomerDisplayOptions, DEFAULT_WAIT_TIMES, type WaitTimes } from '@rbp/types';

/**
 * Receipt header (A-319): the tenant's `tagline` (business type) and `receiptShowsLocation`.
 * Until the backend had these columns the frontend kept them in the free `customerDisplay` JSON
 * under the keys below. Old values there are still read when the real field is missing, and the
 * keys are dropped from customerDisplay so the next save cleans them up.
 */
const LEGACY_TAGLINE_KEY = '__tagline';
const LEGACY_RECEIPT_LOCATION_KEY = '__receiptLocationName';
/**
 * Kitchen screen switch (A-389). The backend has no column yet
 * (docs/qa/BACKEND_TICKET_KITCHEN_SCREEN.md), so it lives in the same JSON under this key until
 * `tenant.kitchenScreen` exists; a real field always wins.
 */
export const KITCHEN_SCREEN_KEY = '__kitchenScreen';
/** Current Sales wait times (A-390), kept the same way until `tenant.waitTimes` exists. */
export const WAIT_TIMES_KEY = '__waitTimes';

/** Stored wait times over the defaults, ignoring anything that isn't a sane pair of minutes. */
function readWaitTimes(value: unknown): WaitTimes {
  const out = structuredClone(DEFAULT_WAIT_TIMES);
  if (!value || typeof value !== 'object') return out;
  for (const kind of ['phone', 'held', 'tables', 'kitchen', 'collect'] as const) {
    const w = (value as Record<string, unknown>)[kind] as Record<string, unknown> | undefined;
    const amber = w?.amber;
    const red = w?.red;
    if (typeof amber === 'number' && typeof red === 'number' && amber > 0 && red > amber)
      out[kind] = { amber, red };
  }
  return out;
}

export function splitBusinessExtras(tenant: {
  tagline?: string | null;
  receiptShowsLocation?: boolean | null;
  kitchenScreen?: boolean | null;
  waitTimes?: unknown;
  customerDisplay?: unknown;
}): {
  customerDisplay: Partial<CustomerDisplayOptions>;
  tagline: string;
  receiptShowsLocation: boolean;
  kitchenScreen: boolean;
  waitTimes: WaitTimes;
} {
  const json = tenant.customerDisplay;
  const {
    [LEGACY_TAGLINE_KEY]: legacyTagline,
    [LEGACY_RECEIPT_LOCATION_KEY]: legacyShowsLocation,
    [KITCHEN_SCREEN_KEY]: storedKitchenScreen,
    [WAIT_TIMES_KEY]: storedWaitTimes,
    ...customerDisplay
  } = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const tagline =
    tenant.tagline !== undefined
      ? (tenant.tagline ?? '')
      : typeof legacyTagline === 'string'
        ? legacyTagline
        : '';
  const receiptShowsLocation =
    tenant.receiptShowsLocation != null
      ? tenant.receiptShowsLocation
      : legacyShowsLocation === true;
  const kitchenScreen =
    tenant.kitchenScreen != null ? tenant.kitchenScreen : storedKitchenScreen === true;
  return {
    customerDisplay: customerDisplay as Partial<CustomerDisplayOptions>,
    tagline,
    receiptShowsLocation,
    kitchenScreen,
    waitTimes: readWaitTimes(tenant.waitTimes ?? storedWaitTimes),
  };
}
