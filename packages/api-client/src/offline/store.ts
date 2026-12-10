import type {
  Customer,
  Kot,
  LocationProduct,
  OfflineEmployee,
  Order,
  OutboxKind,
  RestaurantTable,
  SaleAdjustment,
  SyncRowEntity,
  SyncWholeEntity,
  UploadRecord,
  UploadResult,
} from '@rbp/types';

/**
 * What the offline till keeps (plan §5.3, §5.4): the copy of the server's data, the outbox of
 * things done offline, and a little state. The app stores it in IndexedDB (Dexie); tests use
 * {@link createMemoryStore}. Every method is async because IndexedDB is.
 */

/** Rows the till keeps besides the server's collections. */
export type LocalRowEntity =
  /** Orders made or changed on this till (open ones, and finished ones for 7 days, D14). */
  | 'localOrder'
  /** Kitchen tickets printed at the till while offline. */
  | 'localKot'
  /** Finished orders the till knows (paid online or uploaded), for returns and reprints (7 days). */
  | 'recentOrder'
  /** Discounts / charges approved offline, until their order is saved. */
  | 'localAdjustment';

export type RowEntity = SyncRowEntity | LocalRowEntity;

export interface RowTypes {
  locationProduct: LocationProduct;
  table: RestaurantTable;
  employee: OfflineEmployee;
  customer: Customer;
  openOrder: Order;
  localOrder: Order;
  localKot: Kot;
  recentOrder: Order;
  localAdjustment: SaleAdjustment;
}

export type OutboxStatus = 'pending' | 'rejected';

export interface OutboxEntry {
  /** The record's own id (order id, return id…). One entry per id: a later change replaces it. */
  id: string;
  kind: OutboxKind;
  record: UploadRecord;
  status: OutboxStatus;
  /** Insertion order, so uploads keep the order things happened in. */
  seq: number;
  attempts: number;
  lastError?: string;
  /** The server's answer when it refused the record (status `rejected`). */
  result?: UploadResult;
  appVersion: string;
  schemaVersion: number;
  updatedAt: string;
}

/** Small values: cursor, catalogVersion, last sync, till numbers, PIN lock-outs… */
export type MetaKey =
  | 'cursor'
  | 'catalogVersion'
  | 'generatedAt'
  /** The last snapshot's ETag, sent as If-None-Match (OFFLINE-15). */
  | 'snapshotEtag'
  | 'lastPullAt'
  | 'lastPushAt'
  | 'clockSkewMs'
  /** Highest number used per scope on this till (`Record<NumberScope, number>`). */
  | 'numbers'
  /** Who is selling on this till offline (D18). */
  | 'activeEmployee'
  /** Wrong offline PIN tries per employee (`Record<employeeId, { count, until }>`). */
  | 'pinTries'
  /** The tenant / location / device the copy belongs to. */
  | 'owner'
  /**
   * OFFLINE-10: this browser paired the device (`true`), or the server said it isn't paired
   * (`false`). The device key from pairing is kept under `deviceKey`.
   */
  | 'paired'
  | 'deviceKey'
  /** Receipt prints per order id, for ORIGINAL / REPRINT. */
  | 'prints'
  /** Last time the copy was checked complete enough to sell offline. */
  | 'readyAt';

export interface OfflineStore {
  getWhole<T>(entity: SyncWholeEntity): Promise<T | undefined>;
  setWhole(entity: SyncWholeEntity, value: unknown): Promise<void>;

  rows<E extends RowEntity>(entity: E): Promise<RowTypes[E][]>;
  row<E extends RowEntity>(entity: E, id: string): Promise<RowTypes[E] | undefined>;
  putRows<E extends RowEntity>(entity: E, rows: RowTypes[E][]): Promise<void>;
  deleteRows(entity: RowEntity, ids: string[]): Promise<void>;
  /** Replace every row of the entity. */
  replaceRows<E extends RowEntity>(entity: E, rows: RowTypes[E][]): Promise<void>;

  getMeta<T>(key: MetaKey): Promise<T | undefined>;
  setMeta(key: MetaKey, value: unknown): Promise<void>;

  /** Add or replace (same id) an outbox record; keeps its first `seq`. */
  putOutbox(entry: Omit<OutboxEntry, 'seq'>): Promise<void>;
  outbox(): Promise<OutboxEntry[]>;
  updateOutbox(id: string, patch: Partial<OutboxEntry>): Promise<void>;
  removeOutbox(ids: string[]): Promise<void>;

  /** Run several writes together (one IndexedDB transaction). */
  transaction<T>(work: () => Promise<T>): Promise<T>;
  /** Forget everything (device removed, other tenant signed in). Never while records wait. */
  clearAll(): Promise<void>;
}

/** An in-memory store, for tests and as the reference behaviour. */
export function createMemoryStore(): OfflineStore {
  const whole = new Map<string, unknown>();
  const rowMaps = new Map<string, Map<string, unknown>>();
  const meta = new Map<string, unknown>();
  const out = new Map<string, OutboxEntry>();
  let seq = 0;
  const clone = <T>(v: T): T => (v === undefined ? v : (structuredClone(v) as T));
  const map = (entity: string) => {
    let m = rowMaps.get(entity);
    if (!m) rowMaps.set(entity, (m = new Map()));
    return m;
  };
  const idOf = (row: unknown) => {
    const r = row as { id?: string; productId?: string };
    const id = r.id ?? r.productId;
    if (!id) throw new Error('A row needs an id');
    return id;
  };
  return {
    getWhole: async <T>(entity: SyncWholeEntity) => clone(whole.get(entity) as T | undefined),
    setWhole: async (entity, value) => {
      whole.set(entity, clone(value));
    },
    rows: async (entity) => [...map(entity).values()].map(clone) as never,
    row: async (entity, id) => clone(map(entity).get(id)) as never,
    putRows: async (entity, rows) => {
      for (const r of rows) map(entity).set(idOf(r), clone(r));
    },
    deleteRows: async (entity, ids) => {
      for (const id of ids) map(entity).delete(id);
    },
    replaceRows: async (entity, rows) => {
      const m = map(entity);
      m.clear();
      for (const r of rows) m.set(idOf(r), clone(r));
    },
    getMeta: async <T>(key: MetaKey) => clone(meta.get(key) as T | undefined),
    setMeta: async (key, value) => {
      meta.set(key, clone(value));
    },
    putOutbox: async (entry) => {
      const existing = out.get(entry.id);
      out.set(entry.id, clone({ ...entry, seq: existing?.seq ?? ++seq }));
    },
    outbox: async () => [...out.values()].sort((a, b) => a.seq - b.seq).map(clone),
    updateOutbox: async (id, patch) => {
      const e = out.get(id);
      if (e) out.set(id, { ...e, ...clone(patch) });
    },
    removeOutbox: async (ids) => {
      for (const id of ids) out.delete(id);
    },
    transaction: (work) => work(),
    clearAll: async () => {
      whole.clear();
      rowMaps.clear();
      meta.clear();
      out.clear();
    },
  };
}
