import type { RestaurantTable } from '@rbp/types';
import { Alert, Button, Card, EmptyState, PageHeader, Skeleton, StatCard } from '@rbp/ui';
import { ArmchairIcon, CheckIcon, MonitorIcon, PencilIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { QueryError } from '@/components/query-error';
import { Screen } from '@/components/screen';
import { useAccess } from '@/features/auth/hooks/use-access';
import { PageBreadcrumbs } from '@/navigation/page-breadcrumbs';
import { useTables } from '../api/queries';
import { TableBillsDialog } from '../components/table-bills-dialog';
import { TableFormDialog, type TableFormTarget } from '../components/table-form-dialog';
import { TableGrid } from '../components/table-grid';
import { useSharedTables } from '../hooks/use-shared-tables';

/**
 * REST-001 Tables (floor grid by area). A free table starts a dine-in order on the POS;
 * an occupied one opens its order there. A shared table asks which bill, or starts another.
 * People who set up the menu also set up tables (A-399): Add table, and Edit tables, where tapping
 * a table opens its name / area / seats instead of the POS.
 */
export function TablesPage() {
  const { t } = useTranslation('pos');
  const navigate = useNavigate();
  const { can } = useAccess();
  const tables = useTables();
  const canSell = can('pos.sale.create');
  const canSetUp = can('restaurant.table.manage') && can('catalog.manage');
  const [setUp, setSetUp] = useState(false);
  const [form, setForm] = useState<TableFormTarget | null>(null);
  const shared = useSharedTables();
  const [billsFor, setBillsFor] = useState<string | null>(null);
  const billsTable = tables.data?.find((tb) => tb.id === billsFor && tb.orders.length) ?? null;
  const count = (status: RestaurantTable['status']) =>
    tables.data?.filter((tb) => tb.status === status).length ?? 0;

  const openOrder = (orderId: string) => navigate(`/pos?order=${encodeURIComponent(orderId)}`);
  const newBill = (tb: RestaurantTable) =>
    navigate(`/pos?${new URLSearchParams({ table: tb.id, name: tb.name })}`);
  const open = (tb: RestaurantTable) => {
    if (setUp) setForm({ mode: 'edit', table: tb });
    else if (!tb.orders[0]) newBill(tb);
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
          <>
            {canSetUp && (
              <>
                <Button
                  variant={setUp ? 'default' : 'outline'}
                  aria-pressed={setUp}
                  onClick={() => setSetUp((v) => !v)}
                >
                  {setUp ? <CheckIcon /> : <PencilIcon />}
                  {setUp ? t('tables.setup.done') : t('tables.setup.edit')}
                </Button>
                <Button variant="outline" onClick={() => setForm({ mode: 'create' })}>
                  <PlusIcon /> {t('tables.setup.add')}
                </Button>
              </>
            )}
            {canSell && !setUp && (
              <Button asChild variant="outline">
                <Link to="/pos">
                  <MonitorIcon /> {t('tables.toPos')}
                </Link>
              </Button>
            )}
          </>
        }
      />
      {setUp && <Alert tone="info" title={t('tables.setup.editing')} />}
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
          <EmptyState
            icon={ArmchairIcon}
            title={t('tables.none')}
            {...(canSetUp
              ? {
                  action: (
                    <Button onClick={() => setForm({ mode: 'create' })}>
                      <PlusIcon /> {t('tables.setup.add')}
                    </Button>
                  ),
                }
              : {})}
          />
        ) : (
          <TableGrid tables={tables.data} onSelect={open} isDisabled={() => !setUp && !canSell} />
        )}
      </Card>
      <TableFormDialog
        target={form}
        tables={tables.data ?? []}
        onOpenChange={(o) => !o && setForm(null)}
      />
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
