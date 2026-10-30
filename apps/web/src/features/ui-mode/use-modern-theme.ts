import type { ModernTheme } from '@rbp/types';
import { useMe } from '@/features/auth/api/queries';
import { useUiStore } from '@/stores/ui-store';

/**
 * The shop's Modern colour theme (SET-001). Before /me arrives (login, reload) the till's last
 * theme is used, so a till never flashes the wrong colours.
 */
export function useModernTheme(): ModernTheme {
  const { data: me } = useMe();
  const last = useUiStore((s) => s.lastModernTheme);
  return me ? (me.tenant.branding.modernTheme ?? 'blue') : last;
}
