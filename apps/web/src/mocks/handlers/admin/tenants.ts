import type {
  AdminCredential,
  AdminDeviceInput,
  AdminLimits,
  AdminLocationInput,
  AdminNewDevice,
  AdminTenantStatusChange,
  CreateTenantInput,
  Device,
  Employee,
  Location,
  PaymentMethodSetting,
  Tenant,
  TenantUser,
  User,
} from '@rbp/types';
import { newId } from '@rbp/utils';
import {
  adminDeviceSchema,
  createTenantSchema,
  tenantFeaturesSchema,
  tenantLimitsSchema,
  tenantLocationSchema,
  tenantStatusChangeSchema,
} from '@rbp/validation';
import { http, HttpResponse } from 'msw';
import { db, type MockDb } from '../../db';
import { API, handle, MockHttpError, parseBody } from '../../http';
import { fieldConflict } from '../settings';

import {
  type AdminActor,
  activationCode,
  audit,
  builtInRoles,
  checkLimit,
  generatedPassword,
  json,
  nextTenantCode,
  ownerOf,
  requireAdmin,
  tenantDetail,
  tenantOr404,
  tenantRow,
  tenantUsage,
  usage,
} from './shared';
import { issueInvoice, runBilling } from './billing';

const DAY = 86_400_000;

