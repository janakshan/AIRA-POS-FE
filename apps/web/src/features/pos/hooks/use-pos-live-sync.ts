import { type Query, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

/** How often the till re-reads stock and the sale lists in the background. */
export const POS_SYNC_MS = 45_000;
/**
 * How often it re-reads what only changes in Settings or the back office: quick pad, categories,
 * prices, tax, charges, promotions, payment methods (FRONTEND_TICKET_PERF_03).
 */
export const POS_CONFIG_SYNC_MS = 5 * 60_000;
/** After the connection comes back, wait this long before syncing (A-414). */
export const POS_RECONNECT_DELAY_MS = 2_000;

const has = (query: Query, part: string) => query.queryKey.includes(part);
// Stock (menu with stock) and sales: they change during the shift, from this and other tills.
const isBusy = (query: Query) => has(query, 'location-products') || has(query, 'orders');
// Everything else on the till: the rest of the catalog (quick pad, categories) and POS config.
const isConfig = (query: Query) => has(query, 'catalog') || has(query, 'pos');

/**
 * Keeps an open till current without a Refresh button: re-reads stock and sales every
 * POS_SYNC_MS and the rest every POS_CONFIG_SYNC_MS, while the screen is visible and online, and
 * soon after the connection comes back or the till is brought back to the front. Never while a
 * sale or payment is being saved, so its answer isn't queued behind the sync. Only queries on
 * screen refetch; the rest are just marked stale.
 */
export function usePosLiveSync() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let last = Date.now();
    let lastConfig = Date.now();
    let soon: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      if (document.hidden || !navigator.onLine) return;
      if (queryClient.isMutating() > 0) {
        // A write is on its way: try again shortly instead of competing with it.
        syncSoon(POS_RECONNECT_DELAY_MS);
        return;
      }
      const now = Date.now();
      const config = now - lastConfig >= POS_CONFIG_SYNC_MS;
      last = now;
      if (config) lastConfig = now;
      void queryClient.invalidateQueries({
        predicate: (q) => isBusy(q) || (config && isConfig(q)),
      });
    };
    const syncSoon = (ms: number) => {
      if (soon) clearTimeout(soon);
      soon = setTimeout(() => {
        soon = undefined;
        sync();
      }, ms);
    };
    const onOnline = () => syncSoon(POS_RECONNECT_DELAY_MS);
    const onVisible = () => {
      if (!document.hidden && Date.now() - last >= POS_SYNC_MS) sync();
    };

    const timer = setInterval(sync, POS_SYNC_MS);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      if (soon) clearTimeout(soon);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [queryClient]);
}
