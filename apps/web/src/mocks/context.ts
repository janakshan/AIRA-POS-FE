import type { FeatureCode, Location, MeResponse, Permission, Role } from '@rbp/types';
import { db } from './db';
import { MockHttpError } from './http';

/**
 * Mirrors the backend auth context: tenant and user are derived from the token,
 * never from a browser-supplied tenant id. Location/device come from headers and are validated.
 */
const TOKEN_PREFIX = 'mock.';

/**
 * Access-token lifetime. The backend's is 15 min (JWT_ACCESS_TTL); the mock's is long so demos
 * never expire mid-sale. Tests shorten it to exercise POST /auth/refresh.
 */
export const mockTokens = { lifetimeMs: 12 * 60 * 60 * 1000 };

interface TokenPayload {
  tu?: string;
  iat?: number;
  /** Absent on tokens issued before expiry existed = never expires. */
  exp?: number;
  /** ADM support session: the platform admin acting as this user (can't be refreshed). */
  sup?: string;
}

export function issueToken(
  tenantUserId: string,
  opts: { lifetimeMs?: number; support?: string } = {},
): { accessToken: string; expiresAt: string } {
  const iat = Date.now();
  const exp = iat + (opts.lifetimeMs ?? mockTokens.lifetimeMs);
  const payload: TokenPayload = {
    tu: tenantUserId,
    iat,
    exp,
    ...(opts.support ? { sup: opts.support } : {}),
  };
  return {
    accessToken: `${TOKEN_PREFIX}${btoa(JSON.stringify(payload))}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

function readToken(header: string | null): TokenPayload | null {
  const token = header?.replace(/^Bearer\s+/i, '');
  if (!token?.startsWith(TOKEN_PREFIX)) return null;
  try {
    return JSON.parse(atob(token.slice(TOKEN_PREFIX.length))) as TokenPayload;
  } catch {
    return null;
  }
}

/**
 * Whose session a refresh continues. The backend reads its httpOnly `rbp_rt` cookie (P1-02 §A4);
 * the mock has no such cookie in tests, so the (possibly expired) access token stands in for it.
 */
export function refreshingTenantUser(request: Request): string | null {
  const token = readToken(request.headers.get('Authorization'));
  // A support session ends when its token does: it is never refreshed into a normal one.
  if (!token?.tu || token.sup) return null;
  // ADM-004: an admin signed this user out — the old session can't be continued.
  return isRevoked(token.tu, token.iat ?? 0) ? null : token.tu;
}

/** Tokens issued before the admin's "sign out" for that user no longer count. */
function isRevoked(tenantUserId: string, issuedAt: number): boolean {
  const revokedAt = db.get().sessionsRevokedAt?.[tenantUserId];
  return !!revokedAt && issuedAt < Date.parse(revokedAt);
}

/** Note a device's check-in for the admin console, at most once a minute (each write saves the db). */
function touchDevice(deviceId: string) {
  const last = db.get().deviceLastSeen?.[deviceId];
  if (last && Date.now() - Date.parse(last) < 60_000) return;
  db.update((d) => {
    d.deviceLastSeen = { ...d.deviceLastSeen, [deviceId]: new Date().toISOString() };
  });
}

export interface MockContext {
  me: MeResponse;
  permissions: Set<Permission>;
  features: Set<FeatureCode>;
}

export function allowedLocations(tenantId: string, locationIds: string[]): Location[] {
  return db
    .get()
    .locations.filter(
      (l) =>
        l.tenantId === tenantId &&
        l.isActive &&
        (locationIds.length === 0 || locationIds.includes(l.id)),
    );
}

export function resolveContext(
  request: Request,
  opts: { requireLocation?: boolean } = {},
): MockContext {
  const state = db.get();
  const token = readToken(request.headers.get('Authorization'));
  if (token?.exp !== undefined && token.exp <= Date.now())
    throw new MockHttpError('UNAUTHENTICATED', 401, 'Access token expired');
  const tenantUser = state.tenantUsers.find((t) => t.id === token?.tu);
  if (!tenantUser) throw new MockHttpError('UNAUTHENTICATED', 401, 'Not signed in');
  // SET-003: a deactivated login is signed out on its next request.
  if (tenantUser.status === 'INACTIVE')
    throw new MockHttpError('UNAUTHENTICATED', 401, 'This sign-in has been deactivated');

  const tenant = state.tenants.find((t) => t.id === tenantUser.tenantId);
  const user = state.users.find((u) => u.id === tenantUser.userId);
  if (!tenant || !user)
    throw new MockHttpError('UNAUTHENTICATED', 401, 'Session is no longer valid');
  if (token && isRevoked(tenantUser.id, token.iat ?? 0))
    throw new MockHttpError('UNAUTHENTICATED', 401, 'You were signed out by support', {
      reason: 'SESSION_REVOKED',
    });
  // ADM-004: a suspended tenant is signed out on its next request.
  if (tenant.status === 'SUSPENDED')
    throw new MockHttpError('UNAUTHENTICATED', 401, 'This business account is suspended', {
      reason: 'TENANT_SUSPENDED',
    });

  const roles: Role[] = state.roles.filter((r) => tenantUser.roleIds.includes(r.id));
  const permissions = [...new Set(roles.flatMap((r) => r.permissions))];
  const features = state.features[tenant.id] ?? [];
  const locations = allowedLocations(tenant.id, tenantUser.locationIds);

  const locationHeader = request.headers.get('X-Location-Id');
  let currentLocation: Location | null = null;
  if (locationHeader) {
    currentLocation = locations.find((l) => l.id === locationHeader) ?? null;
    if (!currentLocation) {
      throw new MockHttpError(
        'LOCATION_NOT_ALLOWED',
        403,
        'Location is not available to this user',
        {
          locationId: locationHeader,
        },
      );
    }
  } else if (opts.requireLocation) {
    throw new MockHttpError('VALIDATION_FAILED', 400, 'X-Location-Id header is required');
  }

  const deviceHeader = request.headers.get('X-Device-Id');
  // ADM-004: a device blocked from the admin console can't be used.
  if (deviceHeader && state.deviceBlocked?.[deviceHeader])
    throw new MockHttpError('FORBIDDEN', 403, 'This device has been blocked', {
      reason: 'DEVICE_BLOCKED',
    });
  const device =
    state.devices.find(
      (d) =>
        d.id === deviceHeader &&
        d.tenantId === tenant.id &&
        d.isActive &&
        (!currentLocation || d.locationId === currentLocation.id),
    ) ?? null;

  if (device) touchDevice(device.id);

  const { password: _password, ...publicUser } = user;
  return {
    me: {
      user: publicUser,
      tenant,
      tenantUser,
      roles,
      permissions,
      features,
      limits: state.limits[tenant.id] ?? {},
      locations,
      currentLocation,
      device,
    },
    permissions: new Set(permissions),
    features: new Set(features),
  };
}

export function requirePermission(ctx: MockContext, permission: Permission): void {
  if (!ctx.permissions.has(permission)) {
    throw new MockHttpError('FORBIDDEN', 403, `Missing permission ${permission}`, { permission });
  }
}

export function requireFeature(ctx: MockContext, feature: FeatureCode): void {
  if (!ctx.features.has(feature)) {
    throw new MockHttpError('FEATURE_NOT_ENABLED', 403, `Feature ${feature} is not enabled`, {
      feature,
    });
  }
}
