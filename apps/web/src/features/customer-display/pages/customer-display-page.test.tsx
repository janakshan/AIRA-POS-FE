import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DisplayMessage, type DisplayState, STALE_MS } from '../lib/channel';
import { DEFAULT_DISPLAY_SETTINGS, useDisplaySettings } from '../store/display-settings-store';
import { CustomerDisplayPage } from './customer-display-page';

/** In-memory BroadcastChannel: lets the test play the POS window. */
class FakeChannel {
  static all: FakeChannel[] = [];
  static sent: DisplayMessage[] = [];
  private listeners = new Set<(e: MessageEvent) => void>();
  constructor(public name: string) {
    FakeChannel.all.push(this);
  }
  postMessage(data: DisplayMessage) {
    FakeChannel.sent.push(data);
  }
  addEventListener(_: 'message', fn: (e: MessageEvent) => void) {
    this.listeners.add(fn);
  }
  removeEventListener(_: 'message', fn: (e: MessageEvent) => void) {
    this.listeners.delete(fn);
  }
  close() {}
  static deliver(data: DisplayMessage) {
    for (const ch of FakeChannel.all) for (const fn of ch.listeners) fn({ data } as MessageEvent);
  }
}

const business = { name: 'Corner Bakery', logoText: 'CB' };
const cart = {
  lines: [
    { id: 'l1', name: 'Fish bun', quantity: 3, unitPrice: 'LKR 120.00', total: 'LKR 360.00' },
  ],
  itemCount: 3,
  subtotal: 'LKR 360.00',
  rows: [],
  total: 'LKR 360.00',
  focusId: 'l1',
};
const send = (state: Partial<DisplayState>, source = 'pos-1', activeAt = 1) =>
  act(() =>
    FakeChannel.deliver({
      v: 1,
      kind: 'state',
      source,
      activeAt,
      state: {
        phase: 'idle',
        lang: 'en',
        business,
        cart: null,
        payment: null,
        thanks: null,
        show: { slides: true, qr: true },
        ...state,
      },
    }),
  );

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CustomerDisplayPage />
    </QueryClientProvider>,
  );
}

describe('CustomerDisplayPage', () => {
  beforeEach(() => {
    FakeChannel.all = [];
    FakeChannel.sent = [];
    vi.stubGlobal('BroadcastChannel', FakeChannel);
  });
  afterEach(() => {
    useDisplaySettings.setState(DEFAULT_DISPLAY_SETTINGS);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks the POS for its state, then follows the sale through payment to thank-you', () => {
    renderPage();
    expect(FakeChannel.sent).toContainEqual({ v: 1, kind: 'hello' });

    send({});
    expect(screen.getByText('Corner Bakery')).toBeInTheDocument();
    expect(screen.getByText('Welcome')).toBeInTheDocument();

    send({ phase: 'cart', cart });
    expect(screen.getByText('Fish bun')).toBeInTheDocument();
    expect(screen.getByTestId('display-total')).toHaveTextContent('LKR 360.00');

    send({
      phase: 'payment',
      cart,
      payment: {
        method: 'CASH',
        total: 'LKR 360.00',
        tendered: 'LKR 500.00',
        change: 'LKR 140.00',
      },
    });
    expect(screen.getByTestId('display-due')).toHaveTextContent('LKR 360.00');
    expect(screen.getByTestId('display-change')).toHaveTextContent('LKR 140.00');

    send({ phase: 'thanks', thanks: { total: 'LKR 360.00', change: 'LKR 140.00' } });
    expect(screen.getByText('Thank you!')).toBeInTheDocument();
    expect(screen.getByText('Thank you for shopping at Corner Bakery')).toBeInTheDocument();
  });

  it('goes back to idle when the POS stops talking', () => {
    vi.useFakeTimers();
    renderPage();
    send({ phase: 'cart', cart });
    expect(screen.getByText('Fish bun')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(STALE_MS + STALE_MS / 3));
    expect(screen.queryByText('Fish bun')).not.toBeInTheDocument();
    expect(screen.getByText('Welcome')).toBeInTheDocument();
  });

  it('follows the POS window used last and ignores an old one left open', () => {
    renderPage();
    send({ phase: 'cart', cart }, 'old-tab', 1);
    expect(screen.getByText('Fish bun')).toBeInTheDocument();

    // The cashier's current POS (used more recently) has an empty sale.
    send({}, 'current-tab', 2);
    expect(screen.queryByText('Fish bun')).not.toBeInTheDocument();
    // The old tab's heartbeat doesn't bring its sale back.
    send({ phase: 'cart', cart }, 'old-tab', 1);
    expect(screen.queryByText('Fish bun')).not.toBeInTheDocument();
  });

  it('drops a sale as soon as its POS window says goodbye', () => {
    renderPage();
    send({ phase: 'cart', cart });
    expect(screen.getByText('Fish bun')).toBeInTheDocument();
    act(() => FakeChannel.deliver({ v: 1, kind: 'bye', source: 'pos-1' }));
    expect(screen.queryByText('Fish bun')).not.toBeInTheDocument();
    expect(screen.getByText('Welcome')).toBeInTheDocument();
  });

  it('shows only the count and total when the owner hides item lines', () => {
    renderPage();
    send({ phase: 'cart', cart: { ...cart, lines: [], focusId: null, itemsHidden: true } });
    expect(screen.queryByText('Fish bun')).not.toBeInTheDocument();
    expect(screen.getAllByText('3 items').length).toBeGreaterThan(0);
    expect(screen.getByTestId('display-total')).toHaveTextContent('LKR 360.00');
  });

  it('hides the payment QR when the owner turns it off', () => {
    useDisplaySettings.setState({ qrPayload: '000201LANKAQR', qrForTransfer: true });
    renderPage();
    const payment = { method: 'BANK_TRANSFER' as const, total: 'LKR 360.00' };
    send({ phase: 'payment', cart, payment });
    expect(screen.getAllByText('Scan to pay').length).toBeGreaterThan(0);
    send({ phase: 'payment', cart, payment, show: { slides: true, qr: false } });
    expect(screen.queryByText('Scan to pay')).not.toBeInTheDocument();
  });

  it('shows the welcome instead of promo slides when the owner turns slides off', () => {
    useDisplaySettings.setState({ slides: [{ id: 's1', text: 'Fresh bread at 4pm' }] });
    renderPage();
    send({});
    expect(screen.getByText('Fresh bread at 4pm')).toBeInTheDocument();
    send({ show: { slides: false, qr: true } });
    expect(screen.queryByText('Fresh bread at 4pm')).not.toBeInTheDocument();
    expect(screen.getByText('Welcome')).toBeInTheDocument();
  });

  it('goes blank and closes when the owner turns the display off', () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    renderPage();
    send({ phase: 'cart', cart });
    expect(screen.getByText('Fish bun')).toBeInTheDocument();
    send({ show: { slides: false, qr: false, off: true } });
    expect(screen.queryByText('Fish bun')).not.toBeInTheDocument();
    expect(screen.queryByText('Corner Bakery')).not.toBeInTheDocument();
    expect(close).toHaveBeenCalled();
  });
});
