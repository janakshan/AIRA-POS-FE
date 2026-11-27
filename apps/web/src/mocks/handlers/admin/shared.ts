import type {
  AdminAuditAction,
  AdminLimits,
  AdminPermission,
  AdminRole,
  AdminTenantHealth,
  AdminTenantUsage,
  Role,
  Tenant,
  TenantUser,
} from '@rbp/types';
import { adminCan, PERMISSIONS } from '@rbp/types';
import { newId } from '@rbp/utils';
import { HttpResponse } from 'msw';
import { MOCK_ADMIN_KEY } from '@/features/admin/lib/admin-key';
import { db, type MockDb } from '../../db';
import { MockHttpError } from '../../http';

/**
 * ADM-* platform admin (backend AdminController): `X-Admin-Key` instead of a user token.
 * Mock mode accepts MOCK_ADMIN_KEY (`demo-admin`, README).
 */

export interface AdminActor {
  id: string;
  name: string;
  email: string;
  role: AdminRole;
}

/** The legacy shared key (`X-Admin-Key: demo-admin`): a super admin without a name. */
const KEY_ACTOR: AdminActor = {
  id: 'key',
  name: 'Platform key',
  email: '',
  role: 'SUPER_ADMIN',
};

const ADMIN_TOKEN_PREFIX = 'adm.';

export function issueAdminToken(adminId: string): string {
  return `${ADMIN_TOKEN_PREFIX}${btoa(JSON.stringify({ a: adminId, iat: Date.now() }))}`;
}

function readAdminToken(token: string): string | null {
  if (!token.startsWith(ADMIN_TOKEN_PREFIX)) return null;
  try {
    return (JSON.parse(atob(token.slice(ADMIN_TOKEN_PREFIX.length))) as { a: string }).a;
  } catch {
    return null;
  }
}

/** Who is calling (admin session token or the platform key); 401 / 403 otherwise. */
export function requireAdmin(request: Request, permission: AdminPermission): AdminActor {
  const key = request.headers.get('X-Admin-Key');
  if (!key) throw new MockHttpError('UNAUTHENTICATED', 401, 'Admin key required');
  let actor: AdminActor | null = null;
  if (key === MOCK_ADMIN_KEY) actor = KEY_ACTOR;
  else {
    const id = readAdminToken(key);
    const admin = db.get().platformAdmins.find((a) => a.id === id);
    if (admin?.status === 'ACTIVE')
      actor = { id: admin.id, name: admin.name, email: admin.email, role: admin.role };
  }
  if (!actor) throw new MockHttpError('UNAUTHENTICATED', 401, 'Invalid admin key or session');
  if (!adminCan(actor.role, permission))
    throw new MockHttpError('FORBIDDEN', 403, `Your admin role can't do this (${permission})`, {
      permission,
    });
  return actor;
}

export const active = <T extends { tenantId: string; isActive?: boolean; status?: string }>(
  rows: T[],
  tenantId: string,
) => rows.filter((r) => r.tenantId === tenantId && r.isActive !== false && r.status !== 'INACTIVE');

export function usage(state: MockDb, tenantId: string) {
  return {
    locations: active(state.locations, tenantId).length,
    devices: active(state.devices, tenantId).length,
    users: active(state.tenantUsers, tenantId).length,
  };
}

const DAY = 86_400_000;

