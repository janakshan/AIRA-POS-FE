import { TooltipProvider } from '@rbp/ui';
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RefreshButton } from './refresh-button';

function Reader({ fetcher }: { fetcher: () => Promise<number> }) {
  const { data } = useQuery({ queryKey: ['n'], queryFn: fetcher, staleTime: Infinity });
  return <span>value {data ?? '-'}</span>;
}

function Harness({ client, fetcher }: { client: QueryClient; fetcher: () => Promise<number> }) {
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <Reader fetcher={fetcher} />
        <RefreshButton />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

afterEach(() => onlineManager.setOnline(true));

describe('RefreshButton', () => {
  it('refetches the queries on screen, even fresh ones', async () => {
    let n = 0;
    const fetcher = vi.fn(async () => ++n);
    render(<Harness client={newClient()} fetcher={fetcher} />);
    expect(await screen.findByText('value 1')).toBeInTheDocument();

    const button = screen.getByRole('button', { name: 'Refresh' });
    await userEvent.click(button);
    expect(await screen.findByText('value 2')).toBeInTheDocument();
    // Spins (and stays disabled) for the minimum time, then is ready again.
    expect(screen.getByRole('button', { name: 'Refreshing…' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('is disabled while offline', async () => {
    render(<Harness client={newClient()} fetcher={async () => 1} />);
    act(() => onlineManager.setOnline(false));
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
    act(() => onlineManager.setOnline(true));
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  });
});
