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
import { changeGiven, saleTenders } from '../lib/split-payment';

interface PaidResult {
  order: Order;
  /** Each tender (A-417 split): cash shows what was handed over. */
  tenders: { id: string; method: PaymentMethod; amount: number }[];
  balance: number;
}

/**
 * Classic cash payment (old frmNormalCashPay): Net Total, cash entry on the big numpad, five
 * lime quick-cash buttons that pay at once, a tall blue CASH; then a huge Balance with Print /
 * KOT only / Close. Same rules as POS-008 (usePayment) — only the screen differs. However the
 * cashier leaves a paid sale, its kitchen tickets not printed yet print (A-408). Split (A-417)
 * takes the bill in several tenders: the numpad then also enters a card / transfer amount. Equal
 * parts (÷ 2…6) put each person's share in the entry and on the first quick-cash button.
 */
export function ClassicCashPayment({
  open,
  onOpenChange,
  cart,
  sale,
  onPrint,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cart: CartView;
  sale: ReturnType<typeof useSaleActions>;
  /**
   * Print the paid order: bill + kitchen tickets, every kitchen ticket again (KOT only), or just
   * the ones not printed yet (Close). The dialog closes at once; the parent moves on (like
   * onDone) once the print has been sent.
   */
  onPrint: (order: Order, parts: PrintParts) => void;
}) {
  const { t } = useTranslation('pos');
  const referenceId = useId();
  const cardReferenceId = useId();
  const sharesId = useId();
  const [result, setResult] = useState<PaidResult | null>(null);
  const pay = usePayment({
    open,
    cart,
    sale,
    onPaid: (order) => {
      const taken = saleTenders(order);
      setResult({
        order,
        tenders: taken.length
          ? taken.map((p) => ({
              id: p.id,
              method: p.method,
              amount: p.tendered?.amount ?? p.amount.amount,
            }))
          : [{ id: order.id, method: 'CASH', amount: order.totals.total.amount }],
        balance: changeGiven(order),
      });
      cart.clear();
    },
  });
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setResult(null);
  }

  const { fmt, total, method, due, split, shares, share, person } = pay;
  // Equal parts: quick cash starts from this person's share instead of the whole bill.
  const quickBase = split && share !== null ? share : due;
  const short = method === 'CASH' && pay.tenderedAmount > 0 && pay.change < 0;
  // A-417: with Split on, the numpad enters a card / transfer / credit amount too.
  const partEntry = split && method !== 'CASH';
  // Old rule: CASH with an empty box pays the exact amount.
  const takeTender = () => {
    if (method === 'CASH' && !pay.tendered) void pay.confirm(due);
    else if (pay.canPay) void pay.confirm();
  };
  // Close (button, X, Esc) after payment: a paid order's KOT always prints (A-408), so the
  // kitchen tickets not printed yet go out; nothing prints for a sale with none.
  const close = () => {
    if (result) onPrint(result.order, 'kitchen');
    onOpenChange(false);
  };
  // Print, KOT only: one press and the screen is done; no Close needed.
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
            {result.tenders.map((tender) => (
              <div key={tender.id} className="flex justify-between gap-4">
                <dt>{t(`payment.${tender.method}`)}</dt>
                <dd className="tabular">{fmt(tender.amount)}</dd>
              </div>
            ))}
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
            {/* Rare case: the kitchen lost its ticket. Printed ones say COPY. */}
            <ClassicButton
              tone="plain"
              className="h-12 text-base"
              onClick={() => printAndClose(result.order, 'kot')}
            >
              {t('classic.printKot')}
            </ClassicButton>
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
              {pay.tenders.length > 0 && (
                <ul aria-label={t('payment.paidSoFar')} className="mt-1 space-y-0.5 border-t pt-1">
                  {pay.tenders.map((p) => (
                    <li key={p.id} className="flex justify-between gap-3 text-base font-semibold">
                      <span>{t(`payment.${p.method}`)}</span>
                      <span className="tabular">{fmt(p.amount.amount)}</span>
                    </li>
                  ))}
                  <li className="flex justify-between gap-3 text-lg font-bold">
                    <span>{t('payment.left')}</span>
                    <span className="tabular" data-testid="payment-due">
                      {fmt(due)}
                    </span>
                  </li>
                </ul>
              )}
            </div>
            <div
              aria-live="polite"
              className={cn(
                'rounded-md px-3 py-2',
                short && !split
                  ? 'animate-pulse bg-classic-cancel text-classic-cancel-fg'
                  : 'bg-muted',
              )}
            >
              {short && split ? (
                // A-417: less cash than is owed is a part payment; the rest by the next tender.
                <p className="text-lg font-bold">
                  {t('payment.leftAfter', { amount: fmt(-pay.change) })}
                </p>
              ) : short ? (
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
                {pay.paidSoFar === 0 && (
                  <ClassicButton
                    tone={split ? 'cash' : 'plain'}
                    aria-pressed={split}
                    className={cn(
                      'col-span-2 text-base',
                      !split && 'border-transparent bg-muted text-foreground',
                    )}
                    onClick={() => pay.setSplit(!split)}
                  >
                    {t('payment.split')}
                  </ClassicButton>
                )}
              </fieldset>
            )}
            {split && (
              <div className="space-y-1">
                <p className="text-sm font-medium" id={sharesId}>
                  {t('payment.equalParts')}
                </p>
                <div role="group" aria-labelledby={sharesId} className="grid grid-cols-5 gap-1">
                  {[2, 3, 4, 5, 6].map((n) => (
                    <ClassicButton
                      key={n}
                      tone={shares === n ? 'cash' : 'plain'}
                      aria-pressed={shares === n}
                      disabled={pay.busy || n <= pay.tenders.length}
                      className={cn(
                        'h-11 text-base',
                        shares !== n && 'border-transparent bg-muted text-foreground',
                      )}
                      onClick={() => pay.shareBy(shares === n ? null : n)}
                    >
                      {t('payment.sharesOf', { count: n })}
                    </ClassicButton>
                  ))}
                </div>
                {shares && person && share !== null && (
                  <p className="text-base font-semibold" data-testid="payment-share">
                    {t('payment.sharePerson', { person, count: shares, amount: fmt(share) })}
                  </p>
                )}
              </div>
            )}
            {method === 'CARD' && (
              <div className="space-y-1">
                <label htmlFor={cardReferenceId} className="text-sm font-medium">
                  {t('payment.cardReference')}
                </label>
                <Input
                  id={cardReferenceId}
                  value={pay.reference}
                  maxLength={40}
                  onChange={(e) => pay.setReference(e.target.value)}
                />
              </div>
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
                {t('payment.creditNote', {
                  amount: fmt(split ? pay.plan.amount : due),
                  name: cart.customer.name,
                })}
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
              aria-label={partEntry ? t('payment.partAmount') : t('classic.enterCash')}
              className="block rounded-md border-2 border-foreground/80 bg-card px-3 py-2 text-right text-4xl font-black tabular"
            >
              {method === 'CASH'
                ? pay.tendered
                  ? fmt(pay.tenderedAmount)
                  : '—'
                : partEntry
                  ? fmt(pay.partEntry ? pay.partAmount : due)
                  : '—'}
            </output>
            {partEntry && pay.partAmount > due && (
              <p role="alert" className="text-sm font-semibold text-destructive">
                {t('payment.overDue', { amount: fmt(due) })}
              </p>
            )}
            <ClassicNumpad
              value={partEntry ? pay.partEntry : pay.tendered}
              onChange={partEntry ? pay.setPartEntry : pay.setTendered}
              mode="decimal"
              maxLength={9}
              disabled={(method !== 'CASH' && !partEntry) || pay.busy}
              enterLabel={t('classic.enter')}
              backspaceLabel={t('classic.backspace')}
              onEnter={takeTender}
              className="min-h-64 flex-1"
            />
          </div>

          {/* Right: quick cash + CASH */}
          <div className="flex flex-col gap-2">
            {method === 'CASH' &&
              [quickBase, ...cashPresets(quickBase, 4)].map((amount, i) => (
                <ClassicButton
                  key={amount}
                  tone="quickCash"
                  disabled={pay.busy || due <= 0}
                  className="text-xl tabular"
                  // The first one is the exact total: shown as the amount, named "Exact" for readers.
                  aria-label={
                    i === 0 && quickBase === due
                      ? `${t('payment.exact')} ${fmt(amount)}`
                      : undefined
                  }
                  onClick={() => void pay.confirm(amount)}
                >
                  {fmt(amount)}
                </ClassicButton>
              ))}
            <ClassicButton
              tone="cash"
              className="mt-auto h-28 text-3xl"
              disabled={pay.busy || (method === 'CASH' ? due <= 0 : !pay.canPay)}
              onClick={takeTender}
            >
              {method === 'CASH' ? t('classic.cash') : t(`payment.${method}`)}
            </ClassicButton>
          </div>
        </div>
      )}
    </ResponsiveDialog>
  );
}
