import { useMe } from '@/features/auth/api/queries';

/**
 * SET-001 (A-389): the kitchen works from the kitchen screen. Off (the default): there is no
 * screen, kitchen tickets print on the cashier's printer and staff carry them to the kitchen.
 */
export function useKitchenScreen(): boolean {
  const { data: me } = useMe();
  return !!me?.tenant.kitchenScreen;
}
