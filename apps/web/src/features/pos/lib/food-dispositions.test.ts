import { describe, expect, it, vi } from 'vitest';

const support = vi.hoisted(() => ({ resale: true }));
vi.mock('@/lib/integration', () => ({ supports: () => support.resale }));

const { foodDispositions } = await import('./food-dispositions');

describe('A-404 foodDispositions', () => {
  it('offers Resell only where the prepared-items queue works', () => {
    support.resale = true;
    expect(foodDispositions()).toEqual(['NOT_PREPARED', 'RESALE', 'WASTAGE', 'STAFF_MEAL']);
    support.resale = false;
    expect(foodDispositions()).toEqual(['NOT_PREPARED', 'WASTAGE', 'STAFF_MEAL']);
  });

  it('keeps Resell when it is already the choice, so it can be corrected', () => {
    support.resale = false;
    expect(foodDispositions('RESALE')).toContain('RESALE');
  });
});
