/**
 * POS window → customer display window, same machine (dual-screen terminals). The POS computes
 * everything and posts a ready-to-render snapshot; the display makes no API calls of its own.
 */

export const DISPLAY_CHANNEL = 'rbp.customer-display';
/** The display window's `window.open` target, so a second open focuses it instead. */
export const DISPLAY_WINDOW_NAME = 'rbp-customer-display';
export const DISPLAY_PATH = '/customer-display';
/** The POS re-sends its state at least this often, so a silent display knows the POS is gone. */
export const HEARTBEAT_MS = 5_000;
export const STALE_MS = 15_000;

export type DisplayPhase = 'idle' | 'cart' | 'payment' | 'thanks';

export interface DisplayLine {
  id: string;
  name: string;
  quantity: number;
  /** Formatted unit price. */
  unitPrice: string;
  /** Formatted line total (price × qty, before discounts). */
  total: string;
  note?: string;
}

export interface DisplayRow {
  label: string;
  amount: string;
}

export interface DisplayCart {
  lines: DisplayLine[];
  itemCount: number;
  subtotal: string;
  /** Discounts, service charge, other charges and tax, in the order they apply. */
  rows: DisplayRow[];
  total: string;
  /** Line the cashier last touched, so the display can scroll to it. */
  focusId: string | null;
  /** The owner hides item lines: `lines` is empty, show the count and totals only. */
  itemsHidden?: boolean;
}

export interface DisplayPayment {
  method: 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT';
  total: string;
  /** Formatted cash handed over (CASH with an amount entered). */
  tendered?: string;
  /** Formatted change due (CASH, enough tendered). */
  change?: string;
}

export interface DisplayThanks {
  total: string;
  change?: string;
  orderNumber?: string;
}

export interface DisplayState {
  phase: DisplayPhase;
  lang: string;
  business: { name: string; logoText: string };
  cart: DisplayCart | null;
  payment: DisplayPayment | null;
  thanks: DisplayThanks | null;
  /** Owner's choices the display applies itself (the rest are stripped before sending). */
  /** `off`: the owner turned the customer display off; show nothing. */
  show: { slides: boolean; qr: boolean; off?: boolean };
}

export type DisplayMessage =
  /**
   * `source` identifies the POS window; `activeAt` is when the cashier last used it. With several
   * POS tabs open, the display follows the one used most recently and ignores the rest.
   */
  | { v: 1; kind: 'state'; source: string; activeAt: number; state: DisplayState }
  /** A POS window closed or left the POS screen: stop showing its sale. */
  | { v: 1; kind: 'bye'; source: string }
  /** Sent by a display that just opened (or reloaded) to get the current state. */
  | { v: 1; kind: 'hello' };

export interface DisplayChannel {
  post: (message: DisplayMessage) => void;
  subscribe: (listener: (message: DisplayMessage) => void) => () => void;
  close: () => void;
}

/** A BroadcastChannel wrapper that is a harmless no-op where the API is missing (old browsers, jsdom). */
export function createDisplayChannel(): DisplayChannel {
  if (typeof BroadcastChannel === 'undefined') {
    return { post: () => {}, subscribe: () => () => {}, close: () => {} };
  }
  const channel = new BroadcastChannel(DISPLAY_CHANNEL);
  return {
    post: (message) => channel.postMessage(message),
    subscribe: (listener) => {
      const onMessage = (e: MessageEvent) => {
        const data = e.data as DisplayMessage | undefined;
        if (data && data.v === 1) listener(data);
      };
      channel.addEventListener('message', onMessage);
      return () => channel.removeEventListener('message', onMessage);
    },
    close: () => channel.close(),
  };
}
