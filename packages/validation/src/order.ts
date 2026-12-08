import { z } from 'zod';
import { moneySchema, sensitiveActionSchema } from './catalog';

/** A-418: name and price typed at the till (BACKEND_TICKET_OFFLINE_05). */
export const openItemSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: 'validation.required' })
    .max(60, { error: 'validation.nameMax60' }),
  /** Minor units. */
  unitPrice: z.number().int().min(1, { error: 'validation.pricePositive' }),
  taxMode: z.enum(['INCLUSIVE', 'EXCLUSIVE']).optional(),
  serviceCharge: z.boolean().optional(),
  stationId: z.string().min(1).optional(),
});

/** A line has either a product or an open item (A-418), never both. */
const lineInputSchema = z
  .object({
    productId: z.string().min(1).optional(),
    openItem: openItemSchema.optional(),
    /** The till's own line id (OFFLINE-01); an open item keeps it. */
    id: z.string().min(1).optional(),
    quantity: z.number().int().min(1).max(999),
    note: z.string().trim().max(120, { error: 'validation.noteMax' }).optional(),
    /** A-407: a takeaway (parcel) item on a dine-in order. */
    serviceType: z.enum(['DINE_IN', 'TAKEAWAY']).optional(),
  })
  .refine((l) => !l.productId !== !l.openItem, {
    error: 'validation.required',
    path: ['productId'],
  });

export const deliverySchema = z.object({
  address: z.string().trim().min(5, { error: 'validation.addressRequired' }).max(200),
  phone: z.string().trim().min(9, { error: 'validation.phoneInvalid' }).max(20),
  instructions: z.string().trim().max(200).optional(),
});

const orderTypeFields = {
  type: z.enum(['RETAIL', 'DINE_IN', 'TAKEAWAY', 'DELIVERY']).optional(),
  tableId: z.string().min(1).nullable().optional(),
  delivery: deliverySchema.nullable().optional(),
};

export const createOrderSchema = z.object({
  ...orderTypeFields,
  lines: z.array(lineInputSchema).min(1, { error: 'validation.required' }),
  customerId: z.string().min(1).nullable().optional(),
  adjustmentIds: z.array(z.string().min(1)),
  status: z.enum(['OPEN', 'HELD']),
  holdLabel: z.string().trim().max(40, { error: 'validation.nameMax' }).optional(),
});

export const updateOrderLinesSchema = z.object({
  ...orderTypeFields,
  lines: z.array(lineInputSchema),
  customerId: z.string().min(1).nullable().optional(),
  adjustmentIds: z.array(z.string().min(1)),
  status: z.enum(['OPEN', 'HELD']).optional(),
  holdLabel: z.string().trim().max(40, { error: 'validation.nameMax' }).optional(),
});

export const payOrderSchema = z.object({
  method: z.enum(['CASH', 'CARD', 'BANK_TRANSFER', 'CREDIT']),
  /** A-417: this tender's part of the bill; absent = what is still owed. */
  amount: moneySchema.optional(),
  tendered: moneySchema.optional(),
  reference: z.string().trim().max(40).optional(),
});

export const cancelItemSchema = z.object({
  quantity: z.number().int().min(1),
  verification: sensitiveActionSchema,
  disposition: z.enum(['NOT_PREPARED', 'RESALE', 'WASTAGE', 'STAFF_MEAL']).optional(),
  /** STAFF_MEAL: who ate it (default the approving employee). */
  staffMealEmployeeId: z.string().min(1).optional(),
});

export const transferTableSchema = z.object({
  toTableId: z.string().min(1),
  /** Which bill to move when the table has several. */
  orderId: z.string().min(1).optional(),
  verification: sensitiveActionSchema,
});

export const deliveryStatusSchema = z.object({
  status: z.enum([
    'NEW',
    'CONFIRMED',
    'PREPARING',
    'READY',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'CANCELLED',
  ]),
  /** DEL-004 cash/card taken at the door when the order wasn't paid yet. */
  payment: z
    .object({ method: z.enum(['CASH', 'CARD']), tendered: moneySchema.optional() })
    .optional(),
});

/** DEL-003 */
export const deliveryAssignSchema = z.object({
  riderId: z.string().min(1, { error: 'validation.riderRequired' }),
});

export const orderApprovalSchema = z.object({ verification: sensitiveActionSchema });

/** No verification only for an empty order (A-384); the handler checks that. */
export const cancelOrderSchema = z.object({
  verification: sensitiveActionSchema.optional(),
  disposition: cancelItemSchema.shape.disposition,
  staffMealEmployeeId: cancelItemSchema.shape.staffMealEmployeeId,
});

export const createReturnSchema = z.object({
  lines: z
    .array(z.object({ lineId: z.string().min(1), quantity: z.number().int().min(1) }))
    .min(1, { error: 'validation.required' }),
  refundMethod: z.enum(['CASH', 'ORIGINAL']),
  restock: z.boolean().optional(),
  verification: sensitiveActionSchema,
});

/** A-419: merge other bills into this one (BACKEND_TICKET_OFFLINE_04). */
export const mergeOrdersSchema = z.object({
  sourceOrderIds: z.array(z.string().min(1)).min(1, { error: 'validation.required' }),
  expectedVersions: z.record(z.string(), z.number().int()).optional(),
  verification: sensitiveActionSchema.optional(),
});

/** A-419: move chosen quantities to a new bill. */
export const splitOrderSchema = z.object({
  newOrderId: z.string().min(1).optional(),
  lines: z
    .array(
      z.object({
        lineId: z.string().min(1),
        quantity: z.number().int().min(1),
        newLineId: z.string().min(1).optional(),
      }),
    )
    .min(1, { error: 'validation.required' }),
  tableId: z.string().min(1).nullable().optional(),
});
