import type { LocationProduct } from '@rbp/types';
import { cn, formatMoney } from '@rbp/utils';
import { BanknoteIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { canSell, stockChip, unavailableLabel } from '@/features/catalog/lib/stock';

/**
 * Classic item tile: one clean card for every item, tinted with its category colour, in a grid at least as big as the old
 * POS's 3×6. A thin category-colour bar on top; the photo (if any) as a small thumbnail beside the
 * name; the name (never more than two lines) and, underneath, how many are in the bill / its
 * stock state / its code, with the price on the right. Prices drop the currency on the tile
 * (it's on the bill's TOTAL) so names get the room.
 */
export function ClassicItemTile({
  product,
  name,
  color,
  inCart,
  onAdd,
  enterDelay = 0,
}: {
  product: LocationProduct;
  name: string;
  /** The item's category colour (Quick Pad layout override or the category's own). */
  color: string;
  inCart: number;
  onAdd: () => void;
  /** Stagger (ms) for the fade-in when a category or page opens. */
  enterDelay?: number;
}) {
  const { t, i18n } = useTranslation();
  const locale = localeFor(i18n.language);
  const price = formatMoney(product.price, locale);
  const shortPrice = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
    product.price.amount / 100,
  );
  const sellable = canSell(product);
  const note = sellable ? stockChip(product, t) : unavailableLabel(product, t);
  const label = [name, price, note, inCart ? t('pos:classic.inBill', { count: inCart }) : null]
    .filter(Boolean)
    .join(', ');

  return (
    <button
      type="button"
      onClick={onAdd}
      aria-label={label}
      aria-disabled={!sellable || undefined}
      className={cn(
        'relative flex h-full min-h-0 w-full touch-manipulation flex-col justify-between gap-0.5 overflow-hidden rounded-lg border px-1.5 pt-1.5 pb-1 text-left text-foreground shadow-xs focus-ring select-none',
        'transition-[transform,box-shadow,background-color,border-color] duration-150 active:scale-[0.96] active:bg-muted',
        // Tiles fade up one after another when a category or page opens.
        'motion-safe:animate-in motion-safe:duration-200 motion-safe:fill-mode-both motion-safe:zoom-in-95 motion-safe:fade-in',
        inCart > 0 && 'border-primary ring-2 ring-primary/40',
        !sellable && 'opacity-55 grayscale',
      )}
      // Soft tint of the category colour (a little stronger once it's in the bill); text stays in
      // the normal text colour so it reads on any colour the business picks.
      style={{
        animationDelay: `${enterDelay}ms`,
        backgroundColor: `color-mix(in oklab, ${color} ${inCart > 0 ? 30 : 18}%, var(--card))`,
        borderColor: inCart > 0 ? undefined : `color-mix(in oklab, ${color} 35%, var(--border))`,
      }}
    >
      <span aria-hidden className="absolute inset-x-0 top-0 h-1" style={{ background: color }} />
      <span className="flex min-h-0 min-w-0 items-start gap-1.5 overflow-hidden">
        {product.imageUrl && (
          <img
            src={product.imageUrl}
            alt=""
            aria-hidden
            loading="lazy"
            draggable={false}
            className="size-9 shrink-0 rounded-md bg-muted object-cover"
          />
        )}
        {/* Two lines at most, clipped cleanly (no half-visible third line). */}
        <span className="line-clamp-2 max-h-[2.3em] min-w-0 overflow-hidden text-sm leading-[1.15] font-bold break-words">
          {name}
        </span>
      </span>
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        {/* The note gets its own full-width line, so "Lunch only" / "Unavailable" read whole. */}
        {note && (
          <span
            className={cn(
              'max-w-full truncate rounded px-1 py-px text-[0.7rem] leading-tight font-bold',
              sellable ? 'bg-status-warning/15 text-status-warning-fg' : 'bg-muted',
            )}
          >
            {note}
          </span>
        )}
        <span className="flex w-full min-w-0 items-center justify-between gap-1">
          <span className="min-w-0 truncate leading-none">
            {inCart > 0 ? (
              // Re-keyed per count, so each tap makes the badge pop.
              <span
                key={inCart}
                className="inline-block rounded-full bg-primary px-2 py-px text-xs font-black text-primary-foreground tabular motion-safe:animate-in motion-safe:duration-200 motion-safe:zoom-in-50"
              >
                ×{inCart}
              </span>
            ) : (
              <span className="font-mono text-[0.7rem] text-muted-foreground">{product.code}</span>
            )}
          </span>
          {/* The price as a solid pill in a deep shade of the category colour: the first thing the
              eye finds, and white on it reads whatever colour the business picks. */}
          <span
            className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-base leading-none font-black text-white tabular shadow-xs"
            style={{ backgroundColor: `color-mix(in oklab, ${color} 45%, oklch(0.2 0 0))` }}
          >
            <BanknoteIcon aria-hidden className="size-4 shrink-0 opacity-80" />
            {shortPrice}
          </span>
        </span>
      </span>
    </button>
  );
}
