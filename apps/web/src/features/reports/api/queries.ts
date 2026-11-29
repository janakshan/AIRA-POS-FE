import { queryKeys } from '@rbp/api-client';
import type { ProductSalesParams, ReportParams, StockReportParams } from '@rbp/types';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useQueryScope } from '@/features/auth/hooks/use-query-scope';
import { api } from '@/lib/api';
import { POS_SYNC_MS } from '@/features/pos/hooks/use-pos-live-sync';
import { periodError } from '../lib/period';

/** REP-001…005, REP-007. Read-only; stock and sale writes invalidate `reports.all`. */

function useReport<P extends ReportParams, R>(
  name: string,
  params: P,
  fn: (p: P, signal?: AbortSignal) => Promise<R>,
  live = false,
) {
  const { ready, ...scope } = useQueryScope();
  return useQuery({
    queryKey: queryKeys.reports.of(scope, name, { ...params }),
    queryFn: ({ signal }) => fn(params, signal),
    // An inverted or future period is refused in the filter; don't ask the server about it.
    enabled: ready && !(params.from && params.to && periodError(params.from, params.to)),
    placeholderData: keepPreviousData,
    // A-381: figures shown on the till (Today so far) stay current: read on every visit and
    // again every POS_SYNC_MS while on screen.
    ...(live
      ? { staleTime: 0, refetchOnMount: 'always' as const, refetchInterval: POS_SYNC_MS }
      : {}),
  });
}

export const useSalesReport = (p: ReportParams, { live = false }: { live?: boolean } = {}) =>
  useReport('sales', p, api.reports.sales, live);
export const useProductReport = (p: ProductSalesParams) =>
  useReport('products', p, api.reports.products);
export const useLocationReport = (p: ReportParams) =>
  useReport('locations', p, api.reports.locations);
export const useStockReport = (p: StockReportParams) => useReport('stock', p, api.reports.stock);
export const useVoidsReport = (p: ReportParams) => useReport('voids', p, api.reports.voids);
export const useStaffReport = (p: ReportParams) => useReport('staff', p, api.reports.staff);
