import { describe, expect, it } from 'vitest';
import { olderThan } from './runtime';

describe('olderThan (OFFLINE-12 minAppVersion)', () => {
  it('compares the numbers in a build id and a minimum', () => {
    expect(olderThan('2026-12-07T10:00:00.000Z', '2026.12.08')).toBe(true);
    expect(olderThan('2026-12-08T10:00:00.000Z', '2026.12.08')).toBe(false);
    expect(olderThan('2026-12-09T00:00:00.000Z', '2026.12.08-1')).toBe(false);
  });
  it('reads a release count as a count, not an hour (a 00:30 build of that day is new enough)', () => {
    expect(olderThan('2026-12-08T00:30:00.000Z', '2026.12.08-1')).toBe(false);
    expect(olderThan('2026.12.08-1', '2026.12.08-2')).toBe(true);
  });
  it('never blocks a dev build', () => {
    expect(olderThan('dev', '2026.12.08')).toBe(false);
  });
});
