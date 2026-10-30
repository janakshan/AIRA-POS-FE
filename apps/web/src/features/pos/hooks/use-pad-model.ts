import { useMemo } from 'react';
import { useMe } from '@/features/auth/api/queries';
import {
  useCategoryTree,
  useLocationProducts,
  useQuickPadLayout,
} from '@/features/catalog/api/queries';
import { useLocalizedName } from '@/features/catalog/lib/localized-name';
import { buildPadModel } from '@/features/catalog/lib/quick-pad-model';

/**
 * The Quick Pad as this terminal shows it: categories, this device's layout if one was saved,
 * otherwise the location's (CAT-007), and what's sold here. Shared by both screen styles.
 */
export function usePadModel() {
  const tree = useCategoryTree({ active: true });
  const products = useLocationProducts();
  const { data: me } = useMe();
  const layout = useQuickPadLayout(undefined, me?.device?.id ?? null);
  const localize = useLocalizedName();

  const model = useMemo(
    () =>
      tree.data && products.data
        ? buildPadModel(tree.data, products.data, layout.data, localize)
        : undefined,
    [tree.data, products.data, layout.data, localize],
  );

  return {
    model,
    isPending: tree.isPending || products.isPending || layout.isPending,
    error: tree.error ?? products.error ?? layout.error,
    refetch: () => {
      void tree.refetch();
      void products.refetch();
      void layout.refetch();
    },
  };
}
