import type { CurrencyCode, LanguageCode } from './common';
import type { DeviceType, LocationType, TenantStatus } from './identity';
import { FEATURE_CODES, type FeatureCode, type LimitCode } from './saas';

/**
 * Platform admin (ADM-*): tenants are created and listed with the `X-Admin-Key` header, not a
 * tenant login. Shapes mirror the backend's CreateTenantDto (POST /admin/tenants).
 */

/** Features the backend's tenant-create enum accepts (it has no ATTENDANCE / ADVANCED_REPORTING). */
export const ADMIN_FEATURE_CODES = FEATURE_CODES.filter(
  (f) => f !== 'ATTENDANCE' && f !== 'ADVANCED_REPORTING',
) as Exclude<FeatureCode, 'ATTENDANCE' | 'ADVANCED_REPORTING'>[];

export type AdminFeatureCode = (typeof ADMIN_FEATURE_CODES)[number];

export type NewTenantStatus = Extract<TenantStatus, 'ACTIVE' | 'TRIAL'>;

export interface CreateTenantInput {
  business: {
    name: string;
    /** T### — the server picks the next free one when omitted. */
    code?: string;
    logoText: string;
    tagline?: string;
    phone?: string;
    taxRegNo?: string;
    currency: CurrencyCode;
    timezone: string;
    languages: LanguageCode[];
    defaultLanguage: LanguageCode;
    status: NewTenantStatus;
    sharedTables: boolean;
  };
  features: AdminFeatureCode[];
  limits: Record<LimitCode, number>;
  owner: {
    email: string;
    name: string;
    /** Left out → the server generates one and returns it once. */
    password?: string;
    pin: string;
    phone?: string;
  };
  location: {
    code: string;
    name: string;
    type: LocationType;
    address?: string;
    serviceChargeBps: number;
    taxRateBps: number;
    taxLabel: string;
    receiptFooter: string;
  };
  tables?: { area: string; names: string[]; seats: number }[];
  devices?: { name: string; type: DeviceType }[];
  /**
   * ADM-002 plan and billing from day one (frontend contract; the server's CreateTenantDto has no
   * such field yet). Features and limits above are the plan's unless the operator changed them.
   */
  subscription?: NewTenantSubscription;
}

export interface NewTenantSubscription {
  planId: string;
  /** With business.status TRIAL: trial length; the plan's first invoice comes when it ends. */
  trialDays?: number;
  graceDays: number;
  autoSuspend: boolean;
  /** Paid start: invoice the first month straight away. */
  issueFirstInvoice: boolean;
}

/** One row of GET /admin/tenants (fields the server may leave out are optional). */
export interface AdminTenantRow {
  id: string;
  code: string;
  name: string;
  status: TenantStatus | string;
  features: string[];
  limits: Partial<Record<LimitCode, number>>;
  locationCount?: number;
  userCount?: number;
  deviceCount?: number;
  createdAt?: string;
  /** TRIAL tenants: when the trial ends (ISO). */
  trialEndsAt?: string;
  /** SUSPENDED tenants: why. */
  suspendedReason?: string;
  /** Latest sale or sign-in (ADM usage). */
  lastActivityAt?: string;
  health?: AdminTenantHealth;
  /** Paid sales in the last 30 days, minor units. */
  sales30d?: { count: number; value: number; currency: string };
}

export type AdminLimits = Record<LimitCode, number>;

/** GET /admin/tenants/:id (ADM-004). `partial` = the server only had the list row (real mode). */
export interface AdminTenantDetail extends AdminTenantRow {
  partial?: boolean;
  logoText?: string;
  tagline?: string;
  phone?: string;
  taxRegNo?: string;
  currency?: string;
  timezone?: string;
  languages?: string[];
  defaultLanguage?: string;
  /** OFFLINE-12: offline uploads older than 7 days are taken (else refused TOO_OLD). */
  allowOldUploads?: boolean;
  usage: Partial<Record<LimitCode, number>>;
  locations: {
    id: string;
    code: string;
    name: string;
    type: string;
    address: string;
    isActive: boolean;
  }[];
  users: {
    id: string;
    name: string;
    email: string;
    roleId?: string;
    roleName: string;
    isOwner: boolean;
    status: string;
    /** Locations the user may work in; empty = all. */
    locationIds?: string[];
    lastLoginAt?: string;
  }[];
  /** Roles a user can be given (ADM-004 Users). */
  roles?: { id: string; code: string; name: string }[];
  devices: {
    id: string;
    name: string;
    type: string;
    locationId: string;
    locationName: string;
    isActive: boolean;
    paired: boolean;
    lastSeenAt?: string;
    /** Blocked from the platform console: the device can't be used at all. */
    blocked?: boolean;
    /** Too many wrong PINs on this device: approvals are blocked until this time. */
    pinLockedUntil?: string;
  }[];
}

