import type { LocationProduct, MeResponse, OrderType } from '@rbp/types';
import { withOrderTypePrice } from '@rbp/utils';
import { useMemo } from 'react';
import { useMe } from '@/features/auth/api/queries';
import { useLocationProducts } from '@/features/catalog/api/queries';
import { isRestaurantPos } from '../lib/pos-mode';
import { newLineServiceType, useCartStore } from '../store/cart-store';

/** This terminal's cart key: one draft per tenant, location and device. */
export const cartKeyFor = (me: MeResponse | undefined): string | null =>
  me?.tenant.id && me.currentLocation
    ? `${me.tenant.id}:${me.currentLocation.id}:${me.device?.id ?? '-'}`
    : null;

/** Counter sales at a restaurant default to takeaway; dine-in is chosen with a table. */
export const saleOrderType = (
  me: MeResponse | undefined,
  chosen: OrderType | undefined,
): OrderType => (isRestaurantPos(me) ? (chosen ?? 'TAKEAWAY') : 'RETAIL');

/** The order type of this terminal's current sale. */
export function useSaleOrderType(): OrderType {
  const { data: me } = useMe();
  const key = cartKeyFor(me);
  const chosen = useCartStore((s) => (key ? s.carts[key]?.orderType : undefined));
  return saleOrderType(me, chosen);
}

/** The order type new items are priced for: Takeaway when they go to the parcel part (A-407). */
function useNewItemOrderType(): OrderType {
  const orderType = useSaleOrderType();
  const { data: me } = useMe();
  const key = cartKeyFor(me);
  const parcel = useCartStore((s) => {
    const cart = key ? s.carts[key] : undefined;
    return !!cart && newLineServiceType(cart) === 'TAKEAWAY';
  });
  return parcel ? 'TAKEAWAY' : orderType;
}

/**
 * What this location sells, with `price` set to what each item costs on the current sale's
 * order type (A-313: e.g. dine-in prices), or the takeaway price while new items go to the
 * parcel part (A-407). Everything on the POS that shows or charges a price reads products from
 * here.
 */
export function useSaleProducts() {
  const orderType = useNewItemOrderType();
  const products = useLocationProducts();
  const data = useMemo(
    (): LocationProduct[] | undefined =>
      products.data?.map((p) => withOrderTypePrice(p, orderType)),
    [products.data, orderType],
  );
  return { query: products, data, orderType };
}
