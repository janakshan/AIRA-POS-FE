import type { LocationProduct, StockAtSale } from '@rbp/types';
import { CategoryRail, ProductTile } from '@rbp/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localeFor } from '@/app/i18n';
import { useStableCallback } from '@/lib/use-stable-callback';
import { useLocalizedName } from '../lib/localized-name';
import { firstWithProducts, type PadCategory, type PadModel } from '../lib/quick-pad-model';
import { canSell, stockChip, unavailableLabel } from '../lib/stock';

export const QUICK_PAD_GRID =
  'grid auto-rows-min content-start gap-3 grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]';

export interface QuickPadViewProps {
  model: PadModel;
  cart?: Record<string, number>;
  onAdd?: (productId: string) => void;
  /** Product of the line selected on the bill: its tile is highlighted. */
  selectedProductId?: string | null;
  /** Unique per page: links the rail tabs to the product grid. */
  panelId: string;
  /** The location's out-of-stock rule (A-405); the designer preview keeps BLOCK. */
  stockRule?: StockAtSale;
}

/**
 * The Quick Pad as cashiers see it (POS-001), also used as the live preview in CAT-007.
 * Categories with subcategories drill in; a back chip returns to the parent level.
 */
export function QuickPadView({
  model,
  cart = {},
  onAdd,
  selectedProductId,
  panelId,
  stockRule = 'BLOCK',
}: QuickPadViewProps) {
  const { t } = useTranslation();
  const add = useStableCallback((productId: string) => onAdd?.(productId));
  const [picked, setPicked] = useState<{ level: string | null; selected: string | null } | null>(
    null,
  );
  // Until the cashier picks something, open on the first category with items of its own, so a
  // parent whose items are all in sub-categories (Kottu › Chicken …) never shows an empty grid.
  const { level, selected } = picked ??
    firstWithProducts(model, null) ?? { level: null, selected: null };
  const setLevel = (id: string | null) =>
    setPicked((p) => ({ selected: p?.selected ?? selected, level: id }));
  const setSelected = (id: string | null) =>
    setPicked((p) => ({ level: p?.level ?? level, selected: id }));

  const drillable = (id: string) => model.childrenOf(id).length > 0;
  // A level can disappear (location switch, layout change): fall back to the top level.
  const levelNode = level ? model.byId.get(level) : undefined;
  const effectiveLevel =
    levelNode && (levelNode.products.length > 0 || drillable(levelNode.id)) ? levelNode : undefined;

  const railNodes: PadCategory[] = [
    ...(effectiveLevel && effectiveLevel.products.length > 0 ? [effectiveLevel] : []),
    ...model.childrenOf(effectiveLevel?.id ?? null),
  ];
  const activeId = railNodes.some((c) => c.id === selected) ? selected : (railNodes[0]?.id ?? null);
  const active = activeId ? model.byId.get(activeId) : undefined;

  const choose = (id: string) => {
    const node = model.byId.get(id);
    if (!node) return;
    if (id !== effectiveLevel?.id && drillable(id)) {
      setLevel(id);
      setSelected(node.products.length > 0 ? id : (model.childrenOf(id)[0]?.id ?? id));
    } else {
      setSelected(id);
    }
  };

  if (!active) return null;

  return (
    <div className="grid gap-3 md:grid-cols-[13rem_minmax(0,1fr)]">
      <CategoryRail
        label={t('pos.categories')}
        categories={railNodes.map((c) => ({
          id: c.id,
          label: c.name,
          color: c.color,
          imageUrl: c.imageUrl,
          count: c.id === effectiveLevel?.id ? c.products.length : c.total,
          hasChildren: c.id !== effectiveLevel?.id && drillable(c.id),
        }))}
        value={active.id}
        onChange={choose}
        panelId={panelId}
        {...(effectiveLevel
          ? {
              back: {
                label: effectiveLevel.name,
                onBack: () => {
                  setSelected(effectiveLevel.id);
                  setLevel(effectiveLevel.parentId);
                },
              },
            }
          : {})}
      />
      <div id={panelId} role="tabpanel" aria-label={active.name} className={QUICK_PAD_GRID}>
        {active.products.map((p) => (
          <PadTile
            key={p.productId}
            product={p}
            color={active.color}
            stockRule={stockRule}
            quantity={cart[p.productId]}
            selected={selectedProductId === p.productId}
            onAdd={onAdd ? add : undefined}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * One product tile, memoised: a tap re-renders only the tiles whose count or selection changed,
 * not every tile of the category (FRONTEND_TICKET_PERF_06).
 */
const PadTile = memo(function PadTile({
  product: p,
  color,
  stockRule,
  quantity,
  selected,
  onAdd,
}: {
  product: LocationProduct;
  color: PadCategory['color'];
  stockRule: StockAtSale;
  quantity: number | undefined;
  selected: boolean;
  onAdd: ((productId: string) => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const nameOf = useLocalizedName();
  return (
    <ProductTile
      name={nameOf(p)}
      imageUrl={p.imageUrl}
      price={p.price}
      locale={localeFor(i18n.language)}
      code={p.code}
      color={color}
      stockNote={stockChip(p, t, stockRule)}
      unavailable={!canSell(p, stockRule)}
      unavailableLabel={unavailableLabel(p, t)}
      quantityInCart={quantity}
      selected={selected}
      {...(onAdd ? { onClick: () => onAdd(p.productId) } : {})}
    />
  );
});
