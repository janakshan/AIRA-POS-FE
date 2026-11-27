import type { LoginRequest, LoginResponse } from '@rbp/types';
import { http, HttpResponse } from 'msw';
import { issueToken, refreshingTenantUser } from '../context';
import { db } from '../db';
import { API, handle, MockHttpError } from '../http';

export const authHandlers = [
  http.post(
    `${API}/auth/login`,
    handle(async ({ request }) => {
      const body = (await request.json()) as LoginRequest;
      const state = db.get();
      const user = state.users.find((u) => u.email.toLowerCase() === body.email?.toLowerCase());
      if (!user || user.password !== body.password) {
        throw new MockHttpError('INVALID_CREDENTIALS', 401, 'Email or password is incorrect');
      }
      // Prototype: a user belongs to one tenant. Multi-tenant membership would add a tenant picker here.
      const membership = state.tenantUsers.find((t) => t.userId === user.id);
      if (!membership) throw new MockHttpError('FORBIDDEN', 403, 'User has no tenant membership');
      if (membership.status === 'INACTIVE') {
        throw new MockHttpError('FORBIDDEN', 403, 'This sign-in has been deactivated', {
          reason: 'ACCOUNT_DISABLED',
        });
      }
      // ADM-004: nobody signs in to a suspended business.
      if (state.tenants.find((t) => t.id === membership.tenantId)?.status === 'SUSPENDED') {
        throw new MockHttpError('FORBIDDEN', 403, 'This business account is suspended', {
          reason: 'TENANT_SUSPENDED',
        });
      }
      db.update((d) => {
        d.lastLoginAt = { ...d.lastLoginAt, [membership.id]: new Date().toISOString() };
      });
      const { password: _password, ...publicUser } = user;
      const { accessToken, expiresAt } = issueToken(membership.id);
      return HttpResponse.json<LoginResponse>({
        accessToken,
        accessTokenExpiresAt: expiresAt,
        user: publicUser,
      });
    }),
  ),

  /** P1-02 §5.2: a new access token for the same sign-in, unless it was deactivated. */
  http.post(
    `${API}/auth/refresh`,
    handle(({ request }) => {
      const state = db.get();
      const membership = state.tenantUsers.find((t) => t.id === refreshingTenantUser(request));
      const user = state.users.find((u) => u.id === membership?.userId);
      const suspended =
        state.tenants.find((t) => t.id === membership?.tenantId)?.status === 'SUSPENDED';
      if (!membership || !user || membership.status === 'INACTIVE' || suspended) {
        throw new MockHttpError('UNAUTHENTICATED', 401, 'Session is no longer valid');
      }
      const { password: _password, ...publicUser } = user;
      const { accessToken, expiresAt } = issueToken(membership.id);
      return HttpResponse.json<LoginResponse>({
        accessToken,
        accessTokenExpiresAt: expiresAt,
        user: publicUser,
      });
    }),
  ),

  http.post(
    `${API}/auth/logout`,
    handle(() => new HttpResponse(null, { status: 204 })),
  ),
];
