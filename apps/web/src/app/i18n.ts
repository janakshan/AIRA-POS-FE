import type { LanguageCode } from '@rbp/types';
import i18n, { type BackendModule } from 'i18next';
import { initReactI18next } from 'react-i18next';
import enAudit from '@/locales/en/audit.json';
import enAuth from '@/locales/en/auth.json';
import enCatalog from '@/locales/en/catalog.json';
import enCommon from '@/locales/en/common.json';
import enCustomerDisplay from '@/locales/en/customerDisplay.json';
import enCustomers from '@/locales/en/customers.json';
import enDashboard from '@/locales/en/dashboard.json';
import enDelivery from '@/locales/en/delivery.json';
import enDesignSystem from '@/locales/en/designSystem.json';
import enDevtools from '@/locales/en/devtools.json';
import enInventory from '@/locales/en/inventory.json';
import enNav from '@/locales/en/nav.json';
import enOrders from '@/locales/en/orders.json';
import enPos from '@/locales/en/pos.json';
import enProduction from '@/locales/en/production.json';
import enPurchasing from '@/locales/en/purchasing.json';
import enRecipes from '@/locales/en/recipes.json';
import enReports from '@/locales/en/reports.json';
import enSettings from '@/locales/en/settings.json';
import enStaff from '@/locales/en/staff.json';
import enWholesale from '@/locales/en/wholesale.json';

export const LANGUAGES: { code: LanguageCode; label: string; locale: string }[] = [
  { code: 'en', label: 'English', locale: 'en-LK' },
  { code: 'ta', label: 'தமிழ்', locale: 'ta-LK' },
  { code: 'si', label: 'සිංහල', locale: 'si-LK' },
];

export const NAMESPACES = [
  'common',
  'nav',
  'audit',
  'auth',
  'catalog',
  'customers',
  'dashboard',
  'devtools',
  'designSystem',
  'inventory',
  'pos',
  'orders',
  'purchasing',
  'recipes',
  'production',
  'wholesale',
  'delivery',
  'staff',
  'settings',
  'reports',
  'customerDisplay',
] as const;

/**
 * Tamil/Sinhala load on demand, one chunk per language (i18n-ta.ts / i18n-si.ts), so the first
 * paint carries English only. changeLanguage() resolves after the chunk arrives, so screens never
 * show raw keys; until then they stay in the previous language.
 */
const LAZY_LANGUAGES: Record<string, () => Promise<{ default: Record<string, unknown> }>> = {
  ta: () => import('./i18n-ta'),
  si: () => import('./i18n-si'),
};

const lazyLanguages: BackendModule = {
  type: 'backend',
  init: () => {},
  read: (language, namespace, callback) => {
    const load = LAZY_LANGUAGES[language];
    if (!load) return callback(null, {});
    load().then(
      // Namespaces a language lacks (dev-only devtools/designSystem) fall back to English.
      ({ default: bundle }) => callback(null, (bundle[namespace] as Record<string, unknown>) ?? {}),
      (error: unknown) => callback(error as Error, false),
    );
  },
};

/** Start fetching a language early (e.g. the one saved from the last session); never throws. */
export function preloadLanguage(code: string | null | undefined) {
  if (code && LAZY_LANGUAGES[code]) void i18n.loadLanguages(code).catch(() => {});
}

// Tamil/Sinhala cover every user-facing namespace; dev-only ones (devtools,
// designSystem) and any missing key fall back to English.
// TODO(P6): native-speaker review of TA/SI strings before client demo.
void i18n
  .use(initReactI18next)
  .use(lazyLanguages)
  .init({
    // English is bundled; the other languages come from the lazy backend above.
    partialBundledLanguages: true,
    resources: {
      en: {
        common: enCommon,
        nav: enNav,
        audit: enAudit,
        auth: enAuth,
        catalog: enCatalog,
        customers: enCustomers,
        dashboard: enDashboard,
        devtools: enDevtools,
        designSystem: enDesignSystem,
        inventory: enInventory,
        pos: enPos,
        orders: enOrders,
        purchasing: enPurchasing,
        recipes: enRecipes,
        production: enProduction,
        wholesale: enWholesale,
        delivery: enDelivery,
        staff: enStaff,
        settings: enSettings,
        reports: enReports,
        customerDisplay: enCustomerDisplay,
      },
    },
    lng: 'en',
    fallbackLng: 'en',
    ns: NAMESPACES,
    defaultNS: 'common',
    interpolation: { escapeValue: false },
    returnNull: false,
  });

export function localeFor(code: string): string {
  return LANGUAGES.find((l) => l.code === code)?.locale ?? 'en-LK';
}

export default i18n;
