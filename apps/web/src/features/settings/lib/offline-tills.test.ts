import type { SettingsDevice } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { locationsWithoutOfflineTill } from './offline-tills';

const device = (patch: Record<string, unknown>): SettingsDevice =>
  ({
    id: 'dev',
    name: 'Till',
    type: 'POS_TERMINAL',
    isActive: true,
    locationId: 'loc_main',
    locationName: 'Main',
    activationCode: '',
    paired: true,
    offlineTill: false,
    ...patch,
  }) as SettingsDevice;

describe('locationsWithoutOfflineTill (OFFLINE-01)', () => {
  it('names a selling location with no offline till', () => {
    expect(locationsWithoutOfflineTill([device({})])).toEqual(['Main']);
  });

  it('a location with an active offline till is fine', () => {
    expect(
      locationsWithoutOfflineTill([device({}), device({ id: 'd2', offlineTill: true })]),
    ).toEqual([]);
  });

  it('a switched-off offline till does not count', () => {
    expect(
      locationsWithoutOfflineTill([
        device({ offlineTill: true, isActive: false }),
        device({ id: 'd2' }),
      ]),
    ).toEqual(['Main']);
  });

  it('places without a till (kitchen screens, back office only) are left out', () => {
    expect(
      locationsWithoutOfflineTill([
        device({ type: 'KITCHEN_DISPLAY', locationId: 'loc_k', locationName: 'Kitchen' }),
        device({ type: 'BACK_OFFICE', locationId: 'loc_w', locationName: 'Warehouse' }),
        device({ type: 'TABLET', locationId: 'loc_b', locationName: 'Branch' }),
      ]),
    ).toEqual(['Branch']);
  });
});
