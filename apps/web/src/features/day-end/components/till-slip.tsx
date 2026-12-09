import type { CashShift, DayEnd, Money, TillFigures, XReport } from '@rbp/types';
import { cn, formatAmount, formatDateTime } from '@rbp/utils';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useMe } from '@/features/auth/api/queries';

/**
 * POS-013 X report and POS-014 day-end (Z) report on 80 mm paper, laid out like the receipt
 * (ReceiptView): the same frame, the same print rules (styles.css `[data-print-root='receipt']`).
 * `print` is the copy the printer gets.
 */
function SlipFrame({
  label,
  print,
  children,
}: {
  label: string;
  print: boolean;
  children: ReactNode;
}) {
  return (
    <article
      aria-label={label}
      className={cn(
        'relative mx-auto w-full overflow-hidden bg-white font-receipt leading-snug text-neutral-900',
        print
          ? // 203 dpi thermal: below ~12px, regular-weight strokes break into dots.
            'px-[2mm] pt-0 pb-[3mm] text-[13px] font-semibold'
          : 'max-w-[22rem] rounded-md border px-5 py-6 text-[13px] shadow-sm',
      )}
    >
      {children}
    </article>
  );
}

const Rule = () => <hr className="my-2 border-dashed border-neutral-900" />;

function Line({ label, value, strong }: { label: ReactNode; value: string; strong?: boolean }) {
  return (
    <div className={cn('flex justify-between gap-2', strong && 'font-bold')}>
      <dt>{label}</dt>
      <dd className="text-right tabular">{value}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-0.5 font-bold uppercase">{title}</h3>
      <dl>{children}</dl>
    </section>
  );
}

function useSlipFormat() {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  return {
    t,
    locale,
    n: (v: Money) => formatAmount(v, locale),
    at: (iso: string) => formatDateTime(iso, { locale }),
    method: (m: string) => t(`payment.${m}`, { defaultValue: m }),
  };
}

function Header({ title, lines }: { title: string; lines: [string, string][] }) {
  const { data: me } = useMe();
  return (
    <header className="text-center">
      <p className="text-lg font-bold">{me?.tenant.name}</p>
      <p className="my-1 font-bold tracking-wide">*** {title} ***</p>
      <dl className="text-left text-xs">
        {lines.map(([label, value]) => (
          <Line key={label} label={label} value={value} />
        ))}
      </dl>
    </header>
  );
}

/** The blocks an X report and a day-end share. */
function Figures({ figures: f }: { figures: TillFigures }) {
  const { t, n, method } = useSlipFormat();
  const countAmount = (count: number, amount: Money) =>
    t('tillReport.countAmount', { count, amount: n(amount) });
  return (
    <div className="space-y-2">
      <Section title={t('tillReport.sales.title')}>
        <Line label={t('tillReport.sales.count')} value={String(f.sales.count)} />
        <Line label={t('tillReport.sales.gross')} value={n(f.sales.gross)} />
        <Line label={t('tillReport.sales.discounts')} value={`− ${n(f.sales.discounts)}`} />
        <Line label={t('tillReport.sales.serviceCharge')} value={n(f.sales.serviceCharge)} />
        <Line label={t('tillReport.sales.charges')} value={n(f.sales.charges)} />
        <Line label={t('tillReport.sales.tax')} value={n(f.sales.tax)} />
        <Line label={t('tillReport.sales.net')} value={n(f.sales.net)} strong />
      </Section>
      <Rule />
      <Section title={t('tillReport.payments')}>
        {f.byMethod.map((p) => (
          <Line key={p.method} label={method(p.method)} value={countAmount(p.count, p.amount)} />
        ))}
      </Section>
      <Rule />
      <dl>
        <Line
          label={t('tillReport.refunds')}
          value={countAmount(f.refunds.count, f.refunds.amount)}
        />
        {f.refunds.byMethod.map((p) => (
          <Line key={p.method} label={`  ${method(p.method)}`} value={n(p.amount)} />
        ))}
        <Line label={t('tillReport.voids')} value={countAmount(f.voids.count, f.voids.amount)} />
        <Line label={t('tillReport.cancelled')} value={String(f.cancelled.count)} />
        <Line
          label={t('tillReport.customerPayments')}
          value={countAmount(f.customerPayments.count, f.customerPayments.amount)}
        />
      </dl>
      <Rule />
      <Section title={t('tillReport.cash.title')}>
        <Line label={t('tillReport.cash.openingFloat')} value={n(f.cash.openingFloat)} />
        <Line label={t('tillReport.cash.cashSales')} value={`+ ${n(f.cash.cashSales)}`} />
        <Line label={t('tillReport.cash.cashRefunds')} value={`− ${n(f.cash.cashRefunds)}`} />
        <Line label={t('tillReport.cash.cashIn')} value={`+ ${n(f.cash.cashIn)}`} />
        <Line label={t('tillReport.cash.cashOut')} value={`− ${n(f.cash.cashOut)}`} />
        {f.cash.cashOnAccount.amount > 0 && (
          <Line label={t('tillReport.cash.cashOnAccount')} value={`+ ${n(f.cash.cashOnAccount)}`} />
        )}
        <Line label={t('tillReport.cash.expected')} value={n(f.cash.expected)} strong />
      </Section>
    </div>
  );
}

