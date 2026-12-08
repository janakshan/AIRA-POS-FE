import { isApiError } from '@rbp/api-client';
import { onlineManager, QueryClient } from '@tanstack/react-query';
import { useOfflineStore } from '@/features/offline/offline-store';

// TanStack Query assumes "online" at start and only reacts to later online/offline events, so a
// page opened while already offline (the app shell now loads from the service worker) would fire
// every request and show NETWORK_ERROR instead of pausing them and resuming on reconnect.
//
// An offline till (features/offline) is the exception: its queries are answered from the till's
// copy while offline, so they must keep running (B3).
if (
  typeof navigator !== 'undefined' &&
  'onLine' in navigator &&
  !useOfflineStore.getState().enabled
) {
  onlineManager.setOnline(navigator.onLine);
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Business errors (4xx) are deterministic — don't retry them.
        retry: (failureCount, error) => {
          if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
          // Each timed-out attempt already took the full client timeout (30 s): retry once, so a
          // stalled read shows its error + "Try again" after ~1 min instead of ~1.5 min.
          if (isApiError(error) && error.code === 'TIMEOUT') return failureCount < 1;
          return failureCount < 2;
        },
      },
      mutations: { retry: false },
    },
  });
}

export const queryClient = createQueryClient();
