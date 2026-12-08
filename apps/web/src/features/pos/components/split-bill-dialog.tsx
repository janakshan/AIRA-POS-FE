import type { Order, SplitOrderResponse } from '@rbp/types';
import { Button, QuantityStepper, ResponsiveDialog, toast } from '@rbp/ui';
import { formatMoney } from '@rbp/utils';
import { ReceiptTextIcon, SplitIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useErrorMessage } from '@/components/use-error-message';
import { localizedName } from '@/features/catalog/lib/localized-name';
import { useSplitOrder } from '@/features/restaurant/api/queries';

/**
 * A-419 split bill: choose items (or some of an item's quantity) for a new bill with its own
 * number, paid separately. The bill must keep at least one item and have no payment yet
 * (BACKEND_TICKET_OFFLINE_04). "Split by amount" is several payments on one bill instead.
 */
export function SplitBillDialog({
  order,
  onOpenChange,
  onSplit,
  onOpenNew,
}: {
  /** The saved bill to split; null = closed. */
  order: Order | null;
  onOpenChange: (open: boolean) => void;
  /** The split is saved: the till shows what is left on its bill. */
  onSplit: (result: SplitOrderResponse) => void;
  /** Leave this bill and open the new one (e.g. to take its payment now). */
  onOpenNew: (orderId: string) => void;
}) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const errorMessage = useErrorMessage();
  const split = useSplitOrder();
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [created, setCreated] = useState<Order | null>(null);

  const lines = order?.lines.filter((l) => l.quantity > 0) ?? [];
  const total = lines.reduce((n, l) => n + l.quantity, 0);
  const moving = lines.reduce((n, l) => n + (picked[l.id] ?? 0), 0);
  const currency = order?.totals.total.currency ?? 'LKR';
  const movingAmount = lines.reduce((n, l) => n + l.unitPrice.amount * (picked[l.id] ?? 0), 0);
  const paid = !!order?.payments.some((p) => p.status === 'CAPTURED');
  const everything = moving > 0 && moving >= total;

  const submit = () => {
    if (!order || !moving || everything) return;
    split.mutate(
      {
        id: order.id,
        body: {
          lines: lines.flatMap((l) => {
            const quantity = picked[l.id] ?? 0;
            return quantity > 0 ? [{ lineId: l.id, quantity }] : [];
          }),
        },
      },
      {
        onSuccess: (res) => {
          onSplit(res);
          setCreated(res.created);
          toast.success(
            t('split.done', {
              number: res.created.number,
              amount: formatMoney(res.created.totals.total, locale),
            }),
          );
        },
        onError: (e) => toast.error(errorMessage(e)),
      },
    );
  };

  return (
    <ResponsiveDialog
      open={!!order}
      onOpenChange={onOpenChange}
      title={
        created
          ? t('split.doneTitle', { number: created.number })
          : t('split.title', { number: order?.number ?? '' })
      }
      description={created ? t('split.doneHint') : t('split.hint')}
      closeLabel={t('closeSale')}
      size="lg"
      footer={
        created ? (
          <>
            <Button size="pos" variant="secondary" onClick={() => onOpenChange(false)}>
              {t('split.stay', { number: order?.number ?? '' })}
            </Button>
            <Button size="pos" onClick={() => onOpenNew(created.id)}>
              <ReceiptTextIcon /> {t('split.openNew', { number: created.number })}
            </Button>
          </>
        ) : (
          <Button
            size="pos"
            className="w-full sm:w-auto"
            disabled={!moving || everything || paid || split.isPending}
            loading={split.isPending}
            onClick={submit}
          >
            <SplitIcon /> {t('split.confirm', { count: moving })}
          </Button>
        )
      }
    >
      <div data-screen-id="REST-002" className="space-y-3">
        {created ? (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm">
            {t('split.summary', {
              number: created.number,
              count: created.totals.itemCount,
              amount: formatMoney(created.totals.total, locale),
            })}
          </p>
        ) : (
          <>
            {paid && (
              <p role="alert" className="rounded-lg bg-status-warning/20 px-3 py-2 text-sm">
                {t('split.hasPayment')}
              </p>
            )}
            <ul className="divide-y rounded-xl border">
              {lines.map((l) => {
                const name = localizedName(l, i18n.language);
                return (
                  <li key={l.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{name}</p>
                      <p className="text-xs text-muted-foreground">
                        {t('split.onBill', { count: l.quantity })} ·{' '}
                        {formatMoney(l.unitPrice, locale)}
                      </p>
                    </div>
                    <QuantityStepper
                      value={picked[l.id] ?? 0}
                      min={0}
                      max={l.quantity}
                      onChange={(q) => setPicked((p) => ({ ...p, [l.id]: q }))}
                      label={t('split.quantityFor', { name })}
                      decrementLabel={t('decrease', { name })}
                      incrementLabel={t('increase', { name })}
                    />
                  </li>
                );
              })}
            </ul>
            {moving > 0 && (
              <p
                aria-live="polite"
                className="rounded-lg bg-muted/60 px-3 py-2 text-sm font-medium"
              >
                {everything
                  ? t('split.keepOne')
                  : t('split.preview', {
                      count: moving,
                      amount: formatMoney({ amount: movingAmount, currency }, locale),
                    })}
              </p>
            )}
          </>
        )}
      </div>
    </ResponsiveDialog>
  );
}
