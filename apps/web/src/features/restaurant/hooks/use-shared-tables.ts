import { useMe } from '@/features/auth/api/queries';

/** SET-001: several bills may be open on one table (different customers sharing it). */
export function useSharedTables(): boolean {
  const { data: me } = useMe();
  return !!me?.tenant.sharedTables;
}
