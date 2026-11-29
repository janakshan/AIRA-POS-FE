import type { Money } from '@rbp/types';
import { ClassicButton, Skeleton } from '@rbp/ui';
import { formatMoney } from '@rbp/utils';
import { useTranslation } from 'react-i18next';
import { TriangleAlertIcon } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { localeFor } from '@/app/i18n';
import { Screen } from '@/components/screen';
import { useSalesReport } from '@/features/reports/api/queries';
import { useMyLocations } from '@/features/inventory/lib/use-locations';
import { localDay } from '@/features/reports/lib/period';
import { ClassicFrame } from '@/layouts/classic/classic-frame';
import { useSessionStore } from '@/stores/session-store';
import { useUnpaidSales } from '../hooks/use-unpaid-sales';
import { ClassicPosColumn } from './classic-pos-column';
import { useClassicReports } from './classic-reports';

/**
 * A-370: Classic Reports (Tools → Reports). "Today so far" for this location on top, then a
 * big tile per report this person can open; each opens the report screen the app already has.
 */
export function ClassicReportsPage() {
  const { t } = useTranslation('pos');
  const navigate = useNavigate();
  const reports = useClassicReports();
  const sales = reports.find((r) => r.key === 'salesReport');

  return (
    <ClassicFrame title={t('classic.reports')} column={<ClassicPosColumn />}>
      <Screen id="CLS-REPORTS" title={t('classic.reports')} className="space-y-4 p-4">
        {sales && <TodayStrip />}
        {reports.length === 0 ? (
          <p className="rounded-md border-2 border-dashed p-8 text-center text-muted-foreground">
            {t('classic.reportsNone')}
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {reports.map(({ key, icon: Icon, tone, item }) => (
              <li key={key}>
                <ClassicButton
                  tone={tone}
                  className="h-32 w-full flex-col gap-1 text-2xl"
                  onClick={() => navigate(item.path)}
                >
                  <Icon aria-hidden className="size-9!" />
                  {t(`nav:items.${key}`)}{' '}
                  <span className="text-sm font-medium opacity-80">
                    {t(`classic.reportHints.${key}`)}
                  </span>
                </ClassicButton>
              </li>
            ))}
          </ul>
        )}
      </Screen>
    </ClassicFrame>
  );
}

/** Today at this location: what most people open a report for. */
function TodayStrip() {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  // This till's location only (not every branch the user can see).
  const locationId = useSessionStore((s) => s.locationId);
  const { nameOf } = useMyLocations();
  const today = localDay();
  const report = useSalesReport(
    { from: today, to: today, locationId: locationId ?? 'all' },
    { live: true },
  );
  const totals = report.data?.totals;
  const by = (method: string) =>
    report.data?.byPayment.find((p) => p.method === method)?.net ?? null;
  const money = (m: Money | null | undefined) =>
    m ? formatMoney(m, locale) : formatMoney({ amount: 0, currency: 'LKR' }, locale);

  const unpaid = useUnpaidSales();
  const figures = [
    // Everything customers paid here today; refunds shown beside it.
    { key: 'sales', value: money(totals?.sales), strong: true },
    { key: 'bills', value: String(totals?.orders ?? 0) },
    { key: 'cash', value: money(by('CASH')) },
    { key: 'card', value: money(by('CARD')) },
    { key: 'refunds', value: money(totals?.refunds) },
  ];

  return (
    <section
      aria-labelledby="classic-today"
      className="space-y-2 rounded-md border-2 border-classic-current bg-card p-3"
    >
      <h2 id="classic-today" className="text-lg font-black">
        {t('classic.today.title')}{' '}
        {locationId && (
          <span className="ml-2 text-base font-semibold text-muted-foreground">
            · {nameOf(locationId)}
          </span>
        )}
      </h2>
      {report.isError ? (
        <p className="text-sm text-muted-foreground">{t('classic.today.error')}</p>
      ) : (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {figures.map((f) => (
            <div key={f.key} className="rounded bg-classic-current/25 px-3 py-2">
              <dt className="text-xs font-bold tracking-wide text-muted-foreground uppercase">
                {t(`classic.today.${f.key}`)}
              </dt>
              <dd
                className={
                  f.strong
                    ? 'text-xl font-black text-classic-total tabular'
                    : 'text-xl font-black tabular'
                }
              >
                {report.isPending ? <Skeleton className="h-7 w-24" /> : f.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {/* A-377: sales not paid yet, so a forgotten payment is caught the same day. */}
      {unpaid.orders.length > 0 && (
        <Link
          to="/pos/current"
          className="flex items-center gap-3 rounded-md bg-status-warning/30 px-3 py-2 font-bold text-foreground focus-ring hover:bg-status-warning/45"
        >
          <TriangleAlertIcon aria-hidden className="size-6 shrink-0 text-destructive" />
          <span className="flex-1">
            {t('classic.today.unpaid', {
              count: unpaid.orders.length,
              total: formatMoney(unpaid.total, locale),
            })}
          </span>
          <span className="shrink-0 underline underline-offset-2">
            {t('classic.today.unpaidOpen')}
          </span>
        </Link>
      )}
    </section>
  );
}
