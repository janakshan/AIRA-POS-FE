import type { SettingsDevice } from '@rbp/types';

/**
 * OFFLINE-01: locations that sell (an active POS terminal or tablet) but have no active offline
 * till, so nothing there keeps selling when the internet is down. Sorted by name.
 */
export function locationsWithoutOfflineTill(devices: readonly SettingsDevice[]): string[] {
  const selling = new Map<string, string>();
  const covered = new Set<string>();
  for (const d of devices) {
    if (!d.isActive) continue;
    if (d.type === 'POS_TERMINAL' || d.type === 'TABLET') selling.set(d.locationId, d.locationName);
    if (d.offlineTill) covered.add(d.locationId);
  }
  return [...selling]
    .filter(([id]) => !covered.has(id))
    .map(([, name]) => name)
    .sort((a, b) => a.localeCompare(b));
}
