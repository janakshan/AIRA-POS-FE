import { type Query, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

/** How often the till re-reads the menu, prices, stock and held sales in the background. */
export const POS_SYNC_MS = 45_000;

// Menu, prices and stock (catalog), tax/charges/promotions (pos), held-sale count (orders).
const LIVE_KEYS = new Set(['catalog', 'pos', 'orders']);
const isLive = (query: Query) =>
  query.queryKey.some((part) => typeof part === 'string' && LIVE_KEYS.has(part));

/**
 * Keeps an open till current without a Refresh button: re-reads every POS_SYNC_MS while the
 * screen is visible and online, and right away when the connection comes back or the till is
 * brought back to the front. Only queries on screen refetch; the rest are just marked stale.
 */
export function usePosLiveSync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let last = Date.now();
    const sync = () => {
      if (document.hidden || !navigator.onLine) return;
      last = Date.now();
      void queryClient.invalidateQueries({ predicate: isLive });
    };
    const onVisible = () => {
      if (!document.hidden && Date.now() - last >= POS_SYNC_MS) sync();
    };

    const timer = setInterval(sync, POS_SYNC_MS);
    window.addEventListener('online', sync);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', sync);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [queryClient]);
}