/** POS-013: a till's shift so far (or at its close). */
export function XReportSlip({ report, print = false }: { report: XReport; print?: boolean }) {
  const { t, n, at } = useSlipFormat();
  const s = report.shift;
  return (
    <SlipFrame label={t('tillReport.x.titleOf', { number: s.number })} print={print}>
      <Header
        title={t('tillReport.x.slipTitle')}
        lines={[
          [
            t('tillReport.fields.till'),
            s.tillCode ? `${s.deviceName} (${s.tillCode})` : s.deviceName,
          ],
          [t('tillReport.fields.shift'), s.number],
          [t('tillReport.fields.openedBy'), s.openedBy],
          [t('tillReport.fields.openedAt'), at(s.openedAt)],
          ...(s.closedAt
            ? [[t('tillReport.fields.closedAt'), at(s.closedAt)] as [string, string]]
            : []),
          [t('tillReport.fields.printedAt'), at(report.generatedAt)],
        ]}
      />
      <p className="my-1 text-center text-xs font-bold">
        {t(s.status === 'OPEN' ? 'tillReport.x.notFinal' : 'tillReport.x.final')}
      </p>
      <Rule />
      <Figures figures={report} />
      {report.openOrders.count > 0 && (
        <>
          <Rule />
          <dl>
            <Line
              label={t('tillReport.x.openOrders')}
              value={t('tillReport.countAmount', {
                count: report.openOrders.count,
                amount: n(report.openOrders.amount),
              })}
            />
          </dl>
        </>
      )}
    </SlipFrame>
  );
}

/**
 * D7 (FRONTEND_TICKET_OFFLINE_06): a shift closed while the till is offline. The till's own
 * figures, marked not yet uploaded; the day-end has the final ones once every till has uploaded.
 */