/** ADM usage: paid sales, sign-ins and the health they add up to (see AdminTenantHealth). */
export function tenantUsage(state: MockDb, t: Tenant, days = 30): AdminTenantUsage {
  const now = Date.now();
  // Whole UTC days, today included, so every sale lands in one of the per-day bars.
  const since = Date.parse(new Date(now - (days - 1) * DAY).toISOString().slice(0, 10));
  const paid = state.orders.filter(
    (o) =>
      o.tenantId === t.id && o.status === 'PAID' && Date.parse(o.paidAt ?? o.createdAt) >= since,
  );
  const perDay = new Map<string, { count: number; value: number }>();
  for (let i = days - 1; i >= 0; i--)
    perDay.set(new Date(now - i * DAY).toISOString().slice(0, 10), { count: 0, value: 0 });
  for (const o of paid) {
    const day = perDay.get((o.paidAt ?? o.createdAt).slice(0, 10));
    if (day) {
      day.count += 1;
      day.value += o.totals.total.amount;
    }
  }
  const lastSaleAt = state.orders
    .filter((o) => o.tenantId === t.id && o.status === 'PAID')
    .map((o) => o.paidAt ?? o.createdAt)
    .sort()
    .at(-1);
  const members = state.tenantUsers.filter((tu) => tu.tenantId === t.id);
  const logins = members.map((tu) => state.lastLoginAt?.[tu.id]).filter((x): x is string => !!x);
  const lastLoginAt = logins.sort().at(-1);
  const lastActivityAt = [lastSaleAt, lastLoginAt]
    .filter((x): x is string => !!x)
    .sort()
    .at(-1);
  const createdAt = state.tenantMeta[t.id]?.createdAt;
  const idle = lastActivityAt ? (now - Date.parse(lastActivityAt)) / DAY : Infinity;
  const health: AdminTenantHealth =
    createdAt && now - Date.parse(createdAt) < 7 * DAY
      ? 'NEW'
      : idle <= 3
        ? 'ACTIVE'
        : idle <= 14
          ? 'QUIET'
          : 'INACTIVE';
  return {
    days,
    currency: t.currency,
    salesCount: paid.length,
    salesValue: paid.reduce((n, o) => n + o.totals.total.amount, 0),
    perDay: [...perDay].map(([date, v]) => ({ date, ...v })),
    activeUsers7d: logins.filter((x) => now - Date.parse(x) <= 7 * DAY).length,
    health,
    ...(lastSaleAt ? { lastSaleAt } : {}),
    ...(lastLoginAt ? { lastLoginAt } : {}),
    ...(lastActivityAt ? { lastActivityAt } : {}),
  };
}

export function tenantRow(state: MockDb, t: Tenant) {
  const meta = state.tenantMeta[t.id];
  const use = tenantUsage(state, t);
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    status: t.status,
    features: state.features[t.id] ?? [],
    limits: state.limits[t.id] ?? {},
    _count: {
      locations: state.locations.filter((l) => l.tenantId === t.id).length,
      users: state.tenantUsers.filter((u) => u.tenantId === t.id).length,
      devices: state.devices.filter((d) => d.tenantId === t.id).length,
    },
    ...(meta?.createdAt ? { createdAt: meta.createdAt } : {}),
    health: use.health,
    sales30d: { count: use.salesCount, value: use.salesValue, currency: use.currency },
    ...(use.lastActivityAt ? { lastActivityAt: use.lastActivityAt } : {}),
    ...(t.status === 'TRIAL' && meta?.trialEndsAt ? { trialEndsAt: meta.trialEndsAt } : {}),
    ...(t.status === 'SUSPENDED' && meta?.suspendedReason
      ? { suspendedReason: meta.suspendedReason }
      : {}),
  };
}

export function ownerOf(state: MockDb, tenantId: string): TenantUser | undefined {
  const ownerRoles = new Set(
    state.roles.filter((r) => r.tenantId === tenantId && r.code === 'OWNER').map((r) => r.id),
  );
  return state.tenantUsers.find(
    (tu) => tu.tenantId === tenantId && tu.roleIds.some((r) => ownerRoles.has(r)),
  );
}

export function tenantDetail(state: MockDb, t: Tenant) {
  const owner = ownerOf(state, t.id);
  return {
    ...tenantRow(state, t),
    logoText: t.branding.logoText,
    ...(t.tagline ? { tagline: t.tagline } : {}),
    ...(t.phone ? { phone: t.phone } : {}),
    ...(t.taxRegNo ? { taxRegNo: t.taxRegNo } : {}),
    currency: t.currency,
    timezone: t.timezone,
    languages: t.languages,
    defaultLanguage: t.defaultLanguage,
    usage: usage(state, t.id),
    locations: state.locations
      .filter((l) => l.tenantId === t.id)
      .map(({ id, code, name, type, address, isActive }) => ({
        id,
        code,
        name,
        type,
        address,
        isActive,
      })),
    users: state.tenantUsers
      .filter((tu) => tu.tenantId === t.id)
      .map((tu) => {
        const user = state.users.find((u) => u.id === tu.userId);
        const role = state.roles.find((r) => tu.roleIds.includes(r.id));
        const lastLoginAt = state.lastLoginAt?.[tu.id];
        return {
          id: tu.id,
          name: user?.displayName ?? '',
          email: user?.email ?? '',
          ...(role ? { roleId: role.id } : {}),
          roleName: role?.name ?? '',
          isOwner: tu.id === owner?.id,
          status: tu.status,
          locationIds: tu.locationIds,
          ...(lastLoginAt ? { lastLoginAt } : {}),
        };
      }),
    devices: state.devices
      .filter((d) => d.tenantId === t.id)
      .map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type,
        locationId: d.locationId,
        locationName: state.locations.find((l) => l.id === d.locationId)?.name ?? '',
        isActive: d.isActive,
        paired: state.deviceActivation[d.id]?.paired ?? false,
        ...(state.deviceLastSeen?.[d.id] ? { lastSeenAt: state.deviceLastSeen[d.id] } : {}),
        ...(state.deviceBlocked?.[d.id] ? { blocked: true } : {}),
        ...(pinLockOf(state, t.id, d.id) ? { pinLockedUntil: pinLockOf(state, t.id, d.id) } : {}),
      })),
    roles: state.roles
      .filter((r) => r.tenantId === t.id)
      .map(({ id, code, name }) => ({ id, code, name })),
  };
}

