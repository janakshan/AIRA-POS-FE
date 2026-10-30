import { create } from 'zustand';
import type { DisplayPayment, DisplayThanks } from '../lib/channel';

/** How long the thank-you screen stays up before the display goes back to idle. */
export const THANKS_MS = 8_000;

interface DisplayStoreState {
  /** The payment screen is open on the POS. */
  payment: DisplayPayment | null;
  /** A sale just completed. */
  thanks: DisplayThanks | null;
  setPayment: (payment: DisplayPayment | null) => void;
  showThanks: (thanks: DisplayThanks) => void;
  clearThanks: () => void;
}

let thanksTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * POS-side state the cart alone doesn't hold: the payment in progress and the sale just paid.
 * In memory only; the broadcaster turns it (with the cart) into what the customer sees.
 */
export const useDisplayStore = create<DisplayStoreState>()((set) => ({
  payment: null,
  thanks: null,
  setPayment: (payment) => set({ payment }),
  showThanks: (thanks) => {
    clearTimeout(thanksTimer);
    set({ thanks, payment: null });
    thanksTimer = setTimeout(() => set({ thanks: null }), THANKS_MS);
  },
  clearThanks: () => {
    clearTimeout(thanksTimer);
    set({ thanks: null });
  },
}));
