import { createBrowserRouter, Navigate, Outlet, type RouteObject } from 'react-router';
import { RequireAccess, RequireAuth, RequireLocation } from '@/features/auth/components/guards';
import { LoginPage } from '@/features/auth/pages/login-page';
import { SelectLocationPage } from '@/features/auth/pages/select-location-page';
import { adminRoute } from '@/features/admin/routes';
import { auditRoutes } from '@/features/audit/routes';
import { DISPLAY_PATH } from '@/features/customer-display/lib/channel';
import { catalogRoutes } from '@/features/catalog/routes';
import { customerRoutes } from '@/features/customers/routes';
import { deliveryRoutes } from '@/features/delivery/routes';
import { guideRoute } from '@/features/guide/routes';
import { inventoryRoutes } from '@/features/inventory/routes';
import { productionRoutes } from '@/features/production/routes';
import { purchasingRoutes } from '@/features/purchasing/routes';
import { recipeRoutes } from '@/features/recipes/routes';
import { reportRoutes } from '@/features/reports/routes';
import { settingsRoutes } from '@/features/settings/routes';
import { staffRoutes } from '@/features/staff/routes';
import { wholesaleRoutes } from '@/features/wholesale/routes';
import { KitchenBoardPage } from '@/features/kitchen/pages/kitchen-board-page';
import { orderRoutes } from '@/features/orders/routes';
import { PendingRoute } from '@/features/placeholders/pending-route';
import { PlaceholderPage } from '@/features/placeholders/placeholder-page';
import { PosHomePage } from '@/features/pos/pages/pos-home-page';
import { restaurantRoutes } from '@/features/restaurant/routes';
import { HomeRoute } from '@/features/system/home-route';
import { NotFoundPage } from '@/features/system/not-found-page';
import { RouteErrorPage } from '@/features/system/route-error-page';
import { ClassicSalePage } from '@/features/pos/classic/classic-sale-page';
import { ClassicToolsPage } from '@/features/pos/classic/classic-tools-page';
import { ClassicReportsPage } from '@/features/pos/classic/classic-reports-page';
import { CurrentSalesPage } from '@/features/pos/classic/current-sales-page';
import { ClassicHomePage } from '@/features/ui-mode/classic-home-page';
import { ModeSwitch } from '@/features/ui-mode/mode-switch';
import { AppShell } from '@/layouts/app-shell';
import { ClassicPosLayout } from '@/layouts/classic-pos-layout';
import { ClassicShell } from '@/layouts/classic-shell';
import { KitchenLayout } from '@/layouts/kitchen-layout';
import { PosLayout } from '@/layouts/pos-layout';
import { env } from '@/lib/env';
import {
  ALL_NAV_ITEMS,
  isPendingScreen,
  LOCATION_DASHBOARD_ITEM,
  type NavItem,
} from '@/navigation/nav-config';
import { RootLayout } from './root-layout';

function byKey(key: string): NavItem {
  const item = ALL_NAV_ITEMS.find((i) => i.key === key);
  if (!item) throw new Error(`Unknown nav item "${key}"`);
  return item;
}

/** Real pages per nav key (lazy). Nav items without an entry still show the placeholder. */
const PAGE_ROUTES: Record<string, RouteObject[]> = {
  ...catalogRoutes,
  ...orderRoutes,
  ...auditRoutes,
  ...restaurantRoutes,
  ...customerRoutes,
  ...inventoryRoutes,
  ...purchasingRoutes,
  ...recipeRoutes,
  ...productionRoutes,
  ...wholesaleRoutes,
  ...deliveryRoutes,
  ...staffRoutes,
  ...reportRoutes,
  ...settingsRoutes,
};

/**
 * Every IA route is registered from nav-config so URLs, guards and screen IDs stay in one place.
 * The nav item's feature + permission guard wraps the page and any detail routes below it.
 * A screen the backend doesn't serve yet runs on demo data under a Needs API banner
 * (PendingRoute), or shows the Needs API info page when only connected modules are wanted.
 */
const shellRoutes: RouteObject[] = ALL_NAV_ITEMS.filter((i) => !i.fullscreen).map((item) => ({
  path: item.path.slice(1),
  element: isPendingScreen(item) ? (
    <PendingRoute item={item} />
  ) : (
    <RequireAccess
      feature={item.feature}
      permission={item.permission}
      {...(item.orPermissions ? { orPermissions: item.orPermissions } : {})}
    >
      <Outlet />
    </RequireAccess>
  ),
  children: PAGE_ROUTES[item.key] ?? [{ index: true, element: <PlaceholderPage item={item} /> }],
}));

