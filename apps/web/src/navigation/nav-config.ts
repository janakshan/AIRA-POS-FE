import type { FeatureCode, Permission } from '@rbp/types';
import { isPendingRelease } from '@/lib/integration';
import {
  BarChart3Icon,
  BoxesIcon,
  CakeSliceIcon,
  LayoutDashboardIcon,
  MapPinnedIcon,
  type LucideIcon,
  SettingsIcon,
  ShoppingBagIcon,
  ShoppingCartIcon,
  TagsIcon,
  TruckIcon,
  UsersIcon,
  UsersRoundIcon,
} from 'lucide-react';

export type Phase = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'Later';

/** Tenant entitlement AND user permission — both must pass (ADR-011). */
export interface AccessRequirement {
  feature?: FeatureCode;
  permission?: Permission;
  /** Also allowed with any of these instead (e.g. riders on the delivery list). */
  orPermissions?: Permission[];
}

export interface NavItem extends AccessRequirement {
  /** Stable key, also the i18n key under nav:items. */
  key: string;
  path: string;
  /** Screen catalog ID (02_Prototype/03_SCREEN_CATALOG.md). Undefined = not yet assigned. */
  screenId?: string;
  phase: Phase;
  /** Opens a dedicated full-screen layout (POS, kitchen) instead of the admin shell. */
  fullscreen?: boolean;
  /**
   * Go-live release whose backend serves this screen; absent = release 1. While `VITE_RELEASE` is
   * lower the screen is pending: listed with a Needs API badge and opening an info page instead
   * of the real screen (backend-doc/phase-1/13 §3.2).
   */
  release?: number;
}

export interface NavGroup {
  key: string;
  icon: LucideIcon;
  items: NavItem[];
}

export const DASHBOARD_ITEM: NavItem & { icon: LucideIcon } = {
  key: 'dashboard',
  path: '/',
  screenId: 'DASH-001',
  phase: 'P1',
  permission: 'dashboard.view',
  icon: LayoutDashboardIcon,
};

/** DASH-002: today across locations. Only offered to users with more than one location. */
export const LOCATION_DASHBOARD_ITEM: NavItem & { icon: LucideIcon } = {
  key: 'locationDashboard',
  path: '/dashboard/locations',
  screenId: 'DASH-002',
  phase: 'P5',
  permission: 'report.sales.view',
  icon: MapPinnedIcon,
};

