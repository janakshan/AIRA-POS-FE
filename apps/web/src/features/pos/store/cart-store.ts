import type {
  LocationProduct,
  Money,
  NameTranslations,
  Order,
  OrderType,
  SaleAdjustment,
  ServiceType,
} from '@rbp/types';
import { lineKey, newId } from '@rbp/utils';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { safeJsonStorage } from '@/lib/storage';

/**
 * POS-001 draft sale, kept on the device until the order is created at Pay/Hold.
 * Keyed by tenant:location:device so carts never mix across locations or terminals.
 */
export interface DraftLine {
  lineId: string;
  productId: string;
  quantity: number;
  addedAt: number;
  /** Special instructions for the kitchen (REQ-343). */
  note?: string;
  /** A-407: TAKEAWAY = a parcel item on a dine-in sale. Absent = the sale's order type. */
  serviceType?: 'TAKEAWAY';
  /** Shown if the product is later switched off here; live price is used while it's sold. */
  snapshot: { name: string; nameTranslations: NameTranslations; code: string; price: Money };
}

/** POS-003: optional customer on the sale (walk-in when null). */
export interface DraftCustomer {
  id: string;
  name: string;
  /** E.164. */
  phone: string | null;
}

/** The saved order this draft continues (after Hold → Resume, or a failed payment). */
export interface DraftOrderRef {
  id: string;
  number: string;
  /**
   * Quantities saved on the server per line key (product, plus `~TAKEAWAY` for a parcel line,
   * A-407); reducing below them needs PIN + reason.
   */
  saved: Record<string, { lineId: string; quantity: number; sent: number }>;
  /** Opened from a held sale: letting it go unchanged puts it back on hold (A-332). */
  fromHold?: boolean;
}

/** REST-006 delivery details (status lives on the saved order). */
export interface DraftDelivery {
  address: string;
  phone: string;
  instructions?: string;
}

export interface DraftTable {
  id: string;
  name: string;
}

export interface DraftCart {
  lines: DraftLine[];
  order?: DraftOrderRef | null;
  customer?: DraftCustomer | null;
  /** Server-approved discounts/charges (POS-004/005), ACTIVE only. */
  adjustments?: SaleAdjustment[];
  /** Restaurant locations only (P3); unset = the location's default. */
  orderType?: OrderType;
  /** A-407: Takeaway is on as well, on a dine-in sale (parcel items on the table's bill). */
  parcels?: boolean;
  /** A-407: with both on, where new items go. Absent = dine-in. */
  addTo?: ServiceType;
  table?: DraftTable | null;
  delivery?: DraftDelivery | null;
  selectedId: string | null;
  /** Last line added or incremented (scroll + highlight). */
  lastTouchedId: string | null;
}

const orderRef = (order: Order, fromHold?: boolean): DraftOrderRef => ({
  id: order.id,
  number: order.number,
  ...(fromHold ? { fromHold } : {}),
  saved: Object.fromEntries(
    order.lines
      .filter((l) => l.quantity > 0)
      .map((l) => [
        lineKey(l.productId, l.serviceType),
        { lineId: l.id, quantity: l.quantity, sent: l.sentQuantity },
      ]),
  ),
});

export const EMPTY_CART: DraftCart = {
  lines: [],
  order: null,
  customer: null,
  adjustments: [],
  orderType: undefined,
  table: null,
  delivery: null,
  selectedId: null,
  lastTouchedId: null,
};
export const MAX_QUANTITY = 999;

/** A-407: the line key a draft line is saved under (see `DraftOrderRef.saved`). */
export const draftLineKey = (line: Pick<DraftLine, 'productId' | 'serviceType'>) =>
  lineKey(line.productId, line.serviceType);

/** A-407: the service type a new line gets on this sale. */
export const newLineServiceType = (cart: DraftCart): 'TAKEAWAY' | undefined =>
  cart.orderType === 'DINE_IN' && cart.parcels && cart.addTo !== 'DINE_IN' ? 'TAKEAWAY' : undefined;

const isSaved = (cart: DraftCart, line: DraftLine) =>
  (cart.order?.saved[draftLineKey(line)]?.quantity ?? 0) > 0;

/** A parcel line already on the server keeps Takeaway on (A-407). */
export const hasSavedParcel = (cart: DraftCart) =>
  cart.lines.some((l) => l.serviceType === 'TAKEAWAY' && isSaved(cart, l));

const withoutServiceType = (line: DraftLine): DraftLine => {
  const { serviceType: _s, ...rest } = line;
  return rest;
};

