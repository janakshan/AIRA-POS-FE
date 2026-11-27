import { useMemo } from 'react';
import { useMe } from '@/features/auth/api/queries';
import { useCategoryTree, useQuickPadLayout } from '@/features/catalog/api/queries';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import { buildPadModel } from '@/features/catalog/lib/quick-pad-model';
import { useSaleProducts } from './use-sale-products';

/**
 * The Quick Pad as this terminal shows it: categories, this device's layout if one was saved,
 * otherwise the location's (CAT-007), and what's sold here at the current sale's order-type
 * prices (A-313). Shared by both screen styles.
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

  return {
    model,
    /** Classic tile tint (CAT-007 setting, A-315). */
    tileShade: layout.data?.tileShade ?? 'light',
    /** Classic tiles per row, null = as many as fit (CAT-007 setting, A-316). */
    tileColumns: layout.data?.tileColumns ?? null,
    /** A second tap on an item adds one more (CAT-007 setting, A-329); off = it selects the line. */
    tapAddsMore: layout.data?.tapAddsMore ?? false,
    isPending: tree.isPending || products.isPending || layout.isPending,
    error: tree.error ?? products.error ?? layout.error,
    refetch: () => {
      void tree.refetch();
      void products.refetch();
      void layout.refetch();
    },
  };
}
