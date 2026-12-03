import { isApiError, queryKeys } from '@rbp/api-client';
import type {
  Order,
  CancelItemRequest,
  CancelOrderRequest,
  CreateOrderRequest,
  CreateReturnRequest,
  OrderApprovalRequest,
  OrderListParams,
  PayOrderRequest,
  UpdateOrderLinesRequest,
} from '@rbp/types';
import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useQueryScope } from '@/features/auth/hooks/use-query-scope';
import { api } from '@/lib/api';

/** Saved sales at the current location (POS-008…012). */
export function useOrders(params: OrderListParams, enabled = true) {
  const { ready, ...scope } = useQueryScope();
  return useQuery({
    queryKey: queryKeys.orders.list(scope, params),
    queryFn: ({ signal }) => api.orders.list(params, signal),
    enabled: ready && enabled,
    placeholderData: keepPreviousData,
  });
}

export function useOrder(id: string | null | undefined) {
  const { ready, ...scope } = useQueryScope();
  return useQuery({
    queryKey: queryKeys.orders.detail(scope, id ?? '-'),
    queryFn: ({ signal }) => api.orders.get(id ?? '', signal),
    enabled: ready && !!id,
  });
}

/**
 * Full orders (with lines) for these ids, shared with useOrder's cache. Order lists from the real
 * API carry totals but no lines; Current Sales needs them to tell a phone order (food already
 * sent to the kitchen) from a plain held sale (A-348).
 */
/**
 * Orders in full (with lines), for list rows that come without them. `loading`: the ids still
 * being read (not ones that failed), so a screen can wait instead of guessing.
 */
export function useOrderDetails(ids: string[]): Map<string, Order> & { loading: Set<string> } {
  const { ready, ...scope } = useQueryScope();
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: queryKeys.orders.detail(scope, id),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.orders.get(id, signal),
      enabled: ready,
      staleTime: 30_000,
    })),
  });
  const byId = new Map(results.flatMap((r) => (r.data ? [[r.data.id, r.data] as const] : [])));
  const loading = new Set(ids.filter((_, i) => results[i]?.isPending && !results[i]?.isError));
  return Object.assign(byId, { loading });
}

export function useReceipt(orderId: string | null | undefined, returnId?: string) {
  const { ready, ...scope } = useQueryScope();
  return useQuery({
    queryKey: queryKeys.orders.receipt(scope, orderId ?? '-', returnId),
    queryFn: ({ signal }) =>
      returnId
        ? api.orders.returnReceipt(orderId ?? '', returnId, signal)
        : api.orders.receipt(orderId ?? '', signal),
    enabled: ready && !!orderId,
  });
}

/** Every order write can change lists, receipts, customer balances and the audit log. */
function useInvalidateOrders() {
  const queryClient = useQueryClient();
  const { ready: _r, ...scope } = useQueryScope();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.orders.all(scope) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.customers.all(scope) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.audit.all(scope) }),
      // Sales, returns and voids move stock (POS stock badges + inventory pages).
      queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all(scope) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.catalog.all(scope) }),
      // Paid, cancelled, returned or voided: today's figures change too (A-381).
      queryClient.invalidateQueries({ queryKey: queryKeys.reports.all(scope) }),
    ]);
}

/**
 * Refusals that mean this till's copy of the order is out of date (FRONTEND_GUIDE 2026-12-03):
 * another till took a payment, or the request was saved without its answer. Reload it.
 */
const STALE_ORDER_REASONS = new Set(['PAYMENT_EXCEEDS_DUE', 'IDEMPOTENCY_ALREADY_SAVED']);

function useOrderMutation<V>(fn: (vars: V) => ReturnType<typeof api.orders.get>) {
  const invalidate = useInvalidateOrders();
  // Refresh lists in the background: a save resolves as soon as the server has it.
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void invalidate(),
    onError: (e) => {
      if (isApiError(e) && STALE_ORDER_REASONS.has(String(e.details?.reason))) void invalidate();
    },
  });
}

export const useCreateOrder = () =>
  useOrderMutation((body: CreateOrderRequest) => api.orders.create(body));
export const useUpdateOrderLines = () =>
  useOrderMutation(({ id, body }: { id: string; body: UpdateOrderLinesRequest }) =>
    api.orders.updateLines(id, body),
  );
export const useResumeOrder = () => useOrderMutation((id: string) => api.orders.resume(id));
/**
 * Put a resumed held sale back on hold exactly as the server has it (no edits from this till),
 * so it returns to Current Sales under its label instead of staying open (A-332).
 */
export const useHoldBack = () =>
  useOrderMutation(async (id: string) => {
    const order = await api.orders.get(id);
    if (order.status !== 'OPEN') return order;
    return api.orders.updateLines(id, {
      lines: order.lines
        .filter((l) => l.quantity > 0)
        .map((l) => ({
          productId: l.productId,
          quantity: l.quantity,
          ...(l.note ? { note: l.note } : {}),
          ...(l.serviceType ? { serviceType: l.serviceType } : {}),
        })),
      customerId: order.customer?.id ?? null,
      adjustmentIds: order.adjustments.map((a) => a.id),
      status: 'HELD',
    });
  });
export const usePayOrder = () =>
  useOrderMutation(({ id, body }: { id: string; body: PayOrderRequest }) =>
    api.orders.pay(id, body),
  );
export const useCancelItem = () =>
  useOrderMutation(
    ({ id, lineId, body }: { id: string; lineId: string; body: CancelItemRequest }) =>
      api.orders.cancelItem(id, lineId, body),
  );
export const useCancelOrder = () =>
  useOrderMutation(({ id, body }: { id: string; body: CancelOrderRequest }) =>
    api.orders.cancel(id, body),
  );
export const useVoidOrder = () =>
  useOrderMutation(({ id, body }: { id: string; body: OrderApprovalRequest }) =>
    api.orders.void(id, body),
  );
export const useCreateReturn = () =>
  useOrderMutation(({ id, body }: { id: string; body: CreateReturnRequest }) =>
    api.orders.createReturn(id, body),
  );

export function usePrintReceipt() {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: ({ id, returnId }: { id: string; returnId?: string }) =>
      api.orders.print(id, returnId),
    onSuccess: invalidate,
  });
}
