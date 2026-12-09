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
import { savedLineInput } from '../lib/open-item';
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

/** How long after the last order write the till's lists and stock are reloaded (A-414). */
export const ORDER_REFRESH_DELAY_MS = 300;

/**
 * Every order write can change lists, receipts, customer balances, stock and the audit log.
 *
 * FRONTEND_TICKET_PERF_01: the till used to reload its menu (with stock), quick pad, categories and
 * order lists right after each write, twice per sale, in the middle of the payment. Now:
 * - the written order goes straight into the cache (no read-back);
 * - other screens' data (customers, audit, reports, inventory) is only marked out of date: none of it
 *   is on the till, so nothing loads until a screen that shows it is opened;
 * - the till's order lists, and the menu's stock after a sale is settled, are reloaded once, a
 *   moment after the last write, and never while another write is still on its way;
 * - quick pad and categories don't change with a sale and aren't reloaded at all.
 */
function useInvalidateOrders(settles = false) {
  const queryClient = useQueryClient();
  const { ready: _r, ...scope } = useQueryScope();
  return (order?: Order) => {
    if (order) queryClient.setQueryData(queryKeys.orders.detail(scope, order.id), order);
    const later = [queryKeys.orders.all(scope)];
    // Sales, returns and voids move stock (POS stock badges).
    if (settles) later.push([...queryKeys.catalog.all(scope), 'location-products'] as never);
    for (const queryKey of later)
      void queryClient.invalidateQueries({
        queryKey,
        refetchType: 'none',
        // The order just answered is current; only its receipt and the lists are out of date.
        predicate: (q) =>
          !order ||
          JSON.stringify(q.queryKey) !== JSON.stringify(queryKeys.orders.detail(scope, order.id)),
      });
    for (const queryKey of [
      queryKeys.customers.all(scope),
      queryKeys.audit.all(scope),
      queryKeys.inventory.all(scope),
      // Paid, cancelled, returned or voided: today's figures change too (A-381).
      queryKeys.reports.all(scope),
      // …and the drawer's expected cash: the Shifts page reloads it when opened, so a count
      // isn't made against the figure from before the last sale (offline E2E 2026-12-09).
      ...(settles
        ? [
            [...queryKeys.staff.all(scope), 'current-shift'],
            [...queryKeys.staff.all(scope), 'cash-shifts'],
          ]
        : []),
    ])
      void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
    scheduleRefresh(queryClient, later);
  };
}

/** One reload of the till's out-of-date lists after a burst of writes (see useInvalidateOrders). */
const refreshes = new WeakMap<
  ReturnType<typeof useQueryClient>,
  { timer: ReturnType<typeof setTimeout> | undefined; keys: Map<string, readonly unknown[]> }
>();
function scheduleRefresh(
  queryClient: ReturnType<typeof useQueryClient>,
  keys: readonly (readonly unknown[])[],
) {
  const entry = refreshes.get(queryClient) ?? { timer: undefined, keys: new Map() };
  refreshes.set(queryClient, entry);
  for (const key of keys) entry.keys.set(JSON.stringify(key), key);
  const run = () => {
    // A save is followed by its payment: wait for it, so its answer isn't queued behind reloads.
    if (queryClient.isMutating() > 0) {
      entry.timer = setTimeout(run, ORDER_REFRESH_DELAY_MS);
      return;
    }
    entry.timer = undefined;
    const due = [...entry.keys.values()];
    entry.keys.clear();
    for (const queryKey of due)
      void queryClient.refetchQueries({ queryKey, type: 'active', stale: true });
  };
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(run, ORDER_REFRESH_DELAY_MS);
}

/**
 * Refusals that mean this till's copy of the order is out of date (FRONTEND_GUIDE 2026-12-03):
 * another till took a payment, or the request was saved without its answer. Reload it.
 */
const STALE_ORDER_REASONS = new Set([
  'PAYMENT_EXCEEDS_DUE',
  'IDEMPOTENCY_ALREADY_SAVED',
  'ALREADY_PAID',
]);

function useOrderMutation<V>(fn: (vars: V) => ReturnType<typeof api.orders.get>, settles = false) {
  const invalidate = useInvalidateOrders(settles);
  // Refresh lists in the background: a save resolves as soon as the server has it.
  return useMutation({
    mutationFn: fn,
    onSuccess: (order) => invalidate(order),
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
      lines: order.lines.filter((l) => l.quantity > 0).map(savedLineInput),
      customerId: order.customer?.id ?? null,
      adjustmentIds: order.adjustments.map((a) => a.id),
      status: 'HELD',
    });
  });
export const usePayOrder = () =>
  useOrderMutation(
    ({ id, body }: { id: string; body: PayOrderRequest }) => api.orders.pay(id, body),
    true,
  );
export const useCancelItem = () =>
  useOrderMutation(
    ({ id, lineId, body }: { id: string; lineId: string; body: CancelItemRequest }) =>
      api.orders.cancelItem(id, lineId, body),
    true,
  );
export const useCancelOrder = () =>
  useOrderMutation(
    ({ id, body }: { id: string; body: CancelOrderRequest }) => api.orders.cancel(id, body),
    true,
  );
export const useVoidOrder = () =>
  useOrderMutation(
    ({ id, body }: { id: string; body: OrderApprovalRequest }) => api.orders.void(id, body),
    true,
  );
export const useCreateReturn = () =>
  useOrderMutation(
    ({ id, body }: { id: string; body: CreateReturnRequest }) => api.orders.createReturn(id, body),
    true,
  );

export function usePrintReceipt() {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: ({ id, returnId }: { id: string; returnId?: string }) =>
      api.orders.print(id, returnId),
    onSuccess: () => invalidate(),
  });
}
