import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * A function that never changes identity but always calls the latest `fn`. For handlers passed to
 * memoised children (e.g. item tiles, FRONTEND_TICKET_PERF_06), so a new closure on every render
 * doesn't re-render all of them. Only call it from events, not during render.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R) {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}