export function ProvisionalCloseSlip({
  shift: s,
  print = false,
}: {
  shift: CashShift;
  print?: boolean;
}) {
  const { t, n, at } = useSlipFormat();
  const signed = (v: Money) => `${v.amount > 0 ? '+' : ''}${n(v)}`;
  return (
    <SlipFrame label={t('tillReport.close.titleOf', { number: s.number })} print={print}>
      <Header
        title={t('tillReport.close.slipTitle')}
        lines={[
          [t('tillReport.fields.till'), s.deviceName],
          [t('tillReport.fields.shift'), s.number],
          [t('tillReport.fields.openedBy'), s.openedBy.name],
          [t('tillReport.fields.openedAt'), at(s.openedAt)],
          ...(s.closedBy
            ? [[t('tillReport.close.closedBy'), s.closedBy.name] as [string, string]]
            : []),
          ...(s.closedAt
            ? [[t('tillReport.fields.closedAt'), at(s.closedAt)] as [string, string]]
            : []),
        ]}
      />
      <p className="my-1 text-center text-xs font-bold">{t('tillReport.close.notUploaded')}</p>
      <Rule />
      <Section title={t('tillReport.close.cash')}>
        <Line label={t('tillReport.x.offlineFloat')} value={n(s.openingFloat)} />
        <Line label={t('tillReport.x.offlineCashSales')} value={`+${n(s.cashSales)}`} />
        <Line label={t('tillReport.x.offlineCashRefunds')} value={`-${n(s.cashRefunds)}`} />
        {s.events.map((e) => (
          <Line
            key={e.id}
            label={t(e.type === 'CASH_IN' ? 'tillReport.close.cashIn' : 'tillReport.close.cashOut')}
            value={`${e.type === 'CASH_IN' ? '+' : '-'}${n(e.amount)}`}
          />
        ))}
        <Line label={t('tillReport.x.offlineExpected')} value={n(s.expectedCash)} strong />
        {s.countedCash && (
          <Line label={t('tillReport.close.counted')} value={n(s.countedCash)} strong />
        )}
        {s.variance && <Line label={t('tillReport.close.variance')} value={signed(s.variance)} />}
      </Section>
    </SlipFrame>
  );
}

/** POS-014: the location's day (Z report). */
export function ZReportSlip({
  dayEnd,
  locationName,
  print = false,
}: {
  dayEnd: DayEnd;
  locationName: string;
  print?: boolean;
}) {
  const { t, n, at } = useSlipFormat();
  return (
    <SlipFrame label={`${t('tillReport.z.slipTitle')} · ${dayEnd.businessDate}`} print={print}>
      <Header
        title={t('tillReport.z.slipTitle')}
        lines={[
          [t('tillReport.fields.location'), locationName],
          [t('tillReport.fields.date'), dayEnd.businessDate],
          ...(dayEnd.closedAt
            ? [[t('tillReport.fields.closedAt'), at(dayEnd.closedAt)] as [string, string]]
            : []),
        ]}
      />
      <p className="my-1 text-center text-xs font-bold">
        {dayEnd.status === 'PENDING'
          ? t('tillReport.z.pendingSlip')
          : t(`tillReport.dayEnd.status.${dayEnd.status}`)}
      </p>
      {dayEnd.forced && (
        <p className="text-center text-xs">
          {t('tillReport.dayEnd.forcedBy', {
            name: dayEnd.forced.approvedBy,
            reason: [dayEnd.forced.reasonLabel ?? dayEnd.forced.reasonCode, dayEnd.forced.comment]
              .filter(Boolean)
              .join(' · '),
          })}
        </p>
      )}
      <Rule />
      <Figures figures={dayEnd.totals} />
      {dayEnd.shifts.length > 0 && (
        <>
          <Rule />
          <Section title={t('tillReport.dayEnd.shifts')}>
            {dayEnd.shifts.map((s) => (
              <div key={s.id} className="mb-1">
                <p>
                  {s.number} · {s.deviceName}
                </p>
                <Line label={t('tillReport.dayEnd.expected')} value={n(s.expected)} />
                {s.counted && <Line label={t('tillReport.dayEnd.counted')} value={n(s.counted)} />}
                {s.variance && (
                  <Line label={t('tillReport.dayEnd.variance')} value={n(s.variance)} />
                )}
              </div>
            ))}
          </Section>
        </>
      )}
      {dayEnd.lateRecords > 0 && (
        <p className="mt-2 text-center text-xs">
          {t('tillReport.dayEnd.lateRecords', { count: dayEnd.lateRecords })}
        </p>
      )}
    </SlipFrame>
  );
}
