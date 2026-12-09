import { ADMIN_FEATURE_CODES } from '@rbp/types';
import { z } from 'zod';

/**
 * ADM-002 tenant create: the backend's CreateTenantDto rules. The platform admin screens are an
 * internal English-only tool, so these messages are plain text, not i18n keys.
 */

/** Blank → left out, so the server applies its own default. */
const optionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, { error: `${label}: at most ${max} characters` })
    .optional()
    .transform((v) => (v ? v : undefined));

const bps = (label: string) =>
  z
    .number({ error: `${label} is required` })
    .int()
    .min(0, { error: `${label} can't be negative` })
    .max(10_000, { error: `${label} can be at most 100%` });

const limit = z
  .number({ error: 'Enter a number' })
  .int()
  .min(1, { error: 'At least 1' })
  .max(1000, { error: 'At most 1000' });

export const tenantBusinessSchema = z.object({
  name: z.string().trim().min(1, { error: 'Business name is required' }).max(120),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .optional()
    .transform((v) => (v ? v : undefined))
    .pipe(
      z
        .string()
        .regex(/^T\d{3,}$/, { error: 'Use T followed by 3+ digits, e.g. T003' })
        .optional(),
    ),
  logoText: z
    .string()
    .trim()
    .min(1, { error: 'Logo text is required' })
    .max(3, { error: 'Logo text: 1–3 characters' }),
  tagline: optionalText(60, 'Tagline'),
  phone: optionalText(30, 'Phone'),
  taxRegNo: optionalText(40, 'Tax reg. no.'),
  currency: z.string().regex(/^[A-Z]{3}$/, { error: 'Three-letter currency code' }),
  timezone: z.string().trim().min(1, { error: 'Timezone is required' }),
  languages: z.array(z.enum(['en', 'ta', 'si'])).min(1, { error: 'Pick at least one language' }),
  defaultLanguage: z.enum(['en', 'ta', 'si']),
  status: z.enum(['ACTIVE', 'TRIAL']),
  sharedTables: z.boolean(),
});

export const tenantPlanSchema = z.object({
  features: z
    .array(z.enum(ADMIN_FEATURE_CODES as [string, ...string[]]))
    .min(1, { error: 'Pick at least one feature' }),
  limits: z.object({ locations: limit, devices: limit, users: limit }),
});

export const tenantLocationSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .min(1, { error: 'Location code is required' })
    .regex(/^[A-Z0-9_]+$/, { error: 'Capital letters, digits and _ only' }),
  name: z.string().trim().min(1, { error: 'Location name is required' }),
  type: z.enum(['RESTAURANT', 'RETAIL', 'BAKERY', 'WAREHOUSE', 'MIXED', 'VAN']),
  address: optionalText(160, 'Address'),
  serviceChargeBps: bps('Service charge'),
  taxRateBps: bps('Tax rate'),
  taxLabel: z.string().trim().min(1, { error: 'Tax label is required' }).max(12),
  receiptFooter: z.string().trim().max(120),
});

export const tenantOwnerSchema = z.object({
  email: z.email({ error: 'Enter a valid email' }),
  name: z.string().trim().min(1, { error: 'Owner name is required' }),
  password: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined))
    .pipe(z.string().min(8, { error: 'At least 8 characters, or leave empty' }).optional()),
  pin: z.string().regex(/^\d{4,6}$/, { error: 'PIN: 4–6 digits' }),
  phone: optionalText(30, 'Phone'),
});

export const tenantTableGroupSchema = z.object({
  area: z.string().trim().min(1, { error: 'Area is required' }),
  names: z.array(z.string().trim().min(1)).min(1, { error: 'List at least one table' }),
  seats: z
    .number({ error: 'Seats is required' })
    .int()
    .min(1, { error: 'At least 1 seat' })
    .max(100, { error: 'At most 100 seats' }),
});

export const tenantDeviceSchema = z.object({
  name: z.string().trim().min(1, { error: 'Device name is required' }),
  type: z.enum(['POS_TERMINAL', 'TABLET', 'KITCHEN_DISPLAY', 'BACK_OFFICE']),
});

