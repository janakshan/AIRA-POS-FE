import type {
  AdminBusinessPatch,
  AdminDevicePatch,
  AdminSupportSession,
  AdminLocationPatch,
  AdminUserInput,
  AdminUserPatch,
  AdminUserSecret,
  Employee,
  Tenant,
  TenantUser,
  User,
} from '@rbp/types';
import { newId } from '@rbp/utils';
import {
  adminBusinessPatchSchema,
  adminDevicePatchSchema,
  adminLocationPatchSchema,
  adminUserPatchSchema,
  adminUserSchema,
  supportSessionSchema,
} from '@rbp/validation';
import { http } from 'msw';
import { issueToken } from '../../context';
import { db, type MockDb } from '../../db';
import { API, handle, MockHttpError, parseBody } from '../../http';
import { fieldConflict } from '../settings';
import {
  type AdminActor,
  audit,
  checkLimit,
  generatedPassword,
  json,
  ownerOf,
  pinLockKey,
  requireAdmin,
  tenantDetail,
  tenantOr404,
} from './shared';

/**
 * ADM-004 remote control: everything an on-site visit would fix — business details, location
 * settings, logins, PINs, sessions and devices. Every change is in the platform activity log.
 */

const T = `${API}/admin/tenants/:id`;

const detail = (t: Tenant) => json(tenantDetail(db.get(), tenantOr404(t.id)));

function memberOr404(t: Tenant, id: string): TenantUser {
  const tu = db.get().tenantUsers.find((x) => x.id === id && x.tenantId === t.id);
  if (!tu) throw new MockHttpError('NOT_FOUND', 404, 'User not found');
  return tu;
}

const nameOf = (state: MockDb, tu: TenantUser) =>
  state.users.find((u) => u.id === tu.userId)?.displayName ?? tu.id;

function roleOf(t: Tenant, roleId: string) {
  const role = db.get().roles.find((r) => r.id === roleId && r.tenantId === t.id);
  if (!role)
    throw new MockHttpError('VALIDATION_FAILED', 400, 'Unknown role', {
      fieldErrors: { roleId: "Pick one of this business's roles" },
    });
  return role;
}

function checkLocations(t: Tenant, ids: string[]) {
  const own = new Set<string>(
    db
      .get()
      .locations.filter((l) => l.tenantId === t.id)
      .map((l) => l.id),
  );
  if (ids.some((id) => !own.has(id)))
    throw new MockHttpError('VALIDATION_FAILED', 400, 'Unknown location', {
      fieldErrors: { locationIds: "Pick this business's locations" },
    });
}

/** A PIN no other active employee of the business uses (POST /verify finds people by PIN). */
function freshPin(state: MockDb, tenantId: string): string {
  const used = new Set(state.employees.filter((e) => e.tenantId === tenantId).map((e) => e.pin));
  for (;;) {
    const pin = String(Math.floor(Math.random() * 9000) + 1000);
    if (!used.has(pin)) return pin;
  }
}

function pinTaken(state: MockDb, tenantId: string, pin: string, exceptEmployee?: string) {
  return state.employees.some(
    (e) => e.tenantId === tenantId && e.isActive && e.pin === pin && e.id !== exceptEmployee,
  );
}

function nextEmployeeCode(state: MockDb, tenantId: string) {
  const max = Math.max(
    0,
    ...state.employees
      .filter((e) => e.tenantId === tenantId)
      .map((e) => Number(/^E(\d+)$/.exec(e.code)?.[1] ?? 0)),
  );
  return `E${String(max + 1).padStart(3, '0')}`;
}

const revoke = (d: MockDb, tenantUserId: string) => {
  d.sessionsRevokedAt = { ...d.sessionsRevokedAt, [tenantUserId]: new Date().toISOString() };
};

const changes = (before: Record<string, unknown>, after: Record<string, unknown>) =>
  Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));

function guardOwner(state: MockDb, t: Tenant, tu: TenantUser, patch: AdminUserPatch) {
  if (tu.id !== ownerOf(state, t.id)?.id) return;
  const ownerRole = state.roles.find((r) => r.tenantId === t.id && r.code === 'OWNER');
  if (patch.status === 'INACTIVE' || (patch.roleId && patch.roleId !== ownerRole?.id))
    throw new MockHttpError('CONFLICT', 409, 'Make someone else the owner first', {
      reason: 'OWNER_REQUIRED',
    });
}

