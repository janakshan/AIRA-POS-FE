import { ApiError, createAdminApi, createApiClient } from '@rbp/api-client';
import type { CreateTenantInput } from '@rbp/types';
import { describe, expect, it } from 'vitest';
import { api } from '@/lib/api';
import { useSessionStore } from '@/stores/session-store';
import { db } from '../db';

const client = createApiClient({ baseUrl: '', getContext: () => ({}) });
const admin = (key: string | null = 'demo-admin') => createAdminApi(client, () => key);

const input = (patch: Partial<CreateTenantInput['business']> = {}): CreateTenantInput => ({
  business: {
    name: 'Vinmeen',
    logoText: 'VIN',
    currency: 'LKR',
    timezone: 'Asia/Colombo',
    languages: ['en', 'ta'],
    defaultLanguage: 'en',
    status: 'ACTIVE',
    sharedTables: false,
    ...patch,
  },
  features: ['POS_RESTAURANT', 'KOT', 'TABLE_MANAGEMENT'],
  limits: { locations: 1, devices: 3, users: 10 },
  owner: { email: 'owner@vinmeen.lk', name: 'Vageesan K', pin: '1234' },
  location: {
    code: 'MAIN',
    name: 'Main Restaurant',
    type: 'RESTAURANT',
    serviceChargeBps: 1000,
    taxRateBps: 1800,
    taxLabel: 'VAT',
    receiptFooter: 'Thank you!',
  },
  tables: [{ area: 'Main Hall', names: ['T1', 'T2'], seats: 4 }],
  devices: [{ name: 'POS Terminal 1', type: 'POS_TERMINAL' }],
});

describe('ADM admin tenants (mock)', () => {
  it('refuses requests without the right admin key', async () => {
    await expect(admin(null).listTenants()).rejects.toMatchObject({ status: 401 });
    await expect(admin('nope').listTenants()).rejects.toBeInstanceOf(ApiError);
  });

  it('lists the seeded tenants with counts', async () => {
    const rows = await admin().listTenants();
    expect(rows.map((r) => r.code)).toEqual(['T001', 'T002']);
    expect(rows[1]).toMatchObject({ features: ['POS_RETAIL', 'INVENTORY'], locationCount: 1 });
  });

  it('dry run checks without writing', async () => {
    const before = db.get().tenants.length;
    const r = await admin().createTenant(input(), { dryRun: true });
    expect(r).toMatchObject({ dryRun: true, tenant: { code: 'T003' } });
    expect(r.owner.generatedPassword).toBeUndefined();
    expect(db.get().tenants).toHaveLength(before);
  });

  it('creates a tenant whose owner can sign in', async () => {
    const r = await admin().createTenant(input());
    expect(r.dryRun).toBe(false);
    expect(r.tenant.code).toBe('T003');
    expect(r.devices[0]?.activationCode).toMatch(/^\d{6}$/);
    const password = r.owner.generatedPassword;
    expect(password).toBeTruthy();

    const { accessToken } = await api.auth.login({
      email: 'owner@vinmeen.lk',
      password: password!,
    });
    useSessionStore.getState().signIn(accessToken);
    const me = await api.identity.me();
    expect(me.tenant.name).toBe('Vinmeen');
    expect(me.features).toEqual(expect.arrayContaining(['POS_RESTAURANT', 'KOT']));
    expect((await admin().listTenants()).map((t) => t.code)).toContain('T003');
  });

  it('rejects a used tenant code with a field error', async () => {
    await expect(admin().createTenant(input({ code: 'T001' }))).rejects.toMatchObject({
      status: 409,
      details: { fieldErrors: { 'business.code': 'T001 is already used' } },
    });
  });
});

