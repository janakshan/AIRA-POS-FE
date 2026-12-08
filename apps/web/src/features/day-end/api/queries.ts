import { queryKeys } from '@rbp/api-client';
import type { CloseDayRequest, XReportParams } from '@rbp/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useQueryScope } from '@/features/auth/hooks/use-query-scope';
import { api } from '@/lib/api';

/**
 * POS-013 X report and POS-014 day-end (A-421, A-422). Both are figures "so far", so they are
 * read fresh each time they're shown.
 */

export function useXReport(params: XReportParams, enabled = true) {
  const { ready, ...scope } = useQueryScope();
  return useQuery({
    queryKey: queryKeys.reports.x(scope, params),
    queryFn: ({ signal }) => api.tillReports.x(params, signal),
    enabled: ready && enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
}

export function useDayEndPreview(locationId: string, businessDate: string) {
  const { ready, ...scope } = useQueryScope();
  return useQuery({
    queryKey: queryKeys.reports.dayEnd(scope, locationId, businessDate),
    queryFn: ({ signal }) => api.tillReports.dayEndPreview({ locationId, businessDate }, signal),
    enabled: ready && !!locationId && !!businessDate,
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/** Close the day; whatever it answers (closed, pending, refused), the day's view is read again. */
export function useCloseDay() {
  const queryClient = useQueryClient();
  const { ready: _ready, ...scope } = useQueryScope();
  return useMutation({
    mutationFn: (body: CloseDayRequest) => api.tillReports.closeDay(body),
    onSettled: (_data, _error, body) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.reports.dayEnd(scope, body.locationId, body.businessDate),
      }),
  });
}