export const createTenantSchema = z
  .object({
    business: tenantBusinessSchema,
    ...tenantPlanSchema.shape,
    owner: tenantOwnerSchema,
    location: tenantLocationSchema,
    tables: z.array(tenantTableGroupSchema).optional(),
    devices: z.array(tenantDeviceSchema).optional(),
    subscription: z
      .object({
        planId: z.string().min(1, { error: 'Pick a plan' }),
        trialDays: z
          .number({ error: 'Enter the trial length' })
          .int()
          .min(1, { error: 'At least 1 day' })
          .max(90, { error: 'At most 90 days' })
          .optional(),
        graceDays: z
          .number({ error: 'Enter the grace days' })
          .int()
          .min(0)
          .max(60, { error: 'At most 60 days' }),
        autoSuspend: z.boolean(),
        issueFirstInvoice: z.boolean(),
      })
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.business.languages.includes(v.business.defaultLanguage))
      ctx.addIssue({
        code: 'custom',
        message: 'The default language must be one of the languages',
        path: ['business', 'defaultLanguage'],
      });
    const names = (v.tables ?? []).flatMap((g) => g.names.map((n) => n.toUpperCase()));
    if (new Set(names).size !== names.length)
      ctx.addIssue({ code: 'custom', message: 'A table name is used twice', path: ['tables'] });
    if (v.subscription && v.business.status === 'TRIAL' && !v.subscription.trialDays)
      ctx.addIssue({
        code: 'custom',
        message: 'Enter the trial length',
        path: ['subscription', 'trialDays'],
      });
    if (v.subscription?.issueFirstInvoice && v.business.status === 'TRIAL')
      ctx.addIssue({
        code: 'custom',
        message: 'A trial is invoiced when it ends',
        path: ['subscription', 'issueFirstInvoice'],
      });
    if ((v.devices?.length ?? 0) > v.limits.devices)
      ctx.addIssue({
        code: 'custom',
        message: 'More devices than the device limit',
        path: ['devices'],
      });
  });

export type CreateTenantValues = z.infer<typeof createTenantSchema>;

// ── ADM-004 changes to an existing tenant ────────────────────────────────────

export const tenantFeaturesSchema = z.object({ features: tenantPlanSchema.shape.features });

export const tenantLimitsSchema = tenantPlanSchema.shape.limits;

/** PATCH /admin/tenants/:id/status: suspending needs a reason, a trial a future end date. */
export const tenantStatusChangeSchema = z
  .object({
    status: z.enum(['ACTIVE', 'TRIAL', 'SUSPENDED']),
    reason: z
      .string()
      .trim()
      .max(200, { error: 'Reason: at most 200 characters' })
      .optional()
      .transform((v) => (v ? v : undefined)),
    trialEndsAt: z.iso.datetime({ error: 'Pick a date' }).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.status === 'SUSPENDED' && !v.reason)
      ctx.addIssue({
        code: 'custom',
        message: 'Say why the tenant is suspended',
        path: ['reason'],
      });
    if (v.status === 'TRIAL') {
      if (!v.trialEndsAt)
        ctx.addIssue({
          code: 'custom',
          message: 'Pick when the trial ends',
          path: ['trialEndsAt'],
        });
      else if (Date.parse(v.trialEndsAt) <= Date.now())
        ctx.addIssue({
          code: 'custom',
          message: 'The trial end must be in the future',
          path: ['trialEndsAt'],
        });
    }
  });

export const adminDeviceSchema = tenantDeviceSchema.extend({
  locationId: z.string().min(1, { error: 'Pick a location' }),
});

// ── ADM-006 admin accounts ────────────────────────────────────────────────────

export const adminLoginSchema = z.object({
  email: z.email({ error: 'Enter a valid email' }),
  password: z.string().min(1, { error: 'Enter the password' }),
});

export const adminInviteSchema = z.object({
  name: z.string().trim().min(1, { error: 'Name is required' }).max(80),
  email: z.email({ error: 'Enter a valid email' }),
  role: z.enum(['SUPER_ADMIN', 'SUPPORT', 'READ_ONLY']),
});