/** Lines that ended up with the same product and service type become one (first one kept). */
function mergeLines(lines: DraftLine[]): DraftLine[] {
  const out: DraftLine[] = [];
  for (const line of lines) {
    const same = out.findIndex((l) => draftLineKey(l) === draftLineKey(line));
    const prev = out[same];
    if (!prev) {
      out.push(line);
      continue;
    }
    out[same] = {
      ...prev,
      quantity: Math.min(prev.quantity + line.quantity, MAX_QUANTITY),
      ...(prev.note || line.note ? { note: prev.note ?? line.note } : {}),
    };
  }
  return out;
}

interface CartState {
  carts: Record<string, DraftCart>;
  add: (key: string, product: LocationProduct, quantity?: number) => DraftLine;
  setQuantity: (key: string, lineId: string, quantity: number) => void;
  remove: (key: string, lineId: string) => void;
  select: (key: string, lineId: string | null) => void;
  setCustomer: (key: string, customer: DraftCustomer | null) => void;
  /** Dine-in needs a table; switching away from dine-in drops it (and parcel lines, A-407). */
  setOrderType: (key: string, type: OrderType, table?: DraftTable | null) => void;
  /**
   * A-407: Takeaway on/off on a dine-in sale. On: new items go to Takeaway. Off: unsaved parcel
   * lines move back to dine-in (refused while a saved parcel line exists).
   */
  setParcels: (key: string, on: boolean) => void;
  setAddTo: (key: string, addTo: ServiceType) => void;
  /** A-407: move an unsaved line between Dine-in and Takeaway (merging with the same item). */
  setServiceType: (key: string, lineId: string, serviceType: ServiceType) => void;
  setTable: (key: string, table: DraftTable | null) => void;
  setDelivery: (key: string, delivery: DraftDelivery | null) => void;
  setNote: (key: string, lineId: string, note: string) => void;
  /** Link the draft to a saved order and remember its saved quantities. */
  linkOrder: (key: string, order: Order) => void;
  /** Replace the draft with a resumed order (`fromHold`: it was a held sale). */
  loadOrder: (key: string, order: Order, fromHold?: boolean) => void;
  addAdjustment: (key: string, adjustment: SaleAdjustment) => void;
  removeAdjustment: (key: string, id: string) => void;
  clear: (key: string) => void;
}