describe('ADM-004 tenant management (mock)', () => {
  const T2 = 'ten_02GROCERY';
  const login = (email: string, password = 'demo1234') => api.auth.login({ email, password });

  it('returns the detail with usage, owner and devices', async () => {
    const t = await admin().getTenant(T2);
    expect(t).toMatchObject({ code: 'T002', status: 'TRIAL', usage: { locations: 1, devices: 1 } });
    expect(t.trialEndsAt).toBeTruthy();
    expect(t.users.find((u) => u.isOwner)?.email).toBe('owner@grocery.demo');
    expect(t.devices[0]).toMatchObject({ name: 'Grocery POS 1', locationName: 'Town Branch' });
  });

  it('suspends and reactivates; a suspended tenant cannot sign in', async () => {
    await expect(admin().setStatus(T2, { status: 'SUSPENDED' })).rejects.toMatchObject({
      status: 400,
    });
    const s = await admin().setStatus(T2, { status: 'SUSPENDED', reason: 'Unpaid invoice' });
    expect(s).toMatchObject({ status: 'SUSPENDED', suspendedReason: 'Unpaid invoice' });
    await expect(login('owner@grocery.demo')).rejects.toMatchObject({
      status: 403,
      details: { reason: 'TENANT_SUSPENDED' },
    });
    await admin().setStatus(T2, { status: 'ACTIVE' });
    await expect(login('owner@grocery.demo')).resolves.toHaveProperty('accessToken');
    const events = await admin().audit({ tenantId: T2 });
    expect(events.map((e) => e.summary).slice(0, 2)).toEqual([
      'Reactivated Demo Grocery',
      'Suspended Demo Grocery',
    ]);
    expect(events[1]?.reason).toBe('Unpaid invoice');
  });

  it('refuses limits below current usage, with field errors', async () => {
    await expect(
      admin().setLimits('ten_01PILOT', { locations: 1, devices: 30, users: 50 }),
    ).rejects.toMatchObject({
      status: 409,
      details: { fieldErrors: { 'limits.locations': expect.stringContaining('already uses') } },
    });
    const t = await admin().setLimits(T2, { locations: 2, devices: 4, users: 5 });
    expect(t.limits).toEqual({ locations: 2, devices: 4, users: 5 });
  });

  it('changes features and keeps the ones the admin cannot see', async () => {
    const t = await admin().setFeatures('ten_01PILOT', ['POS_RETAIL']);
    expect(t.features).toEqual(['POS_RETAIL', 'ATTENDANCE']);
  });

  it('resets the owner password', async () => {
    const { email, password } = await admin().resetOwnerPassword(T2);
    expect(email).toBe('owner@grocery.demo');
    await expect(login(email)).rejects.toMatchObject({ status: 401 });
    await expect(login(email, password)).resolves.toHaveProperty('accessToken');
  });

  it('re-issues a device code and adds devices and locations within the limits', async () => {
    const [device] = (await admin().getTenant(T2)).devices;
    const fresh = await admin().reissueDeviceCode(T2, device!.id);
    expect(fresh.activationCode).toMatch(/^\d{6}$/);
    expect((await admin().getTenant(T2)).devices[0]?.paired).toBe(false);

    // T002 allows 1 location and 2 devices.
    const location = {
      code: 'MALL',
      name: 'Mall Kiosk',
      type: 'RETAIL' as const,
      serviceChargeBps: 0,
      taxRateBps: 1800,
      taxLabel: 'VAT',
      receiptFooter: 'Thanks',
    };
    await expect(admin().addLocation(T2, location)).rejects.toMatchObject({
      status: 409,
      details: { reason: 'LIMIT_REACHED' },
    });
    const locId = (await admin().getTenant(T2)).locations[0]!.id;
    const added = await admin().addDevice(T2, {
      name: 'POS 2',
      type: 'POS_TERMINAL',
      locationId: locId,
    });
    expect(added.activationCode).toMatch(/^\d{6}$/);
    await expect(
      admin().addDevice(T2, { name: 'POS 3', type: 'POS_TERMINAL', locationId: locId }),
    ).rejects.toMatchObject({ status: 409 });

    await admin().setLimits(T2, { locations: 2, devices: 2, users: 5 });
    const t = await admin().addLocation(T2, location);
    expect(t.locations.map((l) => l.code)).toContain('MALL');
  });
});

