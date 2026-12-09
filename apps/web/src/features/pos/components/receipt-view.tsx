import type { Money, Receipt } from '@rbp/types';
import { cn, formatAmount, formatDateTime, formatPhone } from '@rbp/utils';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';

/**
 * 80mm thermal-paper receipt (POS-009), laid out like the old Venmean bill the staff know:
 * numbered items ("1. Name" / "qty × price  total"), then Gross Amount / Discounts / Rounding Off /
 * Net Amount and CASH / BALANCE, amounts without a currency code ("Rs." once, on the Net Amount).
 * A table's unpaid bill (copy BILL) is the old "Short Receipt": numbered items and SUB TOTAL.
 * Also what `window.print()` prints (`print`).
 */
export function ReceiptView({ receipt, print = false }: { receipt: Receipt; print?: boolean }) {
  const { i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const n = (v: Money) => formatAmount(v, locale);
  return (
    <article
      aria-label={receipt.number}
      className={cn(
        'relative mx-auto w-full overflow-hidden bg-white font-receipt leading-snug text-neutral-900',
        print
          ? // 203 dpi thermal: below ~12px, regular-weight strokes break into dots.
            'px-[2mm] pt-0 pb-[3mm] text-[13px] font-semibold'
          : 'max-w-[22rem] rounded-md border px-5 py-6 text-[13px] shadow-sm',
      )}
    >
      {receipt.copy === 'BILL' ? (
        <ShortBill receipt={receipt} n={n} locale={locale} />
      ) : (
        <SaleBill receipt={receipt} n={n} locale={locale} print={print} />
      )}
    </article>
  );
}

type Fmt = (v: Money) => string;

const Rule = ({ dashed = false }: { dashed?: boolean }) => (
  <hr className={cn('my-2 border-neutral-900', dashed && 'border-dashed')} />
);

/** "Label : value", right-aligned like the old bill. */
function Line({ label, value, strong }: { label: ReactNode; value: string; strong?: boolean }) {
  return (
    <div className={cn('flex justify-end gap-2', strong && 'text-base font-bold')}>
      <dt className="text-right">{label} :</dt>
      <dd className="min-w-[6.5em] text-right tabular">{value}</dd>
    </div>
  );
}

function Header({ receipt }: { receipt: Receipt }) {
  const { t } = useTranslation('pos');
  return (
    <header className="text-center">
      <p className="text-lg font-bold">{receipt.business.name}</p>
      {receipt.business.tagline && <p>{receipt.business.tagline}</p>}
      {receipt.location.showName && <p>{receipt.location.name}</p>}
      {/* One printed line per line typed in the location's address (A-319). */}
      {receipt.location.address && (
        <p className="text-xs whitespace-pre-line">{receipt.location.address}</p>
      )}
      {receipt.business.phone && (
        <p className="text-xs">{t('receipt.phone', { phone: receipt.business.phone })}</p>
      )}
      {receipt.business.taxRegNo && (
        <p className="text-xs">{t('receipt.taxRegNo', { number: receipt.business.taxRegNo })}</p>
      )}
    </header>
  );
}

/** Numbered items, as on the old short receipt: "1. Name", then "qty × price   total". */
function Items({ receipt, n }: { receipt: Receipt; n: Fmt }) {
  const { t } = useTranslation('pos');
  // A-407: takeaway items on a table's bill come last, under "Parcel".
  const lines = [
    ...receipt.lines.filter((l) => !l.parcel),
    ...receipt.lines.filter((l) => l.parcel),
  ];
  const firstParcel = lines.findIndex((l) => l.parcel);
  const mixed = firstParcel >= 0;
  return (
    <ol className="space-y-1">
      {lines.map((l, i) => (
        <li key={i}>
          {mixed && i === firstParcel && (
            <span className="mt-1.5 block font-bold">-- {t('receipt.parcel')} --</span>
          )}
          <span>
            {i + 1}. {l.name}
          </span>
          <span className="flex justify-between gap-2 pl-[2ch]">
            <span className="tabular">
              {l.quantity} × {n(l.unitPrice)}
            </span>
            <span className="tabular">{n(l.total)}</span>
          </span>
          {l.note && <span className="block pl-[2ch] italic">{l.note}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Old "Short Recipt": the table checks it before paying. No payments, no tax lines. */
function ShortBill({ receipt, n, locale }: { receipt: Receipt; n: Fmt; locale: string }) {
  const { t } = useTranslation('pos');
  return (
    <>
      <p className="text-center text-lg font-bold">{receipt.business.name}</p>
      <p className="my-1 text-center font-bold tracking-wide">*** {t('receipt.shortBill')} ***</p>
      <div className="flex flex-wrap justify-between gap-x-2 text-xs">
        <span className="font-bold">
          {receipt.table
            ? t('receipt.tableName', { table: receipt.table })
            : t(`orderType.${receipt.orderType}`)}
        </span>
        <span className="whitespace-nowrap">{formatDateTime(receipt.at, { locale })}</span>
      </div>
      {/* The order's number, as on its KOT ("Bill: MAIN-000082"), on its own line (A-380). */}
      <p className="text-sm font-bold">{t('kot.billNo', { number: receipt.number })}</p>
      <Rule dashed />
      <Items receipt={receipt} n={n} />
      <Rule dashed />
      <dl>
        <Line
          label={t('receipt.subTotal')}
          value={`${t('receipt.currency')} ${n(receipt.total)}`}
          strong
        />
      </dl>
    </>
  );
}

function SaleBill({
  receipt,
  n,
  locale,
  print,
}: {
  receipt: Receipt;
  n: Fmt;
  locale: string;
  print: boolean;
}) {
  const { t } = useTranslation('pos');
  const pct = (bps = 0) => `${bps / 100}%`;
  const signed = (r: Receipt['rows'][number]) => (r.kind === 'discount' ? -1 : 1) * r.amount.amount;

  // VAT on INCLUSIVE prices is already in the total (the row is for information); what is left
  // between the rows and the total is rounding.
  const base = receipt.rows.filter((r) => r.code !== 'TAX').reduce((s, r) => s + signed(r), 0);
  const tax = receipt.rows.filter((r) => r.code === 'TAX').reduce((s, r) => s + signed(r), 0);
  const total = receipt.total.amount;
  const taxIncluded = Math.abs(total - base) < Math.abs(total - (base + tax));
  // A refund slip has no total rows: nothing to round (it printed the refund as "Rounding Off").
  const rounding = receipt.rows.length ? total - (taxIncluded ? base : base + tax) : 0;
  const money = (amount: number): Money => ({ amount, currency: receipt.total.currency });

  const rowLabel = (r: Receipt['rows'][number]) => {
    switch (r.code) {
      case 'SUBTOTAL':
        return t('receipt.grossAmount');
      case 'ITEM_DISCOUNTS':
        return t('receipt.discounts');
      case 'SERVICE':
        return t('serviceCharge', { rate: pct(r.rateBps) });
      case 'TAX':
        return t(taxIncluded ? 'taxIncluded' : 'tax', { label: r.label, rate: pct(r.rateBps) });
      default:
        return r.label;
    }
  };
  const paymentLabel = (p: Receipt['payments'][number]) => {
    if (!p.method) return p.label;
    const method = t(`payment.${p.method}`);
    if (p.refund) return t('receipt.refundVia', { method });
    return p.method === 'CASH' ? t('receipt.cash') : method;
  };
  const paidCash = receipt.payments.some((p) => p.method === 'CASH' && !p.refund);

  // A paid sale says PAID and how it was paid (A-394), also on a reprint: "PAID · CASH",
  // "PAID · CASH + CARD". Anything on credit isn't paid yet: "CREDIT SALE", "CASH + CREDIT SALE".
  // A return receipt and a table's unpaid bill get no PAID stamp.
  const methods = [
    ...new Set(receipt.payments.flatMap((p) => (p.method && !p.refund ? [p.method] : []))),
  ];
  const methodText = methods.map((m) => t(`payment.${m}`).toLocaleUpperCase(locale)).join(' + ');
  const paidStamp =
    receipt.kind !== 'SALE' || receipt.status !== 'PAID'
      ? null
      : methods.includes('CREDIT')
        ? methodText
        : [t('receipt.paidStamp'), methodText].filter(Boolean).join(' · ');
  const reprint = receipt.copy === 'REPRINT' ? t('receipt.reprint') : null;
  // One line each; a reprint of a paid sale is two lines, so the band fits 80mm paper.
  const stamp =
    receipt.status === 'VOIDED'
      ? [t('receipt.void')]
      : receipt.status === 'CANCELLED'
        ? [t('receipt.cancelled')]
        : [paidStamp, reprint].filter((s): s is string => !!s);

  return (
    <>
      {stamp.length > 0 && print && (
        // Thermal printers have no grey: on paper the stamp is a solid line, not an overlay.
        <p className="mb-2 border-y-2 border-black py-1 text-center text-base font-black tracking-widest">
          {stamp.map((s) => (
            <span key={s} className="block">
              *** {s} ***
            </span>
          ))}
        </p>
      )}
      {stamp.length > 0 && !print && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 rounded border-4 border-red-500/40 px-3 py-1 text-center font-black tracking-widest text-red-500/40',
            // "PAID · BANK TRANSFER" must still fit the 22rem preview.
            stamp.some((s) => s.length > 12) ? 'text-xl' : 'text-3xl',
          )}
        >
          {stamp.map((s) => (
            <span key={s} className="block whitespace-nowrap">
              {s}
            </span>
          ))}
        </span>
      )}
      <Header receipt={receipt} />
      <Rule />
      <dl className="space-y-0.5 text-xs">
        {/* Bill number on its own line: next to the date it ran off 80mm paper. */}
        <div className="text-sm font-bold">
          {receipt.kind === 'RETURN'
            ? `${t('receipt.refund')} : ${receipt.number}`
            : t('receipt.billNo', { number: receipt.number })}
        </div>
        <div>{formatDateTime(receipt.at, { locale })}</div>
        {receipt.originalNumber && (
          <div>
            {t('receipt.original')} : {receipt.originalNumber}
          </div>
        )}
        {receipt.orderType !== 'RETAIL' && (
          <div className="font-bold">
            {t(`orderType.${receipt.orderType}`)}
            {receipt.table && ` · ${t('receipt.tableName', { table: receipt.table })}`}
          </div>
        )}
        <div>
          {t('receipt.cashier')} : {receipt.cashier}
        </div>
        {receipt.customer && (
          <div>
            {t('receipt.customer')} : {receipt.customer.name}
            {receipt.customer.phone && ` · ${formatPhone(receipt.customer.phone)}`}
          </div>
        )}
      </dl>
      <Rule />
      <Items receipt={receipt} n={n} />
      <Rule />
      <dl className="space-y-0.5">
        {receipt.rows.map((r, i) => (
          <Line
            key={i}
            label={rowLabel(r)}
            value={`${r.kind === 'discount' ? '-' : ''}${n(r.amount)}`}
          />
        ))}
        {rounding !== 0 && <Line label={t('receipt.roundingOff')} value={n(money(rounding))} />}
        <Line
          label={receipt.kind === 'RETURN' ? t('receipt.refund') : t('receipt.netAmount')}
          value={`${t('receipt.currency')} ${n(receipt.total)}`}
          strong
        />
      </dl>
      {(receipt.payments.length > 0 || receipt.change) && (
        <>
          <Rule dashed />
          <dl className="space-y-0.5">
            {receipt.payments.map((p, i) => (
              <Line
                key={i}
                label={
                  <>
                    {paymentLabel(p)}
                    {p.reference && <span className="block text-xs">{p.reference}</span>}
                  </>
                }
                value={n(p.amount)}
              />
            ))}
            {(receipt.change || paidCash) && (
              <Line label={t('receipt.balance')} value={n(receipt.change ?? money(0))} strong />
            )}
          </dl>
        </>
      )}
      {/* A voided sale: what went back, so the paper matches the drawer (BACKEND_TICKET_VOID). */}
      {receipt.returned && receipt.returned.length > 0 && (
        <>
          <Rule dashed />
          <dl className="space-y-0.5">
            {receipt.returned.map((r) => (
              <Line
                key={r.method}
                label={
                  r.method === 'CREDIT'
                    ? t('receipt.voidCredit')
                    : t('receipt.voidReturned', { method: t(`payment.${r.method}`) })
                }
                value={n(r.amount)}
                strong
              />
            ))}
          </dl>
        </>
      )}
      <Rule />
      <p className="text-center text-xs">{receipt.footer}</p>
    </>
  );
}
