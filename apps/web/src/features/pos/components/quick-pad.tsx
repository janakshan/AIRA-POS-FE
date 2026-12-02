import { EmptyState, Skeleton } from '@rbp/ui';
import { StoreIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { QueryError } from '@/components/query-error';
import { QUICK_PAD_GRID, QuickPadView } from '@/features/catalog/components/quick-pad-view';
import { usePadModel } from '../hooks/use-pad-model';
import { useStockRule } from '../hooks/use-stock-rule';

const PANEL_ID = 'pos-quick-pad-products';

export interface QuickPadProps {
  cart: Record<string, number>;
  /** `addsMore`: the pad lets a second tap add one more (A-329). */
  onAdd: (productId: string, addsMore: boolean) => void;
  /** Product of the line selected on the bill: its tile is highlighted. */
  selectedProductId?: string | null;
}

/** POS-001 Quick Pad: the current location's categories, layout (CAT-007) and products. */
export function QuickPad({ cart, onAdd, selectedProductId }: QuickPadProps) {
  const { t } = useTranslation();
  const { model, isPending, error, refetch, tapAddsMore } = usePadModel();
  const stockRule = useStockRule();

  if (isPending) {
    return (
      <div className="grid gap-3 md:grid-cols-[13rem_minmax(0,1fr)]" aria-busy="true">
        <div className="flex gap-2 md:flex-col">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-touch-pos w-32 shrink-0 rounded-xl md:w-full" />
          ))}
        </div>
        <div className={QUICK_PAD_GRID}>
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-26 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (error) return <QueryError error={error} onRetry={refetch} />;

  if (!model || model.childrenOf(null).length === 0) {
    return (
      <EmptyState
        icon={StoreIcon}
        title={t('pos.emptyCatalogTitle')}
        description={t('pos.emptyCatalogDescription')}
      />
    );
  }

  return (
    <QuickPadView
      model={model}
      cart={cart}
      onAdd={(productId) => onAdd(productId, tapAddsMore)}
      selectedProductId={selectedProductId}
      panelId={PANEL_ID}
      stockRule={stockRule}
    />
  );
}
