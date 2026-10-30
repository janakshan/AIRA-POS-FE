import { useMe } from '@/features/auth/api/queries';
import { useAccess } from '@/features/auth/hooks/use-access';

/** Whether the account menu has anything to offer for screen style. */
export function useCanChooseUiMode(): boolean {
  const { data: me } = useMe();
  const { can } = useAccess();
  return !!me?.tenant.branding.allowStaffUiChoice || can('settings.manage');
}
