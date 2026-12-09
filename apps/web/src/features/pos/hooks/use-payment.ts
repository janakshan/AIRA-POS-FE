import { isApiError } from '@rbp/api-client';
import type { Order, PaymentMethod } from '@rbp/types';
import { toast } from '@rbp/ui';
import { formatMoney, parseMoney } from '@rbp/utils';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useErrorMessage } from '@/components/use-error-message';
import { useDisplayStore } from '@/features/customer-display/store/display-store';
import { useOrder, usePayOrder } from '../api/orders';
import { usePaymentMethods } from '../api/queries';
import { amountPaid, changeGiven, equalShare, planTender, saleTenders } from '../lib/split-payment';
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
 *
 * A-417 split payment: with Split on (or once part of the bill is paid) each tender is taken on
 * its own (`POST /orders/{id}/payments`, the server keeps part payments): cash less than what is
 * owed, or a card / transfer / credit amount less than it, leaves the rest to pay with the next
 * tender. Change comes only from cash. The bill is done when the payments reach its total.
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
  /** A-417: a card / transfer / credit tender for part of the bill (empty = all that is owed). */
  const [partEntry, setPartEntry] = useState('');
  const [reference, setReference] = useState('');
  const [split, setSplit] = useState(false);
  /** Shared in equal parts by this many people (null = amounts as typed). */
  const [shares, setShares] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setMethod('CASH');
      setTendered('');
      setPartEntry('');
      setReference('');
      setSplit(false);
      setShares(null);
      setError(null);
    }
  }

  // What the saved order has been paid so far (a part payment, A-417), from the cached order
  // that each payment's answer updates.
  const saved = useOrder(open ? cart.order?.id : null).data;
  const current = saved && saved.id === cart.order?.id && saved.status === 'OPEN' ? saved : null;
  const paidSoFar = amountPaid(current);
  const tenders = saleTenders(current);

  const total = cart.totals?.total ?? { amount: 0, currency: 'LKR' as const };
  const due = Math.max(total.amount - paidSoFar, 0);
  const splitOn = split || paidSoFar > 0;
  const fmt = (amount: number) => formatMoney({ amount, currency: total.currency }, locale);
  const parse = (entry: string) => {
    try {
      return entry ? parseMoney(entry, total.currency).amount : 0;
    } catch {
      return 0;
    }
  };
  /** Puts an amount in both entries (cash handed over, or the card / transfer part). */
  const fill = (amount: number) => {
    const text = String(amount / 100);
    setTendered(text);
    setPartEntry(text);
  };
  /** Equal parts: who pays next, and how much. */
  const person = shares ? Math.min(tenders.length + 1, shares) : null;
  const share = shares ? equalShare(due, shares, tenders.length) : null;
  const shareBy = (n: number | null) => {
    setShares(n);
    if (n) {
      setSplit(true);
      fill(equalShare(due, n, tenders.length));
    } else {
      setTendered('');
      setPartEntry('');
    }
  };
  const tenderedAmount = parse(tendered);
  const partAmount = parse(partEntry);
  const change = tenderedAmount - due;
  const plan = planTender(method, due, method === 'CASH' ? tenderedAmount : partAmount);
  const canPay =
    due > 0 &&
    (splitOn ? plan.valid : method !== 'CASH' || change >= 0) &&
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
      // What is still owed after any part payments (A-417).
      total: show(due),
      ...(cash ? { tendered: show(tenderedAmount) } : {}),
      ...(cash && change >= 0 ? { change: show(change) } : {}),
    });
  }, [open, method, due, total.currency, locale, tenderedAmount, change, setDisplayPayment]);
  useEffect(() => {
    if (open) return () => setDisplayPayment(null);
  }, [open, setDisplayPayment]);

  const paid = (order: Order) => {
    // Change comes only from cash, whichever tender it was (A-417).
    const changeBack = changeGiven(order);
    showThanks({
      total: formatMoney(order.totals.total, locale),
      ...(changeBack > 0
        ? {
            change: formatMoney(
              { amount: changeBack, currency: order.totals.total.currency },
              locale,
            ),
          }
        : {}),
      orderNumber: order.number,
    });
    onPaid(order);
  };

  /** A-417: a tender that left part of the bill to pay. The dialog stays for the next one. */
  const partPaid = (order: Order) => {
    const taken = saleTenders(order).at(-1);
    const left = Math.max(order.totals.total.amount - amountPaid(order), 0);
    toast.success(
      t('payment.partTaken', {
        amount: taken ? fmt(taken.amount.amount) : '',
        method: taken ? t(`payment.${taken.method}`) : '',
        left: fmt(left),
      }),
    );
    setSplit(true);
    setReference('');
    if (shares) {
      // Equal parts: the next person's share is ready.
      fill(equalShare(left, shares, saleTenders(order).length));
    } else {
      setTendered('');
      setPartEntry('');
    }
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
    // A card / transfer / credit tender for less than what is owed (A-417). Cash sends what was
    // handed over: the server keeps at most what is owed and the rest is change.
    const partOf =
      splitOn && payMethod !== 'CASH' && plan.part
        ? { amount: { amount: plan.amount, currency: total.currency } }
        : {};
    let order: Order;
    try {
      order = await sale.saveOrder('OPEN');
    } catch (e) {
      submitting.current = false;
      // Kept in the dialog too: a toast alone goes before the cashier reads why (OFFLINE-09).
      setError(errorMessage(e));
      toast.error(errorMessage(e));
      return;
    }
    pay.mutate(
      {
        id: order.id,
        body: {
          method: payMethod,
          ...partOf,
          ...(payMethod === 'CASH'
            ? { tendered: { amount: cashAmount, currency: total.currency } }
            : {}),
          // Transfer: required. Card: optional (the terminal slip's number, D13).
          ...((payMethod === 'BANK_TRANSFER' || payMethod === 'CARD') && reference.trim()
            ? { reference: reference.trim() }
            : {}),
        },
      },
      {
        onSettled: () => {
          submitting.current = false;
        },
        onSuccess: (order) => (order.status === 'PAID' ? paid(order) : partPaid(order)),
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
    // A-417 split payment
    split: splitOn,
    setSplit,
    /** Paid so far on this bill, and what is still owed. */
    paidSoFar,
    due,
    /** The tenders already taken. */
    tenders,
    partEntry,
    setPartEntry,
    partAmount,
    /** What the current tender would keep against the bill. */
    plan,
    /** Equal parts: how many share the bill, who is next and their share. */
    shares,
    shareBy,
    person,
    share,
  };
}
