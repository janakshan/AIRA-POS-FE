import type { SensitiveActionCode } from './sensitive-actions';
import type { CustomerDisplayOptions, WaitTimes } from './settings';
import type {
  CurrencyCode,
  DeviceId,
  EmployeeId,
  IsoDateTime,
  LanguageCode,
  LocationId,
  Money,
  RoleId,
  TenantId,
  TenantUserId,
  UserId,
} from './common';
import type { FeatureCode, LimitCode, Permission } from './saas';

export type TenantStatus = 'ACTIVE' | 'TRIAL' | 'SUSPENDED';

/**
 * Screen style. `classic` keeps the old Venmean POS layout and flow (big tiles, right-hand
 * action column, numpad) for long-time staff; `modern` is the current UI.
 */
export type UiMode = 'modern' | 'classic';

export const UI_MODES: readonly UiMode[] = ['modern', 'classic'];

/**
 * Classic screen colours. `original` = the old Venmean POS colours (each button its own colour);
 * `semantic` = colour by meaning (green takes money, red removes, blue is the main action).
 */
export type ColourPalette = 'original' | 'semantic';

export const COLOUR_PALETTES: readonly ColourPalette[] = ['original', 'semantic'];

/** Modern colour theme: main colour, highlights and side menu together. `blue` is the default. */
export type ModernTheme = 'blue' | 'green' | 'teal' | 'purple' | 'orange' | 'slate';

export const MODERN_THEMES: readonly ModernTheme[] = [
  'blue',
  'green',
  'teal',
  'purple',
  'orange',
  'slate',
];

export interface TenantBranding {
  /** Any CSS colour (e.g. "oklch(0.55 0.2 260)") applied to the --primary token. */
  primaryColor?: string;
  logoText: string;
  /** Shop default screen style (SET-001). Absent = modern. */
  uiMode?: UiMode;
  /** Staff may pick their own screen style, which beats the till and shop setting. */
  allowStaffUiChoice?: boolean;
  /** Classic colours for the whole business (SET-001). Absent = semantic. */
  palette?: ColourPalette;
  /** Modern colour theme for the whole business (SET-001). Absent = blue. */
  modernTheme?: ModernTheme;
}

export interface Tenant {
  id: TenantId;
  code: string;
  name: string;
  status: TenantStatus;
  currency: CurrencyCode;
  defaultLanguage: LanguageCode;
  timezone: string;
  branding: TenantBranding;
  /** Printed under the business name on receipts (SET-001, A-319). */
  tagline?: string;
  receiptShowsLocation?: boolean;
  phone?: string;
  taxRegNo?: string;
  /** Languages staff may pick (SET-009); English is always included. */
  languages: LanguageCode[];
  /** Several bills may be open on one dine-in table (different customers sharing it). */
  sharedTables?: boolean;
  /** The kitchen has the kitchen screen; absent/false = KOTs print at the till (A-389). */
  kitchenScreen?: boolean;
  /** Current Sales wait strips (A-390); absent = the defaults. */
  waitTimes?: WaitTimes;
  /**
   * Offline selling is on (D16): offline tills keep selling through an outage, and documents are
   * numbered per till (`MAIN-01-000045`). Absent/false = online only, numbers per location.
   */
  offlineSelling?: boolean;
  /** What the customer display may show; absent = everything. */
  customerDisplay?: CustomerDisplayOptions;
}

/** VAN = a field-sales vehicle holding stock (WHO-*). */
export type LocationType = 'RESTAURANT' | 'RETAIL' | 'BAKERY' | 'WAREHOUSE' | 'MIXED' | 'VAN';

export interface Location {
  id: LocationId;
  tenantId: TenantId;
  code: string;
  name: string;
  type: LocationType;
  address: string;
  isActive: boolean;
}

/** Login identity — not tenant-scoped. */
export interface User {
  id: UserId;
  email: string;
  displayName: string;
}

export interface Role {
  id: RoleId;
  tenantId: TenantId;
  code: string;
  name: string;
  permissions: Permission[];
  /** Owner/Admin: can't be edited or deleted, so the business can't lock itself out (SET-004). */
  locked?: boolean;
}

