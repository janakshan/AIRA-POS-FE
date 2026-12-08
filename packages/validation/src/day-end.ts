import { z } from 'zod';
import { sensitiveActionSchema } from './catalog';

/** POST /reports/day-end (POS-014, A-422). */
export const closeDaySchema = z.object({
  locationId: z.string().min(1),
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  verification: sensitiveActionSchema,
  force: z.boolean().optional(),
});
