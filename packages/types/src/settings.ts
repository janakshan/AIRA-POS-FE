import type { KitchenStation } from './catalog';
import type { EmployeeId, LanguageCode, LocationId, RoleId, TenantUserId, UserId } from './common';
import type {
  ColourPalette,
  Device,
  Location,
  LocationType,
  ModernTheme,
  Role,
  Tenant,
  UiMode,
  UserStatus,
} from './identity';
import type { PaymentMethod } from './order';
import type { AdjustmentMode, ChargeCode, PosSettings } from './pos';
import type { FeatureCode, LimitCode, Permission } from './saas';

/** SET-* admin screens (settings.manage). */

/** SET-007: one row per charge code; `offered` = shown on this location's POS. */
export interface ChargeSetting {
  code: ChargeCode;
  offered: boolean;
  name: string;
  mode: AdjustmentMode;
  /** Basis points (PERCENT) or minor units (FIXED); null = staff enter it. */
  defaultValue: number | null;
  automatic: boolean;
  /** A-407, PACKAGING + FIXED only: added once per takeaway item on a dine-in order. */
  perParcel?: boolean;
}

export interface ChargeSettings {
  locationId: LocationId;
  charges: ChargeSetting[];
}

export interface ChargeSettingsRequest {
  charges: ChargeSetting[];
}

/** SET-002: the location's POS settings minus the service rate (set on SET-007). */
/** Receipt printer is set on SET-008. */
export type LocationPosSettings = Omit<
  PosSettings,
  'locationId' | 'serviceChargeBps' | 'receiptPrinter' | 'parcelPacking'
>;

export interface SettingsLocation extends Location {
  pos: LocationPosSettings;
  serviceChargeBps: number;
  /** Logins that can open it (including "all locations" logins). */
  userCount: number;
}

export interface LocationRequest {
  code: string;
  name: string;
  type: LocationType;
  address: string;
  isActive?: boolean;
  pos: LocationPosSettings;
}

/** SET-003 */
export interface SettingsUser {
  id: TenantUserId;
  userId: UserId;
  email: string;
  displayName: string;
  status: UserStatus;
  roles: { id: RoleId; name: string }[];
  /** Empty = all locations. */
  locationIds: LocationId[];
  employee: { id: EmployeeId; fullName: string } | null;
  /** The signed-in admin's own login. */
  isYou: boolean;
}

export interface SettingsUserListParams {
  search?: string;
  status?: UserStatus;
}

export interface UserRequest {
  email: string;
  displayName: string;
  roleIds: string[];
  /** Empty = all locations. */
  locationIds: string[];
  employeeId?: string | null;
  status?: UserStatus;
}

export interface UserCreateRequest extends UserRequest {
  password: string;
}

export interface PasswordResetRequest {
  password: string;
}

/** SET-004 */
export interface SettingsRole extends Role {
  userCount: number;
}

export interface RoleRequest {
  name: string;
  permissions: Permission[];
}

/** What the customer-facing second screen may show (shop-wide, set by the owner). */
export interface CustomerDisplayOptions {
  /** Use a customer display at all; off = no second screen on any till. */
  enabled: boolean;
  /** Item lines with prices; off = item count and totals only. */
  showItems: boolean;
  /** Discount, service charge, other charge and tax rows under the subtotal. */
  showBreakdown: boolean;
  /** Cash received and change on the payment and thank-you screens. */
  showCashChange: boolean;
  /** Promo slides on the idle screen. */
  showSlides: boolean;
  /** The payment QR. */
  showQr: boolean;
}

export const DEFAULT_CUSTOMER_DISPLAY: CustomerDisplayOptions = {
  enabled: true,
  showItems: true,
  showBreakdown: true,
  showCashChange: true,
  showSlides: true,
  showQr: true,
};

/** Current Sales waits (A-372, A-390): minutes until a tile's strip turns amber, then red. */
export interface WaitLimit {
  amber: number;
  red: number;
}

export interface WaitTimes {
  /** Phone orders: the customer is coming to collect. */
  phone: WaitLimit;
  /** Held sales. */
  held: WaitLimit;
  /** Dine-in tables: they're eating, so longer. */
  tables: WaitLimit;
  /** Kitchen screen only (A-391): food still cooking, from when it was sent. */
  kitchen: WaitLimit;
  /** Kitchen screen only (A-391): takeaway food ready but not collected, from when it was ready. */
  collect: WaitLimit;
}

