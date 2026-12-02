import type { StockAtSale } from '@rbp/types';
import { usePosSettings } from '../api/queries';

/**
 * The current location's rule for selling more than is on hand (A-405, Settings → Locations).
 * BLOCK until the settings load or when the server doesn't send it yet.
 */
export function useStockRule(): StockAtSale {
  return usePosSettings().data?.stockAtSale ?? 'BLOCK';
}
