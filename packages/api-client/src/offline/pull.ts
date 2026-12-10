import {
  type CashShift,
  NUMBER_SCOPES,
  type NumberScope,
  type SyncChange,
  type SyncSnapshot,
  type SyncWholeEntity,
} from '@rbp/types';
import type { RbpApi } from '../endpoints';
import { isApiError } from '../errors';
import { numbersLock } from './numbers';
import type { OfflineStore, RowEntity } from './store';

/**
 * Data down (plan §5.3): a full snapshot on first use and at opening, then small changes every
 * few minutes. Applying a change twice is harmless (upsert / delete by id), so the feed may
 * overlap after a late commit.
 */

type SyncApi = Pick<RbpApi['sync'], 'snapshot' | 'changes'>;

const WHOLE: Record<SyncWholeEntity, (s: SyncSnapshot) => unknown> = {
  me: (s) => s.me,
  till: (s) => s.till,
  categoryTree: (s) => s.categoryTree,
  quickPad: (s) => s.quickPad,
  kitchenStations: (s) => s.kitchenStations,
  posSettings: (s) => s.posSettings,
  paymentMethods: (s) => s.paymentMethods,
  chargeTypes: (s) => s.chargeTypes,
  promotions: (s) => s.promotions,
  reasons: (s) => s.reasons,
  business: (s) => s.business,
  currentShift: (s) => s.currentShift,
};

export type Numbers = Record<NumberScope, number>;

export const zeroNumbers = (): Numbers =>
  Object.fromEntries(NUMBER_SCOPES.map((s) => [s, 0])) as Numbers;

/** Never go back: the till may have used numbers the server hasn't seen yet. */
export function mergeNumbers(a: Partial<Numbers> | undefined, b: Partial<Numbers> | undefined) {
  const out = zeroNumbers();
  for (const s of NUMBER_SCOPES) out[s] = Math.max(a?.[s] ?? 0, b?.[s] ?? 0);
  return out;
}

export async function applySnapshot(store: OfflineStore, snapshot: SyncSnapshot, now = new Date()) {
  // What the till made and hasn't uploaded is newer than the server's copy: a snapshot keeps it
  // (code review #5): customers added offline, and the shift while its records wait.
  const waiting = await store.outbox();
  const shiftWaiting = waiting.some(
    (e) => e.kind === 'shiftOpen' || e.kind === 'cashEvent' || e.kind === 'shiftClose',
  );
  const ownShift = shiftWaiting ? await store.getWhole('currentShift') : undefined;
  const newCustomers = waiting.flatMap((e) =>
    e.record.kind === 'customer' ? [e.record.data.customer] : [],
  );
  await store.transaction(async () => {
    for (const [entity, pick] of Object.entries(WHOLE) as [
      SyncWholeEntity,
      (s: SyncSnapshot) => unknown,
    ][]) {
      if (entity === 'currentShift' && shiftWaiting) {
        await store.setWhole(entity, ownShift ?? null);
        continue;
      }
      await store.setWhole(entity, pick(snapshot));
    }
    await store.replaceRows('locationProduct', snapshot.locationProducts);
    await store.replaceRows('table', snapshot.tables);
    await store.replaceRows('employee', snapshot.employees);
    await store.replaceRows('customer', snapshot.customers);
    if (newCustomers.length) await store.putRows('customer', newCustomers);
    await store.replaceRows('openOrder', snapshot.openOrders);
    await store.setMeta('cursor', snapshot.cursor);
    await store.setMeta('catalogVersion', snapshot.catalogVersion);
    await store.setMeta('generatedAt', snapshot.generatedAt);
    await store.setMeta('snapshotEtag', snapshot.etag ?? null);
    await store.setMeta('lastPullAt', now.toISOString());
    const numbers = await store.getMeta<Numbers>('numbers');
    await store.setMeta('numbers', mergeNumbers(numbers, snapshot.till.lastNumbers));
    await store.setMeta('owner', {
      tenantId: snapshot.me.tenant.id,
      locationId: snapshot.me.currentLocation?.id ?? null,
      deviceId: snapshot.till.deviceId,
    });
  });
}

/**
 * OFFLINE-15: the server's last numbers (from the changes feed or a heartbeat) move the till's
 * counters on, never back. Under the numbering lock, so a sale numbered meanwhile isn't lost.
 */
