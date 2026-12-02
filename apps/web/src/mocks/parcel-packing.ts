import type { PosSettings } from '@rbp/types';
import { db } from './db';

/**
 * A-407: packing charged once per takeaway item on a dine-in order, from the location's Packaging
 * charge when it's offered, a fixed amount, and set "per parcel item".
 */
export function parcelPackingFor(locationId: string): PosSettings['parcelPacking'] {
  const packaging = db
    .get()
    .chargeTypes[locationId]?.find((c) => c.code === 'PACKAGING' && c.mode === 'FIXED');
  return packaging?.perParcel && packaging.defaultValue
    ? { amount: packaging.defaultValue, label: packaging.name }
    : null;
}
