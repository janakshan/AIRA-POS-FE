import type { CustomerDisplayOptions } from '@rbp/types';

/**
 * Receipt header (A-319): the tenant's `tagline` (business type) and `receiptShowsLocation`.
 * Until the backend had these columns the frontend kept them in the free `customerDisplay` JSON
 * under the keys below. Old values there are still read when the real field is missing, and the
 * keys are dropped from customerDisplay so the next save cleans them up.
 */
const LEGACY_TAGLINE_KEY = '__tagline';
const LEGACY_RECEIPT_LOCATION_KEY = '__receiptLocationName';

export function splitBusinessExtras(tenant: {
  tagline?: string | null;
  receiptShowsLocation?: boolean | null;
  customerDisplay?: unknown;
}): {
  customerDisplay: Partial<CustomerDisplayOptions>;
  tagline: string;
  receiptShowsLocation: boolean;
} {
  const json = tenant.customerDisplay;
  const {
    [LEGACY_TAGLINE_KEY]: legacyTagline,
    [LEGACY_RECEIPT_LOCATION_KEY]: legacyShowsLocation,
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
  return {
    customerDisplay: customerDisplay as Partial<CustomerDisplayOptions>,
    tagline,
    receiptShowsLocation,
  };
}
