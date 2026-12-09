import type { CreateTenantInput } from '@rbp/types';
import { describe, expect, it, vi } from 'vitest';
import {
  createAdminApi,
  toAdminTenantDetail,
  toAdminTenantRow,
  toCreateTenantResult,
} from './admin';
import { createApiClient } from './client';

const input: CreateTenantInput = {
  business: {
    name: 'Vinmeen',
    logoText: 'VIN',
    tagline: undefined,
    currency: 'LKR',
    timezone: 'Asia/Colombo',
    languages: ['en'],
    defaultLanguage: 'en',
    status: 'ACTIVE',
    sharedTables: false,
  },
  features: ['POS_RETAIL'],
  limits: { locations: 1, devices: 3, users: 10 },
  owner: { email: 'o@v.lk', name: 'Owner', pin: '1234' },
  location: {
    code: 'MAIN',
    name: 'Main',
    type: 'RETAIL',
    serviceChargeBps: 0,
    taxRateBps: 0,
    taxLabel: 'Tax',
    receiptFooter: 'Thanks',
  },
  tables: [],
  devices: [{ name: 'POS 1', type: 'POS_TERMINAL' }],
};

describe('admin mappers', () => {
  it('reads Prisma-style tenant rows', () => {
    expect(
      toAdminTenantRow({
        id: 'ten_1',
        code: 'T003',
        name: 'Vinmeen',
        status: 'TRIAL',
        features: [
          { featureCode: 'KOT', enabled: true },
          { featureCode: 'HR', enabled: false },
        ],
        limits: [{ limitCode: 'MAX_DEVICES', value: 3 }],
        _count: { locations: 2, devices: 1 },
        createdAt: '2026-11-27T00:00:00.000Z',
      }),
    ).toEqual({
      id: 'ten_1',
      code: 'T003',
      name: 'Vinmeen',
      status: 'TRIAL',
      features: ['KOT'],
      limits: { devices: 3 },
      locationCount: 2,
      deviceCount: 1,
      createdAt: '2026-11-27T00:00:00.000Z',
    });
  });

  it('falls back to the sent input for a create answer', () => {
    const r = toCreateTenantResult(
      {
        tenant: { id: 'ten_9', code: 'T009' },
        owner: { password: 'gen-pass-1' },
        devices: [{ activationCode: '123456' }],
      },
      input,
      false,
    );
    expect(r.tenant).toEqual({ id: 'ten_9', code: 'T009', name: 'Vinmeen' });
    expect(r.owner.generatedPassword).toBe('gen-pass-1');
    expect(r.devices).toEqual([{ name: 'POS 1', type: 'POS_TERMINAL', activationCode: '123456' }]);
  });
});

describe('createAdminApi', () => {
  it('sends the admin key, dryRun and a body without blanks', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ dryRun: true, tenant: { code: 'T003' } }), { status: 201 }),
    );
    const api = createAdminApi(
      createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl }),
      () => 'secret',
    );
    const r = await api.createTenant(input, { dryRun: true });
    expect(r.dryRun).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/admin/tenants?dryRun=true');
    expect((init.headers as Record<string, string>)['X-Admin-Key']).toBe('secret');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    const sent = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(sent).not.toHaveProperty('tables');
    expect(sent.business).not.toHaveProperty('tagline');
  });
});

describe('offline selling in the admin console (FRONTEND_TICKET_OFFLINE_08)', () => {
  const fetchOk = () =>
    vi.fn(async () => new Response(JSON.stringify({ id: 'ten_1', name: 'V' }), { status: 200 }));

  it('reads "take offline sales older than 7 days" flat or under business', () => {
    expect(toAdminTenantDetail({ id: 'ten_1', allowOldUploads: true }).allowOldUploads).toBe(true);
    expect(
      toAdminTenantDetail({ id: 'ten_1', business: { allowOldUploads: false } }).allowOldUploads,
    ).toBe(false);
    expect(toAdminTenantDetail({ id: 'ten_1' })).not.toHaveProperty('allowOldUploads');
  });

  it('saves it on the tenant, and asks a device for a new offline copy', async () => {
    const fetchImpl = fetchOk();
    const api = createAdminApi(
      createApiClient({ baseUrl: '', getContext: () => ({}), fetchImpl }),
      () => 'secret',
    );
    await api.updateBusiness('ten_1', { allowOldUploads: true });
    await api.resnapshotDevice('ten_1', 'dev_9');
    const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0]?.[0]).toBe('/api/v1/admin/tenants/ten_1');
    expect(calls[0]?.[1].method).toBe('PATCH');
    expect(JSON.parse(calls[0]?.[1].body as string)).toEqual({ allowOldUploads: true });
    expect(calls[1]?.[0]).toBe('/api/v1/admin/tenants/ten_1/devices/dev_9/resnapshot');
    expect(calls[1]?.[1].method).toBe('POST');
  });
});
