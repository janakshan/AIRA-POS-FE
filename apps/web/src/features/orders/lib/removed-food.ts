import type { Kot, PreparedDisposition } from '@rbp/types';

/** One removed item on a CANCEL kitchen ticket. */
export interface RemovedFoodEntry {
  kotId: string;
  itemId: string;
  name: string;
  quantity: number;
  disposition: PreparedDisposition;
}

/**
 * A-403: every item taken back from the kitchen on this sale, oldest first, from its CANCEL
 * tickets (each ticket item is one removal).
 */
export function removedFood(kots: Kot[] | undefined): RemovedFoodEntry[] {
  return (kots ?? [])
    .filter((kot) => kot.kind === 'CANCEL')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((kot) =>
      kot.items.flatMap((item) =>
        item.id
          ? [
              {
                kotId: kot.id,
                itemId: item.id,
                name: item.name,
                quantity: item.quantity,
                disposition: item.disposition ?? ('NOT_PREPARED' as PreparedDisposition),
              },
            ]
          : [],
      ),
    );
}
