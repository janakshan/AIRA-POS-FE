import type { LocationProduct, Money, OrderType, ServiceType } from '@rbp/types';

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

/**
 * A-407: a line's identity on a sale. A product can be on a dine-in order twice, once eaten in and
 * once as a parcel (TAKEAWAY), so lines are told apart by product + service type.
 */
export function lineKey(productId: string, serviceType?: ServiceType | null): string {
  return serviceType === 'TAKEAWAY' ? `${productId}~TAKEAWAY` : productId;
}

/** A-407: the order type a line is priced for (its own service type, else the order's). */
export function lineOrderType(orderType: OrderType, serviceType?: ServiceType | null): OrderType {
  return orderType === 'DINE_IN' && serviceType === 'TAKEAWAY' ? 'TAKEAWAY' : orderType;
}
