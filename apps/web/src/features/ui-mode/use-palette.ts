import type { ColourPalette } from '@rbp/types';
import { useMe } from '@/features/auth/api/queries';
import { useUiStore } from '@/stores/ui-store';

/**
 * The shop's colours (SET-001). Before /me arrives (login, reload) the till's last palette is
 * used, so a till never flashes the wrong colours.
 */
export function usePalette(): ColourPalette {
  const { data: me } = useMe();
  const last = useUiStore((s) => s.lastPalette);
  return me ? (me.tenant.branding.palette ?? 'semantic') : last;
}
