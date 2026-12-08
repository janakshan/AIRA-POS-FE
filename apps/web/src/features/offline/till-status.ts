import type { TillStatus } from '@rbp/types';

/** Tills worth a look: something waiting to upload, or offline-till set-up not complete. */
export function tillsToWatch(tills: TillStatus[]): TillStatus[] {
  return tills.filter((t) => t.offlineTill && (t.pendingRecords > 0 || !t.offlineReady));
}
