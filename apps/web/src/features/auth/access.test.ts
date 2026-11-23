import { describe, expect, it } from 'vitest';
import { checkAccess, checkPendingAccess } from './access';

const me = { features: ['POS_RETAIL' as const], permissions: ['pos.sale.create' as const] };

describe('checkAccess', () => {
  it('allows when feature and permission are present', () => {
    expect(checkAccess(me, { feature: 'POS_RETAIL', permission: 'pos.sale.create' })).toEqual({
      allowed: true,
    });
  });

  it('reports a missing tenant feature before a missing permission', () => {
    expect(checkAccess(me, { feature: 'KOT', permission: 'kot.view' })).toMatchObject({
      reason: 'feature',
      feature: 'KOT',
    });
  });

  it('reports a missing permission', () => {
    expect(checkAccess(me, { permission: 'settings.manage' })).toMatchObject({
      reason: 'permission',
    });
  });

  it('denies everything when not loaded', () => {
    expect(checkAccess(undefined, { permission: 'dashboard.view' }).allowed).toBe(false);
    expect(checkAccess(undefined, {}).allowed).toBe(true);
  });
});

describe('checkPendingAccess', () => {
  it('shows a pending screen to admins whatever its permission', () => {
    const admin = { permissions: ['settings.manage' as const] };
    expect(checkPendingAccess(admin, { permission: 'purchasing.manage' }).allowed).toBe(true);
  });

  it('shows it to a role holding its permission, ignoring the tenant feature', () => {
    const cashier = { permissions: ['pos.sale.create' as const] };
    expect(checkPendingAccess(cashier, { permission: 'pos.sale.create' }).allowed).toBe(true);
    expect(checkPendingAccess(cashier, { permission: 'production.manage' })).toMatchObject({
      allowed: false,
      reason: 'permission',
    });
  });
});