function createTenant(by: AdminActor, state: MockDb, input: CreateTenantInput, dryRun: boolean) {
  const code = input.business.code ?? nextTenantCode(state);
  if (state.tenants.some((t) => t.code === code))
    throw fieldConflict(`Tenant code ${code} is already used`, {
      'business.code': `${code} is already used`,
    });

  const existingUser = state.users.find(
    (u) => u.email.toLowerCase() === input.owner.email.toLowerCase(),
  );
  const password = existingUser ? undefined : (input.owner.password ?? generatedPassword());

  const tenantId = newId('ten') as Tenant['id'];
  const locationId = newId('loc') as Location['id'];
  const devices = (input.devices ?? []).map((d) => ({
    id: newId('dev') as Device['id'],
    name: d.name,
    type: d.type,
    activationCode: activationCode(),
  }));
  // ADM-002: plan and billing from day one.
  const sub = input.subscription;
  const plan = sub ? state.plans.find((p) => p.id === sub.planId && p.isActive) : undefined;
  if (sub && !plan)
    throw new MockHttpError('VALIDATION_FAILED', 400, 'Unknown plan', {
      fieldErrors: { 'subscription.planId': 'Pick one of the plans on sale' },
    });
  const now = Date.now();
  const trialDays = input.business.status === 'TRIAL' ? (sub?.trialDays ?? 14) : 0;
  const trialEndsAt = trialDays ? new Date(now + trialDays * DAY).toISOString() : undefined;
  const custom =
    !!plan &&
    (plan.features.length !== input.features.length ||
      plan.features.some((f) => !(input.features as string[]).includes(f)) ||
      (['locations', 'devices', 'users'] as const).some((k) => plan.limits[k] !== input.limits[k]));
  // Trial: first invoice when it ends. Paid start: now (issued below) or after the first month.
  const nextInvoiceAt = trialEndsAt ?? new Date(now + 30 * DAY).toISOString();
  const subscription = plan
    ? {
        planName: plan.name,
        priceMonthly: plan.priceMonthly,
        currency: plan.currency,
        nextInvoiceAt,
        custom,
        ...(trialEndsAt ? { trialEndsAt } : {}),
      }
    : undefined;

  const result = {
    dryRun,
    tenant: { ...(dryRun ? {} : { id: tenantId }), code, name: input.business.name },
    location: {
      ...(dryRun ? {} : { id: locationId }),
      code: input.location.code,
      name: input.location.name,
    },
    owner: {
      email: input.owner.email,
      name: input.owner.name,
      existingLogin: !!existingUser,
      ...(!dryRun && password && !input.owner.password ? { generatedPassword: password } : {}),
    },
    devices: dryRun ? devices.map(({ name, type }) => ({ name, type })) : devices,
    ...(subscription ? { subscription } : {}),
  } as {
    dryRun: boolean;
    subscription?: typeof subscription & {
      firstInvoice?: { number: string; amount: number; dueAt: string };
    };
  } & Record<string, unknown>;
  if (dryRun) return result;

  db.update((d) => {
    const b = input.business;
    d.tenants.push({
      id: tenantId,
      code,
      name: b.name,
      status: b.status,
      currency: b.currency,
      defaultLanguage: b.defaultLanguage,
      timezone: b.timezone,
      branding: { logoText: b.logoText },
      languages: b.languages,
      sharedTables: b.sharedTables,
      ...(b.tagline ? { tagline: b.tagline } : {}),
      ...(b.phone ? { phone: b.phone } : {}),
      ...(b.taxRegNo ? { taxRegNo: b.taxRegNo } : {}),
    });
    d.features[tenantId] = [...input.features];
    d.limits[tenantId] = { ...input.limits };
    d.tenantMeta[tenantId] = {
      createdAt: new Date(now).toISOString(),
      ...(trialEndsAt ? { trialEndsAt } : {}),
    };
    audit(d, by, { id: tenantId, code, name: b.name }, 'TENANT_CREATED', `Created ${b.name}`, {
      after: { features: input.features, limits: input.limits, status: b.status },
    });
    d.locations.push({
      id: locationId,
      tenantId,
      code: input.location.code,
      name: input.location.name,
      type: input.location.type,
      address: input.location.address ?? '',
      isActive: true,
    });
    d.posSettings.push({
      locationId,
      serviceChargeBps: input.location.serviceChargeBps,
      taxRateBps: input.location.taxRateBps,
      taxLabel: input.location.taxLabel,
      maxDiscountBps: 5000,
      returnWindowDays: 30,
      receiptFooter: input.location.receiptFooter,
      receiptPrinter: 'Receipt Printer',
    });
    d.chargeTypes[locationId] = [
      { code: 'OTHER', name: 'Other charge', mode: 'FIXED', defaultValue: null, automatic: false },
    ];
    const roles = builtInRoles(d, tenantId, code);
    d.roles.push(...roles);
    d.reasons[tenantId] = structuredClone(d.reasons.ten_01PILOT ?? []);
    d.paymentMethods[tenantId] = (['CASH', 'CARD', 'BANK_TRANSFER', 'CREDIT'] as const).map(
      (method): PaymentMethodSetting => ({ method, enabled: true }),
    );

    let userId = existingUser?.id;
    if (!userId) {
      userId = newId('usr') as User['id'];
      d.users.push({
        id: userId,
        email: input.owner.email,
        displayName: input.owner.name,
        password: password!,
      });
    }
    const employeeId = newId('emp') as Employee['id'];
    d.employees.push({
      id: employeeId,
      tenantId,
      code: 'E001',
      fullName: input.owner.name,
      jobTitle: 'Owner',
      pin: input.owner.pin,
      locationIds: [locationId],
      isActive: true,
    });
    d.tenantUsers.push({
      id: newId('tu') as TenantUser['id'],
      tenantId,
      userId,
      roleIds: [roles[0]!.id],
      locationIds: [],
      employeeId,
      status: 'ACTIVE',
    });
    for (const dev of devices) {
      d.devices.push({
        id: dev.id,
        tenantId,
        locationId,
        name: dev.name,
        type: dev.type,
        isActive: true,
      });
      d.deviceActivation[dev.id] = { code: dev.activationCode, paired: false };
    }
    for (const group of input.tables ?? [])
      for (const name of group.names)
        d.restaurantTables.push({
          id: newId('tbl'),
          tenantId,
          locationId,
          name,
          area: group.area,
          seats: group.seats,
        });
  });
  if (plan && sub)
    db.update((d) => {
      const t = d.tenants.find((x) => x.id === tenantId)!;
      d.subscriptions[tenantId] = {
        planId: plan.id,
        graceDays: sub.graceDays,
        autoSuspend: sub.autoSuspend,
        nextInvoiceAt,
        custom,
      };
      audit(
        d,
        by,
        t,
        'PLAN_ASSIGNED',
        `Plan ${plan.name} assigned${trialEndsAt ? ` (trial until ${trialEndsAt.slice(0, 10)})` : ''}${custom ? ', custom features or limits' : ''}`,
        { after: sub },
      );
      if (sub.issueFirstInvoice && !trialEndsAt) {
        const inv = issueInvoice(d, by, t);
        result.subscription = {
          ...result.subscription!,
          nextInvoiceAt: d.subscriptions[tenantId]!.nextInvoiceAt,
          firstInvoice: { number: inv.number, amount: inv.amount, dueAt: inv.dueAt },
        };
      }
    });
  return result;
}