/** PATCH /admin/tenants/:id/status */
export interface AdminTenantStatusChange {
  status: TenantStatus;
  reason?: string;
  /** Required for TRIAL: a future date (ISO). */
  trialEndsAt?: string;
}

/** POST /admin/tenants/:id/owner/reset-password — shown once. */
export interface AdminCredential {
  email: string;
  password: string;
}

/** POST /admin/tenants/:id/devices and …/devices/:id/code — the code is shown once. */
export interface AdminNewDevice {
  id: string;
  name: string;
  type: string;
  locationId?: string;
  activationCode: string;
}

export interface AdminDeviceInput {
  name: string;
  type: DeviceType;
  locationId: string;
}

export type AdminLocationInput = CreateTenantInput['location'];

export type AdminAuditAction =
  | 'TENANT_CREATED'
  | 'STATUS_CHANGED'
  | 'FEATURES_CHANGED'
  | 'LIMITS_CHANGED'
  | 'OWNER_PASSWORD_RESET'
  | 'DEVICE_CODE_REISSUED'
  | 'LOCATION_ADDED'
  | 'DEVICE_ADDED'
  | 'BUSINESS_EDITED'
  | 'LOCATION_EDITED'
  | 'USER_ADDED'
  | 'USER_CHANGED'
  | 'USER_PASSWORD_RESET'
  | 'USER_PIN_RESET'
  | 'USER_SIGNED_OUT'
  | 'OWNER_CHANGED'
  | 'DEVICE_CHANGED'
  | 'DEVICE_UNPAIRED'
  | 'PIN_LOCK_CLEARED'
  | 'ANNOUNCEMENT_SENT'
  | 'SUPPORT_SESSION'
  | 'PLAN_ASSIGNED'
  | 'INVOICE_ISSUED'
  | 'INVOICE_PAID'
  | 'INVOICE_VOIDED';

/** Platform audit trail (GET /admin/audit). The admin key carries no identity: actor is fixed. */
export interface AdminAuditEvent {
  id: string;
  at: string;
  tenantId: string;
  tenantCode: string;
  tenantName: string;
  action: AdminAuditAction;
  summary: string;
  before?: unknown;
  after?: unknown;
  reason?: string;
  actor: string;
}

/** POST /admin/tenants answer. The password and activation codes are shown once. */
export interface CreateTenantResult {
  dryRun: boolean;
  tenant: { id?: string; code: string; name: string };
  location?: { id?: string; code: string; name: string };
  owner: { email: string; name?: string; generatedPassword?: string; existingLogin?: boolean };
  devices: { id?: string; name: string; type: string; activationCode?: string }[];
  subscription?: {
    planName: string;
    priceMonthly: number;
    currency: string;
    trialEndsAt?: string;
    nextInvoiceAt: string;
    custom: boolean;
    firstInvoice?: { number: string; amount: number; dueAt: string };
  };
  /** Whatever else the server sent, for the operator to see. */
  raw: unknown;
}

// ── ADM-006 platform admin accounts and roles ────────────────────────────────

