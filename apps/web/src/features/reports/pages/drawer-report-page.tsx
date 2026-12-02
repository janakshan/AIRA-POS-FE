import type { DrawerEvent } from '@rbp/types';
import {
  Card,
  DataTable,
  type DataTableColumn,
  EmptyState,
  FilterBar,
  PageHeader,
  Pagination,
} from '@rbp/ui';
import { formatDateTime } from '@rbp/utils';
import { InboxIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { LocationSelect } from '@/features/inventory/components/location-select';
import { useDrawerEvents } from '@/features/pos/api/queries';
import { useListParams } from '@/lib/use-list-params';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';

const PAGE_SIZE = 25;

/**
 * REP-008 Drawer opens (A-401): every time the cash drawer was opened outside a sale (POS Tools →
 * Open drawer), newest first: when, where, which till, who approved it and why. Read-only.
 */
export function DrawerReportPage() {
  const { t, i18n } = useTranslation('reports');
  const locale = localeFor(i18n.language);
  const list = useListParams({ pageSize: PAGE_SIZE, filterKeys: ['location'] });
  const events = useDrawerEvents({
    page: list.page,
    pageSize: PAGE_SIZE,
    ...(list.filters.location ? { locationId: list.filters.location } : {}),
  });

  const columns: DataTableColumn<DrawerEvent>[] = [
    {
      id: 'when',
      header: t('drawer.columns.when'),
      width: 'w-44',
      cell: (e) => (
        <span className="text-sm tabular">{formatDateTime(e.openedAt, { locale })}</span>
      ),
    },
    {
      id: 'by',
      header: t('drawer.columns.by'),
      primary: true,
      cell: (e) => <span className="font-medium">{e.employeeName}</span>,
    },
    {
      id: 'reason',
      header: t('drawer.columns.reason'),
      cell: (e) => (
        <span className="text-sm">
          {e.reasonLabel}
          {e.reasonComment && (
            <span className="block text-xs text-muted-foreground">“{e.reasonComment}”</span>
          )}
        </span>
      ),
    },
    {
      id: 'where',
      header: t('drawer.columns.where'),
      hideOnTablet: true,
      cell: (e) => (
        <span className="text-sm">
          {e.locationName}
          {e.deviceName && (
            <span className="block text-xs text-muted-foreground">{e.deviceName}</span>
          )}
        </span>
      ),
    },
  ];

  return (
    <Screen id="REP-008" title={t('drawer.title')} className="space-y-section">
      <PageHeader
        eyebrow={<PageBreadcrumbs />}
        title={t('drawer.title')}
        description={t('drawer.hint')}
      />
      <Card className="p-0">
        <DataTable
          caption={t('drawer.title')}
          columns={columns}
          rows={events.data?.items}
          getRowId={(e) => e.id}
          getRowLabel={(e) =>
            `${formatDateTime(e.openedAt, { locale })} · ${e.employeeName} · ${e.reasonLabel}`
          }
          loading={events.isPending}
          error={
            events.isError ? (
              <QueryError error={events.error} onRetry={() => events.refetch()} />
            ) : undefined
          }
          empty={<EmptyState icon={InboxIcon} title={t('drawer.empty')} />}
          toolbar={
            <FilterBar
              filters={
                <LocationSelect
                  value={list.filters.location ?? 'all'}
                  onChange={(v) => list.setFilter('location', v === 'all' ? null : v)}
                  allowAll
                  label={t('shell.location')}
                  className="w-full sm:w-56"
                />
              }
            />
          }
          footer={
            events.data && events.data.total > 0 ? (
              <Pagination
                page={list.page}
                pageSize={PAGE_SIZE}
                total={events.data.total}
                onPageChange={list.setPage}
                summary={(a, b, total) => t('catalog:common.summary', { from: a, to: b, total })}
                previousLabel={t('catalog:common.previous')}
                nextLabel={t('catalog:common.next')}
                pageLabel={(p) => t('catalog:common.page', { page: p })}
              />
            ) : undefined
          }
        />
      </Card>
    </Screen>
  );
}
