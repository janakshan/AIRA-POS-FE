import type {
  AdminAuditAction,
  AdminAuditEvent,
  AdminCredential,
  AdminDeviceInput,
  AdminLimits,
  AdminLocationInput,
  AdminNewDevice,
  AdminTenantDetail,
  AdminTenantRow,
  AdminTenantStatusChange,
  AdminBillingSummary,
  AdminInvoice,
  AdminInvoiceStatus,
  AdminPaymentInput,
  AdminPlan,
  AdminPlanInput,
  AdminSubscription,
  AdminSubscriptionInput,
  AdminSupportSession,
  AdminSupportSessionInput,
  AdminTenantHealth,
  AdminTenantUsage,
  AdminBusinessPatch,
  AdminDevicePatch,
  AdminLocationPatch,
  AdminUserInput,
  AdminUserPatch,
  AdminUserSecret,
  Announcement,
  AnnouncementInput,
  AdminInviteInput,
  AdminSession,
  PlatformAdmin,
  CreateTenantInput,
  CreateTenantResult,
} from '@rbp/types';
import type { ApiClient } from './client';
import { API_PREFIX } from './endpoints';
import { withNormalizedErrors } from './real/errors';
import { compact } from './real/http';

/**
 * Platform admin API (ADM-*): `X-Admin-Key` instead of a user token. The backend publishes no
 * response schema for these endpoints, so the mappers below read the common field spellings
 * and keep the rest in `raw`.
 */
export const ADMIN_TENANTS_PATH = `${API_PREFIX}/admin/tenants`;
export const ADMIN_KEY_HEADER = 'X-Admin-Key';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const countOf = (row: Obj, key: string): number | undefined =>
  num(row[`${key}Count`]) ??
  num(obj(row._count)[key]) ??
  (Array.isArray(row[key]) ? (row[key] as unknown[]).length : undefined);

/** Features arrive as codes or as `{ featureCode | code, enabled }` rows. */
function featureList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((f) => {
    if (typeof f === 'string') return [f];
    const o = obj(f);
    if (o.enabled === false || o.isEnabled === false) return [];
    const code = str(o.featureCode) ?? str(o.code) ?? str(o.feature);
    return code ? [code] : [];
  });
}

/** Limits arrive as `{ locations, … }` or as `[{ limitCode | code, value | limit }]`. */
function limitMap(v: unknown): AdminTenantRow['limits'] {
  const out: AdminTenantRow['limits'] = {};
  const set = (key: string | undefined, value: number | undefined) => {
    const k = key?.toLowerCase().replace(/^max_?/, '');
    if (value !== undefined && (k === 'locations' || k === 'devices' || k === 'users'))
      out[k] = value;
  };
  if (Array.isArray(v))
    for (const l of v) {
      const o = obj(l);
      set(
        str(o.limitCode) ?? str(o.code) ?? str(o.key),
        num(o.value) ?? num(o.limit) ?? num(o.max),
      );
    }
  else for (const [k, value] of Object.entries(obj(v))) set(k, num(value));
  return out;
}