/** Information architecture (02_Prototype/02_INFORMATION_ARCHITECTURE.md). */
const ALL_GROUPS: NavGroup[] = [
  {
    key: 'sales',
    icon: ShoppingCartIcon,
    items: [
      {
        key: 'retailPos',
        path: '/pos',
        screenId: 'POS-001',
        phase: 'P2',
        feature: 'POS_RETAIL',
        permission: 'pos.sale.create',
        fullscreen: true,
      },
      {
        key: 'restaurantPos',
        path: '/sales/restaurant',
        screenId: 'REST-002',
        phase: 'P3',
        feature: 'POS_RESTAURANT',
        permission: 'pos.sale.create',
      },
      {
        key: 'orders',
        path: '/sales/orders',
        screenId: 'SAL-001',
        phase: 'P2',
        permission: 'pos.sale.create',
      },
      {
        key: 'tables',
        path: '/sales/tables',
        screenId: 'REST-001',
        phase: 'P3',
        feature: 'TABLE_MANAGEMENT',
        permission: 'restaurant.table.manage',
      },
      {
        key: 'kitchen',
        path: '/kitchen',
        screenId: 'KOT-003',
        phase: 'P3',
        feature: 'KOT',
        permission: 'kot.view',
        fullscreen: true,
      },
      {
        key: 'deliveries',
        path: '/sales/deliveries',
        screenId: 'DEL-001',
        phase: 'P5',
        feature: 'DELIVERY',
        permission: 'delivery.manage',
        orPermissions: ['delivery.deliver'],
      },
      {
        // POS-014 (A-422): close the location's day, print the Z report (OFFLINE-06).
        key: 'dayEnd',
        path: '/sales/day-end',
        screenId: 'POS-014',
        phase: 'P5',
        permission: 'pos.dayEnd.close',
      },
    ],
  },
  {
    key: 'catalog',
    icon: TagsIcon,
    items: [
      {
        key: 'products',
        path: '/catalog/products',
        screenId: 'CAT-003',
        phase: 'P1',
        permission: 'catalog.view',
      },
      {
        key: 'categories',
        path: '/catalog/categories',
        screenId: 'CAT-001',
        phase: 'P1',
        permission: 'catalog.view',
      },
      {
        key: 'locationProducts',
        path: '/catalog/location-products',
        screenId: 'CAT-005',
        phase: 'P1',
        permission: 'catalog.manage',
      },
      {
        key: 'pricing',
        path: '/catalog/pricing',
        release: 2,
        screenId: 'CAT-006',
        phase: 'P1',
        permission: 'catalog.manage',
      },
      {
        key: 'quickPad',
        path: '/catalog/quick-pad',
        screenId: 'CAT-007',
        phase: 'P1',
        permission: 'catalog.manage',
      },
    ],
  },
  {
    key: 'customers',
    icon: UsersIcon,
    items: [
      {
        key: 'customers',
        path: '/customers',
        screenId: 'CUS-001',
        phase: 'P4',
        permission: 'customer.view',
      },
      {
        key: 'externalShops',
        path: '/customers/external-shops',
        release: 2,
        screenId: 'WHO-001',
        phase: 'P5',
        feature: 'WHOLESALE',
        permission: 'wholesale.manage',
      },
    ],
  },
  {
    key: 'inventory',
    icon: BoxesIcon,
    items: [
      {
        key: 'stock',
        path: '/inventory/stock',
        screenId: 'INV-001',
        phase: 'P4',
        feature: 'INVENTORY',
        permission: 'inventory.view',
      },
      {
        key: 'stockMovement',
        path: '/inventory/movements',
        screenId: 'INV-003',
        phase: 'P4',
        feature: 'INVENTORY',
        permission: 'inventory.view',
      },
      {
        key: 'transfers',
        path: '/inventory/transfers',
        screenId: 'INV-005',
        phase: 'P4',
        release: 2,
        feature: 'INVENTORY',
        permission: 'inventory.transfer',
      },
      {
        key: 'adjustments',
        path: '/inventory/adjustments',
        screenId: 'INV-004',
        phase: 'P4',
        feature: 'INVENTORY',
        permission: 'inventory.adjust',
      },
      {
        key: 'lowStock',
        path: '/inventory/low-stock',
        screenId: 'INV-006',
        phase: 'P4',
        feature: 'INVENTORY',
        permission: 'inventory.view',
      },
    ],
  },
  {
    key: 'purchasing',
    icon: ShoppingBagIcon,
    items: [
      {
        key: 'suppliers',
        path: '/purchasing/suppliers',
        release: 2,
        screenId: 'PUR-001',
        phase: 'P5',
        feature: 'PURCHASING',
        permission: 'purchasing.manage',
      },
      {
        key: 'purchaseOrders',
        path: '/purchasing/orders',
        release: 2,
        screenId: 'PUR-003',
        phase: 'P5',
        feature: 'PURCHASING',
        permission: 'purchasing.manage',
      },
      {
        key: 'goodsReceiving',
        path: '/purchasing/receiving',
        release: 2,
        screenId: 'PUR-004',
        phase: 'P5',
        feature: 'PURCHASING',
        permission: 'purchasing.manage',
      },
    ],
  },
  {
    key: 'production',
    icon: CakeSliceIcon,
    items: [
      {
        key: 'ingredients',
        path: '/production/ingredients',
        release: 2,
        screenId: 'REC-001',
        phase: 'P5',
        feature: 'RECIPES',
        permission: 'production.manage',
      },
      {
        key: 'recipes',
        path: '/production/recipes',
        release: 2,
        screenId: 'REC-002',
        phase: 'P5',
        feature: 'RECIPES',
        permission: 'production.manage',
      },
      {
        key: 'portions',
        path: '/production/portions',
        release: 2,
        screenId: 'REC-004',
        phase: 'P5',
        feature: 'RECIPES',
        permission: 'production.manage',
      },
      {
        // The kitchen runs the prepared queue too; on the server it is part of KOT (A-404).
        key: 'prepared',
        path: '/production/prepared',
        screenId: 'REC-005',
        phase: 'P5',
        feature: 'KOT',
        permission: 'kot.manage',
      },
      {
        key: 'bakeryProduction',
        path: '/production/bakery',
        release: 2,
        screenId: 'BAK-001',
        phase: 'P5',
        feature: 'BAKERY_PRODUCTION',
        permission: 'production.manage',
      },
      {
        key: 'productionPlan',
        path: '/production/plan',
        release: 2,
        screenId: 'BAK-002',
        phase: 'P5',
        feature: 'BAKERY_PRODUCTION',
        permission: 'production.manage',
      },
      {
        key: 'productionBatches',
        path: '/production/batches',
        release: 2,
        screenId: 'BAK-003',
        phase: 'P5',
        feature: 'BAKERY_PRODUCTION',
        permission: 'production.manage',
      },
      {
        key: 'finishedGoods',
        path: '/production/finished-goods',
        release: 2,
        screenId: 'BAK-004',
        phase: 'P5',
        feature: 'BAKERY_PRODUCTION',
        permission: 'production.manage',
      },
      {
        key: 'wastage',
        path: '/production/wastage',
        release: 2,
        screenId: 'BAK-005',
        phase: 'P5',
        feature: 'BAKERY_PRODUCTION',
        permission: 'production.manage',
      },
      {
        // Not in the screen catalog: assigned BAK-006 (A-309).
        key: 'productionFormulas',
        path: '/production/formulas',
        release: 2,
        screenId: 'BAK-006',
        phase: 'P5',
        feature: 'BAKERY_PRODUCTION',
        permission: 'production.manage',
      },
    ],
  },
  {
    key: 'wholesale',
    icon: TruckIcon,
    items: [
      {
        key: 'fieldSales',
        path: '/wholesale/field-sales',
        release: 2,
        screenId: 'WHO-003',
        phase: 'P5',
        feature: 'FIELD_SALES',
        permission: 'wholesale.manage',
      },
      {
        key: 'routes',
        path: '/wholesale/routes',
        release: 2,
        screenId: 'WHO-006',
        phase: 'P5',
        feature: 'WHOLESALE',
        permission: 'wholesale.manage',
      },
      {
        key: 'collections',
        path: '/wholesale/collections',
        release: 2,
        screenId: 'WHO-004',
        phase: 'P5',
        feature: 'WHOLESALE',
        permission: 'wholesale.manage',
      },
      {
        key: 'returns',
        path: '/wholesale/returns',
        release: 2,
        screenId: 'WHO-005',
        phase: 'P5',
        feature: 'WHOLESALE',
        permission: 'wholesale.manage',
      },
      {
        // A-310: owner and manager only; reps sell at these prices but can't change them.
        key: 'wholesalePrices',
        path: '/wholesale/prices',
        release: 2,
        phase: 'P5',
        feature: 'WHOLESALE',
        permission: 'wholesale.prices',
      },
    ],
  },
  {
    key: 'staff',
    icon: UsersRoundIcon,
    items: [
      {
        key: 'employees',
        path: '/staff/employees',
        screenId: 'HR-001',
        phase: 'P5',
        feature: 'HR',
        permission: 'staff.view',
      },
      {
        key: 'attendance',
        path: '/staff/attendance',
        release: 2,
        screenId: 'HR-003',
        phase: 'P5',
        feature: 'ATTENDANCE',
        permission: 'staff.view',
      },
      {
        key: 'shifts',
        path: '/staff/shifts',
        screenId: 'HR-004',
        phase: 'P5',
        // The cash drawer needs HR only; the page shows the roster tab when ATTENDANCE is on too.
        feature: 'HR',
        permission: 'staff.manage',
      },
      {
        key: 'staffMeals',
        path: '/staff/meals',
        screenId: 'HR-005',
        phase: 'P5',
        feature: 'HR',
        permission: 'staff.manage',
      },
      {
        key: 'foodAllowance',
        path: '/staff/allowance',
        screenId: 'HR-006',
        phase: 'P5',
        release: 2,
        feature: 'HR',
        permission: 'staff.manage',
      },
    ],
  },
  {
    key: 'reports',
    icon: BarChart3Icon,
    items: [
      {
        key: 'salesReport',
        path: '/reports/sales',
        screenId: 'REP-001',
        phase: 'P5',
        permission: 'report.sales.view',
      },
      {
        key: 'productSales',
        path: '/reports/products',
        screenId: 'REP-002',
        phase: 'P5',
        permission: 'report.sales.view',
      },
      {
        key: 'locationSales',
        path: '/reports/locations',
        screenId: 'REP-003',
        phase: 'P5',
        permission: 'report.sales.view',
      },
      {
        key: 'inventoryReport',
        path: '/reports/inventory',
        screenId: 'REP-004',
        phase: 'P5',
        feature: 'INVENTORY',
        permission: 'report.sales.view',
      },
      {
        key: 'voidsReport',
        path: '/reports/voids',
        screenId: 'REP-005',
        phase: 'P5',
        permission: 'report.sales.view',
      },
      {
        key: 'staffReport',
        path: '/reports/staff',
        screenId: 'REP-007',
        phase: 'P5',
        release: 2,
        feature: 'HR',
        permission: 'staff.view',
      },
      {
        key: 'auditReport',
        path: '/reports/audit',
        screenId: 'REP-006',
        phase: 'P2',
        permission: 'report.audit.view',
      },
      {
        // A-401: drawer openings outside a sale (GET /pos-config/drawer-events).
        key: 'drawerReport',
        path: '/reports/drawer',
        screenId: 'REP-008',
        phase: 'P5',
        permission: 'report.audit.view',
      },
    ],
  },
  {
    key: 'settings',
    icon: SettingsIcon,
    items: [
      {
        key: 'business',
        path: '/settings/business',
        screenId: 'SET-001',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'locations',
        path: '/settings/locations',
        screenId: 'SET-002',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'users',
        path: '/settings/users',
        screenId: 'SET-003',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'roles',
        path: '/settings/roles',
        screenId: 'SET-004',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'devices',
        path: '/settings/devices',
        screenId: 'SET-005',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'payments',
        path: '/settings/payments',
        screenId: 'SET-006',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'charges',
        path: '/settings/charges',
        screenId: 'SET-007',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'printers',
        path: '/settings/printers',
        screenId: 'SET-008',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'languages',
        path: '/settings/languages',
        screenId: 'SET-009',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        key: 'features',
        path: '/settings/features',
        screenId: 'SET-010',
        phase: 'P5',
        permission: 'settings.manage',
      },
      {
        // Offline selling: tills' sync state and what an owner should review (plan §10.7).
        key: 'offlineSync',
        path: '/settings/offline-sync',
        screenId: 'SET-012',
        phase: 'P5',
        // OFFLINE-11: the review list's own permission (owner, manager).
        permission: 'sync.issues.view',
      },
      {
        key: 'apiIntegration',
        path: '/settings/api-integration',
        screenId: 'SET-011',
        phase: 'P5',
        permission: 'settings.manage',
      },
    ],
  },
];

/** Every screen, connected or pending; pending ones open the Needs API page. */
export const NAV_GROUPS: NavGroup[] = ALL_GROUPS;

export const ALL_NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/** Whether the connected backend serves this screen yet. */
export const isPendingScreen = (item: Pick<NavItem, 'release'>): boolean =>
  isPendingRelease(item.release);

/** Whether a screen is connected — for in-page links to it. */
export const isScreenLive = (key: string): boolean => {
  const item = ALL_NAV_ITEMS.find((i) => i.key === key);
  return !!item && !isPendingScreen(item);
};
