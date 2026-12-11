import type {
  LocationProduct,
  Money,
  Order,
  OrderType,
  SaleAdjustment,
  ServiceType,
} from '@rbp/types';
import {
  computeTotals,
  lineKey,
  lineOrderType,
  multiplyMoney,
  orderLineKey,
  ownsLineAdjustments,
  type SaleTotals,
  type TotalsAdjustment,
  withOrderTypePrice,
} from '@rbp/utils';
import { useCallback, useMemo } from 'react';
import { useMe } from '@/features/auth/api/queries';
import { useLocationProducts } from '@/features/catalog/api/queries';
import { supports } from '@/lib/integration';
import { sellableQty } from '@/features/catalog/lib/stock';
import { useOrder } from '../api/orders';
import { usePosSettings } from '../api/queries';
import { isRestaurantPos } from '../lib/pos-mode';
import { cartKeyFor, saleOrderType } from './use-sale-products';
import {
  type DraftCart,
  type DraftCustomer,
  type DraftDelivery,
  type DraftLine,
  type DraftTable,
  type DraftOrderRef,
  type OpenItemDraft,
  draftLineKey,
  EMPTY_CART,
  useCartStore,
} from '../store/cart-store';

export interface CartLineView extends DraftLine {
  /**
   * Live location product, priced for the sale's order type (A-313); undefined if it's no
   * longer sold here.
   */
  product: LocationProduct | undefined;
  unitPrice: Money;
  /** Location price for this order type, before any POS price change. */
  catalogPrice: Money;
  /** Approved POS price change on this line (REQ-224). */
  priceOverride: SaleAdjustment | undefined;
  /** Gross (price × qty). */
  lineTotal: Money;
  /** After item + share of bill discounts. */
  netTotal: Money;
  /**
   * After this item's own discounts only: what the bill shows on the line. A bill discount
   * shows once, under Subtotal, not spread over the items.
   */
  itemTotal: Money;
  /** Item-level discounts on this line. */
  discounts: SaleAdjustment[];
  /** Can be charged now (sold here and available). */
  sellable: boolean;
  priceChanged: boolean;
  /** Units already sent to the kitchen (P3). */
  sent: number;
  /** Units saved on the server order (0 = added on this till and not saved yet). */
  saved: number;
  /**
   * Has a kitchen station here, so it goes out on a KOT. Other items (a bun from the counter,
   * a bottled drink) never wait on the kitchen: they don't count as unsent or need a disposition.
   */
  routed: boolean;
  /** INV: units that can be sold here (Infinity when not tracked). */
  available: number;
  /** More on the line than is in stock. */
  overStock: boolean;
  /** A-407: a takeaway item on a dine-in sale. */
  parcel: boolean;
  /** A-418: an open item (typed name and price): no product, stock, kitchen or item discounts. */
  open: boolean;
  /**
   * A-407: the product is also in the other part, and this line isn't the one its item discount
   * or price change belongs to (they're keyed by product), so Price / Discount are off here.
   */
  sharedAdjustments: boolean;
}

