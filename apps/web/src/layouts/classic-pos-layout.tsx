import { Outlet } from 'react-router';
import { useCustomerDisplay } from '@/features/customer-display/hooks/use-customer-display';
import { usePosLiveSync } from '@/features/pos/hooks/use-pos-live-sync';

/**
 * Classic POS: each screen (sale, current sales, tools) draws its own ClassicFrame, because the
 * right-hand column changes with the screen, as it did on the old POS.
 */
export function ClassicPosLayout() {
  usePosLiveSync();
  useCustomerDisplay();
  return <Outlet />;
}
