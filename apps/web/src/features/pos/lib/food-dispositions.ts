import type { PreparedDisposition } from '@rbp/types';
import { supports } from '@/lib/integration';

const ALL: PreparedDisposition[] = ['NOT_PREPARED', 'RESALE', 'WASTAGE', 'STAFF_MEAL'];

/**
 * A-404: what can happen to food taken back from the kitchen. "Resell" needs the prepared-items
 * queue, which the server doesn't serve yet (BACKEND_TICKET_KITCHEN_FOOD_STOCK), so it is offered
 * only where that works (mock mode). An existing Resell choice still shows, so it can be corrected.
 */
export const foodDispositions = (current?: PreparedDisposition): PreparedDisposition[] =>
  ALL.filter((d) => d !== 'RESALE' || supports('resaleQueue') || d === current);
