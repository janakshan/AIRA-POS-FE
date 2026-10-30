import type { RestaurantTable } from '@rbp/types';
import { Button, ResponsiveDialog, StatusBadge } from '@rbp/ui';
import { formatElapsed, formatMoney } from '@rbp/utils';
import { PlusIcon, SendIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';

export interface TableBillsDialogProps {
  /** The shared table whose bills are shown; null = closed. */
  table: RestaurantTable | null;
  onOpenChange: (open: boolean) => void;
  /** The till has a sale in progress, so another bill can't be opened. */
  draftBusy: boolean;
  /** A new bill can start here (the till's sale isn't saved on another table). */
  canNewBill: boolean;
  onOpenOrder: (orderId: string) => void;
  onNewBill: (table: RestaurantTable) => void;
}

/** REST-001: a table shared by different customers — open one of its bills or start another. */
export function TableBillsDialog({
  table,
  onOpenChange,
  draftBusy,
  canNewBill,
  onOpenOrder,
  onNewBill,
}: TableBillsDialogProps) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);

  return (
    <ResponsiveDialog
      open={!!table}
      onOpenChange={onOpenChange}
      title={table ? t('tables.billsTitle', { name: table.name }) : ''}
      description={t('tables.billsHint')}
      closeLabel={t('closeSale')}
      footer={
        table && (
          <Button size="pos" disabled={!canNewBill} onClick={() => onNewBill(table)}>
            <PlusIcon /> {t('tables.newBill')}
          </Button>
        )
      }
    >
      <ul className="space-y-2">
        {table?.orders.map((o) => (
          <li key={o.id}>
            <button
              type="button"
              data-touch="pos"
              disabled={draftBusy}
              onClick={() => onOpenOrder(o.id)}
              className="flex w-full items-center justify-between gap-3 rounded-xl border-2 p-3 text-left transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45"
            >
              <span className="min-w-0 space-y-0.5">
                <span className="block truncate font-semibold">
                  {o.customerName ?? t('customer.walkIn')}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {o.number} · {t('tables.since', { ago: formatElapsed(o.openedAt) })} ·{' '}
                  {o.createdBy}
                </span>
                {o.unsent > 0 && (
                  <span className="flex items-center gap-1 text-xs font-medium text-status-warning-fg">
                    <SendIcon className="size-3" aria-hidden />
                    {t('tables.unsent', { count: o.unsent })}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <span className="font-semibold tabular">{formatMoney(o.total, locale)}</span>
                {o.billPrinted && (
                  <StatusBadge tone="warning" size="sm">
                    {t('tables.BILLING')}
                  </StatusBadge>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {draftBusy && (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          {t('tables.draftBusy')}
        </p>
      )}
    </ResponsiveDialog>
  );
}
