import type { OrderLine, OrderLineInput } from '@rbp/types';
import { openItemKey } from '@rbp/utils';

/** A-418: an open item's name is 1–60 characters (BACKEND_TICKET_OFFLINE_05). */
export const OPEN_ITEM_NAME_MAX = 60;

/** A saved line's product key for totals lookups: its product, or an open item's stand-in. */
export const lineProductKey = (line: Pick<OrderLine, 'id' | 'productId'>): string =>
  line.productId ?? openItemKey(line.id);

/**
 * A saved line sent back as it is (hold back): a catalogue line by product, an open item (A-418)
 * with its own id, name and price so the server keeps the same line.
 */
export function savedLineInput(line: OrderLine): OrderLineInput {
  const common = {
    quantity: line.quantity,
    ...(line.note ? { note: line.note } : {}),
  };
  if (line.productId === null) {
    return {
      ...common,
      id: line.id,
      openItem: {
        name: line.name,
        unitPrice: line.unitPrice.amount,
        taxMode: line.taxMode,
        serviceCharge: line.serviceCharge,
        ...(line.stationId ? { stationId: line.stationId } : {}),
      },
    };
  }
  return {
    ...common,
    productId: line.productId,
    ...(line.serviceType ? { serviceType: line.serviceType } : {}),
  };
}
