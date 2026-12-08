import type { OfflineStore, OutboxEntry } from '@rbp/api-client';
import Dexie, { type Table } from 'dexie';

/**
 * The offline till's copy in IndexedDB (plan §5.6). Four tables: whole collections by name,
 * rows by entity + id, small meta values, and the outbox. A schema change gets a new Dexie
 * version with an upgrade that keeps the outbox (records made offline are never dropped).
 */

interface WholeRow {
  key: string;
  value: unknown;
}
interface DataRow {
  entity: string;
  id: string;
  value: unknown;
}
interface MetaRow {
  key: string;
  value: unknown;
}

class TillDb extends Dexie {
  whole!: Table<WholeRow, string>;
  rows!: Table<DataRow, [string, string]>;
  meta!: Table<MetaRow, string>;
  outbox!: Table<OutboxEntry, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      whole: 'key',
      rows: '[entity+id], entity',
      meta: 'key',
      outbox: 'id, seq, status',
    });
  }
}

const idOf = (row: unknown) => {
  const r = row as { id?: string; productId?: string };
  const id = r.id ?? r.productId;
  if (!id) throw new Error('A row needs an id');
  return id;
};

export const OFFLINE_DB_NAME = 'rbp-offline-till';

export function createDexieStore(name = OFFLINE_DB_NAME): OfflineStore & { close(): void } {
  const db = new TillDb(name);
  const all = [db.whole, db.rows, db.meta, db.outbox];
  return {
    getWhole: async <T>(entity: string) => (await db.whole.get(entity))?.value as T | undefined,
    setWhole: async (entity, value) => {
      await db.whole.put({ key: entity, value });
    },
    rows: async (entity) =>
      (await db.rows.where('entity').equals(entity).toArray()).map((r) => r.value) as never,
    row: async (entity, id) => (await db.rows.get([entity, id]))?.value as never,
    putRows: async (entity, rows) => {
      await db.rows.bulkPut(rows.map((value) => ({ entity, id: idOf(value), value })));
    },
    deleteRows: async (entity, ids) => {
      await db.rows.bulkDelete(ids.map((id) => [entity, id] as [string, string]));
    },
    replaceRows: async (entity, rows) => {
      await db.transaction('rw', db.rows, async () => {
        await db.rows.where('entity').equals(entity).delete();
        await db.rows.bulkPut(rows.map((value) => ({ entity, id: idOf(value), value })));
      });
    },
    getMeta: async <T>(key: string) => (await db.meta.get(key))?.value as T | undefined,
    setMeta: async (key, value) => {
      await db.meta.put({ key, value });
    },
    putOutbox: async (entry) => {
      await db.transaction('rw', db.outbox, async () => {
        const existing = await db.outbox.get(entry.id);
        const last = await db.outbox.orderBy('seq').last();
        await db.outbox.put({ ...entry, seq: existing?.seq ?? (last?.seq ?? 0) + 1 });
      });
    },
    outbox: () => db.outbox.orderBy('seq').toArray(),
    updateOutbox: async (id, patch) => {
      await db.outbox.update(id, patch);
    },
    removeOutbox: async (ids) => {
      await db.outbox.bulkDelete(ids);
    },
    transaction: (work) => db.transaction('rw', all, work),
    clearAll: async () => {
      await db.transaction('rw', all, async () => {
        await Promise.all(all.map((t) => t.clear()));
      });
    },
    close: () => db.close(),
  };
}
