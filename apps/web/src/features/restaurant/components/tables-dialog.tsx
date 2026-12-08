import type { RestaurantTable, TileColourStrength, TileShade } from '@rbp/types';
import { EmptyState, ResponsiveDialog, Skeleton } from '@rbp/ui';
import { ArmchairIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QueryError } from '@/components/query-error';
import { useTables } from '../api/queries';
import { useSharedTables } from '../hooks/use-shared-tables';
import { TableBillsDialog } from './table-bills-dialog';
import { TableGrid } from './table-grid';

export interface TablesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * choose: pick a free table for this sale, or open a table's order (or start another bill
   * on it when tables are shared).
   * transfer: move the saved bill to a free table — or any table when shared (REST-004).
   * merge: pick another table's bill to join the saved one (A-419).
   */
  mode: 'choose' | 'transfer' | 'merge';
  currentTableId: string | null;
  /** The current sale has items that aren't on a table yet (can't open another order). */
  draftBusy: boolean;
  /** The current sale isn't saved yet, so it can still go on a table as a new bill. */
  canNewBill: boolean;
  /** A table for this sale: free, or shared with other bills. */
  onPickFree: (table: RestaurantTable) => void;
  onOpenOrder: (orderId: string) => void;
  /** merge mode: this bill (on that table) joins the till's. */
  onMerge?: (orderId: string, table: RestaurantTable) => void;
  /** The till's Quick Pad tile shade: simple coloured tiles, name and state only (A-358). */
  tileShade?: TileShade;
  /** The till's Quick Pad colour strength (A-415). */
  tileColours?: TileColourStrength;
}

/** REST-001 inside the POS: the same floor grid as /sales/tables. */
export function TablesDialog({
  open,
  onOpenChange,
  mode,
  currentTableId,
  draftBusy,
  canNewBill,
  onPickFree,
  onOpenOrder,
  onMerge,
  tileShade,
  tileColours,
}: TablesDialogProps) {
  const { t } = useTranslation('pos');
  const tables = useTables(open);
  const shared = useSharedTables();
  const [billsFor, setBillsFor] = useState<string | null>(null);
  const billsTable = tables.data?.find((tb) => tb.id === billsFor && tb.orders.length) ?? null;

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={
        mode === 'choose'
          ? t('tables.title')
          : t(mode === 'merge' ? 'tables.mergePick' : 'tables.transferPick', {
              name: tables.data?.find((tb) => tb.id === currentTableId)?.name ?? '',
            })
      }
      description={
        mode === 'choose'
          ? t('tables.chooseHint')
          : mode === 'merge'
            ? t('tables.mergeHint')
            : shared
              ? t('tables.transferHintShared')
              : t('tables.transferHint')
      }
      closeLabel={t('closeSale')}
      size="xl"
    >
      <div data-screen-id="REST-001" className="max-h-[65dvh] overflow-y-auto">
        {tables.isError ? (
          <QueryError error={tables.error} onRetry={() => tables.refetch()} />
        ) : !tables.data ? (
          <Skeleton className="h-48" />
        ) : !tables.data.length ? (
          <EmptyState icon={ArmchairIcon} title={t('tables.none')} />
        ) : (
          <TableGrid
            tables={tables.data}
            currentTableId={currentTableId}
            {...(tileShade ? { simple: { shade: tileShade, colours: tileColours } } : {})}
            isDisabled={(tb) =>
              mode === 'merge'
                ? tb.id !== currentTableId && !tb.orders.length
                : tb.id !== currentTableId &&
                  tb.status !== 'FREE' &&
                  (mode === 'transfer' ? !shared : draftBusy && !(shared && canNewBill))
            }
            onSelect={(tb) => {
              if (tb.id === currentTableId) onOpenChange(false);
              else if (mode === 'merge') {
                if (tb.orders.length > 1) setBillsFor(tb.id);
                else if (tb.orders[0]) onMerge?.(tb.orders[0].id, tb);
              } else if (tb.status === 'FREE' || mode === 'transfer') onPickFree(tb);
              // A split bill can leave two bills on one table, even when tables aren't shared.
              else if (shared || tb.orders.length > 1) setBillsFor(tb.id);
              else if (tb.orders[0]) onOpenOrder(tb.orders[0].id);
            }}
          />
        )}
        {mode === 'choose' && draftBusy && (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            {t('tables.draftBusy')}
          </p>
        )}
      </div>
      <TableBillsDialog
        table={billsTable}
        onOpenChange={(o) => !o && setBillsFor(null)}
        draftBusy={mode === 'merge' ? false : draftBusy}
        canNewBill={mode === 'merge' ? false : canNewBill && shared}
        onOpenOrder={(id) => {
          setBillsFor(null);
          if (mode === 'merge') {
            if (billsTable) onMerge?.(id, billsTable);
          } else onOpenOrder(id);
        }}
        onNewBill={(tb) => {
          setBillsFor(null);
          onPickFree(tb);
        }}
      />
    </ResponsiveDialog>
  );
}
