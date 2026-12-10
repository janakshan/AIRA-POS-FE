import { OUTBOX_KIND_ORDER, type Order, type UploadResult } from '@rbp/types';
import type { RbpApi } from '../endpoints';
import { OFFLINE_SCHEMA_VERSION, RECENT_DAYS } from './engine';
import type { OfflineStore, OutboxEntry } from './store';

/**
 * Data up (plan §5.4): the outbox goes to `/sync/upload` in batches, oldest first, what others
 * depend on first (shift open, new customers, then sales…). A record leaves the outbox only
 * when the server answered for it; if the till changed it while it was on its way, the newer
 * version stays and goes next time.
 */

export const UPLOAD_BATCH = 50;
/** After this many failed tries a record stops blocking the others and waits for a person. */
export const MAX_ATTEMPTS = 8;
/** A record waiting for another to be uploaded first (`retry: true`) gets more tries. */
export const MAX_WAITING_ATTEMPTS = 60;

/**
 * How many tries a refused record gets (OFFLINE-11): none more when the server says it will never
 * take it (`retry: false`: bad data, id conflict, too old), more while it waits for something.
 */
export function attemptsFor(answer: Extract<UploadResult, { result: 'REJECTED' }>): number {
  if (answer.error.retry === false) return 1;
  if (answer.error.retry === true) return MAX_WAITING_ATTEMPTS;
  return MAX_ATTEMPTS;
}

export interface PushResult {
  sent: number;
  saved: number;
  flagged: number;
  rejected: number;
  /** Still waiting (changed while uploading, or a retryable refusal). */
  pending: number;
}

const finished = (o: Order) => o.status !== 'OPEN' && o.status !== 'HELD';

/**
 * Oldest first, what others depend on first, one shift at a time: everything made before a
 * shift was closed goes up before anything made after it (the next shift's opening, its sales).
 * Sorting by kind alone sent "open shift 2" before "close shift 1" → SHIFT_OVERLAP (code review
 * #3, FRONTEND_TICKET_OFFLINE_21).
 */
export function uploadOrder(entries: OutboxEntry[]): OutboxEntry[] {
  const closes = entries
    .filter((e) => e.kind === 'shiftClose')
    .map((e) => e.seq)
    .sort((a, b) => a - b);
  const shiftOf = (e: OutboxEntry) => closes.filter((c) => c < e.seq).length;
  return [...entries].sort(
    (a, b) =>
      shiftOf(a) - shiftOf(b) ||
      OUTBOX_KIND_ORDER[a.kind] - OUTBOX_KIND_ORDER[b.kind] ||
      a.seq - b.seq,
  );
}

export async function pushOutbox(
  api: Pick<RbpApi['sync'], 'upload'>,
  store: OfflineStore,
  info: { deviceId: string; appVersion: string; now?: () => Date; deviceKey?: string },
): Promise<PushResult> {
  const now = info.now ?? (() => new Date());
  const result: PushResult = { sent: 0, saved: 0, flagged: 0, rejected: 0, pending: 0 };
  const queue = uploadOrder((await store.outbox()).filter((e) => e.status === 'pending'));
  for (let i = 0; i < queue.length; i += UPLOAD_BATCH) {
    const batch = queue.slice(i, i + UPLOAD_BATCH);
    const res = await api.upload(
      {
        deviceId: info.deviceId,
        deviceTime: now().toISOString(),
        appVersion: info.appVersion,
        schemaVersion: OFFLINE_SCHEMA_VERSION,
        records: batch.map((e) => e.record),
      },
      info.deviceKey ? { deviceKey: info.deviceKey } : undefined,
    );
    result.sent += batch.length;
    const byId = new Map(res.results.map((r) => [r.id, r]));
    const current = new Map((await store.outbox()).map((e) => [e.id, e]));
    for (const entry of batch) {
      const answer = byId.get(entry.id);
      const latest = current.get(entry.id);
      const unchanged = latest?.updatedAt === entry.updatedAt;
      if (!answer) {
        result.pending++;
        continue;
      }
      if (answer.result === 'REJECTED') {
        await reject(store, entry, answer, unchanged);
        if (unchanged && entry.attempts + 1 >= attemptsFor(answer)) result.rejected++;
        else result.pending++;
        continue;
      }
      if (answer.result === 'NEEDS_ATTENTION') result.flagged++;
      result.saved++;
      if (!unchanged) {
        result.pending++;
        continue;
      }
      await store.transaction(async () => {
        await store.removeOutbox([entry.id]);
        await settle(store, entry);
      });
    }
  }
  await store.setMeta('lastPushAt', now().toISOString());
  return result;
}

async function reject(
  store: OfflineStore,
  entry: OutboxEntry,
  answer: Extract<UploadResult, { result: 'REJECTED' }>,
  unchanged: boolean,
) {
  if (!unchanged) return;
  const attempts = entry.attempts + 1;
  await store.updateOutbox(entry.id, {
    attempts,
    lastError: answer.error.code,
    result: answer,
    // Keep trying a few times (the server may just be missing something uploaded later).
    status: attempts >= attemptsFor(answer) ? 'rejected' : 'pending',
  });
}

/** The server has it now: the till's own copy steps back. */
async function settle(store: OfflineStore, entry: OutboxEntry) {
  if (entry.record.kind !== 'order') return;
  const order = (await store.row('localOrder', entry.id)) ?? entry.record.data.order;
  await store.deleteRows('localOrder', [entry.id]);
  if (finished(order)) {
    await store.putRows('recentOrder', [order]);
    await store.deleteRows('openOrder', [entry.id]);
  } else {
    // The changes feed brings the server's copy; until then keep the till's.
    await store.putRows('openOrder', [order]);
  }
}

/** Forget finished sales and kitchen tickets older than the returns window (D14). */
export async function pruneOld(store: OfflineStore, now = new Date()) {
  const cutoff = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString();
  const old = (await store.rows('recentOrder')).filter((o) => (o.paidAt ?? o.createdAt) < cutoff);
  await store.deleteRows(
    'recentOrder',
    old.map((o) => o.id),
  );
  const waiting = new Set((await store.outbox()).map((e) => e.id));
  const kots = (await store.rows('localKot')).filter(
    (k) => k.createdAt < cutoff && !waiting.has(k.orderId),
  );
  await store.deleteRows(
    'localKot',
    kots.map((k) => k.id),
  );
  return { orders: old.length, kots: kots.length };
}

/**
 * A person looked at a refused record and wants it sent again (FRONTEND_TICKET_OFFLINE_05):
 * it gets a fresh set of tries with the next sync. `undefined` = every refused record.
 */
export async function retryRejected(store: OfflineStore, ids?: string[]): Promise<number> {
  const refused = (await store.outbox()).filter(
    (e) => e.status === 'rejected' && (!ids || ids.includes(e.id)),
  );
  for (const e of refused) await store.updateOutbox(e.id, { status: 'pending', attempts: 0 });
  return refused.length;
}
