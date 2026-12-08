import {
  PERMISSIONS,
  type AuditEvent,
  type AuditListParams,
  type EmployeeSummary,
  type EmployeeVerificationRequest,
  type LoginRequest,
  type MePreferencesRequest,
  type MeResponse,
  type Reason,
  type Role,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import { rememberMe, type RealContext } from './context';
import { asPage, fetchAllPages, iso, LEGACY_PAGE, p, type Client, type Row } from './http';
import { splitBusinessExtras } from './mappers/business';
import { toFrontendPermissions } from './permissions';

const mapRole = (role: Row): Role => ({
  ...role,
  permissions: toFrontendPermissions(role.permissions ?? [], PERMISSIONS),
});

/**
 * Modules the backend has no endpoints for yet (BE-GAP B13). Leaving them out of `/me` hides
 * every screen, tab and button that needs them.
 */
const MISSING_FEATURES = new Set<string>([
  'PURCHASING',
  'RECIPES',
  'BAKERY_PRODUCTION',
  'WHOLESALE',
  'FIELD_SALES',
  'ATTENDANCE',
]);

/** `/me` with the frontend's permission names (BE-GAP B7). */
export function toMe(row: Row): MeResponse {
  // Receipt header (A-319); also strips the old customerDisplay keys.
  const extras = row.tenant ? splitBusinessExtras(row.tenant) : null;
  return {
    ...row,
    ...(row.tenant && extras
      ? {
          tenant: {
            ...row.tenant,
            customerDisplay: extras.customerDisplay,
            ...(extras.tagline ? { tagline: extras.tagline } : {}),
            receiptShowsLocation: extras.receiptShowsLocation,
            kitchenScreen: extras.kitchenScreen,
            waitTimes: extras.waitTimes,
          },
        }
      : {}),
    roles: (row.roles ?? []).map(mapRole),
    permissions: toFrontendPermissions(row.permissions ?? [], PERMISSIONS),
    features: ((row.features ?? []) as string[]).filter(
      (f) => !MISSING_FEATURES.has(f),
    ) as MeResponse['features'],
    limits: row.limits ?? {},
    locations: row.locations ?? [],
    currentLocation: row.currentLocation ?? null,
    device: row.device ?? null,
  };
}

/**
 * Sensitive actions the server names differently. Closing the day and forcing it are one action
 * there (`pos.day_end`, the force reason travels with the request); BACKEND_TICKET_OFFLINE_06.
 */
const BACKEND_ACTION: Record<string, string> = {
  'pos.dayEnd.close': 'pos.day_end',
  'pos.dayEnd.force': 'pos.day_end',
};

export function realIdentity(client: Client, ctx: RealContext, base: RbpApi) {
  const auth: RbpApi['auth'] = {
    login: async (body: LoginRequest) => {
      const res = await client.post<Row>(p('/auth/login'), body);
      // Login carries /me without the request's location; GET /me fills that in later.
      rememberMe(ctx, toMe(res));
      return res;
    },
    refresh: () => client.post<Row>(p('/auth/refresh')),
    logout: async () => {
      rememberMe(ctx, null);
      return client.post<undefined>(p('/auth/logout'));
    },
  };

  const me = async (signal?: AbortSignal) => {
    const res = toMe(await client.get<Row>(p('/me'), { signal }));
    rememberMe(ctx, res);
    return res;
  };

  const identity: RbpApi['identity'] = {
    ...base.identity,
    me,
    verifyEmployee: (body: EmployeeVerificationRequest) =>
      client
        // The server consumes the action asked for as is: removing a whole saved line is
        // pos.item.remove, cutting part of it pos.item.quantity.decrease.
        .post<Row>(p('/employee-verifications'), {
          pin: body.pin,
          action: BACKEND_ACTION[body.action] ?? body.action,
        })
        .then((v) => ({ ...v, action: body.action })),
    savePreferences: async (body: MePreferencesRequest) => {
      const res = toMe(await client.put<Row>(p('/me/preferences'), body));
      rememberMe(ctx, res);
      return res;
    },
  };

  const reasons: RbpApi['reasons'] = {
    // `?action=` returns the reasons whose appliesTo includes it, plus the general ones (BE-28).
    list: async (action?: string, signal?: AbortSignal) => {
      const rows = await client.get<Row[]>(p('/reasons'), { query: { action }, signal });
      return rows.map((r): Reason => ({
        code: r.code,
        label: r.label,
        requiresComment: !!r.requiresComment,
      }));
    },
  };

  const employees: RbpApi['employees'] = {
    list: (locationId?: string, signal?: AbortSignal) =>
      client.get<EmployeeSummary[]>(p('/employees'), {
        query: { locationId, pageSize: 200 },
        signal,
      }),
  };

  const audit: RbpApi['audit'] = {
    // BE-GAP B10: every filter breaks the backend's SQL, so read the newest 500 and filter here.
    list: async (params: AuditListParams = {}, signal?: AbortSignal) => {
      const rows = await fetchAllPages(
        (page, pageSize) =>
          client.get<{ items: Row[]; total: number }>(p('/audit-events'), {
            query: { page, pageSize },
            signal,
          }),
        5,
        // The audit list answers 400 above 100 rows a page (not in BACKEND_TICKET_PAGE_SIZE).
        LEGACY_PAGE,
      );
      const search = params.search?.toLowerCase();
      const events = rows.map(toAuditEvent).filter((e) => {
        if (params.entity && e.entity !== params.entity) return false;
        if (params.entityId && e.entityId !== params.entityId) return false;
        if (params.action && e.action !== params.action) return false;
        if (params.actionPrefix && !e.action.startsWith(params.actionPrefix)) return false;
        if (params.employeeId && e.employee?.id !== params.employeeId) return false;
        if (params.userId && e.userId !== params.userId) return false;
        if (params.locationId && e.locationId !== params.locationId) return false;
        if (params.sensitive && !e.employee) return false;
        if (params.from && e.at < params.from) return false;
        if (params.to && e.at > params.to) return false;
        if (search) {
          const text = `${e.action} ${e.entity} ${e.entityLabel ?? ''} ${e.userName}`.toLowerCase();
          if (!text.includes(search)) return false;
        }
        return true;
      });
      return asPage(events, params.page ?? 1, params.pageSize ?? 25);
    },
  };

  return { auth, identity, reasons, employees, audit };
}

function toAuditEvent(row: Row): AuditEvent {
  const employee = row.employee as Row | null;
  return {
    id: row.id,
    tenantId: row.tenantId,
    locationId: row.locationId ?? null,
    deviceId: row.deviceId ?? null,
    userId: row.userId,
    userName: row.userName,
    employee:
      employee?.id || row.employeeId
        ? {
            id: employee?.id ?? row.employeeId,
            code: employee?.code ?? '',
            fullName: employee?.fullName ?? employee?.name ?? '',
          }
        : null,
    permission: row.permission ?? null,
    action: row.action,
    entity: row.entity,
    entityId: row.entityId,
    ...(row.entityLabel ? { entityLabel: row.entityLabel } : {}),
    before: row.before ?? null,
    after: row.after ?? null,
    reason: row.reason ?? null,
    locationName: row.locationName ?? null,
    deviceName: row.deviceName ?? null,
    at: iso(row.at),
  };
}
