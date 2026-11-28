import { useEffect, useState } from 'react';
import { useMediaQuery } from '@/lib/use-media-query';
import { useUiStore } from '@/stores/ui-store';

/** A real keyboard typed into a field this session: Auto stops offering the on-screen one. */
let typedOnRealKeyboard = false;

/**
 * Whether to show the on-screen ABC keyboard (A-355), from this till's setting: Always, Off, or
 * Auto — on a touch screen until a real keyboard types a character into a field. (A barcode
 * scanner types too, but not into a text field, so it doesn't count.)
 */
export function useTouchKeyboard(): boolean {
  const mode = useUiStore((s) => s.touchKeyboard);
  const touch = useMediaQuery('(any-pointer: coarse)');
  const [typed, setTyped] = useState(typedOnRealKeyboard);
  useEffect(() => {
    if (mode !== 'auto' || typed) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const field = (e.target as HTMLElement | null)?.closest?.('input, textarea');
      if (!e.isTrusted || !field || e.key.length !== 1 || e.ctrlKey || e.metaKey) return;
      typedOnRealKeyboard = true;
      setTyped(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, typed]);
  return mode === 'always' || (mode === 'auto' && touch && !typed);
}
