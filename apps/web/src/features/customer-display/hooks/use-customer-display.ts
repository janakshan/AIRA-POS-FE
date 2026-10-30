import { useEffect } from 'react';
import { useDisplaySettings } from '../store/display-settings-store';
import { useDisplayOptions } from './use-display-options';
import { useCustomerDisplayBroadcaster } from './use-customer-display-broadcaster';
import { useOpenCustomerDisplay } from './use-open-customer-display';

/**
 * Mounted by the POS layouts: keeps the customer display in step with the sale, and opens it
 * on the first tap when this till is set to (browsers only open windows from a user gesture).
 */
export function useCustomerDisplay() {
  useCustomerDisplayBroadcaster();
  const { enabled } = useDisplayOptions();
  const autoOpen = useDisplaySettings((s) => s.autoOpen) && enabled;
  const open = useOpenCustomerDisplay();
  useEffect(() => {
    if (!autoOpen) return;
    const opts = { capture: true, once: true } as const;
    const onGesture = () => void open({ quiet: true });
    window.addEventListener('pointerup', onGesture, opts);
    return () => window.removeEventListener('pointerup', onGesture, opts);
  }, [autoOpen, open]);
}
