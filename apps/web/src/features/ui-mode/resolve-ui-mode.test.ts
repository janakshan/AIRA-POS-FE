import type { MeResponse } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { resolveUiMode } from './resolve-ui-mode';

type Ctx = Pick<MeResponse, 'tenant' | 'tenantUser' | 'device'>;

const me = ({
  shop,
  allow = false,
  device,
  staff,
}: {
  shop?: 'modern' | 'classic';
  allow?: boolean;
  device?: 'modern' | 'classic' | null;
  staff?: 'modern' | 'classic' | null;
}): Ctx =>
  ({
    tenant: { branding: { logoText: 'X', uiMode: shop, allowStaffUiChoice: allow } },
    tenantUser: { uiMode: staff },
    device: device === undefined ? null : { uiMode: device },
  }) as unknown as Ctx;

describe('resolveUiMode', () => {
  it('defaults to modern before sign-in and when nothing is set', () => {
    expect(resolveUiMode(undefined)).toEqual({ mode: 'modern', source: 'default' });
    expect(resolveUiMode(me({}))).toEqual({ mode: 'modern', source: 'default' });
  });

  it('uses the shop default', () => {
    expect(resolveUiMode(me({ shop: 'classic' }))).toEqual({ mode: 'classic', source: 'shop' });
  });

  it('lets a till override the shop', () => {
    expect(resolveUiMode(me({ shop: 'classic', device: 'modern' }))).toEqual({
      mode: 'modern',
      source: 'device',
    });
    // null = follow the shop
    expect(resolveUiMode(me({ shop: 'classic', device: null })).mode).toBe('classic');
  });

  it('honours staff choice only while the business allows it', () => {
    expect(resolveUiMode(me({ shop: 'classic', device: 'classic', staff: 'modern' })).mode).toBe(
      'classic',
    );
    expect(
      resolveUiMode(me({ shop: 'classic', device: 'classic', staff: 'modern', allow: true })),
    ).toEqual({ mode: 'modern', source: 'staff' });
  });

  it('a session override beats everything', () => {
    expect(resolveUiMode(me({ shop: 'classic', staff: 'classic', allow: true }), 'modern')).toEqual(
      { mode: 'modern', source: 'session' },
    );
  });
});
