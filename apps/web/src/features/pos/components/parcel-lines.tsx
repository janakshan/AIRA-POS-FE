import { cn } from '@rbp/utils';
import { PackageIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CartLineView, CartView } from '../hooks/use-cart';

/**
 * Move a line between Dine-in and Takeaway. Only for items not saved on the order yet: what the
 * server (and usually the kitchen) already has stays where it is (A-407).
 */
export function ParcelSwitch({
  cart,
  line,
  name,
  compact,
}: {
  cart: Pick<CartView, 'setServiceType'>;
  line: CartLineView;
  name: string;
  compact?: boolean;
}) {
  const { t } = useTranslation('pos');
  if (line.saved > 0) {
    return compact ? null : (
      <span className="text-xs text-muted-foreground">{t('parcel.savedLocked')}</span>
    );
  }
  return (
    <button
      type="button"
      data-touch="pos"
      aria-pressed={line.parcel}
      aria-label={t('parcel.switchFor', { name })}
      onClick={() => cart.setServiceType(line.lineId, line.parcel ? 'DINE_IN' : 'TAKEAWAY')}
      className={cn(
        'inline-flex items-center rounded-lg border font-medium focus-ring',
        compact ? 'min-h-8 gap-1.5 px-2 text-xs' : 'min-h-10 gap-2 px-2.5 text-sm',
        line.parcel
          ? 'border-status-warning bg-status-warning/15 text-status-warning-fg'
          : 'bg-card text-foreground hover:border-status-warning',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'relative h-4 w-7 shrink-0 rounded-full transition-colors motion-reduce:transition-none',
          line.parcel ? 'bg-status-warning' : 'bg-muted-foreground/30',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 left-0.5 size-3 rounded-full bg-card transition-transform motion-reduce:transition-none',
            line.parcel && 'translate-x-3',
          )}
        />
      </span>
      {!compact && <PackageIcon className="size-4" aria-hidden />}
      {t('parcel.switch')}
    </button>
  );
}
