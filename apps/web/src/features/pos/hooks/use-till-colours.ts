import { useEffect } from 'react';
import { useMe } from '@/features/auth/api/queries';
import { useQuickPadLayout } from '@/features/catalog/api/queries';

/**
 * Quick Pad colour strength on the classic screens (A-415): while one is open, `data-tile-colours`
 * on <html> says Soft or Bright, and the classic button tokens under
 * `[data-tile-colours="bright"]` turn up (dialogs are portalled to <body>, so it can't sit on the
 * frame). The till's own layout query, so it costs no extra request on the sale screen.
 */
export function useTillColours() {
  const { data: me } = useMe();
  const layout = useQuickPadLayout(undefined, me?.device?.id ?? null);
  const colours = layout.data?.tileColours ?? 'soft';
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.tileColours = colours;
    return () => {
      delete root.dataset.tileColours;
    };
  }, [colours]);
}
