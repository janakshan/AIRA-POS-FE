import { describe, expect, it } from 'vitest';
import { NAV_GROUPS, navForRelease } from './nav-config';

const keys = (release: number | null) =>
  navForRelease(NAV_GROUPS, release).flatMap((g) => g.items.map((i) => i.key));

describe('navForRelease', () => {
  it('keeps every screen when no release is set', () => {
    expect(keys(null)).toEqual(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.key)));
  });

  it('hides Phase 1 screens whose backend ships later, keeping the cash-drawer shifts', () => {
    const phase1 = keys(1);
    expect(phase1).not.toContain('transfers');
    expect(phase1).not.toContain('foodAllowance');
    expect(phase1).not.toContain('staffReport');
    expect(phase1).toEqual(expect.arrayContaining(['shifts', 'staffMeals', 'employees']));
  });

  it('shows them again from release 2', () => {
    expect(keys(2)).toEqual(expect.arrayContaining(['transfers', 'foodAllowance', 'staffReport']));
  });
});