export function toAdminTenantRow(value: unknown): AdminTenantRow {
  const row = obj(value);
  const createdAt = str(row.createdAt);
  const locationCount = countOf(row, 'locations');
  const userCount = countOf(row, 'users') ?? countOf(row, 'tenantUsers');
  const deviceCount = countOf(row, 'devices');
  return {
    id: str(row.id) ?? '',
    code: str(row.code) ?? '',
    name: str(row.name) ?? '',
    status: str(row.status) ?? 'ACTIVE',
    features: featureList(row.features),
    limits: limitMap(row.limits),
    ...(locationCount !== undefined ? { locationCount } : {}),
    ...(userCount !== undefined ? { userCount } : {}),
    ...(deviceCount !== undefined ? { deviceCount } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(str(row.trialEndsAt) ? { trialEndsAt: str(row.trialEndsAt) } : {}),
    ...(str(row.suspendedReason) ? { suspendedReason: str(row.suspendedReason) } : {}),
    ...(str(row.lastActivityAt) ? { lastActivityAt: str(row.lastActivityAt) } : {}),
    ...(str(row.health) ? { health: str(row.health) as AdminTenantHealth } : {}),
    ...(row.sales30d && typeof row.sales30d === 'object'
      ? {
          sales30d: {
            count: num(obj(row.sales30d).count) ?? 0,
            value: num(obj(row.sales30d).value) ?? 0,
            currency: str(obj(row.sales30d).currency) ?? 'LKR',
          },
        }
      : {}),
  };
}

const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

/** GET /admin/tenants/:id. The contract is the frontend's (mock) until the backend adds it. */
export function toAdminTenantDetail(value: unknown): AdminTenantDetail {
  const row = obj(value);
  // The server nests the business details under `business`; older answers had them flat.
  const business = obj(row.business);
  const usage = limitMap(row.usage);
  const field = (key: string) => str(row[key]) ?? str(business[key]);
  const optional = (key: string) => (field(key) ? { [key]: field(key) } : {});
  return {
    ...toAdminTenantRow(value),
    ...optional('logoText'),
    ...optional('tagline'),
    ...optional('phone'),
    ...optional('taxRegNo'),
    ...optional('currency'),
    ...optional('timezone'),
    ...optional('defaultLanguage'),
    ...(Array.isArray(row.languages ?? business.languages)
      ? {
          languages: ((row.languages ?? business.languages) as unknown[]).filter(
            (l): l is string => typeof l === 'string',
          ),
        }
      : {}),
    ...(typeof (row.allowOldUploads ?? business.allowOldUploads) === 'boolean'
      ? { allowOldUploads: (row.allowOldUploads ?? business.allowOldUploads) as boolean }
      : {}),
    usage,
    locations: list(row.locations).map((l) => ({
      id: str(l.id) ?? '',
      code: str(l.code) ?? '',
      name: str(l.name) ?? '',
      type: str(l.type) ?? '',
      address: str(l.address) ?? '',
      isActive: bool(l.isActive, true),
    })),
    users: list(row.users).map((u) => ({
      id: str(u.id) ?? '',
      name: str(u.name) ?? str(u.displayName) ?? '',
      email: str(u.email) ?? '',
      ...(str(u.roleId) ? { roleId: str(u.roleId) } : {}),
      roleName: str(u.roleName) ?? str(u.role) ?? '',
      isOwner: bool(u.isOwner, false),
      status: str(u.status) ?? 'ACTIVE',
      locationIds: Array.isArray(u.locationIds)
        ? u.locationIds.filter((x): x is string => typeof x === 'string')
        : [],
      ...(str(u.lastLoginAt) ? { lastLoginAt: str(u.lastLoginAt) } : {}),
    })),
    roles: list(row.roles).map((r) => ({
      id: str(r.id) ?? '',
      code: str(r.code) ?? '',
      name: str(r.name) ?? '',
    })),
    devices: list(row.devices).map((d) => ({
      id: str(d.id) ?? '',
      name: str(d.name) ?? '',
      type: str(d.type) ?? '',
      locationId: str(d.locationId) ?? '',
      locationName: str(d.locationName) ?? '',
      isActive: bool(d.isActive, true),
      paired: bool(d.paired, false),
      ...(str(d.lastSeenAt) ? { lastSeenAt: str(d.lastSeenAt) } : {}),
      ...(d.blocked === true ? { blocked: true } : {}),
      ...(str(d.pinLockedUntil) ? { pinLockedUntil: str(d.pinLockedUntil) } : {}),
    })),
  };
}

/** Real mode without GET /admin/tenants/:id: what the list row already says. */
export function detailFromRow(row: AdminTenantRow): AdminTenantDetail {
  return {
    ...row,
    partial: true,
    usage: {
      ...(row.locationCount !== undefined ? { locations: row.locationCount } : {}),
      ...(row.deviceCount !== undefined ? { devices: row.deviceCount } : {}),
      ...(row.userCount !== undefined ? { users: row.userCount } : {}),
    },
    locations: [],
    users: [],
    devices: [],
  };
}

function toAuditEvent(value: unknown): AdminAuditEvent {
  const e = obj(value);
  return {
    id: str(e.id) ?? '',
    at: str(e.at) ?? str(e.createdAt) ?? '',
    tenantId: str(e.tenantId) ?? '',
    tenantCode: str(e.tenantCode) ?? '',
    tenantName: str(e.tenantName) ?? '',
    action: (str(e.action) ?? 'STATUS_CHANGED') as AdminAuditAction,
    summary: str(e.summary) ?? '',
    actor: str(e.actor) ?? 'Platform admin',
    ...(e.before !== undefined ? { before: e.before } : {}),
    ...(e.after !== undefined ? { after: e.after } : {}),
    ...(str(e.reason) ? { reason: str(e.reason) } : {}),
  };
}

function toNewDevice(value: unknown): AdminNewDevice {
  const d = obj(value);
  const locationId = str(d.locationId);
  return {
    id: str(d.id) ?? '',
    name: str(d.name) ?? '',
    type: str(d.type) ?? '',
    activationCode: str(d.activationCode) ?? str(d.code) ?? '',
    ...(locationId ? { locationId } : {}),
  };
}

export function toCreateTenantResult(
  value: unknown,
  input: CreateTenantInput,
  dryRun: boolean,
): CreateTenantResult {
  const res = obj(value);
  const tenant = obj(res.tenant);
  const location = obj(res.location);
  const owner = obj(res.owner);
  const generatedPassword =
    str(owner.generatedPassword) ??
    str(owner.password) ??
    str(res.generatedPassword) ??
    str(res.ownerPassword);
  const devices = (Array.isArray(res.devices) ? res.devices : []).map((d, i) => {
    const o = obj(d);
    const activationCode = str(o.activationCode) ?? str(o.code) ?? str(o.pairingCode);
    const id = str(o.id);
    return {
      ...(id ? { id } : {}),
      name: str(o.name) ?? input.devices?.[i]?.name ?? '',
      type: str(o.type) ?? input.devices?.[i]?.type ?? '',
      ...(activationCode ? { activationCode } : {}),
    };
  });
  const s = obj(res.subscription);
  const first = obj(s.firstInvoice);
  const sub =
    res.subscription && typeof res.subscription === 'object'
      ? {
          planName: str(s.planName) ?? '',
          priceMonthly: num(s.priceMonthly) ?? 0,
          currency: str(s.currency) ?? 'LKR',
          nextInvoiceAt: str(s.nextInvoiceAt) ?? '',
          custom: s.custom === true,
          ...(str(s.trialEndsAt) ? { trialEndsAt: str(s.trialEndsAt) } : {}),
          ...(str(first.number)
            ? {
                firstInvoice: {
                  number: str(first.number) ?? '',
                  amount: num(first.amount) ?? 0,
                  dueAt: str(first.dueAt) ?? '',
                },
              }
            : {}),
        }
      : undefined;
  const tenantId = str(tenant.id) ?? str(res.tenantId);
  const locationId = str(location.id) ?? str(res.locationId);
  return {
    dryRun: res.dryRun === true || dryRun,
    tenant: {
      ...(tenantId ? { id: tenantId } : {}),
      code: str(tenant.code) ?? str(res.code) ?? input.business.code ?? '',
      name: str(tenant.name) ?? input.business.name,
    },
    location: {
      ...(locationId ? { id: locationId } : {}),
      code: str(location.code) ?? input.location.code,
      name: str(location.name) ?? input.location.name,
    },
    owner: {
      email: str(owner.email) ?? input.owner.email,
      name: str(owner.name) ?? str(owner.displayName) ?? input.owner.name,
      ...(generatedPassword ? { generatedPassword } : {}),
      ...(typeof owner.existingLogin === 'boolean' ? { existingLogin: owner.existingLogin } : {}),
    },
    devices,
    ...(sub ? { subscription: sub } : {}),
    raw: value,
  };
}

/** The backend answers 400 for keys it doesn't declare: drop blanks and empty lists. */
function body(input: CreateTenantInput): CreateTenantInput {
  return compact({
    business: compact({ ...input.business }),
    features: input.features,
    limits: input.limits,
    owner: compact({ ...input.owner }),
    location: compact({ ...input.location }),
    tables: input.tables?.length ? input.tables : undefined,
    devices: input.devices?.length ? input.devices : undefined,
    subscription: input.subscription ? compact({ ...input.subscription }) : undefined,
  }) as CreateTenantInput;
}

export interface AdminApi {
  listTenants(): Promise<AdminTenantRow[]>;
  createTenant(input: CreateTenantInput, opts?: { dryRun?: boolean }): Promise<CreateTenantResult>;
  getTenant(id: string): Promise<AdminTenantDetail>;
  setStatus(id: string, change: AdminTenantStatusChange): Promise<AdminTenantDetail>;
  setFeatures(id: string, features: string[]): Promise<AdminTenantDetail>;
  setLimits(id: string, limits: AdminLimits): Promise<AdminTenantDetail>;
  resetOwnerPassword(id: string): Promise<AdminCredential>;
  reissueDeviceCode(id: string, deviceId: string): Promise<AdminNewDevice>;
  addLocation(id: string, location: AdminLocationInput): Promise<AdminTenantDetail>;
  addDevice(id: string, device: AdminDeviceInput): Promise<AdminNewDevice>;
  audit(params?: { tenantId?: string; limit?: number }): Promise<AdminAuditEvent[]>;
  login(email: string, password: string): Promise<AdminSession>;
  me(): Promise<PlatformAdmin>;
  admins(): Promise<PlatformAdmin[]>;
  inviteAdmin(input: AdminInviteInput): Promise<{ admin: PlatformAdmin; password: string }>;
  updateAdmin(
    id: string,
    patch: Partial<Pick<PlatformAdmin, 'role' | 'status'>>,
  ): Promise<PlatformAdmin>;
  resetAdminPassword(id: string): Promise<AdminCredential>;
  updateBusiness(id: string, patch: AdminBusinessPatch): Promise<AdminTenantDetail>;
  updateLocation(
    id: string,
    locationId: string,
    patch: AdminLocationPatch,
  ): Promise<AdminTenantDetail>;
  addUser(id: string, input: AdminUserInput): Promise<AdminUserSecret>;
  updateUser(id: string, userId: string, patch: AdminUserPatch): Promise<AdminTenantDetail>;
  resetUserPassword(id: string, userId: string): Promise<AdminUserSecret>;
  resetUserPin(id: string, userId: string): Promise<AdminUserSecret>;
  signOutUser(id: string, userId: string): Promise<void>;
  makeOwner(id: string, userId: string): Promise<AdminTenantDetail>;
  signOutAll(id: string): Promise<void>;
  updateDevice(id: string, deviceId: string, patch: AdminDevicePatch): Promise<AdminTenantDetail>;
  unpairDevice(id: string, deviceId: string): Promise<AdminTenantDetail>;
  /** OFFLINE-12: the till takes a new snapshot at its next heartbeat. */
  resnapshotDevice(id: string, deviceId: string): Promise<AdminTenantDetail>;
  clearPinLock(id: string, deviceId: string): Promise<AdminTenantDetail>;
  announcements(): Promise<Announcement[]>;
  sendAnnouncement(input: AnnouncementInput): Promise<Announcement>;
  withdrawAnnouncement(announcementId: string): Promise<Announcement>;
  usage(id: string, days?: number): Promise<AdminTenantUsage>;
  supportSession(id: string, input: AdminSupportSessionInput): Promise<AdminSupportSession>;
  plans(): Promise<AdminPlan[]>;
  createPlan(input: AdminPlanInput): Promise<AdminPlan>;
  updatePlan(planId: string, input: AdminPlanInput): Promise<AdminPlan>;
  subscription(id: string): Promise<AdminSubscription | null>;
  setSubscription(id: string, input: AdminSubscriptionInput): Promise<AdminSubscription | null>;
  invoices(params?: { status?: AdminInvoiceStatus; tenantId?: string }): Promise<AdminInvoice[]>;
  issueInvoice(id: string): Promise<AdminInvoice>;
  payInvoice(invoiceId: string, input: AdminPaymentInput): Promise<AdminInvoice>;
  voidInvoice(invoiceId: string, reason: string): Promise<AdminInvoice>;
  billingSummary(): Promise<AdminBillingSummary>;
}

function toPlan(value: unknown): AdminPlan {
  const p = obj(value);
  const limits = limitMap(p.limits);
  return {
    id: str(p.id) ?? '',
    name: str(p.name) ?? '',
    priceMonthly: num(p.priceMonthly) ?? 0,
    currency: str(p.currency) ?? 'LKR',
    features: featureList(p.features),
    limits: {
      locations: limits.locations ?? 1,
      devices: limits.devices ?? 1,
      users: limits.users ?? 1,
    },
    isActive: bool(p.isActive, true),
  };
}

function toSubscription(value: unknown): AdminSubscription | null {
  if (!value || typeof value !== 'object') return null;
  const x = obj(value);
  return {
    planId: str(x.planId) ?? '',
    planName: str(x.planName) ?? '',
    priceMonthly: num(x.priceMonthly) ?? 0,
    currency: str(x.currency) ?? 'LKR',
    graceDays: num(x.graceDays) ?? 7,
    autoSuspend: bool(x.autoSuspend, false),
    nextInvoiceAt: str(x.nextInvoiceAt) ?? '',
    custom: bool(x.custom, false),
  };
}

function toInvoice(value: unknown): AdminInvoice {
  const i = obj(value);
  const optional = (key: string) => (str(i[key]) ? { [key]: str(i[key]) } : {});
  return {
    id: str(i.id) ?? '',
    number: str(i.number) ?? '',
    tenantId: str(i.tenantId) ?? '',
    tenantCode: str(i.tenantCode) ?? '',
    tenantName: str(i.tenantName) ?? '',
    planName: str(i.planName) ?? '',
    periodStart: str(i.periodStart) ?? '',
    periodEnd: str(i.periodEnd) ?? '',
    amount: num(i.amount) ?? 0,
    currency: str(i.currency) ?? 'LKR',
    issuedAt: str(i.issuedAt) ?? '',
    dueAt: str(i.dueAt) ?? '',
    status: (str(i.status) ?? 'DUE') as AdminInvoiceStatus,
    ...optional('paidAt'),
    ...optional('paymentMethod'),
    ...optional('reference'),
    ...optional('voidReason'),
  };
}

function toSecret(value: unknown): AdminUserSecret {
  const o = obj(value);
  return {
    ...(str(o.email) ? { email: str(o.email) } : {}),
    ...(str(o.password) ? { password: str(o.password) } : {}),
    ...(str(o.pin) ? { pin: str(o.pin) } : {}),
  };
}

function toAnnouncement(value: unknown): Announcement {
  const a = obj(value);
  return {
    id: str(a.id) ?? '',
    title: str(a.title) ?? '',
    body: str(a.body) ?? '',
    level: str(a.level) === 'WARNING' ? 'WARNING' : 'INFO',
    tenantIds: Array.isArray(a.tenantIds)
      ? a.tenantIds.filter((x): x is string => typeof x === 'string')
      : [],
    createdAt: str(a.createdAt) ?? '',
    createdBy: str(a.createdBy) ?? '',
    ...(str(a.expiresAt) ? { expiresAt: str(a.expiresAt) } : {}),
    ...(str(a.withdrawnAt) ? { withdrawnAt: str(a.withdrawnAt) } : {}),
  };
}

function toPlatformAdmin(value: unknown): PlatformAdmin {
  const a = obj(value);
  const lastLoginAt = str(a.lastLoginAt);
  return {
    id: str(a.id) ?? '',
    name: str(a.name) ?? '',
    email: str(a.email) ?? '',
    role: (str(a.role) ?? 'READ_ONLY') as PlatformAdmin['role'],
    status: str(a.status) === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
    ...(lastLoginAt ? { lastLoginAt } : {}),
  };
}

export function createAdminApi(client: ApiClient, getKey: () => string | null): AdminApi {
  const http = withNormalizedErrors(client);
  const headers = (): Record<string, string> => {
    const key = getKey();
    return key ? { [ADMIN_KEY_HEADER]: key } : {};
  };
  const post = (path: string) => http.post<unknown>(path, undefined, { headers: headers() });
  return {
    async listTenants() {
      const res = await http.get<unknown>(ADMIN_TENANTS_PATH, { headers: headers() });
      const items = Array.isArray(res)
        ? res
        : (obj(res).items ?? obj(res).tenants ?? obj(res).data);
      return (Array.isArray(items) ? items : []).map(toAdminTenantRow);
    },
    async createTenant(input, opts = {}) {
      const dryRun = opts.dryRun ?? false;
      const res = await http.post<unknown>(ADMIN_TENANTS_PATH, body(input), {
        headers: headers(),
        ...(dryRun ? { query: { dryRun: true } } : {}),
      });
      return toCreateTenantResult(res, input, dryRun);
    },
    async getTenant(id) {
      return toAdminTenantDetail(await http.get<unknown>(tenant(id), { headers: headers() }));
    },
    async setStatus(id, change) {
      const res = await http.patch<unknown>(`${tenant(id)}/status`, compact({ ...change }), {
        headers: headers(),
      });
      return toAdminTenantDetail(res);
    },
    async setFeatures(id, features) {
      const res = await http.put<unknown>(
        `${tenant(id)}/features`,
        { features },
        { headers: headers() },
      );
      return toAdminTenantDetail(res);
    },
    async setLimits(id, limits) {
      const res = await http.put<unknown>(`${tenant(id)}/limits`, limits, { headers: headers() });
      return toAdminTenantDetail(res);
    },
    async resetOwnerPassword(id) {
      const res = obj(
        await http.post<unknown>(`${tenant(id)}/owner/reset-password`, undefined, {
          headers: headers(),
        }),
      );
      return { email: str(res.email) ?? '', password: str(res.password) ?? '' };
    },
    async reissueDeviceCode(id, deviceId) {
      const res = await http.post<unknown>(
        `${tenant(id)}/devices/${encodeURIComponent(deviceId)}/code`,
        undefined,
        { headers: headers() },
      );
      return toNewDevice(res);
    },
    async addLocation(id, location) {
      const res = await http.post<unknown>(`${tenant(id)}/locations`, compact({ ...location }), {
        headers: headers(),
      });
      return toAdminTenantDetail(res);
    },
    async addDevice(id, device) {
      return toNewDevice(
        await http.post<unknown>(`${tenant(id)}/devices`, device, { headers: headers() }),
      );
    },
    async audit(params = {}) {
      const res = await http.get<unknown>(`${API_PREFIX}/admin/audit`, {
        headers: headers(),
        query: { tenantId: params.tenantId, limit: params.limit },
      });
      const items = Array.isArray(res) ? res : obj(res).items;
      return (Array.isArray(items) ? items : []).map(toAuditEvent);
    },
    async updateBusiness(id, patch) {
      return toAdminTenantDetail(
        await http.patch<unknown>(tenant(id), patch, { headers: headers() }),
      );
    },
    async updateLocation(id, locationId, patch) {
      return toAdminTenantDetail(
        await http.patch<unknown>(
          `${tenant(id)}/locations/${encodeURIComponent(locationId)}`,
          patch,
          {
            headers: headers(),
          },
        ),
      );
    },
    async addUser(id, input) {
      return toSecret(
        await http.post<unknown>(`${tenant(id)}/users`, compact({ ...input }), {
          headers: headers(),
        }),
      );
    },
    async updateUser(id, userId, patch) {
      return toAdminTenantDetail(
        await http.patch<unknown>(user(id, userId), patch, { headers: headers() }),
      );
    },
    async resetUserPassword(id, userId) {
      return toSecret(await post(`${user(id, userId)}/reset-password`));
    },
    async resetUserPin(id, userId) {
      return toSecret(await post(`${user(id, userId)}/reset-pin`));
    },
    async signOutUser(id, userId) {
      await post(`${user(id, userId)}/sign-out`);
    },
    async makeOwner(id, userId) {
      return toAdminTenantDetail(await post(`${user(id, userId)}/make-owner`));
    },
    async signOutAll(id) {
      await post(`${tenant(id)}/sign-out-all`);
    },
    async updateDevice(id, deviceId, patch) {
      return toAdminTenantDetail(
        await http.patch<unknown>(device(id, deviceId), patch, { headers: headers() }),
      );
    },
    async resnapshotDevice(id, deviceId) {
      return toAdminTenantDetail(await post(`${device(id, deviceId)}/resnapshot`));
    },
    async unpairDevice(id, deviceId) {
      return toAdminTenantDetail(await post(`${device(id, deviceId)}/unpair`));
    },
    async clearPinLock(id, deviceId) {
      return toAdminTenantDetail(await post(`${device(id, deviceId)}/clear-pin-lock`));
    },
    async announcements() {
      const res = await http.get<unknown>(ANNOUNCEMENTS, { headers: headers() });
      return (Array.isArray(res) ? res : []).map(toAnnouncement);
    },
    async sendAnnouncement(input) {
      return toAnnouncement(
        await http.post<unknown>(ANNOUNCEMENTS, compact({ ...input }), { headers: headers() }),
      );
    },
    async withdrawAnnouncement(announcementId) {
      return toAnnouncement(
        await http.delete<unknown>(`${ANNOUNCEMENTS}/${encodeURIComponent(announcementId)}`, {
          headers: headers(),
        }),
      );
    },
    async usage(id, days = 30) {
      const u = obj(
        await http.get<unknown>(`${tenant(id)}/usage`, { headers: headers(), query: { days } }),
      );
      const optional = (key: string) => (str(u[key]) ? { [key]: str(u[key]) } : {});
      return {
        days: num(u.days) ?? days,
        currency: str(u.currency) ?? 'LKR',
        salesCount: num(u.salesCount) ?? 0,
        salesValue: num(u.salesValue) ?? 0,
        perDay: list(u.perDay).map((d) => ({
          date: str(d.date) ?? '',
          count: num(d.count) ?? 0,
          value: num(d.value) ?? 0,
        })),
        activeUsers7d: num(u.activeUsers7d) ?? 0,
        health: (str(u.health) ?? 'INACTIVE') as AdminTenantHealth,
        ...optional('lastSaleAt'),
        ...optional('lastLoginAt'),
        ...optional('lastActivityAt'),
      };
    },
    async supportSession(id, input) {
      const res = obj(
        await http.post<unknown>(`${tenant(id)}/support-session`, input, { headers: headers() }),
      );
      return {
        accessToken: str(res.accessToken) ?? '',
        expiresAt: str(res.expiresAt) ?? '',
        user: { name: str(obj(res.user).name) ?? '', email: str(obj(res.user).email) ?? '' },
        tenant: { id: str(obj(res.tenant).id) ?? id, name: str(obj(res.tenant).name) ?? '' },
      };
    },
    async plans() {
      const res = await http.get<unknown>(`${API_PREFIX}/admin/plans`, { headers: headers() });
      return (Array.isArray(res) ? res : []).map(toPlan);
    },
    async createPlan(input) {
      return toPlan(
        await http.post<unknown>(`${API_PREFIX}/admin/plans`, input, { headers: headers() }),
      );
    },
    async updatePlan(planId, input) {
      return toPlan(
        await http.patch<unknown>(
          `${API_PREFIX}/admin/plans/${encodeURIComponent(planId)}`,
          input,
          {
            headers: headers(),
          },
        ),
      );
    },
    async subscription(id) {
      return toSubscription(
        await http.get<unknown>(`${tenant(id)}/subscription`, { headers: headers() }),
      );
    },
    async setSubscription(id, input) {
      return toSubscription(
        await http.put<unknown>(`${tenant(id)}/subscription`, input, { headers: headers() }),
      );
    },
    async invoices(params = {}) {
      const res = await http.get<unknown>(`${API_PREFIX}/admin/invoices`, {
        headers: headers(),
        query: { status: params.status, tenantId: params.tenantId },
      });
      return (Array.isArray(res) ? res : []).map(toInvoice);
    },
    async issueInvoice(id) {
      return toInvoice(await post(`${tenant(id)}/invoices`));
    },
    async payInvoice(invoiceId, input) {
      return toInvoice(
        await http.post<unknown>(
          `${API_PREFIX}/admin/invoices/${encodeURIComponent(invoiceId)}/pay`,
          compact({ ...input }),
          { headers: headers() },
        ),
      );
    },
    async voidInvoice(invoiceId, reason) {
      return toInvoice(
        await http.post<unknown>(
          `${API_PREFIX}/admin/invoices/${encodeURIComponent(invoiceId)}/void`,
          { reason },
          { headers: headers() },
        ),
      );
    },
    async billingSummary() {
      const b = obj(
        await http.get<unknown>(`${API_PREFIX}/admin/billing/summary`, { headers: headers() }),
      );
      return {
        currency: str(b.currency) ?? 'LKR',
        mrr: num(b.mrr) ?? 0,
        dueAmount: num(b.dueAmount) ?? 0,
        overdueAmount: num(b.overdueAmount) ?? 0,
        overdueTenants: num(b.overdueTenants) ?? 0,
      };
    },
    async login(email, password) {
      const res = obj(
        await http.post<unknown>(`${API_PREFIX}/admin/auth/login`, { email, password }),
      );
      return { token: str(res.token) ?? '', admin: toPlatformAdmin(res.admin) };
    },
    async me() {
      return toPlatformAdmin(
        await http.get<unknown>(`${API_PREFIX}/admin/me`, { headers: headers() }),
      );
    },
    async admins() {
      const res = await http.get<unknown>(`${API_PREFIX}/admin/admins`, { headers: headers() });
      return (Array.isArray(res) ? res : []).map(toPlatformAdmin);
    },
    async inviteAdmin(input) {
      const res = obj(
        await http.post<unknown>(`${API_PREFIX}/admin/admins`, input, { headers: headers() }),
      );
      return { admin: toPlatformAdmin(res.admin), password: str(res.password) ?? '' };
    },
    async updateAdmin(id, patch) {
      return toPlatformAdmin(
        await http.patch<unknown>(`${API_PREFIX}/admin/admins/${encodeURIComponent(id)}`, patch, {
          headers: headers(),
        }),
      );
    },
    async resetAdminPassword(id) {
      const res = obj(
        await http.post<unknown>(
          `${API_PREFIX}/admin/admins/${encodeURIComponent(id)}/reset-password`,
          undefined,
          { headers: headers() },
        ),
      );
      return { email: str(res.email) ?? '', password: str(res.password) ?? '' };
    },
  };
}

const tenant = (id: string) => `${ADMIN_TENANTS_PATH}/${encodeURIComponent(id)}`;
const user = (id: string, userId: string) => `${tenant(id)}/users/${encodeURIComponent(userId)}`;
const device = (id: string, deviceId: string) =>
  `${tenant(id)}/devices/${encodeURIComponent(deviceId)}`;
const ANNOUNCEMENTS = `${API_PREFIX}/admin/announcements`;
