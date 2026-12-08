import { useEffect, useMemo } from 'react';
import { useMe } from '@/features/auth/api/queries';
import { useCategoryTree, useQuickPadLayout } from '@/features/catalog/api/queries';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import { buildPadModel } from '@/features/catalog/lib/quick-pad-model';
import { useSaleProducts } from './use-sale-products';

/**
 * The Quick Pad as this terminal shows it: categories, this device's layout if one was saved,
 * otherwise the location's (CAT-007), and what's sold here at the current sale's order-type
 * prices (A-313). Shared by both screen styles.
 *
 * Nothing here may stop a till from selling once it has the menu (A-406): the layout only sets
 * button order and colours, so when it fails the pad uses the default one; and a failed
 * background refresh of categories or products keeps the menu already on screen.
 */
export function usePadModel() {
  const tree = useCategoryTree({ active: true, counts: false });
  const { query: products, data: productList } = useSaleProducts();
  const { data: me } = useMe();
  const layout = useQuickPadLayout(undefined, me?.device?.id ?? null);
  const localize = useLocalizedName();

  const model = useMemo(
    () =>
      tree.data && productList
        ? buildPadModel(tree.data, productList, layout.data, localize)
        : undefined,
    [tree.data, productList, layout.data, localize],
  );

  // Not shown on screen (the till keeps selling), so leave a trace for support.
  useEffect(() => {
    if (layout.error)
      console.error('[POS] Quick Pad layout failed; using the default', layout.error);
  }, [layout.error]);
  const hasModel = !!model;
  const menuError = tree.error ?? products.error;
  useEffect(() => {
    if (hasModel && menuError)
      console.error('[POS] Menu refresh failed; showing the menu already loaded', menuError);
  }, [hasModel, menuError]);

  return {
    model,
    /** Classic tile tint (CAT-007 setting, A-315). */
    tileShade: layout.data?.tileShade ?? 'light',
    /** Soft = colours as stored; Bright turns them up on the till (CAT-007 setting, A-415). */
    tileColours: layout.data?.tileColours ?? 'soft',
    /** Classic tiles per row, null = as many as fit (CAT-007 setting, A-316). */
    tileColumns: layout.data?.tileColumns ?? null,
    /** A second tap on an item adds one more (CAT-007 setting, A-329); off = it selects the line. */
    tapAddsMore: layout.data?.tapAddsMore ?? false,
    // A layout that failed has finished (status "error"), so the pad doesn't wait for it.
    isPending: tree.isPending || products.isPending || layout.isPending,
    /** Only when there is no menu to show. */
    error: model ? null : menuError,
    refetch: () => {
      void tree.refetch();
      void products.refetch();
      void layout.refetch();
    },
  };
}
