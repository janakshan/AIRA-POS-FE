import { afterEach, describe, expect, it, vi } from 'vitest';

const load = async (release: number | null) => {
  vi.resetModules();
  vi.doMock('@/lib/env', () => ({
    env: {
      apiMode: 'real',
      isMock: release === null,
      release,
      apiBaseUrl: '',
      devtoolsEnabled: false,
    },
  }));
  return import('./nav-config');
};

const pendingKeys = async (release: number | null) => {
  const nav = await load(release);
  return nav.ALL_NAV_ITEMS.filter((i) => nav.isPendingScreen(i)).map((i) => i.key);
};

afterEach(() => {
  vi.doUnmock('@/lib/env');
});

describe('pending screens', () => {
  it('keeps every screen in the menu, connected or not', async () => {
    const nav = await load(1);
    const keys = nav.ALL_NAV_ITEMS.map((i) => i.key);
    expect(keys).toEqual(
      expect.arrayContaining(['retailPos', 'suppliers', 'recipes', 'fieldSales', 'apiIntegration']),
    );
  });

  it('marks the screens whose backend ships later as pending in release 1', async () => {
    const pending = await pendingKeys(1);
    for (const key of [
      'transfers',
      'foodAllowance',
      'staffReport',
      'suppliers',
      'recipes',
      'productionBatches',
      'fieldSales',
      'attendance',
      'pricing',
    ]) {
      expect(pending).toContain(key);
    }
    for (const key of [
      'retailPos',
      'tables',
      'kitchen',
      'customers',
      'stock',
      'users',
      'shifts',
      'charges',
      // POS-014: on the server since 2026-12-09 (OFFLINE-06).
      'dayEnd',
    ]) {
      expect(pending).not.toContain(key);
    }
  });

  it('has nothing pending without a release (mock mode) or from release 2', async () => {
    expect(await pendingKeys(null)).toEqual([]);
    expect(await pendingKeys(2)).toEqual([]);
  });

  it('isScreenLive is false only for pending screens', async () => {
    const nav = await load(1);
    expect(nav.isScreenLive('pricing')).toBe(false);
    expect(nav.isScreenLive('customers')).toBe(true);
    expect(nav.isScreenLive('unknown')).toBe(false);
  });
});
