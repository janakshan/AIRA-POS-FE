import { isApiError } from '@rbp/api-client';
import { QueryClient } from '@tanstack/react-query';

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
