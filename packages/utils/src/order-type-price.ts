import type { LocationProduct, Money, OrderType } from '@rbp/types';

/**
 * A-313: what a product sells for at this location for an order type: its own price for that
 * type when one is set (e.g. dine-in), otherwise the standard location price.
 */
export function priceForOrderType(
  product: Pick<LocationProduct, 'price' | 'orderTypePrices'>,
  orderType: OrderType,
): Money {
  return orderType === 'RETAIL'
    ? product.price
    : (product.orderTypePrices?.[orderType] ?? product.price);
}

/** The product with `price` set to what it sells for on this order type. */
export function withOrderTypePrice<T extends Pick<LocationProduct, 'price' | 'orderTypePrices'>>(
  product: T,
  orderType: OrderType,
): T {
  const price = priceForOrderType(product, orderType);
  return price === product.price ? product : { ...product, price };
}
