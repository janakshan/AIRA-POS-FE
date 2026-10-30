import { type CustomerDisplayOptions, DEFAULT_CUSTOMER_DISPLAY } from '@rbp/types';
import { useMemo } from 'react';
import { useMe } from '@/features/auth/api/queries';

/** The owner's shop-wide choices of what the customer display may show (SET-001). */
export function useDisplayOptions(): CustomerDisplayOptions {
  const { data: me } = useMe();
  const options = me?.tenant.customerDisplay;
  return useMemo(() => ({ ...DEFAULT_CUSTOMER_DISPLAY, ...options }), [options]);
}
