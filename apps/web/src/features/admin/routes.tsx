import type { RouteObject } from 'react-router';

/**
 * ADM-* platform admin (tenant onboarding). Outside the tenant login and shell: the operator's
 * `X-Admin-Key` is the only gate. Lazy, so none of it is in the main bundle.
 */
export const adminRoute: RouteObject = {
  path: '/admin',
  lazy: async () => ({
    Component: (await import('./components/admin-layout')).AdminLayout,
  }),
  children: [
    {
      index: true,
      lazy: async () => ({
        Component: (await import('./pages/overview-page')).OverviewPage,
      }),
    },
    {
      path: 'tenants',
      lazy: async () => ({
        Component: (await import('./pages/tenant-list-page')).TenantListPage,
      }),
    },
    {
      path: 'tenants/new',
      lazy: async () => ({
        Component: (await import('./pages/tenant-create-page')).TenantCreatePage,
      }),
    },
    {
      path: 'tenants/new/done',
      lazy: async () => ({
        Component: (await import('./pages/tenant-created-page')).TenantCreatedPage,
      }),
    },
    {
      path: 'announcements',
      lazy: async () => ({
        Component: (await import('./pages/announcements-page')).AnnouncementsPage,
      }),
    },
    {
      path: 'billing',
      lazy: async () => ({
        Component: (await import('./pages/billing-page')).BillingPage,
      }),
    },
    {
      path: 'plans',
      lazy: async () => ({
        Component: (await import('./pages/plans-page')).PlansPage,
      }),
    },
    {
      path: 'admins',
      lazy: async () => ({
        Component: (await import('./pages/admins-page')).AdminsPage,
      }),
    },
    {
      path: 'tenants/:id',
      lazy: async () => ({
        Component: (await import('./pages/tenant-detail-page')).TenantDetailPage,
      }),
    },
  ],
};
