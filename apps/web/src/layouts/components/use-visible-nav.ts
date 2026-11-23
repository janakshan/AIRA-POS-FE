import { useMemo } from 'react';
import { useMe } from '@/features/auth/api/queries';
import { useAccess } from '@/features/auth/hooks/use-access';
import { isRestaurantPos } from '@/features/pos/lib/pos-mode';
import { useOnlyConnected } from '@/lib/integration';
import { isPendingScreen, NAV_GROUPS, type NavGroup, type NavItem } from '@/navigation/nav-config';

export type VisibleNavItem = NavItem & { pending: boolean };
export type VisibleNavGroup = Omit<NavGroup, 'items'> & { items: VisibleNavItem[] };

/**
 * Navigation filtered by tenant features AND user permissions. Retail and Restaurant POS are one
 * screen whose mode follows the location, so only the entry for the current mode is shown.
 * Screens the backend doesn't serve yet are listed as `pending` for the roles they'd belong to,
 * or left out when Settings → API integration is set to connected modules only.
 */
export function useVisibleNav(): VisibleNavGroup[] {
  const { check, checkPending } = useAccess();
  const { data: me } = useMe();
  const onlyConnected = useOnlyConnected();
  const hiddenPos = isRestaurantPos(me) ? 'retailPos' : 'restaurantPos';
  return useMemo(
    () =>
      NAV_GROUPS.map((g) => ({
        ...g,
        items: g.items
          .filter((i) => i.key !== hiddenPos)
          .map((i) => ({ ...i, pending: isPendingScreen(i) }))
          .filter((i) =>
            i.pending
              ? !onlyConnected && (check(i).allowed || checkPending(i).allowed)
              : check(i).allowed,
          ),
      })).filter((g) => g.items.length > 0),
    [check, checkPending, hiddenPos, onlyConnected],
  );
}
