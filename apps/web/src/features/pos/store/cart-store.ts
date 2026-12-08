import type {
  LocationProduct,
  Money,
  NameTranslations,
  Order,
  OrderType,
  SaleAdjustment,
  ServiceType,
  TaxMode,
} from '@rbp/types';
import { lineKey, newId, openItemKey, orderLineKey } from '@rbp/utils';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { safeJsonStorage } from '@/lib/storage';

/**
 * POS-001 draft sale, kept on the device until the order is created at Pay/Hold.
 * Keyed by tenant:location:device so carts never mix across locations or terminals.
 */
export interface DraftLine {
  lineId: string;
  /** For an open item (A-418): its stand-in key, `openItemKey(lineId)`; no product. */
  productId: string;
  quantity: number;
  addedAt: number;
  /** Special instructions for the kitchen (REQ-343). */
  note?: string;
  /** A-407: TAKEAWAY = a parcel item on a dine-in sale. Absent = the sale's order type. */
  serviceType?: 'TAKEAWAY';
  /** Shown if the product is later switched off here; live price is used while it's sold. */
  snapshot: { name: string; nameTranslations: NameTranslations; code: string; price: Money };
  /**
   * A-418 open item: name and price typed at the till (kept in `snapshot`), with no product, no
   * stock and no kitchen station. Saved with the line's own id so the server keeps it.
   */
  openItem?: { taxMode: TaxMode; serviceCharge: boolean; stationId?: string };
}

/** A-418: what the cashier typed for an open item. */
export interface OpenItemDraft {
  name: string;
  price: Money;
  taxMode: TaxMode;
  serviceCharge?: boolean;
  /** Kitchen station for its KOT; absent = it doesn't go to the kitchen. */
  stationId?: string;
  quantity?: number;
  note?: string;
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
  /** A-407: on a dine-in bill with a takeaway item, where new items go. Absent = dine-in. */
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
      .map((l) => [orderLineKey(l), { lineId: l.id, quantity: l.quantity, sent: l.sentQuantity }]),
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

/**
 * A-407: the bill has a parcel part: a dine-in sale with a parcel (takeaway) line. The order type
 * stays Dine-in; parcel lines come only from "Add items to: Parcel".
 */
export const hasParcels = (cart: DraftCart) =>
  cart.orderType === 'DINE_IN' && cart.lines.some((l) => l.serviceType === 'TAKEAWAY');

/** A-407: the service type a new line gets on this sale. */
export const newLineServiceType = (cart: DraftCart): 'TAKEAWAY' | undefined =>
  cart.orderType === 'DINE_IN' && cart.addTo === 'TAKEAWAY' ? 'TAKEAWAY' : undefined;

/**
 * Select a line. A-407: on a dine-in bill, "Add items to" follows the selected line (picked by the
 * cashier, or the next one after a remove): a parcel line switches it to Parcel, a table line to
 * Table, so + and the next tap land in that part. Nothing selected leaves it as it is.
 */
const selecting = (cart: DraftCart, lineId: string | null): Partial<DraftCart> => {
  const line = cart.lines.find((l) => l.lineId === lineId);
  return line && cart.orderType === 'DINE_IN'
    ? { selectedId: lineId, addTo: line.serviceType ?? 'DINE_IN' }
    : { selectedId: lineId };
};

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
  /** A-418: add an open item (always its own line). */
  addOpenItem: (key: string, item: OpenItemDraft) => DraftLine;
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
  setAddTo: (key: string, addTo: ServiceType) => void;
  /** A-407: move an unsaved line between Dine-in and Takeaway (merging with the same item). */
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
      addOpenItem: (key, item) => {
        const lineId = newId('ln');
        const line: DraftLine = {
          lineId,
          productId: openItemKey(lineId),
          quantity: Math.max(1, Math.min(item.quantity ?? 1, MAX_QUANTITY)),
          addedAt: Date.now(),
          ...(item.note?.trim() ? { note: item.note.trim() } : {}),
          snapshot: {
            name: item.name.trim(),
            nameTranslations: {},
            code: 'OPEN',
            price: item.price,
          },
          openItem: {
            taxMode: item.taxMode,
            serviceCharge: item.serviceCharge ?? false,
            ...(item.stationId ? { stationId: item.stationId } : {}),
          },
        };
        set((s) => ({
          carts: update(s.carts, key, (c) => ({
            ...c,
            lines: [...c.lines, line],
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
              ...(c.selectedId === lineId ? selecting({ ...c, lines }, next) : {}),
              lastTouchedId: null,
            };
          }),
        })),
      select: (key, lineId) =>
        set((s) => ({
          carts: update(s.carts, key, (c) => ({ ...c, ...selecting(c, lineId) })),
        })),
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
              ...(dineIn ? {} : { addTo: 'DINE_IN' as const }),
              lines: dineIn ? c.lines : mergeLines(c.lines.map(withoutServiceType)),
            };
          }),
        })),
      setAddTo: (key, addTo) =>
        set((s) => ({ carts: update(s.carts, key, (c) => ({ ...c, addTo })) })),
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
                .map((l): DraftLine => ({
                  // An open item keeps the saved line's id, so saving it again updates that line.
                  lineId: l.productId === null ? l.id : newId('ln'),
                  productId: l.productId ?? openItemKey(l.id),
                  ...(l.productId === null
                    ? {
                        openItem: {
                          taxMode: l.taxMode,
                          serviceCharge: l.serviceCharge,
                          ...(l.stationId ? { stationId: l.stationId } : {}),
                        },
                      }
                    : {}),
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
