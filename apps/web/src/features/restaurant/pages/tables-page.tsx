import type { RestaurantTable } from '@rbp/types';
import { Button, Card, EmptyState, PageHeader, Skeleton, StatCard } from '@rbp/ui';
import { ArmchairIcon, MonitorIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { useAccess } from '@/features/auth/hooks/use-access';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import { useTables } from '../api/queries';
import { TableBillsDialog } from '../components/table-bills-dialog';
import { TableGrid } from '../components/table-grid';
import { useSharedTables } from '../hooks/use-shared-tables';

/**
 * REST-001 Tables (floor grid by area). A free table starts a dine-in order on the POS;
 * an occupied one opens its order there. A shared table asks which bill, or starts another.
 */
export function TablesPage() {
  const { t } = useTranslation('pos');
  const navigate = useNavigate();
  const { can } = useAccess();
  const tables = useTables();
  const canSell = can('pos.sale.create');
  const shared = useSharedTables();
  const [billsFor, setBillsFor] = useState<string | null>(null);
  const billsTable = tables.data?.find((tb) => tb.id === billsFor && tb.orders.length) ?? null;
  const count = (status: RestaurantTable['status']) =>
    tables.data?.filter((tb) => tb.status === status).length ?? 0;

  const openOrder = (orderId: string) => navigate(`/pos?order=${encodeURIComponent(orderId)}`);
  const newBill = (tb: RestaurantTable) =>
    navigate(`/pos?${new URLSearchParams({ table: tb.id, name: tb.name })}`);
  const open = (tb: RestaurantTable) => {
    if (!tb.orders[0]) newBill(tb);
    else if (shared) setBillsFor(tb.id);
    else openOrder(tb.orders[0].id);
  };

  return (
    <Screen id="REST-001" title={t('tables.title')} className="space-y-section">
      <PageHeader
        eyebrow={<PageBreadcrumbs />}
        title={t('tables.title')}
        description={t('tables.pageHint')}
        actions={
          canSell && (
            <Button asChild variant="outline">
              <Link to="/pos">
                <MonitorIcon /> {t('tables.toPos')}
              </Link>
            </Button>
          )
        }
      />
      <div className="grid grid-cols-3 gap-3">
        <StatCard label={t('tables.FREE')} value={String(count('FREE'))} />
        <StatCard label={t('tables.OCCUPIED')} value={String(count('OCCUPIED'))} />
        <StatCard label={t('tables.BILLING')} value={String(count('BILLING'))} />
      </div>
      <Card className="p-4">
        {tables.isError ? (
          <QueryError error={tables.error} onRetry={() => tables.refetch()} />
        ) : !tables.data ? (
          <Skeleton className="h-64" />
        ) : !tables.data.length ? (
          <EmptyState icon={ArmchairIcon} title={t('tables.none')} />
        ) : (
          <TableGrid tables={tables.data} onSelect={open} isDisabled={() => !canSell} />
        )}
      </Card>
      <TableBillsDialog
        table={billsTable}
        onOpenChange={(o) => !o && setBillsFor(null)}
        draftBusy={false}
        canNewBill
        onOpenOrder={openOrder}
        onNewBill={newBill}
      />
    </Screen>
  );
}