const update = (
  carts: Record<string, DraftCart>,
  key: string,
  fn: (cart: DraftCart) => DraftCart,
): Record<string, DraftCart> => ({ ...carts, [key]: fn(carts[key] ?? EMPTY_CART) });

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      carts: {},
      add: (key, product, quantity = 1) => {
        const cart = get().carts[key] ?? EMPTY_CART;
        const serviceType = newLineServiceType(cart);
        const existing = cart.lines.find(
          (l) => l.productId === product.productId && l.serviceType === serviceType,
        );
        const line: DraftLine = existing
          ? { ...existing, quantity: Math.min(existing.quantity + quantity, MAX_QUANTITY) }
          : {
              lineId: newId('ln'),
              productId: product.productId,
              quantity: Math.min(quantity, MAX_QUANTITY),
              addedAt: Date.now(),
              ...(serviceType ? { serviceType } : {}),
              snapshot: {
                name: product.name,
                nameTranslations: product.nameTranslations,
                code: product.code,
                price: product.price,
              },
            };
        set((s) => ({
          carts: update(s.carts, key, (c) => ({
            ...c,
            lines: existing
              ? c.lines.map((l) => (l.lineId === line.lineId ? line : l))
              : [...c.lines, line],
            lastTouchedId: line.lineId,
          })),
        }));
        return line;
      },
      setQuantity: (key, lineId, quantity) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => ({
            ...c,
            lines: c.lines.map((l) =>
              l.lineId === lineId
                ? { ...l, quantity: Math.max(1, Math.min(MAX_QUANTITY, Math.round(quantity))) }
                : l,
            ),
            lastTouchedId: lineId,
          })),
        })),
      remove: (key, lineId) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => {
            const index = c.lines.findIndex((l) => l.lineId === lineId);
            const lines = c.lines.filter((l) => l.lineId !== lineId);
            const removed = c.lines.find((l) => l.lineId === lineId);
            // Keep keyboard users on a nearby line.
            const next = lines[Math.min(index, lines.length - 1)]?.lineId ?? null;
            return {
              ...c,
              lines,
              // An item discount goes with its item (unless the item is still in the other part).
              adjustments: lines.some((l) => l.productId === removed?.productId)
                ? c.adjustments
                : (c.adjustments ?? []).filter(
                    (a) => !(a.scope === 'LINE' && a.productId === removed?.productId),
                  ),
              selectedId: c.selectedId === lineId ? next : c.selectedId,
              lastTouchedId: null,
            };
          }),
        })),
      select: (key, lineId) =>
        set((s) => ({ carts: update(s.carts, key, (c) => ({ ...c, selectedId: lineId })) })),
      setCustomer: (key, customer) =>
        set((s) => ({ carts: update(s.carts, key, (c) => ({ ...c, customer })) })),
      setOrderType: (key, orderType, table) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => {
            const dineIn = orderType === 'DINE_IN';
            return {
              ...c,
              orderType,
              table: dineIn ? (table ?? c.table ?? null) : null,
              // Parcel lines only exist on a dine-in sale; elsewhere every line is the sale's type.
              ...(dineIn ? {} : { parcels: false, addTo: 'DINE_IN' as const }),
              lines: dineIn ? c.lines : mergeLines(c.lines.map(withoutServiceType)),
            };
          }),
        })),
      setParcels: (key, on) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => {
            if (on) return { ...c, parcels: true, addTo: 'TAKEAWAY' };
            if (hasSavedParcel(c)) return c;
            return {
              ...c,
              parcels: false,
              addTo: 'DINE_IN',
              lines: mergeLines(c.lines.map(withoutServiceType)),
            };
          }),
        })),
      setAddTo: (key, addTo) =>
        set((s) => ({ carts: update(s.carts, key, (c) => ({ ...c, addTo })) })),
      setServiceType: (key, lineId, serviceType) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => {
            const line = c.lines.find((l) => l.lineId === lineId);
            if (!line || isSaved(c, line)) return c;
            const moved =
              serviceType === 'TAKEAWAY'
                ? { ...line, serviceType: 'TAKEAWAY' as const }
                : withoutServiceType(line);
            return {
              ...c,
              lines: mergeLines(c.lines.map((l) => (l.lineId === lineId ? moved : l))),
              lastTouchedId: lineId,
            };
          }),
        })),
      setTable: (key, table) =>
        set((s) => ({ carts: update(s.carts, key, (c) => ({ ...c, table })) })),
      setDelivery: (key, delivery) =>
        set((s) => ({ carts: update(s.carts, key, (c) => ({ ...c, delivery })) })),
      setNote: (key, lineId, note) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => ({
            ...c,
            lines: c.lines.map((l) => {
              if (l.lineId !== lineId) return l;
              const { note: _old, ...rest } = l;
              return note.trim() ? { ...rest, note: note.trim() } : rest;
            }),
          })),
        })),
      addAdjustment: (key, adjustment) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => ({
            ...c,
            // A new service-charge override replaces the previous one.
            adjustments: [
              ...(c.adjustments ?? []).filter(
                (a) => !(adjustment.chargeCode === 'SERVICE' && a.chargeCode === 'SERVICE'),
              ),
              adjustment,
            ],
          })),
        })),
      removeAdjustment: (key, id) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => ({
            ...c,
            adjustments: (c.adjustments ?? []).filter((a) => a.id !== id),
          })),
        })),
      linkOrder: (key, order) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => ({
            ...c,
            // Saving keeps "opened from a held sale" for the same order.
            order: orderRef(order, c.order?.id === order.id && c.order.fromHold),
          })),
        })),
      loadOrder: (key, order, fromHold) =>
        set((s) => ({
          carts: {
            ...s.carts,
            [key]: {
              ...EMPTY_CART,
              order: orderRef(order, fromHold),
              customer: order.customer,
              adjustments: order.adjustments,
              orderType: order.type,
              parcels: order.lines.some((l) => l.quantity > 0 && l.serviceType === 'TAKEAWAY'),
              table: order.table,
              delivery: order.delivery
                ? {
                    address: order.delivery.address,
                    phone: order.delivery.phone,
                    ...(order.delivery.instructions
                      ? { instructions: order.delivery.instructions }
                      : {}),
                  }
                : null,
              lines: order.lines
                .filter((l) => l.quantity > 0)
                .map((l) => ({
                  lineId: newId('ln'),
                  productId: l.productId,
                  quantity: l.quantity,
                  addedAt: Date.now(),
                  ...(l.note ? { note: l.note } : {}),
                  ...(l.serviceType === 'TAKEAWAY' ? { serviceType: 'TAKEAWAY' as const } : {}),
                  snapshot: {
                    name: l.name,
                    nameTranslations: l.nameTranslations,
                    code: l.code,
                    price: l.unitPrice,
                  },
                })),
            },
          },
        })),
      clear: (key) => set((s) => ({ carts: { ...s.carts, [key]: EMPTY_CART } })),
    }),
    { name: 'rbp.pos.carts', storage: safeJsonStorage, partialize: ({ carts }) => ({ carts }) },
  ),
);
