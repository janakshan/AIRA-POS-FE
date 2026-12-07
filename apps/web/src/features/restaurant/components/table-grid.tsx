import type { RestaurantTable, TileColourStrength, TileShade } from '@rbp/types';
import { StatusBadge, type StatusTone } from '@rbp/ui';
import { cn, formatElapsed, formatMoney, sumMoney } from '@rbp/utils';
import { ReceiptTextIcon, SendIcon, UsersIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { strengthOf } from '@/features/pos/classic/tile-colors';

const TONE: Record<RestaurantTable['status'], StatusTone> = {
  FREE: 'success',
  OCCUPIED: 'progress',
  BILLING: 'warning',
};

const SURFACE: Record<RestaurantTable['status'], string> = {
  FREE: 'border-status-success/40 bg-status-success/5',
  OCCUPIED: 'border-status-progress/50 bg-status-progress/8',
  BILLING: 'border-status-warning/60 bg-status-warning/10',
};

export interface TableGridProps {
  tables: RestaurantTable[];
  onSelect: (table: RestaurantTable) => void;
  /** The table this terminal is on (highlighted). */
  currentTableId?: string | null;
  /** Tables that can't be picked right now (e.g. occupied while transferring). */
  isDisabled?: (table: RestaurantTable) => boolean;
  /**
   * The till's table picker (A-358): only the table's name and whether it's free, coloured by the
   * Quick Pad tile shade (light / medium / dark), no bill amount, time or cashier.
   */
  simple?: { shade: TileShade; colours?: TileColourStrength };
}

/** Each state's colour for the till's simple tiles: free green, in use purple, bill out amber. */
const STATE_COLOR: Record<RestaurantTable['status'], string> = {
  FREE: 'var(--status-success)',
  OCCUPIED: 'var(--classic-table)',
  BILLING: 'var(--status-warning)',
};

/** A simple tile's colours for the Quick Pad shade: a light or medium tint, or solid and deep. */
function simpleColors(
  shade: TileShade,
  status: RestaurantTable['status'],
  colours: TileColourStrength = 'soft',
) {
  // Bright turns the state colour up, like the item tiles (A-415).
  const color = strengthOf(STATE_COLOR[status], colours);
  if (shade === 'dark') {
    return {
      backgroundColor: `color-mix(in oklab, ${color} 72%, oklch(0.18 0 0))`,
      borderColor: `color-mix(in oklab, ${color} 55%, oklch(0.1 0 0))`,
      color: 'white',
    };
  }
  const tint = shade === 'medium' ? 42 : 20;
  return {
    backgroundColor: `color-mix(in oklab, ${color} ${tint}%, var(--card))`,
    borderColor: `color-mix(in oklab, ${color} ${tint + 35}%, var(--card))`,
  };
}

/**
 * REST-001 floor grid, grouped by area; a shared table shows its bills summed. State (free /
 * occupied / bill printed) is shown by badge + text + colour, never colour alone; each tile is
 * one big touch target.
 */
export function TableGrid({
  tables,
  onSelect,
  currentTableId,
  isDisabled,
  simple,
}: TableGridProps) {
  const { t, i18n } = useTranslation('pos');
  const locale = localeFor(i18n.language);
  const areas = [...new Set(tables.map((tb) => tb.area))];

  return (
    <div className="space-y-5">
      {areas.map((area) => (
        <section key={area} aria-labelledby={`area-${area}`} className="space-y-2">
          <h3 id={`area-${area}`} className="text-sm font-semibold text-muted-foreground">
            {area} ·{' '}
            {t('tables.freeCount', {
              count: tables.filter((tb) => tb.area === area && tb.status === 'FREE').length,
            })}
          </h3>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">
            {tables
              .filter((tb) => tb.area === area)
              .map((tb) => {
                const current = tb.id === currentTableId;
                const unsent = tb.orders.reduce((sum, o) => sum + o.unsent, 0);
                // Oldest first: the table has been in use since its first bill.
                const first = tb.orders[0];
                const total =
                  first &&
                  sumMoney(
                    tb.orders.map((o) => o.total),
                    first.total.currency,
                  );
                return (
                  <li key={tb.id}>
                    <button
                      type="button"
                      data-touch="pos"
                      disabled={isDisabled?.(tb)}
                      onClick={() => onSelect(tb)}
                      aria-current={current || undefined}
                      aria-label={`${t('tables.table', { name: tb.name })} · ${t(`tables.${tb.status}`)}${
                        tb.orders.length > 1
                          ? ` · ${t('tables.billCount', { count: tb.orders.length })}`
                          : ''
                      }${total ? ` · ${formatMoney(total, locale)}` : ''}`}
                      className={cn(
                        'flex h-full w-full rounded-xl border-2 transition-colors',
                        'hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                        'disabled:cursor-not-allowed disabled:opacity-45',
                        simple
                          ? 'min-h-24 flex-col items-center justify-center gap-2 p-2 text-center'
                          : cn('min-h-28 flex-col gap-1.5 p-3 text-left', SURFACE[tb.status]),
                        current && 'border-primary ring-2 ring-primary/40',
                      )}
                      style={
                        simple ? simpleColors(simple.shade, tb.status, simple.colours) : undefined
                      }
                    >
                      {simple ? (
                        <>
                          <span className="text-2xl font-black">{tb.name}</span>
                          <span
                            className={cn(
                              'rounded-full px-2.5 py-0.5 text-sm font-bold',
                              simple.shade === 'dark' ? 'bg-black/25' : 'bg-card/70',
                            )}
                          >
                            {t(`tables.${tb.status}`)}
                          </span>
                          {/* A shared table: tapping it asks which bill (A-359). */}
                          {tb.orders.length > 1 && (
                            <span className="flex items-center gap-1 text-sm font-semibold">
                              <ReceiptTextIcon className="size-4" aria-hidden />
                              {t('tables.billCount', { count: tb.orders.length })}
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          <span className="flex items-center justify-between gap-2">
                            <span className="text-xl font-bold">{tb.name}</span>
                            <span className="flex items-center gap-1 text-xs text-muted-foreground">
                              <UsersIcon className="size-3.5" aria-hidden /> {tb.seats}
                            </span>
                          </span>
                          <StatusBadge tone={TONE[tb.status]} size="sm">
                            {t(`tables.${tb.status}`)}
                          </StatusBadge>
                          {first && total && (
                            <span className="mt-auto space-y-0.5 text-xs">
                              <span className="block font-semibold tabular">
                                {formatMoney(total, locale)}
                              </span>
                              {tb.orders.length > 1 && (
                                <span className="flex items-center gap-1 font-medium">
                                  <ReceiptTextIcon className="size-3" aria-hidden />
                                  {t('tables.billCount', { count: tb.orders.length })}
                                </span>
                              )}
                              <span className="block text-muted-foreground">
                                {t('tables.since', { ago: formatElapsed(first.openedAt) })} ·{' '}
                                {first.createdBy}
                              </span>
                              {unsent > 0 && (
                                <span className="flex items-center gap-1 font-medium text-status-warning-fg">
                                  <SendIcon className="size-3" aria-hidden />
                                  {t('tables.unsent', { count: unsent })}
                                </span>
                              )}
                            </span>
                          )}
                        </>
                      )}
                    </button>
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
    </div>
  );
}
