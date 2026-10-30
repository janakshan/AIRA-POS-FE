import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { safeJsonStorage } from '@/lib/storage';

export const DISPLAY_SETTINGS_KEY = 'rbp.customerDisplay';
export const MAX_SLIDES = 5;
/** Per image, as a data URL. Keeps all slides well inside the ~5 MB localStorage quota. */
export const MAX_IMAGE_BYTES = 600_000;

export interface PromoSlide {
  id: string;
  /** Data URL of an uploaded image, or empty for a text-only slide. */
  image?: string;
  text?: string;
}

export interface DisplaySettings {
  /** Open the customer display when the POS opens (after the first tap). */
  autoOpen: boolean;
  /** Shown on the idle screen under the business name. Empty = the default greeting. */
  welcome: string;
  slides: PromoSlide[];
  slideSeconds: number;
  /** Static merchant QR (e.g. LankaQR from the bank): the raw payload text, or an uploaded image. */
  qrPayload: string;
  qrImage: string;
  /** Show the QR on the payment screen for these methods. */
  qrForCard: boolean;
  qrForTransfer: boolean;
}

interface DisplaySettingsState extends DisplaySettings {
  update: (patch: Partial<DisplaySettings>) => void;
}

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  autoOpen: false,
  welcome: '',
  slides: [],
  slideSeconds: 6,
  qrPayload: '',
  qrImage: '',
  qrForCard: false,
  qrForTransfer: true,
};

/**
 * Customer display setup for this machine. Local, like the second screen it describes; the
 * display window reads the same storage and follows changes through `storage` events.
 */
export const useDisplaySettings = create<DisplaySettingsState>()(
  persist(
    (set) => ({
      ...DEFAULT_DISPLAY_SETTINGS,
      update: (patch) => set(patch),
    }),
    { name: DISPLAY_SETTINGS_KEY, storage: safeJsonStorage, version: 1 },
  ),
);

export function hasPaymentQr(s: Pick<DisplaySettings, 'qrPayload' | 'qrImage'>): boolean {
  return s.qrPayload.trim().length > 0 || s.qrImage.length > 0;
}
