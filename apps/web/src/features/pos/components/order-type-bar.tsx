import type { OrderType } from '@rbp/types';
import { Button } from '@rbp/ui';
import { cn } from '@rbp/utils';
import {
  ArmchairIcon,
  BikeIcon,
  MergeIcon,
  PencilIcon,
  ShoppingBagIcon,
  SplitIcon,
  ArrowRightLeftIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NeedsApi } from '@/components/needs-api';
import { useAccess } from '@/features/auth/hooks/use-access';
import type { CartView } from '../hooks/use-cart';

const ICONS: Record<Exclude<OrderType, 'RETAIL'>, ReactNode> = {
  DINE_IN: <ArmchairIcon />,
  TAKEAWAY: <ShoppingBagIcon />,
  DELIVERY: <BikeIcon />,
};

/**
 * REST-002/005/006 order type on the same sale screen: one choice for the whole sale. The type is
 * fixed once the order is saved; after that a dine-in order changes table only by transfer (PIN +
 * reason). Parcel (takeaway) items on a dine-in bill never come from this bar: on a dine-in sale
 * "Add items to: Table | Parcel" picks where new items go, Table first (A-407).
 */
export function OrderTypeBar({
  cart,
  onChooseTable,
  onTransfer,
  onMerge,
  onSplit,
  onEditDelivery,
  compact,
}: {
  cart: CartView;
  onChooseTable: () => void;
  onTransfer: () => void;
  /** A-419: another table's bill joins this saved one. */
  onMerge?: () => void;
  /** A-419: some items go on a new bill. */
  onSplit?: () => void;
  onEditDelivery: () => void;
  /** Slim 44px bar (Classic sale screen), so the bill keeps the room. */
  compact?: boolean;
}) {
  const { t } = useTranslation('pos');
  const { hasFeature } = useAccess();
  const types = (['DINE_IN', 'TAKEAWAY', 'DELIVERY'] as const).filter(
    (type) =>
      (type !== 'DINE_IN' || hasFeature('TABLE_MANAGEMENT')) &&
      (type !== 'DELIVERY' || hasFeature('DELIVERY')),
  );
  const locked = !!cart.order;

  const choose = (type: (typeof types)[number]) => {
    // Takeaway on a dine-in sale makes the whole sale a takeaway: parcel lines join the rest.
    if (type === cart.orderType) return;
    cart.setOrderType(type);
    // Classic picks the table with Add to Table (or Choose table) instead (A-346).
    if (type === 'DINE_IN' && !cart.table && !compact) onChooseTable();
    if (type === 'DELIVERY' && !cart.delivery) onEditDelivery();
  };

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      <div
        role="radiogroup"
        aria-label={t('orderType.label')}
        className={cn('grid', compact ? 'gap-1.5' : 'gap-1 rounded-xl bg-muted p-1')}
        style={{ gridTemplateColumns: `repeat(${types.length}, minmax(0, 1fr))` }}
      >
        {types.map((type) => {
          const checked = cart.orderType === type;
          return (
            <button
              key={type}
              type="button"
              role="radio"
              aria-checked={checked}
              data-touch="pos"
              disabled={locked && !checked}
              onClick={() => choose(type)}
              className={cn(
                'flex items-center justify-center gap-1.5 px-2 text-sm font-medium focus-ring transition-colors [&_svg]:size-4',
                // Narrow Classic bills drop the icons so the labels stay on one line.
                compact
                  ? 'min-h-10 rounded-md whitespace-nowrap max-xl:px-1 max-xl:[&_svg]:hidden'
                  : 'min-h-touch-pos rounded-lg',
                // Classic: like the sub-category chips, the chosen one filled, the others white.
                compact
                  ? checked
                    ? 'bg-classic-subcategory font-semibold text-classic-subcategory-fg shadow-sm'
                    : 'border bg-card text-foreground hover:bg-muted'
                  : checked
                    ? 'bg-card text-foreground shadow-sm ring-1 ring-border'
                    : 'text-muted-foreground hover:text-foreground',
                'disabled:cursor-not-allowed disabled:opacity-40',
              )}
            >
              {ICONS[type]} {t(`orderType.${type}`)}
            </button>
          );
        })}
      </div>
      {cart.canParcel && cart.orderType === 'DINE_IN' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-sm text-muted-foreground">{t('orderType.addTo')}</span>
          <div
            role="radiogroup"
            aria-label={t('orderType.addTo')}
            className="inline-flex overflow-hidden rounded-lg border"
          >
            {(['DINE_IN', 'TAKEAWAY'] as const).map((to) => {
              const on = cart.addTo === to;
              return (
                <button
                  key={to}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  data-touch="pos"
                  onClick={() => cart.setAddTo(to)}
                  className={cn(
                    'px-3 text-sm font-medium focus-ring',
                    compact ? 'min-h-9' : 'min-h-10',
                    !on && 'bg-card text-muted-foreground hover:text-foreground',
                    on && to === 'DINE_IN' && 'bg-primary text-primary-foreground',
                    on && to === 'TAKEAWAY' && 'bg-status-warning text-status-warning-fg',
                  )}
                >
                  {to === 'TAKEAWAY' ? t('parcel.badge') : t('parcel.table')}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {cart.orderType === 'DINE_IN' &&
        (cart.table ? (
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'flex flex-1 items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 font-semibold',
                compact ? 'min-h-10' : 'min-h-11',
              )}
            >
              <ArmchairIcon className="size-4 text-primary" aria-hidden />
              {t('tables.table', { name: cart.table.name })}
              {/* Several bills can share a table: show which one this is. */}
              {cart.order && (
                <span className="font-normal text-muted-foreground">· {cart.order.number}</span>
              )}
            </span>
            <Button
              variant="outline"
              className={compact ? 'min-h-10' : 'min-h-11'}
              onClick={locked ? onTransfer : onChooseTable}
            >
              {locked ? <ArrowRightLeftIcon /> : <PencilIcon />}
              {locked ? t('tables.transfer') : t('tables.change')}
            </Button>
          </div>
        ) : (
          <Button
            variant="outline"
            className={cn('w-full border-dashed', compact ? 'min-h-10' : 'min-h-11')}
            onClick={onChooseTable}
          >
            <ArmchairIcon /> {t('tables.choose')}
          </Button>
        ))}
      {locked && (onMerge || onSplit) && (
        <div className="grid grid-cols-2 gap-2">
          {onMerge && cart.orderType === 'DINE_IN' && cart.table && (
            <NeedsApi capability="orderMerge">
              <Button
                variant="outline"
                className={compact ? 'min-h-10' : 'min-h-11'}
                onClick={onMerge}
              >
                <MergeIcon /> {t('tables.merge')}
              </Button>
            </NeedsApi>
          )}
          {onSplit && (
            <NeedsApi capability="orderSplit">
              <Button
                variant="outline"
                className={compact ? 'min-h-10' : 'min-h-11'}
                onClick={onSplit}
              >
                <SplitIcon /> {t('split.action')}
              </Button>
            </NeedsApi>
          )}
        </div>
      )}
      {cart.orderType === 'DELIVERY' && (
        <button
          type="button"
          onClick={onEditDelivery}
          className={cn(
            'flex w-full items-center gap-2 rounded-lg border px-3 text-left text-sm focus-ring',
            compact ? 'min-h-10 py-1' : 'min-h-11 py-1.5',
            cart.delivery ? 'border-primary/40 bg-primary/5' : 'border-dashed',
          )}
        >
          <BikeIcon className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1">
            {cart.delivery ? (
              <>
                <span className="block truncate font-medium">{cart.delivery.address}</span>
                <span className="block text-xs text-muted-foreground tabular">
                  {cart.delivery.phone}
                </span>
              </>
            ) : (
              t('delivery.add')
            )}
          </span>
          <PencilIcon className="size-4 text-muted-foreground" aria-hidden />
          <span className="sr-only">{t('delivery.edit')}</span>
        </button>
      )}
    </div>
  );
}
