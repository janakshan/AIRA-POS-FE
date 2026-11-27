import type { AdminTenantHealth, CurrencyCode } from '@rbp/types';
import { formatMoney } from '@rbp/utils';
import type { StatusTone } from '@rbp/ui';

export const STATUS_TONES: Record<string, StatusTone> = {
  ACTIVE: 'success',
  TRIAL: 'info',
  SUSPENDED: 'danger',
};

const dateFmt = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
const dateTimeFmt = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export const formatDate = (iso: string | undefined) => (iso ? dateFmt.format(new Date(iso)) : '—');
export const formatDateTime = (iso: string | undefined) =>
  iso ? dateTimeFmt.format(new Date(iso)) : '—';

const DAY = 86_400_000;

/** Whole days from now until `iso` (negative once past). */
export const daysUntil = (iso: string) => Math.ceil((Date.parse(iso) - Date.now()) / DAY);

export const humanize = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

export const money = (amount: number, currency: string) =>
  formatMoney({ amount, currency: currency as CurrencyCode });

export const HEALTH: Record<AdminTenantHealth, { label: string; tone: StatusTone; hint: string }> =
  {
    ACTIVE: { label: 'Active', tone: 'success', hint: 'Sold or signed in within 3 days' },
    QUIET: { label: 'Quiet', tone: 'warning', hint: 'Nothing for 3–14 days' },
    INACTIVE: { label: 'Inactive', tone: 'danger', hint: 'Nothing for over 14 days' },
    NEW: { label: 'New', tone: 'info', hint: 'Created this week' },
  };
