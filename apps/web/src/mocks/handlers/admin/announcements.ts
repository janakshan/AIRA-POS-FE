import type { Announcement, AnnouncementInput, TenantAnnouncement } from '@rbp/types';
import { newId } from '@rbp/utils';
import { announcementSchema } from '@rbp/validation';
import { http } from 'msw';
import { resolveContext } from '../../context';
import { db } from '../../db';
import { API, handle, MockHttpError, parseBody } from '../../http';
import { audit, json, requireAdmin } from './shared';

/** ADM-007 announcements: written in the console, shown as a banner in the tenant app. */

const isLive = (a: Announcement, now = new Date().toISOString()) =>
  !a.withdrawnAt && (!a.expiresAt || a.expiresAt > now);

export const adminAnnouncementHandlers = [
  http.get(
    `${API}/admin/announcements`,
    handle(({ request }) => {
      requireAdmin(request, 'tenants.view');
      return json([...db.get().announcements].reverse());
    }),
  ),

  http.post(
    `${API}/admin/announcements`,
    handle(async ({ request }) => {
      const by = requireAdmin(request, 'announcements.manage');
      const body = (await parseBody(request, announcementSchema)) as AnnouncementInput;
      const state = db.get();
      const tenants = body.tenantIds.map((id) => state.tenants.find((t) => t.id === id));
      if (tenants.some((t) => !t))
        throw new MockHttpError('VALIDATION_FAILED', 400, 'Unknown tenant', {
          fieldErrors: { tenantIds: 'Pick tenants from the list' },
        });
      const announcement: Announcement = {
        id: newId('ann'),
        ...body,
        createdAt: new Date().toISOString(),
        createdBy: by.name,
      };
      db.update((d) => {
        d.announcements.push(announcement);
        const targets = tenants.length ? tenants : d.tenants;
        for (const t of targets)
          audit(d, by, t!, 'ANNOUNCEMENT_SENT', `Announcement: ${body.title}`);
      });
      return json(announcement, 201);
    }),
  ),

  http.delete(
    `${API}/admin/announcements/:id`,
    handle(({ request, params }) => {
      requireAdmin(request, 'announcements.manage');
      const a = db.get().announcements.find((x) => x.id === params.id);
      if (!a) throw new MockHttpError('NOT_FOUND', 404, 'Announcement not found');
      db.update((d) => {
        d.announcements.find((x) => x.id === a.id)!.withdrawnAt = new Date().toISOString();
      });
      return json(db.get().announcements.find((x) => x.id === a.id));
    }),
  ),

  // Tenant app side: what this business should see now.
  http.get(
    `${API}/me/announcements`,
    handle(({ request }) => {
      const ctx = resolveContext(request);
      const tenantId = ctx.me.tenant.id;
      return json(
        db
          .get()
          .announcements.filter(
            (a) => isLive(a) && (a.tenantIds.length === 0 || a.tenantIds.includes(tenantId)),
          )
          .reverse()
          .map(({ id, title, body, level }): TenantAnnouncement => ({ id, title, body, level })),
      );
    }),
  ),
];