export interface CartView {
  key: string | null;
  lines: CartLineView[];
  customer: DraftCustomer | null;
  /** Saved order this draft continues, if any (POS-010). */
  order: DraftOrderRef | null;
  /** Approved discounts/charges on the sale. */
  adjustments: SaleAdjustment[];
  /** Restaurant location with the restaurant POS on: order types, tables, kitchen (P3). */
  restaurant: boolean;
  orderType: OrderType;
  /**
   * A-407: a dine-in sale here can have takeaway (parcel) items: restaurant, tables, server
   * support. Its lines then show a Takeaway switch.
   */
  canParcel: boolean;
  /** A-407: this dine-in bill has a parcel item, so the bill shows two parts. */
  parcels: boolean;
  /** A-407: where new items go on a dine-in sale ("Add items to: Dine-in | Parcel"). */
  addTo: ServiceType;
  table: DraftTable | null;
  delivery: DraftDelivery | null;
  /** Units of routed items not yet sent to the kitchen (what the next KOTs will hold). */
  unsent: number;
  /**
   * Something here would be lost by walking away: items on a new sale, or a resumed order whose
   * items no longer match what's saved. A resumed order nobody touched is not edited.
   */
  edited: boolean;
  /** Units added to a saved order on this till and not saved yet (0 for a new sale). */
  unsaved: number;
  /**
   * The saved order on the till goes back on hold when let go unchanged (A-332, A-353): it was
   * opened from Held, or it's a phone order (no table, food already sent to the kitchen).
   */
  backToHold: boolean;
  /** Why the sale can't be saved yet (dine-in without table, delivery without address). */
  missing: 'table' | 'delivery' | null;
  selectedId: string | null;
  lastTouchedId: string | null;
  totals: SaleTotals | null;
  /** Totals as they'd be with one more adjustment (dialog previews). */
  preview: (extra: TotalsAdjustment) => SaleTotals | null;
  /** Quantity per product, for Quick Pad badges. */
  quantities: Record<string, number>;
  /** Every line is sellable and the cart isn't empty. */
  payable: boolean;
  /**
   * Dine-in with items still to go to the kitchen, at a location that wants the KOT out before
   * payment (PosSettings.kitchenBeforePay): CASH waits for Add to Table / Send to kitchen.
   */
  kitchenFirst: boolean;
  /**
   * The same dine-in at a pay-first location (kitchenBeforePay off): paying sends the new items
   * to the kitchen and prints their KOT first, then takes the payment (A-408).
   */
  sendBeforePay: boolean;
  add: (product: LocationProduct, quantity?: number) => void;
  /** A-418: add an open item. */
  addOpenItem: (item: OpenItemDraft) => void;
  setQuantity: (lineId: string, quantity: number) => void;
  remove: (lineId: string) => void;
  select: (lineId: string | null) => void;
  setCustomer: (customer: DraftCustomer | null) => void;
  setOrderType: (type: OrderType, table?: DraftTable | null) => void;
  setAddTo: (addTo: ServiceType) => void;
  setTable: (table: DraftTable | null) => void;
  setDelivery: (delivery: DraftDelivery | null) => void;
  setNote: (lineId: string, note: string) => void;
  linkOrder: (order: Order) => void;
  loadOrder: (order: Order, fromHold?: boolean) => void;
  addAdjustment: (adjustment: SaleAdjustment) => void;
  removeAdjustment: (id: string) => void;
  clear: () => void;
}

