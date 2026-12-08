import { queryKeys } from '@rbp/api-client';
import type {
  DeliveryStatus,
  KotListParams,
  MergeOrdersRequest,
  PreparedDisposition,
  SaveTableRequest,
  SplitOrderRequest,
  TransferTableRequest,
} from '@rbp/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useQueryScope } from '@/features/auth/hooks/use-query-scope';
import { api } from '@/lib/api';

/** Tables change as other waiters work, so they refresh on their own. */
const TABLES_REFRESH_MS = 10_000;
/** KOT-003 board polling (a real deployment would push over a socket). */
export const KOTS_REFRESH_MS = 5_000;

/** REST-001 tables at the current location with live state. */
export function useTables(enabled = true) {
  const { ready, ...scope } = useQueryScope();
  return useQuery({
    queryKey: queryKeys.tables(scope),
    queryFn: ({ signal }) => api.tables.list(signal),
    enabled: ready && enabled,
    refetchInterval: TABLES_REFRESH_MS,
  });
}

/** KOT-001/003 kitchen tickets at the current location, oldest first. */
export function useKots(params: KotListParams = {}, enabled = true) {
  const { ready, ...scope } = useQueryScope();
  return useQuery({
    queryKey: queryKeys.kots.list(scope, params),
    queryFn: ({ signal }) => api.kots.list(params, signal),
    enabled: ready && enabled,
    refetchInterval: KOTS_REFRESH_MS,
  });
}

/**
 * A-403: one sale's kitchen tickets, finished ones included, for correcting removed food on the
 * sale's page. No polling: the page reads it once and again after a change.
 */
export function useOrderKots(orderId: string, enabled = true) {
  const { ready, ...scope } = useQueryScope();
  const params: KotListParams = { orderId, includeCompleted: true };
  return useQuery({
    queryKey: queryKeys.kots.list(scope, params),
    queryFn: ({ signal }) => api.kots.list(params, signal),
    enabled: ready && enabled,
  });
}

/** Restaurant writes touch orders, tables, tickets and the audit log together. */
function useInvalidateRestaurant() {
  const queryClient = useQueryClient();
  const { ready: _r, ...scope } = useQueryScope();
  return () =>
    Promise.all(
      [
        queryKeys.orders.all(scope),
        queryKeys.tables(scope),
        queryKeys.kots.all(scope),
        queryKeys.audit.all(scope),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
}

function useRestaurantMutation<V, R>(fn: (vars: V) => Promise<R>) {
  const invalidate = useInvalidateRestaurant();
  // Refresh lists in the background: the till shouldn't wait on them after a save.
  return useMutation({ mutationFn: fn, onSuccess: () => void invalidate() });
}

export const useSendToKitchen = () =>
  useRestaurantMutation((orderId: string) => api.orders.sendToKitchen(orderId));
export const usePrintBill = () =>
  useRestaurantMutation((orderId: string) => api.orders.bill(orderId));
export const useReleaseOrder = () =>
  useRestaurantMutation((orderId: string) => api.orders.release(orderId));
export const useDeliveryStatus = () =>
  useRestaurantMutation(({ id, status }: { id: string; status: DeliveryStatus }) =>
    api.orders.deliveryStatus(id, { status }),
  );
export const useTransferTable = () =>
  useRestaurantMutation(({ tableId, body }: { tableId: string; body: TransferTableRequest }) =>
    api.tables.transfer(tableId, body),
  );
/** A-419: other bills join this one (their tables are freed). */
export const useMergeOrders = () =>
  useRestaurantMutation(({ id, body }: { id: string; body: MergeOrdersRequest }) =>
    api.orders.merge(id, body),
  );
/** A-419: chosen items move to a new bill. */
export const useSplitOrder = () =>
  useRestaurantMutation(({ id, body }: { id: string; body: SplitOrderRequest }) =>
    api.orders.split(id, body),
  );
/** REST-001 set-up: add a table at the current location. */
export const useCreateTable = () =>
  useRestaurantMutation((body: SaveTableRequest) => api.tables.create(body));
export const useUpdateTable = () =>
  useRestaurantMutation(({ id, body }: { id: string; body: Partial<SaveTableRequest> }) =>
    api.tables.update(id, body),
  );
/** KOT-003: the kitchen corrects what happened to a cancelled item's food. */
export const useKotDisposition = () =>
  useRestaurantMutation(
    ({
      kotId,
      itemId,
      disposition,
    }: {
      kotId: string;
      itemId: string;
      disposition: PreparedDisposition;
    }) => api.kots.setDisposition(kotId, itemId, { disposition }),
  );
export const useKotAction = () =>
  useRestaurantMutation(({ id, action }: { id: string; action: 'start' | 'ready' | 'complete' }) =>
    api.kots[action](id),
  );
