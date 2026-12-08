import { isApiError } from '@rbp/api-client';
import type { Order, PaymentMethod } from '@rbp/types';
import { toast } from '@rbp/ui';
import { formatMoney, parseMoney } from '@rbp/utils';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useErrorMessage } from '@/components/use-error-message';
import { useDisplayStore } from '@/features/customer-display/store/display-store';
import { usePayOrder } from '../api/orders';
import { usePaymentMethods } from '../api/queries';
import type { CartView } from './use-cart';
import type { useSaleActions } from './use-sale-actions';

export const PAYMENT_METHODS: PaymentMethod[] = ['CASH', 'CARD', 'BANK_TRANSFER', 'CREDIT'];

/** Cash quick amounts: the next round 100, 500, 1000, 5000 above the total (minor units). */
export function cashPresets(total: number, count = 3): number[] {
  const up = (step: number) => Math.ceil(total / step) * step;
  return [...new Set([up(10_000), up(50_000), up(100_000), up(500_000)])]
    .filter((v) => v > total)
    .slice(0, count);
}

/**
 * POS-008 payment state and rules (REQ-896…903), shared by the Modern dialog and the Classic
 * cash screen: method, tendered cash, change, and save-then-pay so a failed payment can be
 * retried on the same order.
 */
export function usePayment({
  open,
  cart,
  sale,
  onPaid,
}: {
  open: boolean;
  cart: CartView;
  sale: ReturnType<typeof useSaleActions>;
  onPaid: (order: Order) => void;
}) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const errorMessage = useErrorMessage();
  const pay = usePayOrder();
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  // SET-006: only what the business accepts (cash is always on, so it stays the default).
  const accepted = usePaymentMethods().data;
  const methods = PAYMENT_METHODS.filter(
    (m) => !accepted || accepted.some((a) => a.method === m && a.enabled),
  );
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setMethod('CASH');
      setTendered('');
      setReference('');
      setError(null);
    }
  }

  const total = cart.totals?.total ?? { amount: 0, currency: 'LKR' as const };
  const fmt = (amount: number) => formatMoney({ amount, currency: total.currency }, locale);
  const tenderedAmount = (() => {
    try {
      return tendered ? parseMoney(tendered, total.currency).amount : 0;
    } catch {
      return 0;
    }
  })();
  const change = tenderedAmount - total.amount;
  const canPay =
    total.amount > 0 &&
    (method !== 'CASH' || change >= 0) &&
    (method !== 'BANK_TRANSFER' || reference.trim().length > 0) &&
    (method !== 'CREDIT' || !!cart.customer);
  const busy = sale.saving || pay.isPending;

  // Customer display: amount due, cash handed over and change, live while paying.
  const setDisplayPayment = useDisplayStore((s) => s.setPayment);
  const showThanks = useDisplayStore((s) => s.showThanks);
  useEffect(() => {
    if (!open) return;
    const show = (amount: number) => formatMoney({ amount, currency: total.currency }, locale);
    const cash = method === 'CASH' && tenderedAmount > 0;
    setDisplayPayment({
      method,
      total: show(total.amount),
      ...(cash ? { tendered: show(tenderedAmount) } : {}),
      ...(cash && change >= 0 ? { change: show(change) } : {}),
    });
  }, [
    open,
    method,
    total.amount,
    total.currency,
    locale,
    tenderedAmount,
    change,
    setDisplayPayment,
  ]);
  useEffect(() => {
    if (open) return () => setDisplayPayment(null);
  }, [open, setDisplayPayment]);

  const paid = (order: Order) => {
    const payment = order.payments.filter((p) => p.kind === 'SALE').at(-1);
    showThanks({
      total: formatMoney(order.totals.total, locale),
      ...(payment?.change && payment.change.amount > 0
        ? { change: formatMoney(payment.change, locale) }
        : {}),
      orderNumber: order.number,
    });
    onPaid(order);
  };

  // Set synchronously, before any await: `busy` only disables the buttons after a render, so
  // a second tap in the same frame would otherwise pay twice (perf audit #5).
  const submitting = useRef(false);
  /** Pay with the current entry; `cash` pays that amount straight away (Classic quick cash). */
  const confirm = async (cash?: number) => {
    if (submitting.current) return;
    submitting.current = true;
    setError(null);
    const payMethod = cash === undefined ? method : 'CASH';
    const cashAmount = cash ?? tenderedAmount;
    let order: Order;
    try {
      order = await sale.saveOrder('OPEN');
    } catch (e) {
      submitting.current = false;
      toast.error(errorMessage(e));
      return;
    }
    pay.mutate(
      {
        id: order.id,
        body: {
          method: payMethod,
          ...(payMethod === 'CASH'
            ? { tendered: { amount: cashAmount, currency: total.currency } }
            : {}),
          ...(payMethod === 'BANK_TRANSFER' ? { reference: reference.trim() } : {}),
        },
      },
      {
        onSettled: () => {
          submitting.current = false;
        },
        onSuccess: paid,
        // The order stays OPEN and linked to the draft; paying again reuses it.
        onError: (e) =>
          setError(
            // Paid on another till: nothing to try again.
            isApiError(e) && e.details?.reason === 'ALREADY_PAID'
              ? errorMessage(e)
              : `${errorMessage(e)} ${t('payment.failed', { number: order.number })}`,
          ),
      },
    );
  };

  return {
    method,
    setMethod,
    methods,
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
  };
}
