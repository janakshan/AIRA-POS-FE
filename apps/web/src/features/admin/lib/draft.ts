import type {
  AdminFeatureCode,
  AdminPlan,
  CreateTenantInput,
  DeviceType,
  LanguageCode,
  LocationType,
  NewTenantStatus,
} from '@rbp/types';
import { createTenantSchema, toFieldErrors } from '@rbp/validation';

/** ADM-002 wizard state: what the operator types (numbers may be blank while editing). */
export interface TenantDraft {
  business: {
    name: string;
    code: string;
    logoText: string;
    tagline: string;
    phone: string;
    taxRegNo: string;
    currency: string;
    timezone: string;
    languages: LanguageCode[];
    defaultLanguage: LanguageCode;
    status: NewTenantStatus;
    sharedTables: boolean;
  };
  features: AdminFeatureCode[];
  limits: { locations: number | null; devices: number | null; users: number | null };
  location: {
    code: string;
    name: string;
    type: LocationType;
    address: string;
    serviceChargeBps: number | null;
    taxRateBps: number | null;
    taxLabel: string;
    receiptFooter: string;
  };
  owner: { email: string; name: string; password: string; pin: string; phone: string };
  /** `names` is typed as a comma list ("T1, T2, T3"). */
  tables: { area: string; names: string; seats: number | null }[];
  devices: { name: string; type: DeviceType }[];
  /** Plan and billing ('' = no plan: features and limits set by hand, not billed). */
  plan: {
    planId: string;
    trialDays: number | null;
    graceDays: number | null;
    autoSuspend: boolean;
    issueFirstInvoice: boolean;
  };
}

export const FEATURE_PRESETS: { label: string; features: AdminFeatureCode[] }[] = [
  {
    label: 'Restaurant',
    features: ['POS_RESTAURANT', 'KOT', 'TABLE_MANAGEMENT', 'INVENTORY', 'HR'],
  },
  { label: 'Retail shop', features: ['POS_RETAIL', 'INVENTORY'] },
  {
    label: 'Bakery',
    features: ['POS_RETAIL', 'INVENTORY', 'RECIPES', 'BAKERY_PRODUCTION', 'PURCHASING'],
  },
];

export const FEATURE_LABELS: Record<AdminFeatureCode, string> = {
  POS_RETAIL: 'Retail POS',
  POS_RESTAURANT: 'Restaurant POS',
  KOT: 'Kitchen orders (KOT)',
  TABLE_MANAGEMENT: 'Tables',
  DELIVERY: 'Delivery',
  INVENTORY: 'Inventory',
  PURCHASING: 'Purchasing',
  RECIPES: 'Recipes',
  BAKERY_PRODUCTION: 'Bakery production',
  WHOLESALE: 'Wholesale',
  FIELD_SALES: 'Field sales',
  HR: 'Staff / HR',
};

export const LANGUAGE_LABELS: Record<LanguageCode, string> = {
  en: 'English',
  ta: 'Tamil',
  si: 'Sinhala',
};

export const LOCATION_TYPES: LocationType[] = [
  'RESTAURANT',
  'RETAIL',
  'BAKERY',
  'WAREHOUSE',
  'MIXED',
  'VAN',
];

export const DEVICE_TYPES: { value: DeviceType; label: string }[] = [
  { value: 'POS_TERMINAL', label: 'POS terminal' },
  { value: 'TABLET', label: 'Tablet' },
  { value: 'KITCHEN_DISPLAY', label: 'Kitchen display' },
  { value: 'BACK_OFFICE', label: 'Back office' },
];

export function emptyDraft(): TenantDraft {
  return {
    business: {
      name: '',
      code: '',
      logoText: '',
      tagline: '',
      phone: '',
      taxRegNo: '',
      currency: 'LKR',
      timezone: 'Asia/Colombo',
      languages: ['en'],
      defaultLanguage: 'en',
      status: 'ACTIVE',
      sharedTables: false,
    },
    features: [...(FEATURE_PRESETS[0]?.features ?? [])],
    limits: { locations: 1, devices: 3, users: 10 },
    location: {
      code: 'MAIN',
      name: '',
      type: 'RESTAURANT',
      address: '',
      serviceChargeBps: 0,
      taxRateBps: 0,
      taxLabel: 'Tax',
      receiptFooter: 'Thank you! Come again.',
    },
    owner: { email: '', name: '', password: '', pin: '', phone: '' },
    tables: [],
    devices: [{ name: 'POS Terminal 1', type: 'POS_TERMINAL' }],
    plan: { planId: '', trialDays: 14, graceDays: 7, autoSuspend: true, issueFirstInvoice: true },
  };
}

/** Features or limits changed after picking the plan. */
export function isCustomPlan(d: TenantDraft, plan: AdminPlan): boolean {
  return (
    plan.features.length !== d.features.length ||
    plan.features.some((f) => !(d.features as string[]).includes(f)) ||
    (['locations', 'devices', 'users'] as const).some((k) => plan.limits[k] !== d.limits[k])
  );
}

/** Blank numbers become NaN so the schema reports them as required. */
const n = (v: number | null) => v ?? Number.NaN;

export const splitNames = (names: string) =>
  names
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

export function draftToRaw(d: TenantDraft) {
  return {
    business: d.business,
    features: d.features,
    limits: {
      locations: n(d.limits.locations),
      devices: n(d.limits.devices),
      users: n(d.limits.users),
    },
    location: {
      ...d.location,
      serviceChargeBps: n(d.location.serviceChargeBps),
      taxRateBps: n(d.location.taxRateBps),
    },
    owner: d.owner,
    tables: d.tables.map((t) => ({ area: t.area, names: splitNames(t.names), seats: n(t.seats) })),
    devices: d.devices,
    ...(d.plan.planId
      ? {
          subscription: {
            planId: d.plan.planId,
            ...(d.business.status === 'TRIAL' ? { trialDays: n(d.plan.trialDays) } : {}),
            graceDays: n(d.plan.graceDays),
            autoSuspend: d.plan.autoSuspend,
            issueFirstInvoice: d.business.status === 'ACTIVE' && d.plan.issueFirstInvoice,
          },
        }
      : {}),
  };
}

export type ParseResult =
  { ok: true; input: CreateTenantInput } | { ok: false; errors: Record<string, string> };

export function parseDraft(d: TenantDraft): ParseResult {
  const r = createTenantSchema.safeParse(draftToRaw(d));
  if (!r.success) return { ok: false, errors: toFieldErrors(r.error) };
  return { ok: true, input: r.data as CreateTenantInput };
}

export const STEPS = [
  { title: 'Business', prefixes: ['business'] },
  { title: 'Plan & features', prefixes: ['subscription', 'features', 'limits'] },
  { title: 'First location', prefixes: ['location'] },
  { title: 'Owner', prefixes: ['owner'] },
  { title: 'Tables & devices', prefixes: ['tables', 'devices'] },
  { title: 'Review', prefixes: [] },
] as const;

/** The wizard step that holds a field error path such as `owner.pin`; unknown paths → review. */
export function stepOf(path: string): number {
  const head = path.split('.')[0] ?? '';
  const i = STEPS.findIndex((s) => (s.prefixes as readonly string[]).includes(head));
  return i === -1 ? STEPS.length - 1 : i;
}

export function errorsForStep(errors: Record<string, string>, step: number) {
  return Object.fromEntries(Object.entries(errors).filter(([k]) => stepOf(k) === step));
}
