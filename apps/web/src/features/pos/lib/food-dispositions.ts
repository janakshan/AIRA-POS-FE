import type { PreparedDisposition } from '@rbp/types';

/** What can happen to food taken back from the kitchen (SCN-004, A-404). */
export const FOOD_DISPOSITIONS: readonly PreparedDisposition[] = [
  'NOT_PREPARED',
  'RESALE',
  'WASTAGE',
  'STAFF_MEAL',
];
