import type { TillStatus } from '@rbp/types';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useSessionStore } from '@/stores/session-store';

/** Tills worth a look: something waiting to upload, or offline-till set-up not complete. */
export function tillsToWatch(tills: TillStatus[]): TillStatus[] {
  return tills.filter((t) => t.offlineTill && (t.pendingRecords > 0 || !t.offlineReady));
}

/** This location's offline tills as the server last heard from them (dashboard card, Devices). */
export function useTillStatuses(enabled: boolean) {
  const locationId = useSessionStore((s) => s.locationId);
  return useQuery({
    queryKey: ['offline-sync', 'tills', locationId],
    queryFn: ({ signal }) => api.sync.tills(signal),
    enabled,
    refetchInterval: 60_000,
  });
}
