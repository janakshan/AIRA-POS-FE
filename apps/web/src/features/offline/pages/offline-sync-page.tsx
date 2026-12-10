import { SYNC_ISSUE_CODES, type SyncIssue, type SyncIssueCode, type TillStatus } from '@rbp/types';
import {
  Button,
  Card,
  DataTable,
  type DataTableColumn,
  EmptyState,
  Input,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from '@rbp/ui';
import { formatDateTime, formatElapsed, formatMoney } from '@rbp/utils';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheckIcon, MonitorSmartphoneIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { useErrorMessage } from '@/components/use-error-message';
import { useAccess } from '@/features/auth/hooks/use-access';
import { useTenantCurrency } from '@/features/catalog/lib/currency';
import { api } from '@/lib/api';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import { useSessionStore } from '@/stores/session-store';

/**
 * Offline sync (SET-012, plan §10.7–§10.8): each offline till's last contact and what waits to
 * upload, and the things saved from offline tills an owner should look at (prices that
 * changed, approvals given offline, late sales…). Nothing is blocked: the sale is already
 * recorded; "Checked" marks the issue as seen.
 */
const SEVERITY_TONE = { HIGH: 'danger', MEDIUM: 'warning', LOW: 'neutral' } as const;

export function OfflineSyncPage() {
  const { t, i18n } = useTranslation();
  const locale = localeFor(i18n.language);
  const { currency } = useTenantCurrency();
  const errorMessage = useErrorMessage();
  const locationId = useSessionStore((s) => s.locationId);
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<'OPEN' | 'RESOLVED'>('OPEN');
  const { can } = useAccess();
  // OFFLINE-11/12: the server serves the tills and the checking with their own permissions.
  const seeTills = can('settings.device.view');
  const canResolve = can('sync.issues.resolve');

  const tills = useQuery({
    queryKey: ['offline-sync', 'tills', locationId],
    queryFn: ({ signal }) => api.sync.tills(signal),
    refetchInterval: 30_000,
    enabled: seeTills,
  });
  // Review filters (FRONTEND_TICKET_OFFLINE_07): what and which till on the server; the day here,
  // as the server has no date filter (the list is one page of up to 200, newest first).
  const [code, setCode] = useState<SyncIssueCode | 'all'>('all');
  const [till, setTill] = useState<string>('all');
  const [from, setFrom] = useState('');
  const fromId = useId();
  const issues = useQuery({
    queryKey: ['offline-sync', 'issues', locationId, status, code, till],
    queryFn: ({ signal }) =>
      api.sync.issues(
        {
          status,
          ...(code !== 'all' ? { code } : {}),
          ...(till !== 'all' ? { deviceId: till } : {}),
        },
        signal,
      ),
  });
  const fromAt = from ? new Date(`${from}T00:00:00`).toISOString() : null;
  const issueRows = issues.data?.items.filter((i) => !fromAt || i.createdAt >= fromAt);
  const offlineTills = tills.data?.filter((d) => d.offlineTill) ?? [];
  const resolve = useMutation({
    mutationFn: (id: string) => api.sync.resolveIssue(id),
    onSuccess: () => {
      toast.success(t('offline.issues.resolved'));
      void queryClient.invalidateQueries({ queryKey: ['offline-sync', 'issues'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const tillColumns: DataTableColumn<TillStatus>[] = [
    {
      id: 'name',
      header: t('offline.tills.till'),
      cell: (d) => (
        <span className="font-medium">
          {d.deviceName}
          {d.tillCode && <span className="text-muted-foreground"> · {d.tillCode}</span>}
        </span>
      ),
    },
    {
      id: 'seen',
      header: t('offline.tills.lastSeen'),
      cell: (d) => (d.lastSeenAt ? formatElapsed(d.lastSeenAt) : t('offline.tills.never')),
    },
    {
      id: 'pending',
      header: t('offline.tills.waiting'),
      align: 'right',
      cell: (d) =>
        d.pendingRecords ? (
          <StatusBadge tone="warning" size="sm">
            {t('offline.tills.waitingCount', { count: d.pendingRecords })}
            {d.oldestPendingAt && ` · ${formatElapsed(d.oldestPendingAt)}`}
          </StatusBadge>
        ) : (
          <span className="text-muted-foreground">0</span>
        ),
    },
    {
      id: 'ready',
      header: t('offline.tills.ready'),
      width: 'w-36',
      cell: (d) =>
        d.offlineReady ? (
          <StatusBadge tone="success" size="sm">
            {t('offline.ready.short')}
          </StatusBadge>
        ) : (
          <StatusBadge tone="warning" size="sm">
            {t('offline.ready.notShort')}
          </StatusBadge>
        ),
    },
  ];

  const issueColumns: DataTableColumn<SyncIssue>[] = [
    {
      id: 'severity',
      header: t('offline.issues.severity'),
      width: 'w-32',
      cell: (i) => (
        <StatusBadge tone={SEVERITY_TONE[i.severity]} size="sm">
          {t(`offline.issues.${i.severity}`)}
        </StatusBadge>
      ),
    },
    {
      id: 'what',
      header: t('offline.issues.what'),
      cell: (i) => (
        <span>
          <span className="font-medium">
            {t(`offline.issues.codes.${i.code}`, { defaultValue: i.code })}
          </span>
          <span className="block text-xs text-muted-foreground">{describe(i)}</span>
        </span>
      ),
    },
    { id: 'record', header: t('offline.issues.record'), cell: (i) => i.recordLabel },
    { id: 'till', header: t('offline.tills.till'), cell: (i) => i.deviceName },
    { id: 'at', header: t('offline.issues.when'), cell: (i) => formatElapsed(i.createdAt) },
    {
      id: 'actions',
      header: <span className="sr-only">{t('offline.issues.check')}</span>,
      align: 'right',
      cell: (i) =>
        i.status === 'OPEN' && canResolve ? (
          <Button
            variant="outline"
            size="sm"
            loading={resolve.isPending && resolve.variables === i.id}
            onClick={() => resolve.mutate(i.id)}
            aria-label={`${t('offline.issues.check')}: ${i.recordLabel}`}
          >
            <CheckCheckIcon /> {t('offline.issues.check')}
          </Button>
        ) : i.status === 'OPEN' ? null : (
          <span className="text-xs text-muted-foreground">{i.resolvedBy?.name}</span>
        ),
    },
  ];

  return (
    <Screen id="SET-012" title={t('offline.page.title')} className="space-y-section">
      <PageHeader
        eyebrow={<PageBreadcrumbs />}
        title={t('offline.page.title')}
        description={t('offline.page.hint')}
      />
      {seeTills && (
        <Card className="p-0">
          <DataTable
            caption={t('offline.tills.caption')}
            columns={tillColumns}
            rows={tills.isPending ? undefined : offlineTills}
            getRowId={(d) => d.deviceId}
            getRowLabel={(d) => d.deviceName}
            loading={tills.isPending}
            error={
              tills.isError ? (
                <QueryError error={tills.error} onRetry={() => tills.refetch()} />
              ) : undefined
            }
            empty={<EmptyState icon={MonitorSmartphoneIcon} title={t('offline.tills.empty')} />}
          />
        </Card>
      )}
      <section>
        {/* The list is the tabs' panel, so each tab points at what it shows (a11y, OFFLINE-20). */}
        <Tabs
          value={status}
          onValueChange={(v) => setStatus(v as 'OPEN' | 'RESOLVED')}
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{t('offline.issues.title')}</h2>
            <TabsList>
              <TabsTrigger value="OPEN">{t('offline.issues.open')}</TabsTrigger>
              <TabsTrigger value="RESOLVED">{t('offline.issues.done')}</TabsTrigger>
            </TabsList>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Select value={code} onValueChange={(v) => setCode(v as SyncIssueCode | 'all')}>
              <SelectTrigger className="w-full sm:w-56" aria-label={t('offline.issues.what')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('offline.issues.anyCode')}</SelectItem>
                {SYNC_ISSUE_CODES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {t(`offline.issues.codes.${c}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {seeTills && (
              <Select value={till} onValueChange={setTill}>
                <SelectTrigger className="w-full sm:w-48" aria-label={t('offline.issues.till')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('offline.issues.anyTill')}</SelectItem>
                  {offlineTills.map((d) => (
                    <SelectItem key={d.deviceId} value={d.deviceId}>
                      {d.deviceName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <div className="space-y-1">
              <label htmlFor={fromId} className="text-sm font-medium">
                {t('offline.issues.from')}
              </label>
              <Input
                id={fromId}
                type="date"
                className="w-44"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
          </div>
          {(['OPEN', 'RESOLVED'] as const).map((tab) => (
            <TabsContent key={tab} value={tab} className="mt-0">
              <Card className="p-0">
                <DataTable
                  caption={t('offline.issues.title')}
                  columns={issueColumns}
                  rows={issueRows}
                  getRowId={(i) => i.id}
                  getRowLabel={(i) => i.recordLabel}
                  loading={issues.isPending}
                  error={
                    issues.isError ? (
                      <QueryError error={issues.error} onRetry={() => issues.refetch()} />
                    ) : undefined
                  }
                  empty={<EmptyState icon={CheckCheckIcon} title={t('offline.issues.empty')} />}
                />
              </Card>
            </TabsContent>
          ))}
        </Tabs>
      </section>
    </Screen>
  );

  /** The detail the server gives each code, in a line (OFFLINE-11/12). */
  function describe(i: SyncIssue): string {
    const d = i.detail as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
    const when = (v: unknown) => (typeof v === 'string' ? formatDateTime(v) : '');
    const money = (v: unknown) =>
      typeof v === 'number' ? formatMoney({ amount: v, currency }, locale) : '—';
    // OFFLINE-17: cash reached the shift after its close; its expected cash and variance moved
    // (the counted cash stays).
    const recomputed = d.recomputed as Record<string, unknown> | undefined;
    const parts =
      i.code === 'BEFORE_PAIRING'
        ? [when(d.createdAt), when(d.pairedAt)]
        : i.code === 'CLOCK_CORRECTED'
          ? [d.reason === 'IN_FUTURE' ? when(d.tillTime) : '']
          : i.code === 'SHIFT_CLOSED'
            ? [
                text(d.shiftNumber),
                text(d.businessDate),
                recomputed
                  ? t('offline.issues.recomputed', {
                      before: money(recomputed.varianceBefore),
                      after: money(recomputed.varianceAfter),
                    })
                  : '',
              ]
            : [
                text(d.productName ?? d.name),
                text(d.employeeName ?? d.employee),
                text(d.reasonCode ?? d.reason),
                text(d.number ?? d.otherOrderNumber),
                // OFFLINE-17: the till named another approval than the record needs (HIGH).
                i.code === 'APPROVED_OFFLINE' && typeof d.tillAction === 'string'
                  ? t('offline.issues.tillAction', { action: d.tillAction })
                  : '',
              ];
    return parts.filter(Boolean).join(' · ');
  }
}