function userAction(path: string, run: (by: AdminActor, t: Tenant, tu: TenantUser) => unknown) {
  return http.post(
    `${T}/users/:userId/${path}`,
    handle(({ request, params }) => {
      const by = requireAdmin(request, 'users.manage');
      const t = tenantOr404(String(params.id));
      const tu = memberOr404(t, String(params.userId));
      return json(run(by, t, tu));
    }),
  );
}

export const adminUserHandlers = [
  // ── Business and locations ──
  http.patch(
    T,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'tenants.edit');
      const t = tenantOr404(String(params.id));
      const body = (await parseBody(request, adminBusinessPatchSchema)) as AdminBusinessPatch;
      const langs = body.languages ?? t.languages;
      if (!langs.includes(body.defaultLanguage ?? t.defaultLanguage))
        throw new MockHttpError('VALIDATION_FAILED', 400, 'Invalid default language', {
          fieldErrors: { defaultLanguage: 'The default language must be one of the languages' },
        });
      const before = {
        name: t.name,
        logoText: t.branding.logoText,
        tagline: t.tagline ?? '',
        phone: t.phone ?? '',
        taxRegNo: t.taxRegNo ?? '',
        timezone: t.timezone,
        languages: t.languages,
        defaultLanguage: t.defaultLanguage,
      };
      const changed = changes(before, body as Record<string, unknown>);
      if (changed.length)
        db.update((d) => {
          const x = d.tenants.find((y) => y.id === t.id)!;
          if (body.name !== undefined) x.name = body.name;
          if (body.logoText !== undefined) x.branding = { ...x.branding, logoText: body.logoText };
          if (body.tagline !== undefined) x.tagline = body.tagline;
          if (body.phone !== undefined) x.phone = body.phone;
          if (body.taxRegNo !== undefined) x.taxRegNo = body.taxRegNo;
          if (body.timezone !== undefined) x.timezone = body.timezone;
          if (body.languages !== undefined) x.languages = body.languages;
          if (body.defaultLanguage !== undefined) x.defaultLanguage = body.defaultLanguage;
          audit(d, by, x, 'BUSINESS_EDITED', `Edited business details: ${changed.join(', ')}`, {
            before,
            after: body,
          });
        });
      return detail(t);
    }),
  ),

  http.patch(
    `${T}/locations/:locationId`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'tenants.edit');
      const t = tenantOr404(String(params.id));
      const location = db
        .get()
        .locations.find((l) => l.id === params.locationId && l.tenantId === t.id);
      if (!location) throw new MockHttpError('NOT_FOUND', 404, 'Location not found');
      const body = (await parseBody(request, adminLocationPatchSchema)) as AdminLocationPatch;
      const state = db.get();
      if (body.isActive === false && location.isActive) {
        const others = state.locations.filter(
          (l) => l.tenantId === t.id && l.isActive && l.id !== location.id,
        );
        if (others.length === 0)
          throw new MockHttpError('CONFLICT', 409, 'A business needs at least one location', {
            reason: 'LAST_LOCATION',
          });
      }
      if (body.isActive === true && !location.isActive) checkLimit(state, t, 'locations');
      db.update((d) => {
        const l = d.locations.find((x) => x.id === location.id)!;
        if (body.name !== undefined) l.name = body.name;
        if (body.address !== undefined) l.address = body.address;
        if (body.isActive !== undefined) l.isActive = body.isActive;
        let pos = d.posSettings.find((p) => p.locationId === location.id);
        if (!pos) {
          pos = {
            locationId: location.id,
            serviceChargeBps: 0,
            taxRateBps: 0,
            taxLabel: 'Tax',
            maxDiscountBps: 5000,
            returnWindowDays: 30,
            receiptFooter: 'Thank you!',
            receiptPrinter: 'Receipt Printer',
          };
          d.posSettings.push(pos);
        }
        if (body.serviceChargeBps !== undefined) pos.serviceChargeBps = body.serviceChargeBps;
        if (body.taxRateBps !== undefined) pos.taxRateBps = body.taxRateBps;
        if (body.taxLabel !== undefined) pos.taxLabel = body.taxLabel;
        if (body.receiptFooter !== undefined) pos.receiptFooter = body.receiptFooter;
        audit(d, by, t, 'LOCATION_EDITED', `Edited location ${l.name}`, { after: body });
      });
      return detail(t);
    }),
  ),

  // ── Users ──
  http.post(
    `${T}/users`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'users.manage');
      const t = tenantOr404(String(params.id));
      const body = (await parseBody(request, adminUserSchema)) as AdminUserInput;
      const state = db.get();
      const role = roleOf(t, body.roleId);
      checkLocations(t, body.locationIds);
      const existing = state.users.find((u) => u.email.toLowerCase() === body.email.toLowerCase());
      if (
        existing &&
        state.tenantUsers.some((x) => x.userId === existing.id && x.tenantId === t.id)
      )
        throw fieldConflict('That email already signs in here', { email: 'Already a user here' });
      if (pinTaken(state, t.id, body.pin))
        throw fieldConflict('Another employee uses that PIN', { pin: 'PIN already in use' });
      checkLimit(state, t, 'users');
      const password = existing ? undefined : (body.password ?? generatedPassword());
      const tuId = newId('tu') as TenantUser['id'];
      db.update((d) => {
        let userId = existing?.id;
        if (!userId) {
          userId = newId('usr') as User['id'];
          d.users.push({
            id: userId,
            email: body.email,
            displayName: body.name,
            password: password!,
          });
        }
        const employeeId = newId('emp') as Employee['id'];
        const allLocations = d.locations.filter((l) => l.tenantId === t.id).map((l) => l.id);
        d.employees.push({
          id: employeeId,
          tenantId: t.id,
          code: nextEmployeeCode(d, t.id),
          fullName: body.name,
          jobTitle: role.name,
          pin: body.pin,
          locationIds: (body.locationIds.length
            ? body.locationIds
            : allLocations) as Employee['locationIds'],
          isActive: true,
        });
        d.tenantUsers.push({
          id: tuId,
          tenantId: t.id,
          userId,
          roleIds: [role.id],
          locationIds: body.locationIds as TenantUser['locationIds'],
          employeeId,
          status: 'ACTIVE',
        });
        audit(d, by, t, 'USER_ADDED', `Added ${body.name} (${body.email}) as ${role.name}`);
      });
      return json(
        {
          email: body.email,
          ...(password && !body.password ? { password } : {}),
        } satisfies AdminUserSecret,
        201,
      );
    }),
  ),

  http.patch(
    `${T}/users/:userId`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'users.manage');
      const t = tenantOr404(String(params.id));
      const tu = memberOr404(t, String(params.userId));
      const body = (await parseBody(request, adminUserPatchSchema)) as AdminUserPatch;
      const state = db.get();
      guardOwner(state, t, tu, body);
      const role = body.roleId ? roleOf(t, body.roleId) : undefined;
      if (body.locationIds) checkLocations(t, body.locationIds);
      if (body.status === 'ACTIVE' && tu.status === 'INACTIVE') checkLimit(state, t, 'users');
      const parts: string[] = [];
      db.update((d) => {
        const x = d.tenantUsers.find((y) => y.id === tu.id)!;
        if (role && !x.roleIds.includes(role.id)) {
          x.roleIds = [role.id];
          parts.push(`role ${role.name}`);
        }
        if (body.locationIds) {
          x.locationIds = body.locationIds as TenantUser['locationIds'];
          const emp = d.employees.find((e) => e.id === x.employeeId);
          const all = d.locations.filter((l) => l.tenantId === t.id).map((l) => l.id);
          if (emp)
            emp.locationIds = (
              body.locationIds.length ? body.locationIds : all
            ) as Employee['locationIds'];
          parts.push('locations');
        }
        if (body.status && body.status !== x.status) {
          x.status = body.status;
          const emp = d.employees.find((e) => e.id === x.employeeId);
          if (emp) emp.isActive = body.status === 'ACTIVE';
          parts.push(body.status === 'INACTIVE' ? 'turned off' : 'turned on');
          if (body.status === 'INACTIVE') revoke(d, x.id);
        }
        if (parts.length)
          audit(d, by, t, 'USER_CHANGED', `${nameOf(d, x)}: ${parts.join(', ')}`, { after: body });
      });
      return detail(t);
    }),
  ),

  userAction('reset-password', (by, t, tu) => {
    const user = db.get().users.find((u) => u.id === tu.userId)!;
    const password = generatedPassword();
    db.update((d) => {
      d.users.find((u) => u.id === user.id)!.password = password;
      revoke(d, tu.id);
      audit(d, by, t, 'USER_PASSWORD_RESET', `Reset the password of ${user.email}`);
    });
    return { email: user.email, password } satisfies AdminUserSecret;
  }),

  userAction('reset-pin', (by, t, tu) => {
    const state = db.get();
    const emp = state.employees.find((e) => e.id === tu.employeeId);
    if (!emp) throw new MockHttpError('NOT_FOUND', 404, 'This login has no employee PIN');
    const pin = freshPin(state, t.id);
    db.update((d) => {
      d.employees.find((e) => e.id === emp.id)!.pin = pin;
      audit(d, by, t, 'USER_PIN_RESET', `Reset the PIN of ${emp.fullName}`);
    });
    return { pin } satisfies AdminUserSecret;
  }),

  userAction('sign-out', (by, t, tu) => {
    db.update((d) => {
      revoke(d, tu.id);
      audit(d, by, t, 'USER_SIGNED_OUT', `Signed out ${nameOf(d, tu)} on every device`);
    });
    return { ok: true };
  }),

  userAction('make-owner', (by, t, tu) => {
    const state = db.get();
    const owner = ownerOf(state, t.id);
    const ownerRole = state.roles.find((r) => r.tenantId === t.id && r.code === 'OWNER');
    const fallback =
      state.roles.find((r) => r.tenantId === t.id && r.code === 'MANAGER') ??
      state.roles.find((r) => r.tenantId === t.id && r.code !== 'OWNER');
    if (!ownerRole) throw new MockHttpError('CONFLICT', 409, 'This business has no owner role');
    if (owner?.id === tu.id) throw new MockHttpError('CONFLICT', 409, 'Already the owner');
    if (tu.status !== 'ACTIVE')
      throw new MockHttpError('CONFLICT', 409, 'Turn this login on before making it the owner');
    db.update((d) => {
      d.tenantUsers.find((x) => x.id === tu.id)!.roleIds = [ownerRole.id];
      d.tenantUsers.find((x) => x.id === tu.id)!.locationIds = [];
      if (owner && fallback) d.tenantUsers.find((x) => x.id === owner.id)!.roleIds = [fallback.id];
      audit(
        d,
        by,
        t,
        'OWNER_CHANGED',
        `${nameOf(d, tu)} is now the owner${owner ? ` (was ${nameOf(d, owner)})` : ''}`,
      );
    });
    return tenantDetail(db.get(), tenantOr404(t.id));
  }),

  http.post(
    `${T}/sign-out-all`,
    handle(({ request, params }) => {
      const by = requireAdmin(request, 'users.manage');
      const t = tenantOr404(String(params.id));
      db.update((d) => {
        for (const tu of d.tenantUsers.filter((x) => x.tenantId === t.id)) revoke(d, tu.id);
        audit(d, by, t, 'USER_SIGNED_OUT', 'Signed out everyone at the business');
      });
      return json({ ok: true });
    }),
  ),

  // ── Devices ──
  http.patch(
    `${T}/devices/:deviceId`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'devices.manage');
      const t = tenantOr404(String(params.id));
      const state = db.get();
      const device = state.devices.find((x) => x.id === params.deviceId && x.tenantId === t.id);
      if (!device) throw new MockHttpError('NOT_FOUND', 404, 'Device not found');
      const body = (await parseBody(request, adminDevicePatchSchema)) as AdminDevicePatch;
      if (body.locationId) checkLocations(t, [body.locationId]);
      const parts: string[] = [];
      db.update((d) => {
        const x = d.devices.find((y) => y.id === device.id)!;
        if (body.name !== undefined && body.name !== x.name) {
          parts.push(`renamed to ${body.name}`);
          x.name = body.name;
        }
        if (body.locationId && body.locationId !== x.locationId) {
          x.locationId = body.locationId as typeof x.locationId;
          parts.push(`moved to ${d.locations.find((l) => l.id === body.locationId)?.name}`);
        }
        const blocked = !!d.deviceBlocked?.[x.id];
        if (body.blocked !== undefined && body.blocked !== blocked) {
          d.deviceBlocked = Object.fromEntries(
            Object.entries(d.deviceBlocked ?? {}).filter(([k]) => k !== x.id),
          );
          if (body.blocked) d.deviceBlocked[x.id] = new Date().toISOString();
          parts.push(body.blocked ? 'blocked' : 'unblocked');
        }
        if (parts.length)
          audit(d, by, t, 'DEVICE_CHANGED', `${device.name}: ${parts.join(', ')}`, { after: body });
      });
      return detail(t);
    }),
  ),

  http.post(
    `${T}/devices/:deviceId/unpair`,
    handle(({ request, params }) => {
      const by = requireAdmin(request, 'devices.manage');
      const t = tenantOr404(String(params.id));
      const device = db.get().devices.find((x) => x.id === params.deviceId && x.tenantId === t.id);
      if (!device) throw new MockHttpError('NOT_FOUND', 404, 'Device not found');
      db.update((d) => {
        const act = d.deviceActivation[device.id];
        if (act) act.paired = false;
        audit(d, by, t, 'DEVICE_UNPAIRED', `Unpaired ${device.name}: it has to be activated again`);
      });
      return detail(t);
    }),
  ),

  // OFFLINE-12: a plain answer; the till's heartbeat isn't simulated in mock mode.
  http.post(
    `${T}/devices/:deviceId/resnapshot`,
    handle(({ request, params }) => {
      requireAdmin(request, 'devices.manage');
      const t = tenantOr404(String(params.id));
      if (!db.get().devices.some((x) => x.id === params.deviceId && x.tenantId === t.id))
        throw new MockHttpError('NOT_FOUND', 404, 'Device not found');
      return detail(t);
    }),
  ),

  http.post(
    `${T}/devices/:deviceId/clear-pin-lock`,
    handle(({ request, params }) => {
      const by = requireAdmin(request, 'devices.manage');
      const t = tenantOr404(String(params.id));
      const device = db.get().devices.find((x) => x.id === params.deviceId && x.tenantId === t.id);
      if (!device) throw new MockHttpError('NOT_FOUND', 404, 'Device not found');
      const key = pinLockKey(t.id, device.id);
      db.update((d) => {
        d.pinLocks = Object.fromEntries(
          Object.entries(d.pinLocks ?? {}).filter(([k]) => k !== key),
        );
        d.pinFailures = Object.fromEntries(
          Object.entries(d.pinFailures).filter(([k]) => k !== key),
        );
        audit(d, by, t, 'PIN_LOCK_CLEARED', `Cleared the PIN lockout on ${device.name}`);
      });
      return detail(t);
    }),
  ),
];

