import type { Kot } from '@rbp/types';
import { cn, formatDateTime } from '@rbp/utils';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { kotHeadline } from '../lib/kot';

/**
 * KOT-004 kitchen ticket: the preview on screen, and (`print`) what goes on the 80mm paper —
 * pure black, larger text, so it reads from across the kitchen.
 */
export function KotTicket({
  kot,
  print = false,
  copy = false,
  customer,
}: {
  kot: Kot;
  print?: boolean;
  /** Printed before: the kitchen must not cook it again. */
  copy?: boolean;
  /** Who it's for (phone order label, or the order's customer as "name · phone"). */
  customer?: string | null;
}) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  return (
    <div
      className={cn(
        'mx-auto w-full space-y-2 bg-white font-receipt text-black',
        print
          ? 'px-[2mm] pt-0 pb-[3mm] text-[15px] font-semibold'
          : 'max-w-72 rounded-md border p-4 text-sm shadow-inner',
      )}
    >
      <p className="text-center font-bold">{kot.stationName.toUpperCase()}</p>
      {kot.kind === 'CANCEL' && (
        <p className="border-2 border-black text-center text-lg font-bold">
          *** {t('kot.cancelTicket').toUpperCase()} ***
        </p>
      )}
      {copy && (
        <p className="border-2 border-black text-center text-lg font-bold">
          *** {t('kot.copy').toUpperCase()} ***
        </p>
      )}
      <p className="text-center text-lg font-bold">{kotHeadline(kot, t).toUpperCase()}</p>
      {customer && (
        <p className={cn('text-center font-bold', print && 'text-lg')}>
          {t('kot.customer', { customer })}
        </p>
      )}
      {/* One per line: side by side the two long numbers ran together on 58 mm paper. */}
      <div className="border-b border-dashed border-black pb-1">
        <p>{t('kot.ticketNo', { number: kot.number })}</p>
        {/* The order's bill number in bold: what the counter matches the food to (A-382). */}
        <p className="font-bold">{t('kot.billNo', { number: kot.orderNumber })}</p>
      </div>
      {/* A-407: items to pack for a dine-in table come last, under a PARCEL band. */}
      {[kot.items.filter((i) => !i.parcel), kot.items.filter((i) => i.parcel)].map(
        (items, parcel) =>
          items.length > 0 && (
            <div key={parcel} className="space-y-1">
              {parcel === 1 && (
                <p className="border-2 border-black text-center text-lg font-bold tracking-[0.2em]">
                  {t('kot.parcel').toUpperCase()}
                </p>
              )}
              <ul className="space-y-1">
                {items.map((i) => (
                  <li key={i.lineId}>
                    {/* Bold at the ticket's body size, so long orders fit on the paper. */}
                    <span className="font-bold">
                      {i.quantity} x {i.name}
                    </span>
                    {i.note && <span className="block pl-4">&gt; {i.note}</span>}
                    {i.disposition && (
                      <span className="block pl-4">[{t(`disposition.${i.disposition}`)}]</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ),
      )}
      <p className="border-t border-dashed border-black pt-1 text-xs">
        {formatDateTime(kot.createdAt, { locale })} · {kot.createdBy}
      </p>
    </div>
  );
}