export const adminTenantHandlers = [
  http.get(
    `${API}/admin/tenants`,
    handle(({ request }) => {
      requireAdmin(request, 'tenants.view');
      runBilling();
      const state = db.get();
      return HttpResponse.json(state.tenants.map((t) => tenantRow(state, t)));
    }),
  ),

  http.post(
    `${API}/admin/tenants`,
    handle(async ({ request }) => {
      const by = requireAdmin(request, 'tenants.create');
      const dryRun = new URL(request.url).searchParams.get('dryRun') === 'true';
      const input = (await parseBody(request, createTenantSchema)) as CreateTenantInput;
      return HttpResponse.json(createTenant(by, db.get(), input, dryRun), { status: 201 });
    }),
  ),

  http.get(
    `${API}/admin/tenants/:id`,
    handle(({ request, params }) => {
      requireAdmin(request, 'tenants.view');
      return json(tenantDetail(db.get(), tenantOr404(String(params.id))));
    }),
  ),

  http.get(
    `${API}/admin/tenants/:id/usage`,
    handle(({ request, params }) => {
      requireAdmin(request, 'tenants.view');
      const days = Math.min(
        Math.max(Number(new URL(request.url).searchParams.get('days')) || 30, 1),
        90,
      );
      return json(tenantUsage(db.get(), tenantOr404(String(params.id)), days));
    }),
  ),

  http.patch(
    `${API}/admin/tenants/:id/status`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'tenants.status');
      const t = tenantOr404(String(params.id));
      const change = (await parseBody(
        request,
        tenantStatusChangeSchema,
      )) as AdminTenantStatusChange;
      const before = { status: t.status, ...db.get().tenantMeta[t.id] };
      if (change.status === t.status && change.status !== 'TRIAL')
        throw new MockHttpError('CONFLICT', 409, `${t.name} is already ${t.status.toLowerCase()}`);
      db.update((d) => {
        const tenant = d.tenants.find((x) => x.id === t.id)!;
        const meta = (d.tenantMeta[t.id] ??= { createdAt: new Date().toISOString() });
        tenant.status = change.status;
        if (change.status === 'SUSPENDED') meta.suspendedReason = change.reason;
        else delete meta.suspendedReason;
        if (change.status === 'TRIAL') meta.trialEndsAt = change.trialEndsAt;
        else delete meta.trialEndsAt;
        const summary =
          change.status === 'SUSPENDED'
            ? `Suspended ${t.name}`
            : change.status === 'TRIAL'
              ? before.status === 'TRIAL'
                ? `Trial extended to ${change.trialEndsAt?.slice(0, 10)}`
                : `Moved ${t.name} to trial until ${change.trialEndsAt?.slice(0, 10)}`
              : before.status === 'SUSPENDED'
                ? `Reactivated ${t.name}`
                : `Activated ${t.name} (trial converted)`;
        audit(d, by, t, 'STATUS_CHANGED', summary, {
          before,
          after: { status: change.status, trialEndsAt: change.trialEndsAt },
          reason: change.reason,
        });
      });
      return json(tenantDetail(db.get(), tenantOr404(t.id)));
    }),
  ),

  http.put(
    `${API}/admin/tenants/:id/features`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'tenants.plan');
      const t = tenantOr404(String(params.id));
      const { features } = await parseBody(request, tenantFeaturesSchema);
      const before = db.get().features[t.id] ?? [];
      // Admin can't see features the create enum lacks; keep those the tenant already has.
      const kept = before.filter((f) => f === 'ATTENDANCE' || f === 'ADVANCED_REPORTING');
      const next = [...new Set([...features, ...kept])] as typeof before;
      const added = next.filter((f) => !before.includes(f));
      const removed = before.filter((f) => !next.includes(f));
      if (added.length || removed.length)
        db.update((d) => {
          d.features[t.id] = next;
          if (d.subscriptions?.[t.id]) d.subscriptions[t.id]!.custom = true;
          audit(
            d,
            by,
            t,
            'FEATURES_CHANGED',
            [
              added.length && `Added ${added.join(', ')}`,
              removed.length && `Removed ${removed.join(', ')}`,
            ]
              .filter(Boolean)
              .join('; '),
            { before, after: next },
          );
        });
      return json(tenantDetail(db.get(), t));
    }),
  ),

  http.put(
    `${API}/admin/tenants/:id/limits`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'tenants.plan');
      const t = tenantOr404(String(params.id));
      const limits = await parseBody(request, tenantLimitsSchema);
      const inUse = usage(db.get(), t.id);
      const below = (Object.keys(limits) as (keyof AdminLimits)[]).filter(
        (k) => limits[k] < inUse[k],
      );
      if (below.length)
        throw fieldConflict(
          'A limit is below what the tenant already uses',
          Object.fromEntries(
            below.map((k) => [`limits.${k}`, `${t.name} already uses ${inUse[k]} ${k}`]),
          ),
        );
      const before = { ...db.get().limits[t.id] };
      db.update((d) => {
        d.limits[t.id] = { ...limits };
        if (d.subscriptions?.[t.id]) d.subscriptions[t.id]!.custom = true;
        audit(
          d,
          by,
          t,
          'LIMITS_CHANGED',
          `Limits: ${limits.locations} locations, ${limits.devices} devices, ${limits.users} users`,
          { before, after: limits },
        );
      });
      return json(tenantDetail(db.get(), t));
    }),
  ),

  http.post(
    `${API}/admin/tenants/:id/owner/reset-password`,
    handle(({ request, params }) => {
      const by = requireAdmin(request, 'users.manage');
      const t = tenantOr404(String(params.id));
      const owner = ownerOf(db.get(), t.id);
      const user = db.get().users.find((u) => u.id === owner?.userId);
      if (!owner || !user)
        throw new MockHttpError('NOT_FOUND', 404, `${t.name} has no owner login`);
      const password = generatedPassword();
      db.update((d) => {
        d.users.find((u) => u.id === user.id)!.password = password;
        audit(d, by, t, 'OWNER_PASSWORD_RESET', `Reset the password of ${user.email}`);
      });
      return json({ email: user.email, password } satisfies AdminCredential);
    }),
  ),

  http.post(
    `${API}/admin/tenants/:id/devices/:deviceId/code`,
    handle(({ request, params }) => {
      const by = requireAdmin(request, 'devices.manage');
      const t = tenantOr404(String(params.id));
      const device = db.get().devices.find((x) => x.id === params.deviceId && x.tenantId === t.id);
      if (!device) throw new MockHttpError('NOT_FOUND', 404, 'Device not found');
      const code = activationCode();
      db.update((d) => {
        d.deviceActivation[device.id] = { code, paired: false };
        audit(d, by, t, 'DEVICE_CODE_REISSUED', `New activation code for ${device.name}`);
      });
      return json({
        id: device.id,
        name: device.name,
        type: device.type,
        locationId: device.locationId,
        activationCode: code,
      } satisfies AdminNewDevice);
    }),
  ),

  http.post(
    `${API}/admin/tenants/:id/locations`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'tenants.edit');
      const t = tenantOr404(String(params.id));
      const body = (await parseBody(request, tenantLocationSchema)) as AdminLocationInput;
      const state = db.get();
      if (state.locations.some((l) => l.tenantId === t.id && l.code === body.code))
        throw fieldConflict(`Location code ${body.code} is already used`, {
          code: `${body.code} is already used`,
        });
      checkLimit(state, t, 'locations');
      const locationId = newId('loc') as Location['id'];
      db.update((d) => {
        d.locations.push({
          id: locationId,
          tenantId: t.id,
          code: body.code,
          name: body.name,
          type: body.type,
          address: body.address ?? '',
          isActive: true,
        });
        d.posSettings.push({
          locationId,
          serviceChargeBps: body.serviceChargeBps,
          taxRateBps: body.taxRateBps,
          taxLabel: body.taxLabel,
          maxDiscountBps: 5000,
          returnWindowDays: 30,
          receiptFooter: body.receiptFooter,
          receiptPrinter: 'Receipt Printer',
        });
        d.chargeTypes[locationId] = [
          {
            code: 'OTHER',
            name: 'Other charge',
            mode: 'FIXED',
            defaultValue: null,
            automatic: false,
          },
        ];
        // The owner works everywhere: give their PIN the new location too.
        const owner = ownerOf(d, t.id);
        const emp = d.employees.find((e) => e.id === owner?.employeeId);
        if (emp && !emp.locationIds.includes(locationId)) emp.locationIds.push(locationId);
        audit(d, by, t, 'LOCATION_ADDED', `Added location ${body.name} (${body.code})`, {
          after: { code: body.code, name: body.name, type: body.type },
        });
      });
      return json(tenantDetail(db.get(), t), 201);
    }),
  ),

  http.post(
    `${API}/admin/tenants/:id/devices`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'devices.manage');
      const t = tenantOr404(String(params.id));
      const body = (await parseBody(request, adminDeviceSchema)) as AdminDeviceInput;
      const state = db.get();
      const location = state.locations.find((l) => l.id === body.locationId && l.tenantId === t.id);
      if (!location)
        throw new MockHttpError('VALIDATION_FAILED', 400, 'Unknown location', {
          fieldErrors: { locationId: "Pick one of this tenant's locations" },
        });
      checkLimit(state, t, 'devices');
      const device = {
        id: newId('dev') as Device['id'],
        name: body.name,
        type: body.type,
        locationId: location.id,
        activationCode: activationCode(),
      };
      db.update((d) => {
        d.devices.push({
          id: device.id,
          tenantId: t.id,
          locationId: location.id,
          name: device.name,
          type: device.type,
          isActive: true,
        });
        d.deviceActivation[device.id] = { code: device.activationCode, paired: false };
        audit(d, by, t, 'DEVICE_ADDED', `Added device ${device.name} at ${location.name}`);
      });
      return json(device satisfies AdminNewDevice, 201);
    }),
  ),

  http.get(
    `${API}/admin/audit`,
    handle(({ request }) => {
      requireAdmin(request, 'tenants.view');
      const url = new URL(request.url);
      const tenantId = url.searchParams.get('tenantId');
      const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200);
      return json(
        db
          .get()
          .platformAudit.filter((e) => !tenantId || e.tenantId === tenantId)
          .slice()
          .reverse()
          .slice(0, limit),
      );
    }),
  ),
];
