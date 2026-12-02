import type { Order } from '@rbp/types';
import { Button, ResponsiveDialog } from '@rbp/ui';
import { formatDate, formatMoney } from '@rbp/utils';
import { RotateCcwIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { returnable } from '../lib/order-rules';

/**
 * Void pressed on a bill that can't be voided (POS-012, A-225): why, in plain words, and a
 * one-tap way on to Return. `reason` comes from `voidBlock` on the full sale.
 */
export function VoidBlockedDialog({
  order,
  reason,
  onOpenChange,
  onReturn,
}: {
  order: Order | null;
  reason: 'returns' | 'day' | null;
  onOpenChange: (open: boolean) => void;
  /** Close this and open the bill's Return screen. */
  onReturn: (orderId: string) => void;
}) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const money = (amount: number) =>
    formatMoney({ amount, currency: order?.totals.total.currency ?? 'LKR' }, locale);
  const returned = order?.lines.filter((l) => l.returnedQuantity > 0) ?? [];
  // What the earlier returns gave back (REFUND rows; a void never got this far).
  const givenBack =
    order?.payments
      .filter((p) => p.kind === 'REFUND' && p.status === 'CAPTURED')
      .reduce((n, p) => n + p.amount.amount, 0) ?? 0;
  const canReturn = !!order && returnable(order);

  return (
    <ResponsiveDialog
      open={!!order && !!reason}
      onOpenChange={onOpenChange}
      title={t('voidBlocked.title')}
      description={
        order
          ? t('voidBlocked.bill', {
              number: order.number,
              amount: money(order.totals.total.amount),
            })
          : undefined
      }
      closeLabel={t('voidBlocked.ok')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="pos" onClick={() => onOpenChange(false)}>
            {t('voidBlocked.ok')}
          </Button>
          {order && canReturn && (
            <Button size="pos" autoFocus onClick={() => onReturn(order.id)}>
              <RotateCcwIcon />
              {t(reason === 'returns' ? 'voidBlocked.returnRest' : 'voidBlocked.returnItems')}
            </Button>
          )}
        </>
      }
    >
      {order && reason === 'returns' && (
        <div className="space-y-2 text-base">
          <ul className="space-y-1">
            {returned.map((l) => (
              <li key={l.id}>
                {t('voidBlocked.returned', { count: l.returnedQuantity, name: l.name })}
              </li>
            ))}
          </ul>
          {givenBack > 0 && (
            <p className="text-muted-foreground">
              {t('voidBlocked.givenBack', { amount: money(givenBack) })}
            </p>
          )}
          <p className="font-medium">
            {canReturn ? t('voidBlocked.useReturn') : t('voidBlocked.allReturned')}
          </p>
        </div>
      )}
      {order && reason === 'day' && (
        <div className="space-y-2 text-base">
          <p>
            {t('voidBlocked.day', {
              number: order.number,
              date: formatDate(order.paidAt ?? order.createdAt, { locale }),
            })}
          </p>
          {canReturn && <p className="font-medium">{t('voidBlocked.useReturnDay')}</p>}
        </div>
      )}
    </ResponsiveDialog>
  );
}
