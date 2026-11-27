import type { Customer } from '@rbp/types';
import { formatPhone } from '@rbp/utils';
import type { DraftCustomer } from '../store/cart-store';

/** A customer as the sale keeps it: id, name and primary (else first) phone. */
export const toDraft = (c: Customer): DraftCustomer => ({
  id: c.id,
  name: c.name,
  phone: c.phones.find((p) => p.primary)?.number ?? c.phones[0]?.number ?? null,
});

/** "Name · 077 123 4567": who a phone order is for, as its KOT prints it (A-330). */
export const customerLabel = (c: DraftCustomer) =>
  [c.name, c.phone && formatPhone(c.phone)].filter(Boolean).join(' · ');

/**
 * What a phone order is held under on Current Sales: the phone number, which is what the caller
 * gives when they come in; the name only when there's no number (A-330).
 */
export const heldLabel = (c: DraftCustomer) => (c.phone ? formatPhone(c.phone) : c.name);
