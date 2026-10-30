import { useMe } from '@/features/auth/api/queries';
import { useUiStore } from '@/stores/ui-store';
import { resolveUiMode, type ResolvedUiMode } from './resolve-ui-mode';
import { useUiModeOverride } from './ui-mode-store';

/**
 * The screen style to render. Before /me arrives (login, reload) the till's last mode is used,
 * so a Classic till never flashes the Modern UI.
 */
export function useUiMode(): ResolvedUiMode & { classic: boolean } {
  const { data: me } = useMe();
  const override = useUiModeOverride((s) => s.override);
  const lastMode = useUiStore((s) => s.lastUiMode);
  const resolved: ResolvedUiMode = me
    ? resolveUiMode(me, override)
    : { mode: override ?? lastMode, source: override ? 'session' : 'default' };
  return { ...resolved, classic: resolved.mode === 'classic' };
}