export const adminUpdateSchema = z.object({
  role: z.enum(['SUPER_ADMIN', 'SUPPORT', 'READ_ONLY']).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

// ── ADM-004 remote control ────────────────────────────────────────────────────

export const adminBusinessPatchSchema = z.object({
  name: z.string().trim().min(1, { error: 'Business name is required' }).max(120).optional(),
  logoText: z
    .string()
    .trim()
    .min(1, { error: 'Logo text is required' })
    .max(3, { error: 'Logo text: 1–3 characters' })
    .optional(),
  tagline: z.string().trim().max(60).optional(),
  phone: z.string().trim().max(30).optional(),
  taxRegNo: z.string().trim().max(40).optional(),
  timezone: z.string().trim().min(1).optional(),
  languages: z
    .array(z.enum(['en', 'ta', 'si']))
    .min(1, { error: 'Pick at least one language' })
    .optional(),
  defaultLanguage: z.enum(['en', 'ta', 'si']).optional(),
  allowOldUploads: z.boolean().optional(),
});

export const adminLocationPatchSchema = z.object({
  name: z.string().trim().min(1, { error: 'Location name is required' }).optional(),
  address: z.string().trim().max(160).optional(),
  isActive: z.boolean().optional(),
  serviceChargeBps: z.number().int().min(0).max(10_000, { error: 'At most 100%' }).optional(),
  taxRateBps: z.number().int().min(0).max(10_000, { error: 'At most 100%' }).optional(),
  taxLabel: z.string().trim().min(1, { error: 'Tax label is required' }).max(12).optional(),
  receiptFooter: z.string().trim().max(120).optional(),
});

export const adminUserSchema = z.object({
  name: z.string().trim().min(1, { error: 'Name is required' }).max(80),
  email: z.email({ error: 'Enter a valid email' }),
  roleId: z.string().min(1, { error: 'Pick a role' }),
  locationIds: z.array(z.string()),
  pin: z.string().regex(/^\d{4,6}$/, { error: 'PIN: 4–6 digits' }),
  password: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined))
    .pipe(z.string().min(8, { error: 'At least 8 characters, or leave empty' }).optional()),
});

export const adminUserPatchSchema = z.object({
  roleId: z.string().min(1).optional(),
  locationIds: z.array(z.string()).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

export const adminDevicePatchSchema = z.object({
  name: z.string().trim().min(1, { error: 'Device name is required' }).optional(),
  locationId: z.string().min(1).optional(),
  blocked: z.boolean().optional(),
});

export const announcementSchema = z.object({
  title: z.string().trim().min(1, { error: 'Title is required' }).max(80),
  body: z.string().trim().min(1, { error: 'Message is required' }).max(500),
  level: z.enum(['INFO', 'WARNING']),
  tenantIds: z.array(z.string()),
  expiresAt: z.iso.datetime({ error: 'Pick a date' }).optional(),
});

export const supportSessionSchema = z.object({
  tenantUserId: z.string().min(1),
  reason: z.string().trim().min(3, { error: 'Say why you need to sign in as them' }).max(200),
  minutes: z.number().int().min(5).max(60),
});

// ── ADM-008/009 billing ───────────────────────────────────────────────────────

export const adminPlanSchema = z.object({
  name: z.string().trim().min(1, { error: 'Plan name is required' }).max(40),
  priceMonthly: z
    .number({ error: 'Price is required' })
    .int()
    .min(0, { error: "Price can't be negative" }),
  currency: z.string().regex(/^[A-Z]{3}$/, { error: 'Three-letter currency code' }),
  ...tenantPlanSchema.shape,
  isActive: z.boolean(),
});

export const adminSubscriptionSchema = z.object({
  planId: z.string().min(1, { error: 'Pick a plan' }),
  graceDays: z.number().int().min(0).max(60, { error: 'At most 60 days' }),
  autoSuspend: z.boolean(),
});

export const adminPaymentSchema = z.object({
  method: z.enum(['BANK_TRANSFER', 'CASH', 'CARD', 'CHEQUE']),
  reference: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((v) => (v ? v : undefined)),
  reactivate: z.boolean().optional(),
});

export const adminVoidInvoiceSchema = z.object({
  reason: z.string().trim().min(3, { error: 'Say why the invoice is void' }).max(200),
});