export type UserStatus = 'ACTIVE' | 'INACTIVE';

/** A user's membership/access inside a tenant. */
export interface TenantUser {
  id: TenantUserId;
  tenantId: TenantId;
  userId: UserId;
  roleIds: RoleId[];
  /** Locations the member may operate in. Empty = all tenant locations. */
  locationIds: LocationId[];
  employeeId?: EmployeeId;
  /** INACTIVE logins can't sign in; their sessions end on the next request (SET-003). */
  status: UserStatus;
  /** Personal screen style; only used while the business allows staff to choose. */
  uiMode?: UiMode | null;
}

/** Tenant staff record — verified by PIN at the POS for sensitive actions. */
export interface Employee {
  id: EmployeeId;
  tenantId: TenantId;
  code: string;
  fullName: string;
  jobTitle: string;
  locationIds: LocationId[];
  isActive: boolean;
  /** E.164 (HR-001). */
  phone?: string;
  /** §23 monthly staff food allowance (default Rs 5,000). */
  monthlyFoodAllowance?: Money;
  /** YYYY-MM-DD */
  joinedAt?: string;
  /**
   * OFFLINE-14: an offline till can check this employee's PIN (false: they enter it once on a
   * till). Missing where the server doesn't say.
   */
  offlinePinReady?: boolean;
}

export type DeviceType = 'POS_TERMINAL' | 'TABLET' | 'KITCHEN_DISPLAY' | 'BACK_OFFICE';

export interface Device {
  id: DeviceId;
  tenantId: TenantId;
  locationId: LocationId;
  name: string;
  type: DeviceType;
  /** Inactive devices are never resolved as the request's device (SET-005). */
  isActive: boolean;
  /** Till override of the shop's screen style. Absent/null = follow the shop. */
  uiMode?: UiMode | null;
  /** Till code for per-till numbering, `"01"`…`"99"` (plan §6). Absent/null = none. */
  tillCode?: string | null;
  /** Keeps selling when the internet is down (D12). Only desktop Chrome / Edge (D15). */
  offlineTill?: boolean;
}

export interface FeatureEntitlement {
  feature: FeatureCode;
  enabled: boolean;
}

/** Resolved request context — mirrors what the backend derives from auth. */
export interface MeResponse {
  user: User;
  tenant: Tenant;
  tenantUser: TenantUser;
  roles: Role[];
  permissions: Permission[];
  features: FeatureCode[];
  limits: Partial<Record<LimitCode, number>>;
  locations: Location[];
  currentLocation: Location | null;
  device: Device | null;
}

/** Personal preferences saved on the signed-in login. */
export interface MePreferencesRequest {
  uiMode: UiMode | null;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  accessToken: string;
  /** When the access token stops working; the client then refreshes it (POST /auth/refresh). */
  accessTokenExpiresAt?: IsoDateTime;
  user: User;
}

export interface EmployeeVerificationRequest {
  pin: string;
  /**
   * Sensitive action being authorised. The employee must hold its permission, and the
   * verification can only be used for this action.
   */
  action: SensitiveActionCode;
}

/** OFFLINE-14: an employee enters their PIN once so offline tills can check it. */
export interface OfflinePinRequest {
  employeeId: string;
  pin: string;
}

export interface OfflinePinResponse {
  employeeId: string;
  fullName: string;
  offlinePinReady: true;
}

export interface EmployeeVerification {
  verificationId: string;
  employee: Pick<Employee, 'id' | 'code' | 'fullName' | 'jobTitle'>;
  verifiedAt: IsoDateTime;
  expiresAt: IsoDateTime;
  action: SensitiveActionCode;
}

/** Employee as listed for pickers and audit filters (never includes the PIN). */
export type EmployeeSummary = Pick<Employee, 'id' | 'code' | 'fullName' | 'jobTitle'>;

/** Dev/support-only tenant listing (AUTH-002). */
export interface TenantSummary {
  id: TenantId;
  code: string;
  name: string;
  status: TenantStatus;
}
