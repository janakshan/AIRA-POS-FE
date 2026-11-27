import { describe, expect, it } from 'vitest';
import { createTenantSchema, tenantStatusChangeSchema } from './admin';
import { toFieldErrors } from './catalog';

const valid = () => ({
  business: {
    name: 'Vinmeen',
    code: '',
    logoText: 'VIN',
    tagline: '',
    currency: 'LKR',
    timezone: 'Asia/Colombo',
    languages: ['en', 'ta'],
    defaultLanguage: 'en',
    status: 'ACTIVE',
    sharedTables: false,
  },
  features: ['POS_RESTAURANT', 'KOT'],
  limits: { locations: 1, devices: 3, users: 10 },
  owner: { email: 'owner@vinmeen.lk', name: 'Owner', password: '', pin: '1234' },
  location: {
    code: 'main',
    name: 'Main',
    type: 'RESTAURANT',
    address: '',
    serviceChargeBps: 1000,
    taxRateBps: 1800,
    taxLabel: 'VAT',
    receiptFooter: 'Thanks',
  },
  tables: [{ area: 'Hall', names: ['T1', 'T2'], seats: 4 }],
  devices: [{ name: 'POS 1', type: 'POS_TERMINAL' }],
});

describe('createTenantSchema', () => {
  it('accepts a valid tenant and drops blank optional fields', () => {
    const r = createTenantSchema.parse(valid());
    expect(r.business.code).toBeUndefined();
    expect(r.business.tagline).toBeUndefined();
    expect(r.owner.password).toBeUndefined();
    expect(r.location.code).toBe('MAIN');
  });

  it('checks codes, PIN, password, features and limits', () => {
    const v = valid();
    v.business.code = 'X1';
    v.business.logoText = 'TOOLONG';
    v.owner.pin = '12';
    v.owner.password = 'short';
    v.features = [];
    v.limits.users = 0;
    v.location.code = 'MAIN-1';
    const r = createTenantSchema.safeParse(v);
    expect(r.success).toBe(false);
    const errors = toFieldErrors(r.error!);
    expect(Object.keys(errors)).toEqual(
      expect.arrayContaining([
        'business.code',
        'business.logoText',
        'owner.pin',
        'owner.password',
        'features',
        'limits.users',
        'location.code',
      ]),
    );
  });

  it('rejects a default language outside the list, duplicate tables and too many devices', () => {
    const v = valid();
    v.business.defaultLanguage = 'si';
    v.tables = [
      { area: 'Hall', names: ['T1'], seats: 4 },
      { area: 'Patio', names: ['t1'], seats: 2 },
    ];
    v.limits.devices = 1;
    v.devices = [
      { name: 'A', type: 'POS_TERMINAL' },
      { name: 'B', type: 'TABLET' },
    ];
    const errors = toFieldErrors(createTenantSchema.safeParse(v).error!);
    expect(errors).toHaveProperty(['business.defaultLanguage']);
    expect(errors).toHaveProperty(['tables']);
    expect(errors).toHaveProperty(['devices']);
  });
});

describe('tenantStatusChangeSchema', () => {
  it('needs a reason to suspend and a future date for a trial', () => {
    expect(tenantStatusChangeSchema.safeParse({ status: 'SUSPENDED', reason: ' ' }).success).toBe(
      false,
    );
    expect(
      tenantStatusChangeSchema.safeParse({ status: 'SUSPENDED', reason: 'Unpaid invoice' }).success,
    ).toBe(true);
    expect(
      tenantStatusChangeSchema.safeParse({ status: 'TRIAL', trialEndsAt: '2020-01-01T00:00:00Z' })
        .success,
    ).toBe(false);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(
      tenantStatusChangeSchema.safeParse({ status: 'TRIAL', trialEndsAt: future }).success,
    ).toBe(true);
    expect(tenantStatusChangeSchema.safeParse({ status: 'ACTIVE' }).success).toBe(true);
  });
});
