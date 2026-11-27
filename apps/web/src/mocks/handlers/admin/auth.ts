import type { AdminInviteInput, AdminSession, PlatformAdmin } from '@rbp/types';
import { newId } from '@rbp/utils';
import { adminInviteSchema, adminLoginSchema, adminUpdateSchema } from '@rbp/validation';
import { http } from 'msw';
import { db, type MockDb } from '../../db';
import { API, handle, MockHttpError, parseBody } from '../../http';
import { fieldConflict } from '../settings';
import { generatedPassword, issueAdminToken, json, requireAdmin } from './shared';

/** ADM-006: named admin logins with roles; the session token travels in `X-Admin-Key`. */

const view = ({ password: _p, ...admin }: MockDb['platformAdmins'][number]): PlatformAdmin => admin;

function adminOr404(id: string) {
  const admin = db.get().platformAdmins.find((a) => a.id === id);
  if (!admin) throw new MockHttpError('NOT_FOUND', 404, 'Admin not found');
  return admin;
}

/** Never leave the platform without an active super admin. */
function keepASuper(id: string, next: Partial<PlatformAdmin>) {
  const supers = db
    .get()
    .platformAdmins.filter((a) => a.status === 'ACTIVE' && a.role === 'SUPER_ADMIN');
  const losing =
    supers.some((a) => a.id === id) &&
    ((next.role && next.role !== 'SUPER_ADMIN') || next.status === 'INACTIVE');
  if (losing && supers.length === 1)
    throw new MockHttpError('CONFLICT', 409, 'At least one active super admin must remain', {
      reason: 'LAST_SUPER_ADMIN',
    });
}

export const adminAuthHandlers = [
  http.post(
    `${API}/admin/auth/login`,
    handle(async ({ request }) => {
      const body = await parseBody(request, adminLoginSchema);
      const admin = db
        .get()
        .platformAdmins.find((a) => a.email.toLowerCase() === body.email.toLowerCase());
      if (!admin || admin.password !== body.password)
        throw new MockHttpError('INVALID_CREDENTIALS', 401, 'Email or password is incorrect');
      if (admin.status !== 'ACTIVE')
        throw new MockHttpError('FORBIDDEN', 403, 'This admin login has been turned off');
      db.update((d) => {
        d.platformAdmins.find((a) => a.id === admin.id)!.lastLoginAt = new Date().toISOString();
      });
      return json({
        token: issueAdminToken(admin.id),
        admin: view(adminOr404(admin.id)),
      } satisfies AdminSession);
    }),
  ),

  http.get(
    `${API}/admin/me`,
    handle(({ request }) => {
      const by = requireAdmin(request, 'tenants.view');
      const admin = db.get().platformAdmins.find((a) => a.id === by.id);
      return json(
        admin
          ? view(admin)
          : ({
              id: by.id,
              name: by.name,
              email: by.email,
              role: by.role,
              status: 'ACTIVE',
            } satisfies PlatformAdmin),
      );
    }),
  ),

  http.get(
    `${API}/admin/admins`,
    handle(({ request }) => {
      requireAdmin(request, 'admins.manage');
      return json(db.get().platformAdmins.map(view));
    }),
  ),

  http.post(
    `${API}/admin/admins`,
    handle(async ({ request }) => {
      requireAdmin(request, 'admins.manage');
      const body = (await parseBody(request, adminInviteSchema)) as AdminInviteInput;
      if (db.get().platformAdmins.some((a) => a.email.toLowerCase() === body.email.toLowerCase()))
        throw fieldConflict('That email already has an admin login', {
          email: 'Already an admin',
        });
      const password = generatedPassword();
      const admin = { id: newId('adm'), ...body, status: 'ACTIVE' as const, password };
      db.update((d) => {
        d.platformAdmins.push(admin);
      });
      return json({ admin: view(admin), password }, 201);
    }),
  ),

  http.patch(
    `${API}/admin/admins/:id`,
    handle(async ({ request, params }) => {
      requireAdmin(request, 'admins.manage');
      const admin = adminOr404(String(params.id));
      const body = await parseBody(request, adminUpdateSchema);
      keepASuper(admin.id, body);
      db.update((d) => {
        Object.assign(
          d.platformAdmins.find((a) => a.id === admin.id)!,
          body,
        );
      });
      return json(view(adminOr404(admin.id)));
    }),
  ),

  http.post(
    `${API}/admin/admins/:id/reset-password`,
    handle(({ request, params }) => {
      requireAdmin(request, 'admins.manage');
      const admin = adminOr404(String(params.id));
      const password = generatedPassword();
      db.update((d) => {
        d.platformAdmins.find((a) => a.id === admin.id)!.password = password;
      });
      return json({ email: admin.email, password });
    }),
  ),
];
