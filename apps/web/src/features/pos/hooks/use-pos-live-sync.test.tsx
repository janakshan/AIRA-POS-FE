import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POS_RECONNECT_DELAY_MS, POS_SYNC_MS, usePosLiveSync } from './use-pos-live-sync';

const KEYS = {
  stock: ['t', 'catalog', 'location-products', 'loc', { all: false }],
  quickPad: ['t', 'catalog', 'quick-pad', 'loc'],
  held: ['t', 'loc', 'orders', 'list', { status: 'HELD' }],
  settings: ['t', 'loc', 'pos', 'settings'],
  customers: ['t', 'customers', 'list', {}],
};

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } },
  });
  for (const key of Object.values(KEYS)) queryClient.setQueryData(key, 1);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  renderHook(() => usePosLiveSync(), { wrapper });
  const stale = () =>
    Object.entries(KEYS)
      .filter(([, key]) => queryClient.getQueryState(key)?.isInvalidated)
      .map(([name]) => name);
  const reset = () => {
    for (const key of Object.values(KEYS)) queryClient.setQueryData(key, 1);
  };
  return { queryClient, stale, reset };
}

describe('usePosLiveSync (FRONTEND_TICKET_PERF_03)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // POS_CONFIG_SYNC_MS = 5 min
  it('re-reads stock and sales every 45 s, the rest every 5 minutes', async () => {
    const { stale, reset } = setup();
    await act(() => vi.advanceTimersByTimeAsync(POS_SYNC_MS));
    expect(stale()).toEqual(['stock', 'held']);
    reset();
    // The 7th tick (315 s) is the first one 5 minutes after the start.
    await act(() => vi.advanceTimersByTimeAsync(5 * POS_SYNC_MS));
    reset();
    await act(() => vi.advanceTimersByTimeAsync(POS_SYNC_MS));
    expect(stale()).toEqual(['stock', 'quickPad', 'held', 'settings']);
  });

  it('waits while a sale is being saved, and a moment after the connection comes back', async () => {
    const { queryClient, stale } = setup();
    const saving = vi.spyOn(queryClient, 'isMutating').mockReturnValue(1);
    await act(() => vi.advanceTimersByTimeAsync(POS_SYNC_MS));
    expect(stale()).toEqual([]);
    saving.mockReturnValue(0);
    await act(() => vi.advanceTimersByTimeAsync(POS_RECONNECT_DELAY_MS));
    expect(stale()).toEqual(['stock', 'held']);

    const { stale: stale2 } = setup();
    act(() => void window.dispatchEvent(new Event('online')));
    expect(stale2()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(POS_RECONNECT_DELAY_MS));
    expect(stale2()).toEqual(['stock', 'held']);
  });
});
