import type { CartView } from '../hooks/use-cart';

/**
 * Whether the classic Hold button (and F2) applies (A-341): a new sale that isn't dine-in (a table
 * is its own hold), or a saved takeaway / delivery whose new items have no kitchen station (with
 * kitchen items it's Add to Phone Order instead).
 */
export function holdAllowed(cart: CartView, kot: boolean): boolean {
  const dineIn = cart.restaurant && cart.orderType === 'DINE_IN';
  const kitchenOrder = cart.restaurant && !dineIn && kot && cart.unsent > 0;
  const isNewSale = !cart.order && cart.lines.length > 0;
  const pendingNew = !!cart.order && cart.unsaved > 0;
  return (isNewSale && !dineIn) || (pendingNew && !dineIn && !kitchenOrder);
}
