import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOfflineStore } from '@/features/offline/offline-store';
import { OfflineNotice } from './a11y';

const me = vi.hoisted(() => ({ offlineSelling: false }));
vi.mock('@/features/auth/api/queries', () => ({
  useMe: () => ({ data: { tenant: { offlineSelling: me.offlineSelling } } }),
}));

describe('OfflineNotice on a device that is not an offline till (FRONTEND_TICKET_OFFLINE_04)', () => {
  afterEach(() => vi.restoreAllMocks());

  const offline = () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    useOfflineStore.getState().setEnabled(false);
  };

  it('a shop without offline selling: changes wait for the connection', () => {
    me.offlineSelling = false;
    offline();
    render(<OfflineNotice />);
    expect(
      screen.getByText(/Changes can't be saved until the connection returns/),
    ).toBeInTheDocument();
  });

  it('a shop with offline tills: says to sell on the offline till', () => {
    me.offlineSelling = true;
    offline();
    render(<OfflineNotice />);
    expect(screen.getByText(/sell on the offline till/)).toBeInTheDocument();
  });
});

describe('OfflineNotice on an offline till with too much waiting (FRONTEND_TICKET_OFFLINE_07)', () => {
  afterEach(() => useOfflineStore.getState().setEnabled(false));

  const till = (pending: number) => {
    useOfflineStore.getState().setEnabled(true);
    useOfflineStore.getState().setSync({ pending, rejected: 0, stale: false });
  };

  it('online with more than 500 items waiting: says to connect soon', () => {
    till(501);
    render(<OfflineNotice />);
    expect(screen.getByText(/More than 500 items are waiting/)).toBeInTheDocument();
  });

  it('online with 500 or fewer: no banner', () => {
    till(500);
    const { container } = render(<OfflineNotice />);
    expect(container).toBeEmptyDOMElement();
  });
});
