import { isApiError } from '@rbp/api-client';
import type { DayEndPendingDevice, DayEndTill, TillFigures } from '@rbp/types';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableColumn,
  EmptyState,
  Input,
  PageHeader,
  Skeleton,
  StatusBadge,
  toast,
} from '@rbp/ui';
import { formatDateTime, formatMoney } from '@rbp/utils';
import { CalendarCheckIcon, MonitorIcon, PrinterIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { useErrorMessage } from '@/components/use-error-message';
import { useSensitiveAction } from '@/features/auth/hooks/use-sensitive-action';
import { LocationSelect } from '@/features/inventory/components/location-select';
import { useMyLocations } from '@/features/inventory/lib/use-locations';
import { localDay } from '@/features/staff/lib/dates';
import { useListParams } from '@/lib/use-list-params';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import { useCloseDay, useDayEndPreview } from '../api/queries';
import { ZReportSlip } from '../components/till-slip';
import { useSlipPrinter } from '../components/use-slip-printer';

type Refusal =
  | { kind: 'shifts'; shifts: { number: string; deviceName: string; openedAt?: string }[] }
  | { kind: 'pending'; devices: DayEndPendingDevice[] };

/**
 * POS-014 Day end (A-422, plan §9.2 D7): the location's tills and their shifts, the sales each
 * till still has to upload, the day's totals; Close day (manager PIN), refused while a shift is
 * open, and while a till waits to upload unless forced with a reason; then the Z report.
 */
export function DayEndPage() {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const errorMessage = useErrorMessage();
  const confirm = useSensitiveAction();
  const list = useListParams({ filterKeys: ['location', 'date'] });
  const { current, locations } = useMyLocations();
  const locationId = list.filters.location ?? current?.id ?? '';
  const locationName = locations.find((l) => l.id === locationId)?.name ?? '';
  const businessDate = list.filters.date ?? localDay();
  const preview = useDayEndPreview(locationId, businessDate);
  const close = useCloseDay();
  const printer = useSlipPrinter();
  const dateId = useId();
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const data = preview.data;
  const dayEnd = data?.dayEnd ?? null;
  const done = dayEnd && dayEnd.status !== 'PENDING';
  const summary = t('tillReport.dayEnd.summary', { location: locationName, date: businessDate });

  const run = async (force: boolean) => {
    const verification = await confirm(force ? 'pos.dayEnd.force' : 'pos.dayEnd.close', {
      reasonTitle: t(force ? 'tillReport.dayEnd.forceTitle' : 'tillReport.dayEnd.closeTitle'),
      ...(force
        ? { reasonDescription: t('tillReport.dayEnd.forceDescription') }
        : { reasonCode: 'DAY_END' }),
      summary,
    });
    if (!verification) return;
    close.mutate(
      { locationId, businessDate, verification, ...(force ? { force: true } : {}) },
      {
        onSuccess: () => {
          setRefusal(null);
          toast.success(t('tillReport.dayEnd.closed'));
        },
        onError: (e) => {
          const reason = isApiError(e) ? e.details?.reason : undefined;
          if (isApiError(e) && reason === 'SHIFTS_OPEN') {
            setRefusal({
              kind: 'shifts',
              // OFFLINE-17: a shift left open on an earlier day blocks too: say when it opened.
              shifts:
                (e.details?.shifts as
                  { number: string; deviceName: string; openedAt?: string }[] | undefined) ?? [],
            });
          } else if (isApiError(e) && reason === 'SALES_PENDING_SYNC') {
            setRefusal({
              kind: 'pending',
              devices: (e.details?.devices as DayEndPendingDevice[]) ?? [],
            });
          } else toast.error(errorMessage(e));
        },
      },
    );
  };

  const columns: DataTableColumn<DayEndTill>[] = [
    {
      id: 'till',
      header: t('tillReport.dayEnd.columns.till'),
      primary: true,
      cell: (till) => (
        <span className="font-medium">
          {till.name}
          {till.tillCode && <span className="text-muted-foreground"> · {till.tillCode}</span>}
        </span>
      ),
    },
    {
      id: 'shift',
      header: t('tillReport.dayEnd.columns.shift'),
      cell: (till) =>
        till.shifts.length ? (
          <span className="flex flex-col gap-1">
            {till.shifts.map((s) => (
              <span key={s.id} className="flex flex-wrap items-center gap-2 text-sm">
                {s.number} · {s.openedBy}
                <StatusBadge tone={s.status === 'OPEN' ? 'warning' : 'success'} size="sm">
                  {t(
                    s.status === 'OPEN'
                      ? 'tillReport.dayEnd.shiftOpen'
                      : 'tillReport.dayEnd.shiftClosed',
                  )}
                </StatusBadge>
              </span>
            ))}
          </span>
        ) : (
          <span className="text-sm text-muted-foreground">{t('tillReport.dayEnd.noShift')}</span>
        ),
    },
    {
      id: 'uploads',
      header: t('tillReport.dayEnd.columns.uploads'),
      cell: (till) =>
        till.pendingRecords > 0 ? (
          <StatusBadge tone="warning" size="sm">
            {t('tillReport.dayEnd.pending', { count: till.pendingRecords })}
          </StatusBadge>
        ) : (
          <span className="text-sm text-muted-foreground">{t('tillReport.dayEnd.upToDate')}</span>
        ),
    },
    {
      id: 'seen',
      header: t('tillReport.dayEnd.columns.lastSeen'),
      hideOnTablet: true,
      cell: (till) => (
        <span className="text-sm tabular">
          {till.lastSeenAt ? formatDateTime(till.lastSeenAt, { locale }) : '—'}
        </span>
      ),
    },
  ];

  return (
    <Screen id="POS-014" title={t('tillReport.dayEnd.title')} className="space-y-section">
      <PageHeader
        eyebrow={<PageBreadcrumbs />}
        title={t('tillReport.dayEnd.title')}
        description={t('tillReport.dayEnd.description')}
        actions={
          done ? (
            <Button
              size="pos"
              variant="outline"
              onClick={() =>
                printer.print(<ZReportSlip dayEnd={dayEnd} locationName={locationName} print />)
              }
            >
              <PrinterIcon /> {t('tillReport.z.print')}
            </Button>
          ) : (
            <Button
              size="pos"
              disabled={!data || !locationId}
              loading={close.isPending}
              onClick={() => void run(false)}
            >
              <CalendarCheckIcon /> {t('tillReport.dayEnd.closeDay')}
            </Button>
          )
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <LocationSelect
          value={locationId}
          onChange={(v) => {
            setRefusal(null);
            list.setFilter('location', v === current?.id ? null : v);
          }}
          label={t('tillReport.fields.location')}
        />
        <div className="space-y-1.5">
          <label htmlFor={dateId} className="text-sm font-medium">
            {t('tillReport.dayEnd.date')}
          </label>
          <Input
            id={dateId}
            type="date"
            className="w-44"
            value={businessDate}
            max={localDay()}
            onChange={(e) => {
              setRefusal(null);
              list.setFilter('date', e.target.value === localDay() ? null : e.target.value);
            }}
          />
        </div>
      </div>

      {refusal?.kind === 'shifts' && !done && (
        <Alert
          tone="warning"
          title={t('tillReport.dayEnd.shiftsOpenTitle')}
          action={
            <Button variant="outline" asChild>
              <Link to="/staff/shifts?tab=drawer">{t('tillReport.dayEnd.goToShifts')}</Link>
            </Button>
          }
        >
          {t('tillReport.dayEnd.shiftsOpen', {
            shifts: refusal.shifts
              .map(
                (s) =>
                  `${s.number} (${[
                    s.deviceName,
                    s.openedAt && formatDateTime(s.openedAt, { locale }),
                  ]
                    .filter(Boolean)
                    .join(', ')})`,
              )
              .join(', '),
          })}
        </Alert>
      )}
      {(refusal?.kind === 'pending' || dayEnd?.status === 'PENDING') && !done && (
        <Alert
          tone="warning"
          title={t('tillReport.dayEnd.pendingTitle')}
          action={
            <Button variant="destructive" loading={close.isPending} onClick={() => void run(true)}>
              {t('tillReport.dayEnd.force')}
            </Button>
          }
        >
          <p>{t('tillReport.dayEnd.pendingBody')}</p>
          <ul className="mt-1 list-disc pl-5">
            {(refusal?.kind === 'pending' ? refusal.devices : (dayEnd?.pendingDevices ?? [])).map(
              (d) => (
                <li key={d.deviceId}>
                  {t('tillReport.dayEnd.pendingTill', { name: d.name, count: d.pendingRecords })}
                </li>
              ),
            )}
          </ul>
        </Alert>
      )}

      {preview.isError ? (
        <QueryError error={preview.error} onRetry={() => preview.refetch()} />
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          {dayEnd && (
            <Card>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                  {summary}
                  <StatusBadge
                    tone={
                      dayEnd.status === 'CLOSED'
                        ? 'success'
                        : dayEnd.status === 'FORCED'
                          ? 'warning'
                          : 'info'
                    }
                    size="sm"
                  >
                    {t(`tillReport.dayEnd.status.${dayEnd.status}`)}
                  </StatusBadge>
                </CardTitle>
                <p className="text-sm text-muted-foreground">
                  {t('tillReport.dayEnd.requested', {
                    at: formatDateTime(dayEnd.requestedAt, { locale }),
                    name: dayEnd.requestedBy,
                  })}
                  {dayEnd.closedAt &&
                    ` · ${t('tillReport.dayEnd.closedAt', { at: formatDateTime(dayEnd.closedAt, { locale }) })}`}
                </p>
                {dayEnd.status === 'PENDING' && (
                  <p className="text-sm">{t('tillReport.dayEnd.pendingSaved')}</p>
                )}
              </CardHeader>
              {done && (
                <CardContent>
                  <div className="rounded-lg bg-muted/40 p-3">
                    <ZReportSlip dayEnd={dayEnd} locationName={locationName} />
                  </div>
                </CardContent>
              )}
            </Card>
          )}
          <section className="space-y-3" aria-labelledby="day-end-tills">
            <h2 id="day-end-tills" className="text-lg font-semibold">
              {t('tillReport.dayEnd.tills')}
            </h2>
            <Card className="p-0">
              <DataTable
                caption={t('tillReport.dayEnd.tills')}
                columns={columns}
                rows={data.tills}
                getRowId={(till) => till.deviceId}
                getRowLabel={(till) => till.name}
                empty={<EmptyState icon={MonitorIcon} title={t('tillReport.dayEnd.noTills')} />}
              />
            </Card>
          </section>
          {!done && <DayTotals figures={data.totals} />}
        </>
      )}
      {printer.printCopy}
    </Screen>
  );
}

/** The day so far, on screen (the Z report prints the same figures). */
function DayTotals({ figures: f }: { figures: TillFigures }) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const m = (v: TillFigures['sales']['net']) => formatMoney(v, locale);
  const rows: [string, string][] = [
    [t('tillReport.sales.count'), String(f.sales.count)],
    [t('tillReport.sales.net'), m(f.sales.net)],
    ...f.byMethod.map(
      (p) =>
        [
          t(`payment.${p.method}`),
          t('tillReport.countAmount', { count: p.count, amount: m(p.amount) }),
        ] as [string, string],
    ),
    [
      t('tillReport.refunds'),
      t('tillReport.countAmount', { count: f.refunds.count, amount: m(f.refunds.amount) }),
    ],
    [
      t('tillReport.voids'),
      t('tillReport.countAmount', { count: f.voids.count, amount: m(f.voids.amount) }),
    ],
    [t('tillReport.cash.expected'), m(f.cash.expected)],
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('tillReport.dayEnd.totals')}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid max-w-xl grid-cols-[1fr_auto] gap-y-1 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt>{label}</dt>
              <dd className="text-right tabular">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
