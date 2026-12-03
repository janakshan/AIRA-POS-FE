import type { Kot, Permission } from '@rbp/types';
import { api } from '@/lib/api';
import { supports } from '@/lib/integration';
import { safeLocalStorage } from '@/lib/storage';

/**
 * Who can list and print a sale's kitchen tickets: GET /kots, GET /kots/{id} and
 * POST /kots/{id}/print take `kot.view` or `pos.sale.create` (pos_backend 6ef8408), so a
 * cashier reprints the KOTs of a sale they rang up.
 */
export const canPrintKots = (can: (permission: Permission) => boolean) =>
  can('kot.view') || can('pos.sale.create');

const KEY = 'rbp.printedKots';
/** Enough for several busy days on one till; the oldest drop off first. */
const KEEP = 500;

const load = (): string[] => {
  try {
    const raw = safeLocalStorage.getItem(KEY);
    const ids: unknown = raw ? JSON.parse(raw as string) : [];
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

let ids: string[] | null = null;
const list = () => (ids ??= load());

/**
 * Kitchen tickets printed on this till (A-408), kept in the browser so a reload doesn't forget
 * them. The server also counts prints (capability `kotPrints`), so a ticket's own `printCount`
 * covers every till; this list covers a print whose record hasn't reached the server.
 */
export const printedKots = {
  has: (id: string) => list().includes(id),
  add: (id: string) => {
    if (list().includes(id)) return;
    ids = [...list(), id].slice(-KEEP);
    void safeLocalStorage.setItem(KEY, JSON.stringify(ids));
  },
  clear: () => {
    ids = [];
    void safeLocalStorage.removeItem(KEY);
  },
};

/** Printed before, on any till the server knows of or on this one: the paper says COPY. */
export const wasPrinted = (kot: Kot) => (kot.printCount ?? 0) > 0 || printedKots.has(kot.id);

/**
 * A ticket is about to print: whether it's a COPY, and record the print (A-408). The server
 * call runs in the background and never holds up or blocks the print: a kitchen without its
 * ticket is worse than a print missing from the count.
 */
export function recordKotPrint(kot: Kot): boolean {
  const copy = wasPrinted(kot);
  printedKots.add(kot.id);
  if (supports('kotPrints')) {
    api.kots.print(kot.id).catch((e: unknown) => {
      console.warn('[POS] KOT print not recorded', kot.number, e);
    });
  }
  return copy;
}
