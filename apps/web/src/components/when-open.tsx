import { type ReactNode, useEffect, useState } from 'react';

/** How long a closed dialog stays mounted, so its closing animation can finish. */
export const CLOSE_ANIMATION_MS = 400;

/**
 * Mounts `children` (a dialog) only while it is open, and for a moment after it closes. A screen
 * with many dialogs (the till has 15) then doesn't re-render all of them, closed, on every tap
 * (FRONTEND_TICKET_PERF_06). Each opening starts the dialog afresh.
 */
export function WhenOpen({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open || !mounted) return undefined;
    const timer = setTimeout(() => setMounted(false), CLOSE_ANIMATION_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);
  return mounted ? children : null;
}
