import { z } from 'zod';
import { sensitiveActionSchema } from './catalog';

/** POST /pos/adjustments (POS-004 discount / POS-005 charge). */
export const createAdjustmentSchema = z
  .object({
    kind: z.enum(['DISCOUNT', 'CHARGE', 'PRICE']),
    scope: z.enum(['ORDER', 'LINE']),
    productId: z.string().min(1).optional(),
    promotionCode: z.string().min(1).optional(),
    chargeCode: z.enum(['SERVICE', 'DELIVERY', 'PACKAGING', 'OTHER']).optional(),
    mode: z.enum(['PERCENT', 'FIXED']).optional(),
    value: z.number().int({ error: 'validation.priceMinorUnits' }).min(0).optional(),
    label: z.string().trim().max(40, { error: 'validation.nameMax' }).optional(),
    verification: sensitiveActionSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.scope === 'LINE' && !v.productId) {
      ctx.addIssue({ code: 'custom', path: ['productId'], message: 'validation.required' });
    }
    if (v.kind === 'CHARGE' && !v.chargeCode) {
      ctx.addIssue({ code: 'custom', path: ['chargeCode'], message: 'validation.required' });
    }
    if (!v.promotionCode && (v.mode === undefined || v.value === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'validation.amountRequired' });
    }
    if (v.mode === 'PERCENT' && v.value !== undefined && v.value > 10000) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'validation.percentMax' });
    }
    if (v.kind === 'DISCOUNT' && !v.promotionCode && v.value === 0) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'validation.amountRequired' });
    }
    if (v.kind === 'PRICE' && (v.scope !== 'LINE' || v.mode !== 'FIXED' || !v.value)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'validation.priceRequired' });
    }
    if (v.chargeCode === 'OTHER' && !v.label) {
      ctx.addIssue({ code: 'custom', path: ['label'], message: 'validation.chargeLabelRequired' });
    }
  });
export type CreateAdjustmentInput = z.infer<typeof createAdjustmentSchema>;

export const voidAdjustmentSchema = z.object({
  verification: sensitiveActionSchema.optional(),
  system: z.literal('SALE_CLEARED').optional(),
});

export const drawerEventSchema = z.object({ verification: sensitiveActionSchema });

/** SET-007 POST /promotions. Codes are short and upper-case, like the seeded ones (HAPPYHOUR). */
export const createPromotionSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, { error: 'validation.codeRequired' })
      .max(20, { error: 'validation.codeMax' })
      .regex(/^[A-Za-z0-9_-]+$/, { error: 'validation.codeFormat' })
      .transform((c) => c.toUpperCase()),
    name: z
      .string()
      .trim()
      .min(1, { error: 'validation.required' })
      .max(40, { error: 'validation.nameMax40' }),
    mode: z.enum(['PERCENT', 'FIXED']),
    value: z
      .number({ error: 'validation.amountRequired' })
      .int({ error: 'validation.priceMinorUnits' })
      .min(1, { error: 'validation.amountPositive' }),
    scope: z.enum(['ORDER', 'LINE']),
  })
  .superRefine((v, ctx) => {
    if (v.mode === 'PERCENT' && v.value > 10000) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'validation.percentMax' });
    }
  });
export type CreatePromotionInput = z.infer<typeof createPromotionSchema>;

/** REST-001 POST/PATCH /tables (the server keeps names to 40 characters). */
export const tableSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: 'validation.required' })
    .max(40, { error: 'validation.nameMax40' }),
  area: z
    .string()
    .trim()
    .min(1, { error: 'validation.required' })
    .max(40, { error: 'validation.nameMax40' }),
  seats: z
    .number({ error: 'validation.quantityRequired' })
    .int({ error: 'validation.quantityRequired' })
    .min(1, { error: 'validation.quantityPositive' })
    .max(99, { error: 'validation.seatsMax' }),
});
export type TableInput = z.infer<typeof tableSchema>;

export const kotItemDispositionSchema = z.object({
  disposition: z.enum(['NOT_PREPARED', 'RESALE', 'WASTAGE', 'STAFF_MEAL']),
  staffMealEmployeeId: z.string().min(1).optional(),
});
