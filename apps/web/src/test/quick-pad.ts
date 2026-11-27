import { db } from '@/mocks/db';

/**
 * Turns on "Tap again adds one more" for every location's Quick Pad (A-329), for tests written
 * around tapping a tile several times. The layout keeps the default order (empty saved order).
 */
export function allowRepeatTaps() {
  db.update((d) => {
    for (const location of d.locations) {
      d.quickPadLayouts.push({
        tenantId: location.tenantId,
        locationId: location.id,
        deviceId: null,
        categoryOrder: [],
        categoryColors: {},
        productOrder: {},
        tapAddsMore: true,
        updatedAt: null,
      });
    }
  });
}