export const DEFAULT_WAIT_TIMES: WaitTimes = {
  phone: { amber: 15, red: 30 },
  held: { amber: 15, red: 30 },
  tables: { amber: 30, red: 45 },
  kitchen: { amber: 15, red: 25 },
  collect: { amber: 10, red: 20 },
};

/** SET-001 */
export interface BusinessSettings {
  name: string;
  /** 1–3 letters shown as the logo badge. */
  logoText: string;
  /** null = the app's default colour. */
  primaryColor: string | null;
  /** Business type printed under the name on receipts, e.g. "Restaurant and Bakery" (A-319). */
  tagline: string;
  /** Print the location name under the business name on receipts (A-319). */
  receiptShowsLocation: boolean;
  phone: string;
  taxRegNo: string;
  timezone: string;
  /** Read-only: changing it would re-value every price. */
  currency: Tenant['currency'];
  /** Default screen style for every till (tills can override it on SET-005). */
  uiMode: UiMode;
  /** Staff may pick their own screen style. */
  allowStaffUiChoice: boolean;
  /** Classic colours, for every till and person. */
  palette: ColourPalette;
  /** Modern colour theme; `primaryColor` (when set) replaces its main colour. */
  modernTheme: ModernTheme;
  /** Several bills may be open on one dine-in table. */
  sharedTables: boolean;
  /**
   * The kitchen works from the kitchen screen (KOT-003). Off: no screen, KOTs print on the
   * cashier's printer and staff carry them to the kitchen (A-389).
   */
  kitchenScreen: boolean;
  /** Current Sales wait strips (A-390). */
  waitTimes: WaitTimes;
  customerDisplay: CustomerDisplayOptions;
  /** Offline selling (D16); see {@link Tenant.offlineSelling}. Absent = off. */
  offlineSelling?: boolean;
  /**
   * OFFLINE-11 (owner only): an offline approval above this amount (minor units) is flagged HIGH
   * on the review list. null = never by amount.
   */
  offlineReviewThresholdMinor?: number | null;
}

export type BusinessRequest = Omit<BusinessSettings, 'currency'>;

/** SET-005 */
export interface SettingsDevice extends Device {
  locationName: string;
  /**
   * 6 digits entered on the till ("Pair this till"). The server keeps only a hash (OFFLINE-10):
   * it is here only right after the device was made or a new code was asked for, else ''.
   */
  activationCode: string;
  /** When `activationCode` stops working; null = unknown (mock). */
  codeExpiresAt?: string | null;
  paired: boolean;
}

export interface DeviceRequest {
  name: string;
  type: Device['type'];
  locationId: string;
  isActive?: boolean;
  /** null = follow the shop's screen style. */
  uiMode?: UiMode | null;
  /** Per-till numbering code (plan §6); null clears it. */
  tillCode?: string | null;
  /** Offline till (D12). */
  offlineTill?: boolean;
}

/** SET-006: business-wide; cash is always on. */
export interface PaymentMethodSetting {
  method: PaymentMethod;
  enabled: boolean;
}

export interface PaymentSettingsRequest {
  methods: PaymentMethodSetting[];
}

/** SET-008 */
export interface SettingsStation extends KitchenStation {
  /** Products at this location routed to the station. */
  productCount: number;
}

export interface PrinterSettings {
  locationId: LocationId;
  receiptPrinter: string;
  stations: SettingsStation[];
}

export interface StationRequest {
  locationId: string;
  code: string;
  name: string;
  printerName: string;
}

/** SET-009 */
export interface LanguageSettings {
  defaultLanguage: LanguageCode;
  languages: LanguageCode[];
  /** How many active products/categories have a name in each extra language. */
  coverage: {
    language: LanguageCode;
    products: number;
    productsTranslated: number;
    categories: number;
    categoriesTranslated: number;
  }[];
}

export interface LanguageRequest {
  defaultLanguage: LanguageCode;
  languages: LanguageCode[];
}

/** SET-010 (read-only; the platform manages entitlements, ADR-011). */
export interface FeatureSettings {
  status: Tenant['status'];
  features: { code: FeatureCode; enabled: boolean }[];
  limits: { code: LimitCode; used: number; max: number | null }[];
}
