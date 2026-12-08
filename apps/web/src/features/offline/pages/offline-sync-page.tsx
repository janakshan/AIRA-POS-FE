import type { SyncIssue, TillStatus } from '@rbp/types';
import {
  Button,
  Card,
  DataTable,
  type DataTableColumn,
  EmptyState,
  PageHeader,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  toast,
} from '@rbp/ui';
import { formatElapsed } from '@rbp/utils';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheckIcon, MonitorSmartphoneIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { useErrorMessage } from '@/components/use-error-message';
import { api } from '@/lib/api';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import { useSessionStore } from '@/stores/session-store';

/**
 * Offline sync (SET-012, plan §10.7–§10.8): each offline till's last contact and what waits to
 * upload, and the things saved from offline tills an owner should look at (prices that
 * changed, approvals given offline, late sales…). Nothing is blocked: the sale is already
 * recorded; "Checked" marks the issue as seen.
 */
export function OfflineSyncPage() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const locationId = useSessionStore((s) => s.locationId);
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<'OPEN' | 'RESOLVED'>('OPEN');

  const tills = useQuery({
    queryKey: ['offline-sync', 'tills', locationId],
    queryFn: ({ signal }) => api.sync.tills(signal),
    refetchInterval: 30_000,
  });
  const issues = useQuery({
    queryKey: ['offline-sync', 'issues', locationId, status],
    queryFn: ({ signal }) => api.sync.issues({ status }, signal),
  });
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
        i.status === 'OPEN' ? (
          <Button
            variant="outline"
            size="sm"
            loading={resolve.isPending && resolve.variables === i.id}
            onClick={() => resolve.mutate(i.id)}
            aria-label={`${t('offline.issues.check')}: ${i.recordLabel}`}
          >
            <CheckCheckIcon /> {t('offline.issues.check')}
          </Button>
        ) : (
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
      <Card className="p-0">
        <DataTable
          caption={t('offline.tills.caption')}
          columns={tillColumns}
          rows={tills.data}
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
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{t('offline.issues.title')}</h2>
          <Tabs value={status} onValueChange={(v) => setStatus(v as 'OPEN' | 'RESOLVED')}>
            <TabsList>
              <TabsTrigger value="OPEN">{t('offline.issues.open')}</TabsTrigger>
              <TabsTrigger value="RESOLVED">{t('offline.issues.done')}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <Card className="p-0">
          <DataTable
            caption={t('offline.issues.title')}
            columns={issueColumns}
            rows={issues.data?.items}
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
      </section>
    </Screen>
  );

  function describe(i: SyncIssue): string {
    const d = i.detail as Record<string, string | number | undefined>;
    return [d.name, d.employee, d.action, d.reason, d.number]
      .filter((x) => x !== undefined && x !== '')
      .join(' · ');
  }
}
