import { ApiError } from '@rbp/api-client';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useOfflineStore } from '@/features/offline/offline-store';
import { QueryError } from './query-error';

const offlineTill = (offline: boolean) => {
  useOfflineStore.getState().setEnabled(true);
  useOfflineStore.setState((s) => ({
    connection: { ...s.connection, status: offline ? 'offline' : 'online' },
  }));
};

describe('QueryError on an offline till (FRONTEND_TICKET_OFFLINE_06)', () => {
  afterEach(() => useOfflineStore.getState().setEnabled(false));

  it('offline, a back-office screen says it needs the internet', () => {
    offlineTill(true);
    render(<QueryError error={new ApiError('NETWORK_ERROR', 'No answer', 0)} />);
    expect(screen.getByText('Needs the internet')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });

  it('the same with the engine’s NEEDS_CONNECTION', () => {
    offlineTill(true);
    render(<QueryError error={new ApiError('NEEDS_CONNECTION', 'Needs the internet', 503)} />);
    expect(screen.getByText('Needs the internet')).toBeInTheDocument();
  });

  it('online, a server error is still shown as one', () => {
    offlineTill(false);
    render(<QueryError error={new ApiError('INTERNAL_ERROR', 'Boom', 500)} />);
    expect(screen.queryByText('Needs the internet')).not.toBeInTheDocument();
  });
});
