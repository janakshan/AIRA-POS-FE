import type { LocationProduct, StockAtSale, TileColourStrength, TileShade } from '@rbp/types';
import { cn, formatMoney } from '@rbp/utils';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { canSell, stockChip, unavailableLabel } from '@/features/catalog/lib/stock';
import { tileColors } from './tile-colors';

/**
 * Near-black on light colours, white on dark ones (OKLCH lightness 0.6 is the switch point, where
 * both have about the same contrast). CSS relative colour; browsers without it keep the class's
 * near-black.
 */
const readableOn = (background: string) =>
  `oklch(from ${background} clamp(0.18, (0.6 - l) * 1000, 1) 0 0)`;

/**
 * Classic item tile: one clean card for every item, tinted with its category colour, in a grid at least as big as the old
 * POS's 3×6, with no border (an item in the bill shows its ×count and a stronger tint); the photo (if any) as a small thumbnail beside the
 * name; the name (never more than two lines) and, underneath, how many are in the bill / its
 * stock state, with the price on the right (no item code: name and price only, as on the old POS). Prices drop the currency on the tile
 * (it's on the bill's TOTAL) so names get the room.
 */
// Memoised: a tap re-renders only the tiles whose count or selection changed
// (FRONTEND_TICKET_PERF_06). `onAdd` must keep its identity (useStableCallback).
export const ClassicItemTile = memo(function ClassicItemTile({
  product,
  name,
  color,
  inCart,
  onAdd,
  enterDelay = 0,
  shade = 'light',
  colours = 'soft',
  onBill = false,
  selected = false,
  stockRule = 'BLOCK',
}: {
  product: LocationProduct;
  name: string;
  /** The item's category colour (Quick Pad layout override or the category's own). */
  color: string;
  inCart: number;
  /** Called with the tile's product id; pass a stable function (see `memo` above). */
  onAdd: (productId: string) => void;
  /** Stagger (ms) for the fade-in when a category or page opens. */
  enterDelay?: number;
  /** How strongly the tile is tinted (Quick Pad setting). */
  shade?: TileShade;
  /** Soft = the colour as stored; Bright turns it up (Quick Pad setting, A-415). */
  colours?: TileColourStrength;
  /**
   * Already on the bill while a second tap adds nothing (Quick Pad "Tap again adds one more" off,
   * A-329): a ring in the tile's own deep shade, so it reads as "in the bill", never as unavailable.
   */
  onBill?: boolean;
  /** Its line is the one selected on the bill (− / + / Edit act on it): a bold ring in the accent. */
  selected?: boolean;
  /** The location's out-of-stock rule (A-405); the designer preview keeps BLOCK. */
  stockRule?: StockAtSale;
}) {
  const dark = shade === 'dark';
  const colors = tileColors(shade, color, inCart > 0, colours);
  const { t, i18n } = useTranslation();
  const locale = localeFor(i18n.language);
  const price = formatMoney(product.price, locale);
  const shortPrice = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
    product.price.amount / 100,
  );
  const sellable = canSell(product, stockRule);
  const note = sellable ? stockChip(product, t, stockRule) : unavailableLabel(product, t);
  const label = [name, price, note, inCart ? t('pos:classic.inBill', { count: inCart }) : null]
    .filter(Boolean)
    .join(', ');

  return (
    <button
      type="button"
      onClick={() => onAdd(product.productId)}
      aria-label={label}
      aria-disabled={!sellable || undefined}
      data-on-bill={onBill || undefined}
      data-selected={selected || undefined}
      className={cn(
        'relative flex h-full min-h-0 w-full touch-manipulation flex-col justify-between gap-0.5 overflow-hidden rounded-lg px-1.5 pt-1.5 pb-1 text-left shadow-xs focus-ring select-none',
        'transition-[transform,box-shadow,background-color] duration-150 active:scale-[0.96] active:bg-muted',
        // Tiles fade up one after another when a category or page opens.
        'motion-safe:animate-in motion-safe:duration-200 motion-safe:fill-mode-both motion-safe:zoom-in-95 motion-safe:fade-in',
        dark ? 'text-[oklch(0.18_0_0)]' : 'text-foreground',
        !sellable && 'opacity-55 grayscale',
      )}
      // Coloured as the Quick Pad's tile shade says, a little stronger once it's in the bill.
      style={{
        animationDelay: `${enterDelay}ms`,
        backgroundColor: colors.backgroundColor,
        ...(dark ? { color: readableOn(colors.backgroundColor) } : {}),
        // Drawn inside the tile (negative offset), so the grid's edges never clip it.
        ...(selected
          ? { outline: '4px solid var(--primary)', outlineOffset: '-4px' }
          : onBill
            ? { outline: `3px solid ${colors.pill}`, outlineOffset: '-3px' }
            : {}),
      }}
    >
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
              dark
                ? 'bg-white/90 text-black'
                : sellable
                  ? 'bg-status-warning/15 text-status-warning-fg'
                  : 'bg-muted',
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
            ) : null}
          </span>
          {/* The price as a solid pill in a deep shade of the category colour: the first thing the
              eye finds, and white on it reads whatever colour the business picks. */}
          <span
            className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-base leading-none font-black text-white tabular shadow-xs"
            style={{ backgroundColor: colors.pill }}
          >
            {shortPrice}
          </span>
        </span>
      </span>
    </button>
  );
});
