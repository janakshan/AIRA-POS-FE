import type { Order, PaymentMethod } from '@rbp/types';
import {
  Button,
  FilterChip,
  Input,
  NumericKeypad,
  PaymentMethodButton,
  ResponsiveDialog,
} from '@rbp/ui';
import {
  BanknoteIcon,
  CreditCardIcon,
  HandCoinsIcon,
  LandmarkIcon,
  NfcIcon,
  SplitIcon,
} from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { CartView } from '../hooks/use-cart';
import { cashPresets, usePayment } from '../hooks/use-payment';
import type { useSaleActions } from '../hooks/use-sale-actions';

export interface PaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cart: CartView;
  sale: ReturnType<typeof useSaleActions>;
  onPaid: (order: Order) => void;
}

const METHODS: { method: PaymentMethod; icon: ReactNode }[] = [
  { method: 'CASH', icon: <BanknoteIcon /> },
  { method: 'CARD', icon: <CreditCardIcon /> },
  { method: 'BANK_TRANSFER', icon: <LandmarkIcon /> },
  { method: 'CREDIT', icon: <HandCoinsIcon /> },
];

/**
 * POS-008 Payment (REQ-896…903). One method pays the whole bill; Split (A-417) takes it in
 * several tenders, part cash + part card and so on, with what is left to pay after each.
 * Saves the draft as an order first, so a failed payment can be retried on the same order.
 */
