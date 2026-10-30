import type { ReactNode } from 'react';
import { useUiMode } from './use-ui-mode';

/** Render the Classic or Modern version of a layout or screen (same route, same data). */
export function ModeSwitch({ modern, classic }: { modern: ReactNode; classic: ReactNode }) {
  return useUiMode().classic ? classic : modern;
}