/** PIN lockout key used by POST /verify (identity.ts): per tenant and device. */
export const pinLockKey = (tenantId: string, deviceId: string) => `${tenantId}:${deviceId}`;

function pinLockOf(state: MockDb, tenantId: string, deviceId: string): string | undefined {
  const until = state.pinLocks?.[pinLockKey(tenantId, deviceId)];
  return until && until > new Date().toISOString() ? until : undefined;
}

export function tenantOr404(id: string): Tenant {
  const t = db.get().tenants.find((x) => x.id === id);
  if (!t) throw new MockHttpError('TENANT_NOT_FOUND', 404, 'Tenant not found');
  return t;
}

export function audit(
  d: MockDb,
  by: AdminActor,
  t: Pick<Tenant, 'id' | 'code' | 'name'>,
  action: AdminAuditAction,
  summary: string,
  extra: { before?: unknown; after?: unknown; reason?: string | undefined } = {},
) {
  d.platformAudit.push({
    id: newId('pae'),
    at: new Date().toISOString(),
    tenantId: t.id,
    tenantCode: t.code,
    tenantName: t.name,
    action,
    summary,
    actor: by.name,
    ...(extra.before !== undefined ? { before: extra.before } : {}),
    ...(extra.after !== undefined ? { after: extra.after } : {}),
    ...(extra.reason ? { reason: extra.reason } : {}),
  });
}

/** Adding one more would pass the plan limit: 409 LIMIT_REACHED. */
export function checkLimit(state: MockDb, t: Tenant, key: keyof AdminLimits) {
  const max = state.limits[t.id]?.[key];
  if (max !== undefined && usage(state, t.id)[key] >= max)
    throw new MockHttpError('CONFLICT', 409, `${t.name} already uses all ${max} ${key}`, {
      reason: 'LIMIT_REACHED',
      limit: key,
      max,
    });
}

export const json = (body: unknown, status = 200) => HttpResponse.json(body as object, { status });

export function nextTenantCode(state: MockDb): string {
  const max = Math.max(0, ...state.tenants.map((t) => Number(/^T(\d+)$/.exec(t.code)?.[1] ?? 0)));
  return `T${String(max + 1).padStart(3, '0')}`;
}

export const activationCode = () => String(Math.floor(Math.random() * 900_000) + 100_000);
export const generatedPassword = () => `rbp-${Math.random().toString(36).slice(2, 10)}`;

/** Built-in roles the server creates: copied from the pilot tenant's role definitions. */
export const BUILT_IN = ['OWNER', 'MANAGER', 'CASHIER', 'WAITER', 'KITCHEN'];

export function builtInRoles(state: MockDb, tenantId: Tenant['id'], code: string): Role[] {
  return BUILT_IN.map((roleCode) => {
    const template = state.roles.find((r) => r.tenantId === 'ten_01PILOT' && r.code === roleCode);
    return {
      id: `rol_${code}_${roleCode}` as Role['id'],
      tenantId,
      code: roleCode,
      name: template?.name ?? roleCode,
      permissions: roleCode === 'OWNER' ? [...PERMISSIONS] : [...(template?.permissions ?? [])],
      ...(roleCode === 'OWNER' ? { locked: true } : {}),
    };
  });
}