/** DASH-002 sits beside the dashboard, outside the IA groups, so it is wired here. */
const locationDashboardRoute: RouteObject = {
  path: LOCATION_DASHBOARD_ITEM.path.slice(1),
  element: (
    <RequireAccess
      feature={LOCATION_DASHBOARD_ITEM.feature}
      permission={LOCATION_DASHBOARD_ITEM.permission}
    >
      <Outlet />
    </RequireAccess>
  ),
  children: [
    {
      index: true,
      lazy: async () => ({
        Component: (await import('@/features/dashboard/pages/location-dashboard-page'))
          .LocationDashboardPage,
      }),
    },
  ],
};

/** DS-001 UI Kit: mock/dev builds only, lazy-loaded so it never ships in the real bundle's main chunk. */
const designSystemRoutes: RouteObject[] =
  env.devtoolsEnabled || import.meta.env.DEV
    ? [
        {
          path: 'design-system',
          lazy: async () => ({
            Component: (await import('@/features/design-system/pages/design-system-page'))
              .DesignSystemPage,
          }),
        },
      ]
    : [];

const pos = byKey('retailPos');
const kitchen = byKey('kitchen');

export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    errorElement: <RouteErrorPage />,
    children: [
      { path: '/login', element: <LoginPage /> },
      guideRoute,
      // ADM-* platform admin: its own key gate, no tenant login.
      adminRoute,
      {
        path: '/support-session',
        lazy: async () => ({
          Component: (await import('@/features/support-session/support-session-start'))
            .SupportSessionStart,
        }),
      },
      {
        element: <RequireAuth />,
        children: [
          { path: '/select-location', element: <SelectLocationPage /> },
          {
            element: <RequireLocation />,
            children: [
              {
                path: '/',
                // Classic / Modern screen style (SET-001, SET-005): same routes, other frame.
                element: <ModeSwitch modern={<AppShell />} classic={<ClassicShell />} />,
                children: [
                  {
                    index: true,
                    element: <ModeSwitch modern={<HomeRoute />} classic={<ClassicHomePage />} />,
                  },
                  locationDashboardRoute,
                  ...designSystemRoutes,
                  ...shellRoutes,
                  { path: '*', element: <NotFoundPage /> },
                ],
              },
              {
                path: '/pos',
                element: (
                  <RequireAccess feature={pos.feature} permission={pos.permission}>
                    <ModeSwitch modern={<PosLayout />} classic={<ClassicPosLayout />} />
                  </RequireAccess>
                ),
                children: [
                  {
                    index: true,
                    element: <ModeSwitch modern={<PosHomePage />} classic={<ClassicSalePage />} />,
                  },
                  // Classic-only screens; the Modern POS has these as dialogs on the sale screen.
                  {
                    path: 'current',
                    element: (
                      <ModeSwitch
                        modern={<Navigate to="/pos" replace />}
                        classic={<CurrentSalesPage />}
                      />
                    ),
                  },
                  {
                    path: 'tools',
                    element: (
                      <ModeSwitch
                        modern={<Navigate to="/pos" replace />}
                        classic={<ClassicToolsPage />}
                      />
                    ),
                  },
                  {
                    path: 'reports',
                    element: (
                      <ModeSwitch
                        modern={<Navigate to="/" replace />}
                        classic={<ClassicReportsPage />}
                      />
                    ),
                  },
                ],
              },
              {
                path: '/kitchen',
                element: (
                  <RequireAccess feature={kitchen.feature} permission={kitchen.permission}>
                    <KitchenLayout />
                  </RequireAccess>
                ),
                children: [{ index: true, element: <KitchenBoardPage /> }],
              },
              {
                // Second screen on dual-screen tills, opened from the POS (same machine).
                path: DISPLAY_PATH,
                lazy: async () => {
                  const { CustomerDisplayPage } =
                    await import('@/features/customer-display/pages/customer-display-page');
                  return {
                    element: (
                      <RequireAccess feature={pos.feature} permission={pos.permission}>
                        <CustomerDisplayPage />
                      </RequireAccess>
                    ),
                  };
                },
              },
            ],
          },
        ],
      },
    ],
  },
];

export const router = createBrowserRouter(routes);
