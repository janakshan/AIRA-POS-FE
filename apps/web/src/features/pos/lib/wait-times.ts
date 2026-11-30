import { DEFAULT_WAIT_TIMES, type WaitTimes } from '@rbp/types';
import { useMe } from '@/features/auth/api/queries';

/** SET-001 (A-390): the business's Current Sales wait strips, or the defaults (A-372). */
export function useWaitTimes(): WaitTimes {
  const { data: me } = useMe();
  return me?.tenant.waitTimes ?? DEFAULT_WAIT_TIMES;
}