/** The current terminal's draft sale joined with live prices, availability and totals. */
export function useCart(): CartView {
  const { data: me } = useMe();
  const products = useLocationProducts();
  const settings = usePosSettings();
  const stockRule = settings.data?.stockAtSale ?? 'BLOCK';
  const key = cartKeyFor(me);
  const cart = useCartStore((s) => (key ? s.carts[key] : undefined)) ?? EMPTY_CART;
  const store = useCartStore.getState;

  const adjustments = useMemo(() => cart.adjustments ?? [], [cart.adjustments]);

  const restaurant = isRestaurantPos(me);
  const orderType: OrderType = saleOrderType(me, cart.orderType);

  const byId = useMemo(
    () => new Map<string, LocationProduct>(products.data?.map((p) => [p.productId, p])),
    [products.data],
  );
  // Each line is charged at its order-type price (A-313), a parcel line at the takeaway price
  // (A-407); `standard` is what the snapshot keeps, so switching between takeaway and dine-in
  // doesn't read as a price change.
  const joined = useMemo(
    () =>
      cart.lines.map((line) => {
        const standard = byId.get(line.productId);
        const serviceType = orderType === 'DINE_IN' ? line.serviceType : undefined;
        return {
          line,
          serviceType,
          standard,
          product: standard && withOrderTypePrice(standard, lineOrderType(orderType, serviceType)),
        };
      }),
    [cart.lines, byId, orderType],
  );

  const calc = useCallback(
    (extra: TotalsAdjustment[]) => {
      if (!settings.data || !me) return null;
      return computeTotals(
        // Lines no longer sold here can't be charged, so they don't count.
        joined.flatMap(({ line, product, serviceType }) =>
          line.openItem
            ? [
                {
                  // The stand-in key: no item discount is keyed to it (A-418).
                  productId: line.productId,
                  unitPrice: line.snapshot.price,
                  quantity: line.quantity,
                  taxMode: line.openItem.taxMode,
                  serviceCharge: line.openItem.serviceCharge,
                },
              ]
            : product
              ? [
                  {
                    productId: line.productId,
                    unitPrice: product.price,
                    quantity: line.quantity,
                    taxMode: product.taxMode,
                    serviceCharge: product.serviceCharge,
                    ...(serviceType ? { serviceType } : {}),
                  },
                ]
              : [],
        ),
        settings.data,
        me.tenant.currency,
        [...adjustments, ...extra],
      );
    },
    [joined, settings.data, me, adjustments],
  );
  // A bill that is exactly what's saved on the server is charged what the server says: the
  // server keeps the prices and charges from when the order was saved (e.g. packaging turned on
  // later doesn't change an open order until it's saved again), and payment is checked against it.
  const saved = useOrder(cart.order?.id).data;
  const computed = useMemo(() => calc([]), [calc]);
  const totals = useMemo(
    () => (saved && computed && sameAsSaved(cart, saved) ? saved.totals : computed),
    [saved, computed, cart],
  );

  const lines = useMemo(() => {
    // Totals lines come back in the order they went in (sold lines only), keyed here by line.
    const byLine = new Map(
      totals?.lines.map((l) => [lineKey(l.productId ?? '', l.serviceType), l]),
    );
    const keyed = joined.map(({ line, serviceType }) => ({
      productId: line.productId,
      serviceType,
    }));
    return joined.map(({ line, product, standard, serviceType }): CartLineView => {
      const key = lineKey(line.productId, serviceType);
      const computed = byLine.get(key);
      const owns = ownsLineAdjustments({ productId: line.productId, serviceType }, keyed);
      const open = !!line.openItem;
      // POS price change (PRICE adjustment) wins over the catalog/location price.
      const catalogPrice = product?.price ?? line.snapshot.price;
      const unitPrice = computed?.unitPrice ?? catalogPrice;
      const lineTotal = multiplyMoney(unitPrice, line.quantity);
      return {
        ...line,
        product,
        unitPrice,
        lineTotal,
        catalogPrice,
        // A price change covers every line of the product, parcel lines included (OFFLINE-19).
        priceOverride: adjustments
          .filter((a) => a.kind === 'PRICE' && a.productId === line.productId)
          .at(-1),
        netTotal: computed?.net ?? lineTotal,
        itemTotal: computed?.itemNet ?? computed?.net ?? lineTotal,
        // An item discount covers every line of the product, parcel lines included (OFFLINE-02).
        discounts: adjustments.filter(
          (a) => a.kind === 'DISCOUNT' && a.scope === 'LINE' && a.productId === line.productId,
        ),
        // A-405: under WARN a line over what's on hand can still be paid (stock goes below zero).
        // An open item (A-418) has no stock: always sellable.
        sellable:
          open ||
          (!!product?.isAvailable &&
            (stockRule === 'WARN' || line.quantity <= sellableQty(product))),
        available: open ? Infinity : sellableQty(product),
        overStock: !open && line.quantity > sellableQty(product),
        priceChanged: !!standard && standard.price.amount !== line.snapshot.price.amount,
        sent: Math.min(cart.order?.saved[key]?.sent ?? 0, line.quantity),
        saved: Math.min(cart.order?.saved[key]?.quantity ?? 0, line.quantity),
        routed: open ? !!line.openItem?.stationId : !!product?.stationId,
        parcel: serviceType === 'TAKEAWAY',
        open,
        sharedAdjustments: !owns,
      };
    });
  }, [joined, totals, adjustments, cart.order, stockRule]);

  const table = orderType === 'DINE_IN' ? (cart.table ?? null) : null;
  const delivery = orderType === 'DELIVERY' ? (cart.delivery ?? null) : null;
  const missing =
    orderType === 'DINE_IN' && !table
      ? 'table'
      : orderType === 'DELIVERY' && !delivery
        ? 'delivery'
        : null;

  const unsent = lines.reduce((s, l) => s + (l.routed ? l.quantity - l.sent : 0), 0);
  const canParcel =
    restaurant && !!me?.features.includes('TABLE_MANAGEMENT') && supports('lineServiceType');
  const parcels = canParcel && orderType === 'DINE_IN' && lines.some((l) => l.parcel);
  const unsaved = cart.order ? lines.reduce((s, l) => s + l.quantity - l.saved, 0) : 0;

  const withKey = useCallback(
    <A extends unknown[]>(fn: (key: string, ...args: A) => void) =>
      (...args: A) => {
        if (key) fn(key, ...args);
      },
    [key],
  );

  return {
    key,
    lines,
    customer: cart.customer ?? null,
    order: cart.order ?? null,
    adjustments,
    restaurant,
    orderType,
    canParcel,
    parcels,
    addTo:
      canParcel && orderType === 'DINE_IN' && cart.addTo === 'TAKEAWAY' ? 'TAKEAWAY' : 'DINE_IN',
    table,
    delivery,
    unsent,
    unsaved,
    backToHold: !!cart.order && !table && (!!cart.order.fromHold || lines.some((l) => l.sent > 0)),
    edited: cart.order
      ? cart.lines.length !== Object.keys(cart.order.saved).length ||
        cart.lines.some((l) => cart.order?.saved[draftLineKey(l)]?.quantity !== l.quantity)
      : cart.lines.length > 0,
    missing,
    selectedId: cart.selectedId,
    lastTouchedId: cart.lastTouchedId,
    totals,
    preview: (extra) => calc([extra]),
    quantities: cart.lines.reduce<Record<string, number>>(
      (q, l) => ({ ...q, [l.productId]: (q[l.productId] ?? 0) + l.quantity }),
      {},
    ),
    payable: lines.length > 0 && lines.every((l) => l.sellable) && !missing,
    kitchenFirst:
      restaurant &&
      orderType === 'DINE_IN' &&
      !!me?.features.includes('KOT') &&
      (settings.data?.kitchenBeforePay ?? true) &&
      unsent > 0,
    sendBeforePay:
      restaurant &&
      orderType === 'DINE_IN' &&
      !!me?.features.includes('KOT') &&
      settings.data?.kitchenBeforePay === false &&
      unsent > 0,
    // The snapshot keeps the standard price (see `joined`), whichever priced copy was tapped.
    add: withKey(
      (k, p: LocationProduct, q?: number) => void store().add(k, byId.get(p.productId) ?? p, q),
    ),
    addOpenItem: withKey((k, item: OpenItemDraft) => void store().addOpenItem(k, item)),
    setQuantity: withKey((k, id: string, q: number) => store().setQuantity(k, id, q)),
    remove: withKey((k, id: string) => store().remove(k, id)),
    select: withKey((k, id: string | null) => store().select(k, id)),
    setCustomer: withKey((k, c: DraftCustomer | null) => store().setCustomer(k, c)),
    setOrderType: withKey((k, type: OrderType, t?: DraftTable | null) =>
      store().setOrderType(k, type, t),
    ),
    setAddTo: withKey((k, to: ServiceType) => store().setAddTo(k, to)),
    setTable: withKey((k, t: DraftTable | null) => store().setTable(k, t)),
    setDelivery: withKey((k, d: DraftDelivery | null) => store().setDelivery(k, d)),
    setNote: withKey((k, id: string, note: string) => store().setNote(k, id, note)),
    linkOrder: withKey((k, o: Order) => store().linkOrder(k, o)),
    loadOrder: withKey((k, o: Order, fromHold?: boolean) => store().loadOrder(k, o, fromHold)),
    addAdjustment: withKey((k, a: SaleAdjustment) => store().addAdjustment(k, a)),
    removeAdjustment: withKey((k, id: string) => store().removeAdjustment(k, id)),
    clear: withKey((k) => store().clear(k)),
  };
}

/**
 * The draft is the saved order as it stands: same items in the same parts and quantities, and
 * the same approved discounts and charges. Then the server's totals are the sale's totals.
 */
function sameAsSaved(cart: DraftCart, order: Order): boolean {
  if (cart.order?.id !== order.id) return false;
  const count = (entries: [string, number][]) => {
    const map = new Map<string, number>();
    for (const [k, q] of entries) if (q > 0) map.set(k, (map.get(k) ?? 0) + q);
    return map;
  };
  const draft = count(cart.lines.map((l) => [draftLineKey(l), l.quantity]));
  const server = count(order.lines.map((l) => [orderLineKey(l), l.quantity]));
  if (draft.size !== server.size) return false;
  for (const [k, q] of draft) if (server.get(k) !== q) return false;
  const ids = (list: { id: string; status?: string }[]) =>
    list
      .filter((a) => a.status !== 'VOIDED')
      .map((a) => a.id)
      .sort()
      .join();
  return ids(cart.adjustments ?? []) === ids(order.adjustments);
}