export async function raiseNumbers(
  store: OfflineStore,
  last: Partial<Numbers> | undefined,
): Promise<void> {
  if (!last || !NUMBER_SCOPES.some((s) => (last[s] ?? 0) > 0)) return;
  await numbersLock(async () => {
    const numbers = await store.getMeta<Numbers>('numbers');
    const merged = mergeNumbers(numbers, last);
    if (NUMBER_SCOPES.some((s) => merged[s] !== (numbers?.[s] ?? 0))) {
      await store.setMeta('numbers', merged);
    }
  });
}

/** Kinds of upload that change the till's shift: while one waits, the till's copy is newer. */
const SHIFT_KINDS = new Set(['shiftOpen', 'cashEvent', 'shiftClose']);

export async function applyChanges(store: OfflineStore, changes: SyncChange[]) {
  const shiftWaiting =
    changes.some((c) => c.entity === 'cashShift') &&
    (await store.outbox()).some((e) => SHIFT_KINDS.has(e.kind));
  await store.transaction(async () => {
    for (const c of changes) {
      if (c.entity === 'cashShift') {
        if (shiftWaiting) continue;
        const current = await store.getWhole<CashShift | null>('currentShift');
        if (c.op === 'upsert' && c.data.status === 'OPEN') {
          await store.setWhole('currentShift', c.data);
        } else if (current?.id === c.id) {
          // The till's shift was closed (online, or on another screen): none open now.
          await store.setWhole('currentShift', null);
        }
        continue;
      }
      if (c.op === 'replace') {
        await store.setWhole(c.entity, c.data);
        if (c.entity === 'till') {
          const till = c.data as SyncSnapshot['till'];
          const numbers = await store.getMeta<Numbers>('numbers');
          await store.setMeta('numbers', mergeNumbers(numbers, till.lastNumbers));
        }
      } else if (c.op === 'upsert') {
        await store.putRows(c.entity as RowEntity, [c.data as never]);
      } else {
        await store.deleteRows(c.entity, [c.id]);
      }
    }
  });
}

/**
 * Take a full copy. With the last snapshot's ETag (OFFLINE-15): unchanged (304) keeps the copy
 * and counts as fresh. `fresh`: a whole new copy whatever the ETag (after pairing, when the
 * server asks for one, or when the cursor is too old).
 */
export async function pullSnapshot(
  api: SyncApi,
  store: OfflineStore,
  signal?: AbortSignal,
  opts: { fresh?: boolean } = {},
): Promise<SyncSnapshot | null> {
  const etag =
    !opts.fresh && (await store.getMeta<string>('cursor'))
      ? ((await store.getMeta<string>('snapshotEtag')) ?? undefined)
      : undefined;
  const snapshot = await api.snapshot(signal, etag);
  if (!snapshot) {
    const now = new Date().toISOString();
    await store.setMeta('generatedAt', now);
    await store.setMeta('lastPullAt', now);
    return null;
  }
  await applySnapshot(store, snapshot);
  return snapshot;
}

/**
 * Bring the copy up to date. No copy yet, or the server says the cursor is too old
 * (`410 RESNAPSHOT`): take a full snapshot instead.
 */
export async function pullChanges(api: SyncApi, store: OfflineStore, signal?: AbortSignal) {
  let cursor = await store.getMeta<string>('cursor');
  if (!cursor) {
    await pullSnapshot(api, store, signal);
    return { snapshot: true, changes: 0 };
  }
  let count = 0;
  try {
    for (let page = 0; page < 100; page++) {
      const res = await api.changes(cursor, signal);
      await applyChanges(store, res.changes);
      await raiseNumbers(store, res.lastNumbers);
      count += res.changes.length;
      cursor = res.cursor;
      await store.setMeta('cursor', cursor);
      if (!res.hasMore) break;
    }
  } catch (error) {
    if (isApiError(error) && (error.status === 410 || (error.code as string) === 'RESNAPSHOT')) {
      await pullSnapshot(api, store, signal, { fresh: true });
      return { snapshot: true, changes: count };
    }
    throw error;
  }
  await store.setMeta('lastPullAt', new Date().toISOString());
  return { snapshot: false, changes: count };
}
