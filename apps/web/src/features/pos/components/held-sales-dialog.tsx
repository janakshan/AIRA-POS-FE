import type { Order } from '@rbp/types';
import { Button, EmptyState, ResponsiveDialog, Skeleton, toast } from '@rbp/ui';
import { formatElapsed, formatMoney } from '@rbp/utils';
import { PauseCircleIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useErrorMessage } from '@/components/use-error-message';
import { useOrders, useResumeOrder } from '../api/orders';

/**
 * POS-010: held sales at this location, and (A-378) open sales with no table that aren't paid —
 * e.g. sent to the kitchen on another till that was then closed — so nothing unpaid is out of
 * sight. Resume loads one into the (empty) draft.
 */
export function HeldSalesDialog({
  open,
  onOpenChange,
  draftEmpty,
  onResumed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draftEmpty: boolean;
  /** `wasHeld`: put it back on hold if it's left unchanged. */
  onResumed: (order: Order, wasHeld: boolean) => void;
}) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const errorMessage = useErrorMessage();
  const held = useOrders({ status: 'HELD', pageSize: 50 }, open);
  const openSales = useOrders({ status: 'OPEN', pageSize: 100 }, open);
  const items = [
    ...(openSales.data?.items ?? []).filter((o) => !o.table),
    ...(held.data?.items ?? []),
  ];
  const resume = useResumeOrder();

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('hold.heldTitle')}
      closeLabel={t('closeSale')}
      size="lg"
    >
      <div data-screen-id="POS-010" className="space-y-3">
        {!draftEmpty && (
          <p role="status" className="rounded-lg bg-status-warning/10 p-3 text-sm">
            {t('hold.draftNotEmpty')}
          </p>
        )}
        {held.isPending || openSales.isPending ? (
          <Skeleton className="h-32" />
        ) : !items.length ? (
          <EmptyState icon={PauseCircleIcon} title={t('hold.empty')} />
        ) : (
          <ul className="divide-y rounded-xl border">
            {items.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    {o.number}
                    {o.status === 'OPEN' && (
                      <span className="ml-2 rounded-full bg-status-warning/30 px-2 py-0.5 text-xs font-bold">
                        {t('hold.openUnpaid')}
                      </span>
                    )}
                    {o.holdLabel && (
                      <span className="ml-2 font-normal text-muted-foreground">
                        · {o.holdLabel}
                      </span>
                    )}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {t('history.items', { count: o.totals.itemCount })} ·{' '}
                    {t('hold.by', {
                      name: o.createdBy,
                      ago: formatElapsed(o.heldAt ?? o.createdAt),
                    })}
                  </p>
                </div>
                <span className="font-semibold tabular">{formatMoney(o.totals.total, locale)}</span>
                <Button
                  size="pos"
                  disabled={!draftEmpty || resume.isPending}
                  aria-label={`${t('hold.resume')} ${o.number}`}
                  onClick={() =>
                    resume.mutate(o.id, {
                      onSuccess: (order) => {
                        onResumed(order, o.status === 'HELD');
                        toast.success(t('hold.resumed', { number: order.number }));
                        onOpenChange(false);
                      },
                      onError: (e) => toast.error(errorMessage(e)),
                    })
                  }
                >
                  {t('hold.resume')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ResponsiveDialog>
  );
}
