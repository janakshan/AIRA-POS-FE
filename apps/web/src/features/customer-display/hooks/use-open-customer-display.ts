import { toast } from '@rbp/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { DISPLAY_PATH, DISPLAY_WINDOW_NAME } from '../lib/channel';
import { useDisplayOptions } from './use-display-options';

/** Window Management API (Chrome/Edge): lets a page place a window on another screen. */
interface ScreenDetailed {
  isPrimary: boolean;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}
type WindowWithScreens = Window & {
  getScreenDetails?: () => Promise<{ screens: ScreenDetailed[] }>;
};

let displayWindow: Window | null = null;

/** The secondary screen (the customer-facing one on a dual-screen terminal), if the browser will say. */
export async function findCustomerScreen(): Promise<ScreenDetailed | null> {
  const w = window as WindowWithScreens;
  if (!w.getScreenDetails) return null;
  try {
    const { screens } = await w.getScreenDetails();
    return screens.find((s) => !s.isPrimary) ?? null;
  } catch {
    // Permission denied or not allowed in this context.
    return null;
  }
}

/**
 * Opens (or focuses) the customer display window, on the second screen when the browser can
 * place it there; otherwise as a popup the cashier drags across and makes full screen (F11).
 */
export function useOpenCustomerDisplay() {
  const { t } = useTranslation('customerDisplay');
  const { enabled } = useDisplayOptions();
  return useCallback(
    async ({ quiet = false }: { quiet?: boolean } = {}) => {
      if (!enabled) {
        if (!quiet) toast.info(t('settings.disabled'));
        return false;
      }
      if (displayWindow && !displayWindow.closed) {
        displayWindow.focus();
        return true;
      }
      const screen = await findCustomerScreen();
      const features = screen
        ? `popup,left=${screen.availLeft},top=${screen.availTop},width=${screen.availWidth},height=${screen.availHeight}`
        : 'popup,width=1024,height=640';
      displayWindow = window.open(DISPLAY_PATH, DISPLAY_WINDOW_NAME, features);
      if (!displayWindow) {
        if (!quiet) toast.error(t('open.blocked'));
        return false;
      }
      if (!screen && !quiet) toast.info(t('open.moveHint'));
      return true;
    },
    [t, enabled],
  );
}