export function PaymentDialog({ open, onOpenChange, cart, sale, onPaid }: PaymentDialogProps) {
  const { t } = useTranslation('pos');
  const referenceId = useId();
  const cardReferenceId = useId();
  const {
    method,
    setMethod,
    methods: accepted,
    tendered,
    setTendered,
    reference,
    setReference,
    error,
    total,
    fmt,
    tenderedAmount,
    change,
    canPay,
    busy,
    confirm,
    split,
    setSplit,
    paidSoFar,
    due,
    tenders,
    partEntry,
    setPartEntry,
    partAmount,
    plan,
    shares,
    shareBy,
    person,
    share,
  } = usePayment({ open, cart, sale, onPaid });
  const part = split && plan.part && plan.valid;
  const methods = METHODS.filter(({ method: m }) => accepted.includes(m));

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      title={t('payment.title')}
      closeLabel={t('closeSale')}
      size="lg"
      footer={
        <Button
          size="pos-lg"
          className="w-full sm:w-auto"
          disabled={!canPay || busy}
          loading={busy}
          onClick={() => void confirm()}
        >
          {part
            ? t('payment.takePart', { amount: fmt(plan.amount) })
            : t('payment.confirm', { amount: fmt(due) })}
        </Button>
      }
    >
      <div data-screen-id="POS-008" className="grid gap-5 md:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-4">
          <div className="rounded-xl bg-muted/60 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm text-muted-foreground">
                  {paidSoFar > 0 ? t('payment.left') : t('payment.due')}
                </p>
                <p className="text-pos-total tabular" data-testid="payment-due">
                  {fmt(due)}
                </p>
              </div>
              {paidSoFar === 0 && (
                <FilterChip active={split} onClick={() => setSplit(!split)}>
                  <SplitIcon aria-hidden className="size-4" /> {t('payment.split')}
                </FilterChip>
              )}
            </div>
            {split && (
              <div className="mt-2 space-y-1.5 border-t pt-2">
                <p className="text-sm font-medium" id="payment-shares">
                  {t('payment.equalParts')}
                </p>
                <div
                  role="group"
                  aria-labelledby="payment-shares"
                  className="flex flex-wrap gap-1.5"
                >
                  {[2, 3, 4, 5, 6].map((n) => (
                    <FilterChip
                      key={n}
                      active={shares === n}
                      disabled={n <= tenders.length}
                      onClick={() => shareBy(shares === n ? null : n)}
                    >
                      {t('payment.sharesOf', { count: n })}
                    </FilterChip>
                  ))}
                </div>
                {shares && person && share !== null && (
                  <p className="text-sm" data-testid="payment-share">
                    {t('payment.sharePerson', { person, count: shares, amount: fmt(share) })}
                  </p>
                )}
              </div>
            )}
            {tenders.length > 0 && (
              <ul
                aria-label={t('payment.paidSoFar')}
                className="mt-2 space-y-1 border-t pt-2 text-sm"
              >
                {tenders.map((p) => (
                  <li key={p.id} className="flex justify-between gap-3">
                    <span>
                      {t(`payment.${p.method}`)}
                      {p.reference ? ` · ${p.reference}` : ''}
                    </span>
                    <span className="tabular">{fmt(p.amount.amount)}</span>
                  </li>
                ))}
                <li className="flex justify-between gap-3 font-medium">
                  <span>{t('payment.total')}</span>
                  <span className="tabular">{fmt(total.amount)}</span>
                </li>
              </ul>
            )}
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">{t('payment.method')}</legend>
            <div className="grid grid-cols-2 gap-2">
              {methods.map(({ method: m, icon }) => (
                <PaymentMethodButton
                  key={m}
                  icon={icon}
                  label={t(`payment.${m}`)}
                  selected={method === m}
                  disabled={m === 'CREDIT' && !cart.customer}
                  hint={m === 'CREDIT' && !cart.customer ? t('payment.creditHint') : undefined}
                  onClick={() => setMethod(m)}
                />
              ))}
            </div>
          </fieldset>
          {method === 'CARD' && (
            <>
              <p className="flex items-center gap-2 rounded-lg border border-dashed p-3 text-sm">
                <NfcIcon className="size-5 text-primary" aria-hidden /> {t('payment.cardSteps')}
              </p>
              <div className="space-y-1.5">
                <label htmlFor={cardReferenceId} className="text-sm font-medium">
                  {t('payment.cardReference')}
                </label>
                <Input
                  id={cardReferenceId}
                  value={reference}
                  maxLength={40}
                  onChange={(e) => setReference(e.target.value)}
                />
              </div>
            </>
          )}
          {method === 'BANK_TRANSFER' && (
            <div className="space-y-1.5">
              <label htmlFor={referenceId} className="text-sm font-medium">
                {t('payment.reference')}
              </label>
              <Input
                id={referenceId}
                value={reference}
                maxLength={40}
                onChange={(e) => setReference(e.target.value)}
                placeholder={t('payment.referencePlaceholder')}
              />
            </div>
          )}
          {method === 'CREDIT' && cart.customer && (
            <p className="rounded-lg bg-status-warning/10 p-3 text-sm">
              {t('payment.creditNote', {
                amount: fmt(split ? plan.amount : due),
                name: cart.customer.name,
              })}
            </p>
          )}
          {method === 'CASH' && (
            <div
              aria-live="polite"
              className={
                change >= 0 && tenderedAmount > 0
                  ? 'rounded-xl bg-status-success/10 px-4 py-3'
                  : 'rounded-xl bg-muted/40 px-4 py-3'
              }
            >
              {tenderedAmount > 0 && change < 0 ? (
                split ? (
                  // A-417: less cash than is owed is a part payment; the rest by the next tender.
                  <p className="font-semibold">
                    {t('payment.leftAfter', { amount: fmt(-change) })}
                  </p>
                ) : (
                  <p className="font-semibold text-destructive">
                    {t('payment.short', { amount: fmt(-change) })}
                  </p>
                )
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">{t('payment.change')}</p>
                  <p className="text-3xl font-bold tabular">{fmt(Math.max(change, 0))}</p>
                </>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        {split && method !== 'CASH' && (
          <div className="space-y-2">
            <NumericKeypad
              value={partEntry}
              onChange={setPartEntry}
              mode="decimal"
              maxLength={9}
              label={t('payment.partAmount')}
              display={fmt(partEntry ? partAmount : due)}
            />
            {partAmount > due && (
              <p role="alert" className="text-sm text-destructive">
                {t('payment.overDue', { amount: fmt(due) })}
              </p>
            )}
          </div>
        )}
        {method === 'CASH' && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <FilterChip
                active={tenderedAmount === due}
                onClick={() => setTendered(String(due / 100))}
              >
                {t('payment.exact')}
              </FilterChip>
              {cashPresets(due).map((v) => (
                <FilterChip
                  key={v}
                  active={tenderedAmount === v}
                  onClick={() => setTendered(String(v / 100))}
                >
                  {fmt(v)}
                </FilterChip>
              ))}
            </div>
            <NumericKeypad
              value={tendered}
              onChange={setTendered}
              mode="decimal"
              maxLength={9}
              label={t('payment.tendered')}
              display={fmt(tenderedAmount)}
            />
          </div>
        )}
      </div>
    </ResponsiveDialog>
  );
}
