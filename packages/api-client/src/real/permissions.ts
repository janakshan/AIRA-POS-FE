import type { Permission, SensitiveActionCode } from '@rbp/types';

/**
 * Backend permission codes → the frontend's (BE-GAP B7). Codes not listed keep their name;
 * names the frontend doesn't know are dropped by `toFrontendPermissions`.
 */
const TO_FRONTEND: Record<string, Permission[]> = {
  'reports.view': ['report.sales.view'],
  // The audit log is served under settings.manage.
  'settings.manage': ['settings.manage', 'report.audit.view'],
  'pos.return.create': ['pos.refund'],
  'pos.sale.cancel': ['pos.item.cancel'],
  'pos.order.cancel': ['pos.item.cancel'],
  'restaurant.table.manage': ['restaurant.table.manage', 'restaurant.table.transfer'],
};

const TO_BACKEND: Partial<Record<Permission, string[]>> = {
  'report.sales.view': ['reports.view'],
  'report.audit.view': [],
  'pos.refund': ['pos.return.create'],
  'pos.item.cancel': ['pos.sale.cancel', 'pos.order.cancel'],
  'restaurant.table.transfer': [],
};

export function toFrontendPermissions(codes: readonly string[], known: readonly string[]) {
  const knownSet = new Set(known);
  const out = new Set<Permission>();
  for (const code of codes) {
    for (const mapped of TO_FRONTEND[code] ?? [code as Permission]) {
      if (knownSet.has(mapped)) out.add(mapped);
    }
  }
  return [...out];
}

/** Backend-only permissions that come with a frontend one, so a role saved here still works. */
const IMPLIED: Partial<Record<Permission, string[]>> = {
  // Cashiers seat orders at tables ("Add to Table"); the backend lists tables only with
  // restaurant.table.view, which the frontend has no box for.
  'pos.sale.create': [
    'pos.sale.view',
    'pos.shift.view',
    'pos.shift.open',
    'pos.shift.close',
    'restaurant.table.view',
  ],
  'kot.manage': ['kot.cancel'],
  'staff.view': ['staff.meal.view'],
  'staff.manage': ['staff.meal', 'staff.meal.view'],
  'restaurant.table.manage': ['restaurant.table.view'],
};

/**
 * Frontend permissions → backend codes. `previous` is the role's current backend list: codes the
 * frontend can't show are kept as they were.
 */
export function toBackendPermissions(
  codes: readonly Permission[],
  known: readonly string[],
  previous: readonly string[] = [],
) {
  const out = new Set<string>();
  for (const code of codes) {
    for (const mapped of TO_BACKEND[code] ?? [code]) out.add(mapped);
    for (const implied of IMPLIED[code] ?? []) out.add(implied);
  }
  for (const code of previous) {
    if (toFrontendPermissions([code], known).length === 0) out.add(code);
  }
  return [...out];
}

/**
 * The PIN check's action must equal the one the backend consumes. Removing a saved item is
 * consumed as a quantity decrease, so approve it as one.
 */
export function toBackendAction(action: SensitiveActionCode): string {
  return action === 'pos.item.remove' ? 'pos.item.quantity.decrease' : action;
}