describe('ADM-006 admin accounts and roles (mock)', () => {
  const signIn = async (email: string) => {
    const { token } = await admin(null).login(email, 'demo1234');
    return admin(token);
  };

  it('signs in by email and enforces the role', async () => {
    await expect(admin(null).login('admin@rbp.demo', 'wrong')).rejects.toMatchObject({
      status: 401,
    });
    const support = await signIn('support@rbp.demo');
    expect((await support.me()).role).toBe('SUPPORT');
    await expect(
      support.setStatus('ten_02GROCERY', { status: 'SUSPENDED', reason: 'x' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(support.admins()).rejects.toMatchObject({ status: 403 });

    const viewer = await signIn('viewer@rbp.demo');
    expect(await viewer.listTenants()).toHaveLength(2);
    await expect(viewer.resetOwnerPassword('ten_02GROCERY')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('records the admin by name in the activity log', async () => {
    const support = await signIn('support@rbp.demo');
    await support.resetOwnerPassword('ten_02GROCERY');
    const [latest] = await support.audit({ tenantId: 'ten_02GROCERY' });
    expect(latest?.actor).toBe('Sam Support');
  });

  it('invites admins and keeps one super admin', async () => {
    const sup = await signIn('admin@rbp.demo');
    const { admin: added, password } = await sup.inviteAdmin({
      name: 'New Ops',
      email: 'ops@rbp.demo',
      role: 'SUPPORT',
    });
    await expect(admin(null).login('ops@rbp.demo', password)).resolves.toHaveProperty('token');
    await sup.updateAdmin(added.id, { status: 'INACTIVE' });
    await expect(admin(null).login('ops@rbp.demo', password)).rejects.toMatchObject({
      status: 403,
    });
    await expect(sup.updateAdmin('adm_01', { role: 'SUPPORT' })).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe('ADM-004 remote control (mock)', () => {
  const T1 = 'ten_01PILOT';
  const signInTenant = async (email: string, password = 'demo1234') => {
    const { accessToken } = await api.auth.login({ email, password });
    useSessionStore.getState().signIn(accessToken);
    useSessionStore.getState().setLocation('loc_01MAIN');
  };

  it('edits the business and a location', async () => {
    const t = await admin().updateBusiness(T1, { name: 'Pilot Foods Ltd', phone: '011 999 9999' });
    expect(t).toMatchObject({ name: 'Pilot Foods Ltd', phone: '011 999 9999' });
    const after = await admin().updateLocation(T1, 'loc_01MAIN', { taxRateBps: 1500 });
    expect(after.locations.find((l) => l.id === 'loc_01MAIN')).toBeTruthy();
    await signInTenant('owner@pilot.demo');
    expect((await api.pos.settings()).taxRateBps).toBe(1500);
  });

  it('adds a user who can sign in, and resets their password and PIN', async () => {
    const detail = await admin().getTenant(T1);
    const cashier = detail.roles?.find((r) => r.code === 'CASHIER');
    const secret = await admin().addUser(T1, {
      name: 'New Cashier',
      email: 'new.cashier@pilot.demo',
      roleId: cashier!.id,
      locationIds: ['loc_01MAIN'],
      pin: '4321',
    });
    expect(secret.password).toBeTruthy();
    await expect(
      admin().addUser(T1, {
        name: 'X',
        email: 'x@pilot.demo',
        roleId: cashier!.id,
        locationIds: [],
        pin: '1111',
      }),
    ).rejects.toMatchObject({
      status: 409,
      details: { fieldErrors: { pin: 'PIN already in use' } },
    });

    const added = (await admin().getTenant(T1)).users.find(
      (u) => u.email === 'new.cashier@pilot.demo',
    )!;
    const { password } = await admin().resetUserPassword(T1, added.id);
    await expect(
      api.auth.login({ email: added.email, password: secret.password! }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      api.auth.login({ email: added.email, password: password! }),
    ).resolves.toHaveProperty('accessToken');
    const { pin } = await admin().resetUserPin(T1, added.id);
    expect(pin).toMatch(/^\d{4}$/);
  });

  it('signs a user out of their running session', async () => {
    await signInTenant('cashier@pilot.demo');
    await expect(api.identity.me()).resolves.toBeTruthy();
    await new Promise((r) => setTimeout(r, 5));
    await admin().signOutUser(T1, 'tu_03');
    await expect(api.identity.me()).rejects.toMatchObject({ status: 401 });
    await expect(
      api.auth.login({ email: 'cashier@pilot.demo', password: 'demo1234' }),
    ).resolves.toHaveProperty('accessToken');
  });

  it('protects the owner and moves ownership', async () => {
    await expect(admin().updateUser(T1, 'tu_01', { status: 'INACTIVE' })).rejects.toMatchObject({
      status: 409,
      details: { reason: 'OWNER_REQUIRED' },
    });
    const t = await admin().makeOwner(T1, 'tu_02');
    expect(t.users.find((u) => u.isOwner)?.id).toBe('tu_02');
    expect(t.users.find((u) => u.id === 'tu_01')?.roleName).toBe('Manager');
  });

  it('blocks and unblocks a device, unpairs it and clears a PIN lockout', async () => {
    let t = await admin().updateDevice(T1, 'dev_01', { blocked: true, name: 'Counter 1' });
    expect(t.devices.find((d) => d.id === 'dev_01')).toMatchObject({
      blocked: true,
      name: 'Counter 1',
    });
    await signInTenant('owner@pilot.demo');
    useSessionStore.getState().setDevice('dev_01');
    await expect(api.identity.me()).rejects.toMatchObject({
      details: { reason: 'DEVICE_BLOCKED' },
    });
    useSessionStore.getState().setDevice(null);
    await admin().updateDevice(T1, 'dev_01', { blocked: false });
    t = await admin().unpairDevice(T1, 'dev_01');
    expect(t.devices.find((d) => d.id === 'dev_01')?.paired).toBe(false);

    db.update((d) => {
      d.pinLocks = { [`${T1}:dev_02`]: new Date(Date.now() + 600_000).toISOString() };
    });
    expect(
      (await admin().getTenant(T1)).devices.find((d) => d.id === 'dev_02')?.pinLockedUntil,
    ).toBeTruthy();
    t = await admin().clearPinLock(T1, 'dev_02');
    expect(t.devices.find((d) => d.id === 'dev_02')?.pinLockedUntil).toBeUndefined();
  });

  it('sends announcements to chosen businesses until withdrawn', async () => {
    const a = await admin().sendAnnouncement({
      title: 'Maintenance',
      body: 'Sunday 2–3 am',
      level: 'WARNING',
      tenantIds: ['ten_02GROCERY'],
    });
    await signInTenant('owner@grocery.demo');
    useSessionStore.getState().setLocation('loc_02TOWN');
    const { apiClient } = await import('@/lib/api');
    expect(await apiClient.get('/api/v1/me/announcements')).toEqual([
      { id: a.id, title: 'Maintenance', body: 'Sunday 2–3 am', level: 'WARNING' },
    ]);
    await signInTenant('owner@pilot.demo');
    expect(await apiClient.get('/api/v1/me/announcements')).toEqual([]);
    await admin().withdrawAnnouncement(a.id);
    expect((await admin().announcements())[0]?.withdrawnAt).toBeTruthy();
  });
});

describe('ADM usage & health (mock)', () => {
  it('reports paid sales and health from the seed', async () => {
    const u = await admin().usage('ten_01PILOT', 30);
    const paid = db
      .get()
      .orders.filter(
        (o) =>
          o.tenantId === 'ten_01PILOT' &&
          o.status === 'PAID' &&
          Date.parse(o.paidAt ?? o.createdAt) >=
            Date.parse(new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10)),
      );
    expect(u.salesCount).toBe(paid.length);
    expect(u.perDay).toHaveLength(30);
    expect(u.perDay.reduce((n, d) => n + d.count, 0)).toBe(paid.length);
    expect(u.health).toBe('ACTIVE');

    const rows = await admin().listTenants();
    expect(rows.find((r) => r.code === 'T002')).toMatchObject({ health: 'QUIET' });
  });
});

describe('ADM support sign-in (mock)', () => {
  it('gives a short session as the user that is audited and never refreshed', async () => {
    await expect(
      admin().supportSession('ten_01PILOT', { tenantUserId: 'tu_03', reason: 'x', minutes: 30 }),
    ).rejects.toMatchObject({ status: 400 });
    const s = await admin().supportSession('ten_01PILOT', {
      tenantUserId: 'tu_03',
      reason: 'Help with the Quick Pad',
      minutes: 15,
    });
    expect(Date.parse(s.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    useSessionStore.getState().signIn(s.accessToken);
    useSessionStore.getState().setLocation('loc_01MAIN');
    expect((await api.identity.me()).user.email).toBe('cashier@pilot.demo');
    await expect(api.auth.refresh()).rejects.toMatchObject({ status: 401 });
    const [latest] = await admin().audit({ tenantId: 'ten_01PILOT' });
    expect(latest).toMatchObject({ action: 'SUPPORT_SESSION', reason: 'Help with the Quick Pad' });

    const viewer = admin((await admin(null).login('viewer@rbp.demo', 'demo1234')).token);
    await expect(
      viewer.supportSession('ten_01PILOT', { tenantUserId: 'tu_03', reason: 'Look', minutes: 15 }),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('ADM-008/009 billing (mock)', () => {
  const T2 = 'ten_02GROCERY';

  it('lists plans and invoices; the seeded T002 invoice is overdue', async () => {
    expect((await admin().plans()).map((p) => p.name)).toEqual([
      'Starter',
      'Restaurant',
      'Enterprise',
    ]);
    const overdue = await admin().invoices({ status: 'OVERDUE' });
    expect(overdue.map((i) => i.tenantCode)).toEqual(['T002']);
    const summary = await admin().billingSummary();
    expect(summary).toMatchObject({ overdueAmount: 490_000, overdueTenants: 1, mrr: 2_980_000 });
    const support = admin((await admin(null).login('support@rbp.demo', 'demo1234')).token);
    await expect(support.invoices()).rejects.toMatchObject({ status: 403 });
  });

  it('suspends after the grace days and reactivates on payment', async () => {
    db.update((d) => {
      const inv = d.invoices.find((i) => i.tenantId === T2)!;
      inv.dueAt = new Date(Date.now() - 10 * 86_400_000).toISOString();
    });
    await admin().listTenants();
    const t = await admin().getTenant(T2);
    expect(t).toMatchObject({ status: 'SUSPENDED', suspendedReason: 'Unpaid invoice INV-0004' });

    const [inv] = await admin().invoices({ tenantId: T2 });
    const paid = await admin().payInvoice(inv!.id, {
      method: 'BANK_TRANSFER',
      reference: 'BOC-123',
      reactivate: true,
    });
    expect(paid.status).toBe('PAID');
    expect((await admin().getTenant(T2)).status).toBe('ACTIVE');
    await expect(admin().payInvoice(inv!.id, { method: 'CASH' })).rejects.toMatchObject({
      status: 409,
    });
  });

  it('assigns a plan, applying its features and limits, unless too small', async () => {
    await expect(
      admin().setSubscription('ten_01PILOT', {
        planId: 'plan_starter',
        graceDays: 7,
        autoSuspend: true,
      }),
    ).rejects.toMatchObject({ status: 409, details: { reason: 'PLAN_TOO_SMALL' } });
    const sub = await admin().setSubscription(T2, {
      planId: 'plan_restaurant',
      graceDays: 10,
      autoSuspend: false,
    });
    expect(sub).toMatchObject({ planName: 'Restaurant', custom: false, graceDays: 10 });
    const t = await admin().getTenant(T2);
    expect(t.features).toEqual(['POS_RESTAURANT', 'KOT', 'TABLE_MANAGEMENT', 'INVENTORY', 'HR']);
    expect(t.limits).toEqual({ locations: 2, devices: 6, users: 20 });
    await admin().setLimits(T2, { locations: 3, devices: 6, users: 20 });
    expect((await admin().subscription(T2))?.custom).toBe(true);
    const issued = await admin().issueInvoice(T2);
    expect(issued).toMatchObject({ amount: 990_000, status: 'DUE', number: 'INV-0005' });
    expect((await admin().voidInvoice(issued.id, 'Issued by mistake')).status).toBe('VOID');
  });
});

describe('ADM-002 plan on create (mock)', () => {
  it('starts a trial on a plan: no invoice until the trial ends, then active and invoiced', async () => {
    const r = await admin().createTenant({
      ...input({ status: 'TRIAL' }),
      features: ['POS_RETAIL', 'INVENTORY'],
      limits: { locations: 1, devices: 2, users: 5 },
      devices: [{ name: 'POS 1', type: 'POS_TERMINAL' }],
      subscription: {
        planId: 'plan_starter',
        trialDays: 10,
        graceDays: 7,
        autoSuspend: true,
        issueFirstInvoice: false,
      },
    });
    expect(r.subscription).toMatchObject({ planName: 'Starter', custom: false });
    expect(r.subscription?.firstInvoice).toBeUndefined();
    const id = r.tenant.id!;
    expect(await admin().invoices({ tenantId: id })).toHaveLength(0);
    expect(await admin().subscription(id)).toMatchObject({
      planName: 'Starter',
      autoSuspend: true,
    });

    db.update((d) => {
      d.tenantMeta[id]!.trialEndsAt = new Date(Date.now() - 1000).toISOString();
    });
    await admin().listTenants();
    expect((await admin().getTenant(id)).status).toBe('ACTIVE');
    const [inv] = await admin().invoices({ tenantId: id });
    expect(inv).toMatchObject({ amount: 490_000, status: 'DUE', planName: 'Starter' });
  });

  it('paid start invoices the first month now and flags custom features', async () => {
    const r = await admin().createTenant({
      ...input({ code: 'T050' }),
      owner: { email: 'paid@vinmeen.lk', name: 'Paid Owner', pin: '5678' },
      subscription: {
        planId: 'plan_restaurant',
        graceDays: 5,
        autoSuspend: false,
        issueFirstInvoice: true,
      },
    });
    expect(r.subscription).toMatchObject({ planName: 'Restaurant', custom: true });
    expect(r.subscription?.firstInvoice).toMatchObject({ amount: 990_000 });
    const [latest] = await admin().audit({ tenantId: r.tenant.id! });
    expect(latest?.action).toBe('INVOICE_ISSUED');
  });

  it('refuses an unknown plan and a trial without a length', async () => {
    await expect(
      admin().createTenant({
        ...input(),
        subscription: { planId: 'nope', graceDays: 7, autoSuspend: true, issueFirstInvoice: false },
      }),
    ).rejects.toMatchObject({
      details: { fieldErrors: { 'subscription.planId': expect.any(String) } },
    });
    await expect(
      admin().createTenant({
        ...input({ status: 'TRIAL' }),
        subscription: {
          planId: 'plan_starter',
          graceDays: 7,
          autoSuspend: true,
          issueFirstInvoice: false,
        },
      }),
    ).rejects.toMatchObject({
      details: { fieldErrors: { 'subscription.trialDays': expect.any(String) } },
    });
  });

  it('issues the monthly invoice when it is due', async () => {
    db.update((d) => {
      d.subscriptions.ten_01PILOT!.nextInvoiceAt = new Date(Date.now() - 1000).toISOString();
    });
    await admin().listTenants();
    const invs = await admin().invoices({ tenantId: 'ten_01PILOT' });
    expect(invs[0]).toMatchObject({ status: 'DUE', amount: 2_490_000 });
    expect(Date.parse((await admin().subscription('ten_01PILOT'))!.nextInvoiceAt)).toBeGreaterThan(
      Date.now(),
    );
  });
});