const MAX_SUPPORT_MINUTES = 60;

/** ADM-004 support sign-in: a short tenant session as one user, for remote hands-on help. */
export const adminSupportHandlers = [
  http.post(
    `${T}/support-session`,
    handle(async ({ request, params }) => {
      const by = requireAdmin(request, 'support.session');
      const t = tenantOr404(String(params.id));
      const body = await parseBody(request, supportSessionSchema);
      const tu = memberOr404(t, body.tenantUserId);
      if (t.status === 'SUSPENDED')
        throw new MockHttpError('CONFLICT', 409, 'Reactivate the business first: it is suspended');
      if (tu.status !== 'ACTIVE')
        throw new MockHttpError('CONFLICT', 409, 'This login is turned off');
      const minutes = Math.min(body.minutes, MAX_SUPPORT_MINUTES);
      const user = db.get().users.find((u) => u.id === tu.userId)!;
      const { accessToken, expiresAt } = issueToken(tu.id, {
        lifetimeMs: minutes * 60_000,
        support: by.name,
      });
      db.update((d) => {
        audit(
          d,
          by,
          t,
          'SUPPORT_SESSION',
          `Support session as ${user.displayName} for ${minutes} min`,
          { reason: body.reason },
        );
      });
      return json({
        accessToken,
        expiresAt,
        user: { name: user.displayName, email: user.email },
        tenant: { id: t.id, name: t.name },
      } satisfies AdminSupportSession);
    }),
  ),
];
