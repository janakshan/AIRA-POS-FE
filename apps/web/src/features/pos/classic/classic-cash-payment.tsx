import type { Order, PaymentMethod } from '@rbp/types';
import { ClassicButton, ClassicNumpad, Input, ResponsiveDialog } from '@rbp/ui';
import { cn } from '@rbp/utils';
import { PrinterIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CartView } from '../hooks/use-cart';
import { cashPresets, usePayment } from '../hooks/use-payment';
import type { PrintParts } from '../components/receipt-dialog';
import type { useSaleActions } from '../hooks/use-sale-actions';

interface PaidResult {
  order: Order;
  method: PaymentMethod;
  cash: number;
  balance: number;
}

/**
 * Classic cash payment (old frmNormalCashPay): Net Total, cash entry on the big numpad, five
 * lime quick-cash buttons that pay at once, a tall blue CASH; then a huge Balance with Print /
 * Close. Same rules as POS-008 (usePayment) — only the screen differs.
 */
export function ClassicCashPayment({
  open,
  onOpenChange,
  cart,
  sale,
  onPrint,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cart: CartView;
  sale: ReturnType<typeof useSaleActions>;
  /**
   * Print the paid order: bill + kitchen tickets, or one of them. The dialog closes at once; the
   * parent moves on (like onDone) once the print has been sent.
   */
  onPrint: (order: Order, parts: PrintParts) => void;
  /** Close after payment: ready for the next customer. */
  onDone?: () => void;
}) {
  const { t } = useTranslation('pos');
  const referenceId = useId();
  const [result, setResult] = useState<PaidResult | null>(null);
  const pay = usePayment({
    open,
    cart,
    sale,
    onPaid: (order) => {
      const payment = order.payments.filter((p) => p.kind === 'SALE').at(-1);
      const cash = payment?.tendered?.amount ?? order.totals.total.amount;
      setResult({
        order,
        method: payment?.method ?? 'CASH',
        cash,
        balance: payment?.change?.amount ?? Math.max(cash - order.totals.total.amount, 0),
      });
      cart.clear();
    },
  });
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setResult(null);
  }

  const { fmt, total, method } = pay;
  const short = method === 'CASH' && pay.tenderedAmount > 0 && pay.change < 0;
  const close = () => {
    if (result) onDone?.();
    onOpenChange(false);
  };
  // Print, Bill only, KOT only: one press and the screen is done; no Close needed.
  const printAndClose = (order: Order, parts: PrintParts) => {
    onPrint(order, parts);
    onOpenChange(false);
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(o) => !pay.busy && (o ? onOpenChange(o) : close())}
      title={result ? t('classic.paidTitle') : t('classic.cashTitle')}
      closeLabel={t('closeSale')}
      size="xl"
      className="data-[layout=dialog]:sm:max-w-5xl"
    >
      {result ? (
        <div data-screen-id="POS-008" className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
          <dl className="space-y-3 text-2xl font-bold">
            <div className="flex justify-between gap-4">
              <dt>{t('classic.netTotal')}</dt>
              <dd className="tabular">{fmt(result.order.totals.total.amount)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>{t(`payment.${result.method}`)}</dt>
              <dd className="tabular">{fmt(result.cash)}</dd>
            </div>
            <div className="rounded-md bg-classic-enter px-4 py-3 text-classic-enter-fg">
              <dt className="text-xl">{t('classic.balance')}</dt>
              <dd className="text-right text-6xl font-black tabular" aria-live="polite">
                {fmt(result.balance)}
              </dd>
            </div>
          </dl>
          <div className="flex flex-col gap-2">
            <ClassicButton
              tone="cash"
              className="h-24 text-2xl"
              onClick={() => printAndClose(result.order, 'both')}
            >
              <PrinterIcon aria-hidden /> {t('classic.print')}
            </ClassicButton>
            {/* Rare cases: another bill for the customer, or the kitchen lost its ticket. */}
            <div className="grid grid-cols-2 gap-2">
              <ClassicButton
                tone="plain"
                className="h-12 text-base"
                onClick={() => printAndClose(result.order, 'bill')}
              >
                {t('classic.printBill')}
              </ClassicButton>
              <ClassicButton
                tone="plain"
                className="h-12 text-base"
                onClick={() => printAndClose(result.order, 'kot')}
              >
                {t('classic.printKot')}
              </ClassicButton>
            </div>
            <ClassicButton tone="cancel" className="h-24 text-2xl" autoFocus onClick={close}>
              {t('classic.close')}
            </ClassicButton>
          </div>
        </div>
      ) : (
        <div
          data-screen-id="POS-008"
          className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_11rem]"
        >
          {/* Left: totals, balance, methods, cancel */}
          <div className="flex flex-col gap-3">
            <div className="rounded-md border-2 border-foreground/80 px-3 py-2">
              <p className="text-lg font-bold">{t('classic.netTotal')}</p>
              <p className="text-right text-5xl font-black tabular">{fmt(total.amount)}</p>
            </div>
            <div
              aria-live="polite"
              className={cn(
                'rounded-md px-3 py-2',
                short ? 'animate-pulse bg-classic-cancel text-classic-cancel-fg' : 'bg-muted',
              )}
            >
              {short ? (
                <p className="text-lg font-bold">{t('classic.notFinished')}</p>
              ) : (
                <>
                  <p className="text-lg font-bold">{t('classic.balance')}</p>
                  <p className="text-right text-4xl font-black tabular">
                    {fmt(Math.max(pay.change, 0))}
                  </p>
                </>
              )}
            </div>
            {pay.methods.length > 1 && (
              <fieldset className="grid grid-cols-2 gap-1.5">
                <legend className="sr-only">{t('payment.method')}</legend>
                {pay.methods.map((m) => (
                  <ClassicButton
                    key={m}
                    // The method in use is green, the others plain grey, so it's clear at a
                    // glance which one the big pay button will take.
                    tone={method === m ? 'cash' : 'plain'}
                    aria-pressed={method === m}
                    disabled={m === 'CREDIT' && !cart.customer}
                    title={m === 'CREDIT' && !cart.customer ? t('payment.creditHint') : undefined}
                    className={cn(
                      'text-base',
                      method !== m && 'border-transparent bg-muted text-foreground',
                    )}
                    onClick={() => pay.setMethod(m)}
                  >
                    {t(`payment.${m}`)}
                  </ClassicButton>
                ))}
              </fieldset>
            )}
            {method === 'BANK_TRANSFER' && (
              <div className="space-y-1">
                <label htmlFor={referenceId} className="text-sm font-medium">
                  {t('payment.reference')}
                </label>
                <Input
                  id={referenceId}
                  value={pay.reference}
                  maxLength={40}
                  onChange={(e) => pay.setReference(e.target.value)}
                />
              </div>
            )}
            {method === 'CREDIT' && cart.customer && (
              <p className="rounded-md bg-status-warning/10 p-2 text-sm">
                {t('payment.creditNote', { amount: fmt(total.amount), name: cart.customer.name })}
              </p>
            )}
            {pay.error && (
              <p role="alert" className="text-sm font-semibold text-destructive">
                {pay.error}
              </p>
            )}
            <ClassicButton
              tone="cancel"
              className="mt-auto"
              disabled={pay.busy}
              onClick={() => onOpenChange(false)}
            >
              {t('classic.cancel')}
            </ClassicButton>
          </div>

          {/* Middle: cash entry */}
          <div className="flex flex-col gap-2">
            <output
              aria-label={t('classic.enterCash')}
              className="block rounded-md border-2 border-foreground/80 bg-card px-3 py-2 text-right text-4xl font-black tabular"
            >
              {method === 'CASH' ? (pay.tendered ? fmt(pay.tenderedAmount) : '—') : '—'}
            </output>
            <ClassicNumpad
              value={pay.tendered}
              onChange={pay.setTendered}
              mode="decimal"
              maxLength={9}
              disabled={method !== 'CASH' || pay.busy}
              enterLabel={t('classic.enter')}
              backspaceLabel={t('classic.backspace')}
              onEnter={() => {
                // Old rule: CASH with an empty box pays the exact amount.
                if (method === 'CASH' && !pay.tendered) void pay.confirm(total.amount);
                else if (pay.canPay) void pay.confirm();
              }}
              className="min-h-64 flex-1"
            />
          </div>

          {/* Right: quick cash + CASH */}
          <div className="flex flex-col gap-2">
            {method === 'CASH' &&
              [total.amount, ...cashPresets(total.amount, 4)].map((amount, i) => (
                <ClassicButton
                  key={amount}
                  tone="quickCash"
                  disabled={pay.busy || total.amount <= 0}
                  className="text-xl tabular"
                  // The first one is the exact total: shown as the amount, named "Exact" for readers.
                  aria-label={i === 0 ? `${t('payment.exact')} ${fmt(amount)}` : undefined}
                  onClick={() => void pay.confirm(amount)}
                >
                  {fmt(amount)}
                </ClassicButton>
              ))}
            <ClassicButton
              tone="cash"
              className="mt-auto h-28 text-3xl"
              disabled={pay.busy || (method === 'CASH' ? total.amount <= 0 : !pay.canPay)}
              onClick={() => {
                if (method === 'CASH' && !pay.tendered) void pay.confirm(total.amount);
                else void pay.confirm();
              }}
            >
              {method === 'CASH' ? t('classic.cash') : t(`payment.${method}`)}
            </ClassicButton>
          </div>
        </div>
      )}
    </ResponsiveDialog>
  );
}