export const ADMIN_ROLES = ['SUPER_ADMIN', 'SUPPORT', 'READ_ONLY'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ADMIN_PERMISSIONS = [
  'tenants.view',
  'tenants.create',
  'tenants.edit',
  'tenants.status',
  'tenants.plan',
  'users.manage',
  'devices.manage',
  'support.session',
  'announcements.manage',
  'billing.view',
  'billing.manage',
  'admins.manage',
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

/** What each role may do; shared by the mock API and the UI so both agree. */
export const ADMIN_ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  SUPER_ADMIN: ADMIN_PERMISSIONS,
  SUPPORT: [
    'tenants.view',
    'tenants.create',
    'tenants.edit',
    'users.manage',
    'devices.manage',
    'support.session',
    'announcements.manage',
  ],
  READ_ONLY: ['tenants.view'],
};

export const adminCan = (role: AdminRole, permission: AdminPermission) =>
  ADMIN_ROLE_PERMISSIONS[role].includes(permission);

export interface PlatformAdmin {
  id: string;
  name: string;
  email: string;
  role: AdminRole;
  status: 'ACTIVE' | 'INACTIVE';
  lastLoginAt?: string;
}

/** POST /admin/auth/login. The token goes in `X-Admin-Key`, like the platform key. */
export interface AdminSession {
  token: string;
  admin: PlatformAdmin;
}

export interface AdminInviteInput {
  name: string;
  email: string;
  role: AdminRole;
}

// ── ADM-004 remote control of a tenant's business, users and devices ─────────

export interface AdminBusinessPatch {
  name?: string;
  logoText?: string;
  tagline?: string;
  phone?: string;
  taxRegNo?: string;
  timezone?: string;
  languages?: LanguageCode[];
  defaultLanguage?: LanguageCode;
  /** OFFLINE-12: take offline uploads older than 7 days (a till that was off for long). */
  allowOldUploads?: boolean;
}

export interface AdminLocationPatch {
  name?: string;
  address?: string;
  isActive?: boolean;
  serviceChargeBps?: number;
  taxRateBps?: number;
  taxLabel?: string;
  receiptFooter?: string;
}

export interface AdminUserInput {
  name: string;
  email: string;
  roleId: string;
  /** Empty = all locations. */
  locationIds: string[];
  pin: string;
  /** Left out → generated and shown once. */
  password?: string;
}

export interface AdminUserPatch {
  roleId?: string;
  locationIds?: string[];
  status?: 'ACTIVE' | 'INACTIVE';
}

export interface AdminDevicePatch {
  name?: string;
  locationId?: string;
  /** Blocked devices are refused on every request until unblocked (lost or stolen). */
  blocked?: boolean;
}

/** One-time values from user actions (new login, password or PIN). */
export interface AdminUserSecret {
  email?: string;
  password?: string;
  pin?: string;
}

export type AnnouncementLevel = 'INFO' | 'WARNING';

/** ADM-007 a message shown in the tenant app (banner) to some or all businesses. */
export interface Announcement {
  id: string;
  title: string;
  body: string;
  level: AnnouncementLevel;
  /** Empty = every business. */
  tenantIds: string[];
  createdAt: string;
  createdBy: string;
  expiresAt?: string;
  withdrawnAt?: string;
}

export interface AnnouncementInput {
  title: string;
  body: string;
  level: AnnouncementLevel;
  tenantIds: string[];
  expiresAt?: string;
}

/** GET /me/announcements — what the tenant app shows. */
export interface TenantAnnouncement {
  id: string;
  title: string;
  body: string;
  level: AnnouncementLevel;
}

// ── ADM usage & health ─────────────────────────────────────────────────────────

/**
 * From the latest sale or sign-in: ACTIVE ≤ 3 days, QUIET 3–14 days, INACTIVE > 14 days or
 * never; NEW = created under 7 days ago (too early to judge).
 */
export type AdminTenantHealth = 'ACTIVE' | 'QUIET' | 'INACTIVE' | 'NEW';

/** GET /admin/tenants/:id/usage?days=30 (money in minor units). */
export interface AdminTenantUsage {
  days: number;
  currency: string;
  salesCount: number;
  salesValue: number;
  perDay: { date: string; count: number; value: number }[];
  lastSaleAt?: string;
  lastLoginAt?: string;
  lastActivityAt?: string;
  activeUsers7d: number;
  health: AdminTenantHealth;
}

// ── ADM support sign-in ───────────────────────────────────────────────────────

export interface AdminSupportSessionInput {
  tenantUserId: string;
  reason: string;
  /** At most 60. */
  minutes: number;
}

/** POST /admin/tenants/:id/support-session: a tenant access token that can't be refreshed. */
export interface AdminSupportSession {
  accessToken: string;
  expiresAt: string;
  user: { name: string; email: string };
  tenant: { id: string; name: string };
}

// ── ADM-008/009 subscriptions & billing (money in minor units) ────────────────

export interface AdminPlan {
  id: string;
  name: string;
  priceMonthly: number;
  currency: string;
  features: string[];
  limits: AdminLimits;
  isActive: boolean;
}

export type AdminPlanInput = Omit<AdminPlan, 'id'>;

export interface AdminSubscription {
  planId: string;
  planName: string;
  priceMonthly: number;
  currency: string;
  /** Days after the due date before an unpaid invoice suspends the business. */
  graceDays: number;
  autoSuspend: boolean;
  nextInvoiceAt: string;
  /** Features or limits were changed on the Plan tab after the plan was assigned. */
  custom: boolean;
}

export interface AdminSubscriptionInput {
  planId: string;
  graceDays: number;
  autoSuspend: boolean;
}

export type AdminInvoiceStatus = 'DUE' | 'OVERDUE' | 'PAID' | 'VOID';

export interface AdminInvoice {
  id: string;
  number: string;
  tenantId: string;
  tenantCode: string;
  tenantName: string;
  planName: string;
  periodStart: string;
  periodEnd: string;
  amount: number;
  currency: string;
  issuedAt: string;
  dueAt: string;
  status: AdminInvoiceStatus;
  paidAt?: string;
  paymentMethod?: string;
  reference?: string;
  voidReason?: string;
}

export interface AdminPaymentInput {
  method: 'BANK_TRANSFER' | 'CASH' | 'CARD' | 'CHEQUE';
  reference?: string;
  /** Reactivate the business if it is suspended. */
  reactivate?: boolean;
}

/** GET /admin/billing/summary */
export interface AdminBillingSummary {
  currency: string;
  /** Monthly recurring revenue of active and trial subscriptions. */
  mrr: number;
  dueAmount: number;
  overdueAmount: number;
  overdueTenants: number;
}
