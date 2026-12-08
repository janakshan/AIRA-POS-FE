import {
  createConnectionMonitor,
  createMemoryStore,
  createOfflineTill,
  isTillCode,
  type OfflineStore,
  pruneOld,
  pullChanges,
  pullSnapshot,
  pushOutbox,
  type RbpApi,
  type RequestDoneInfo,
  retryRejected,
  withOfflineTill,
} from '@rbp/api-client';
import type { MeResponse, OfflineEmployee, OutboxKind, SyncTill, UploadRecord } from '@rbp/types';
import { onlineManager } from '@tanstack/react-query';
import { createDexieStore } from './db';
import {
  isReady,
  NOT_READY,
  type ReadyChecks,
  STALE_AFTER_MS,
  useOfflineStore,
} from './offline-store';
import { checkOfflinePin } from './pin-check';

/**
 * The offline till, put together (plan §5, §11): the local copy, the till engine, the connection
 * monitor and the sync worker. `api` is what the app uses: the server while it answers, the till
 * while it doesn't. Nothing runs until `start()`, and only on an offline till.
 */

const SYNC_EVERY_MS = 60_000;
/** A full snapshot at least this often (prices, staff…), even if the changes feed works. */
const SNAPSHOT_EVERY_MS = 6 * 60 * 60_000;
const FRESH_MS = 24 * 60 * 60_000;
const LOCK = 'rbp-offline-sync';
/** Permissions that make an employee able to approve at the till (for the "ready" check). */
const MANAGER_PERMISSIONS = ['pos.order.void', 'pos.refund', 'pos.discount.apply'];

const appVersion = typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : 'dev';

function openStore(): OfflineStore {
  return typeof indexedDB === 'undefined' ? createMemoryStore() : createDexieStore();
}

/** Run with the cross-tab lock, so only one tab of this device syncs and numbers (plan §5.5). */
async function withLock<T>(work: () => Promise<T>): Promise<T | undefined> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return work();
  return locks.request(LOCK, { ifAvailable: true }, async (lock) =>
    lock ? work() : undefined,
  ) as Promise<T | undefined>;
}

export function createOfflineRuntime(online: RbpApi) {
  const base = openStore();
  const ui = useOfflineStore;
  // The till's counts (header badge, banner, sign-out guard) follow each sale made offline at
  // once, not only at the next sync: refresh them whenever the outbox changes.
  let countTimer: ReturnType<typeof setTimeout> | null = null;
  const outboxChanged = () => {
    if (countTimer) return;
    countTimer = setTimeout(() => {
      countTimer = null;
      void refreshCounts().catch(() => undefined);
    }, 50);
  };
  const store: OfflineStore = {
    ...base,
    putOutbox: async (entry) => {
      await base.putOutbox(entry);
      outboxChanged();
    },
    removeOutbox: async (ids) => {
      await base.removeOutbox(ids);
      outboxChanged();
    },
  };
  const till = createOfflineTill({ store, appVersion, checkPin: checkOfflinePin });
  const monitor = createConnectionMonitor({
    probe: async () => {
      try {
        await online.system.health();
        return true;
      } catch {
        return false;
      }
    },
    browserOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
  });
  if (ui.getState().manual) monitor.setManualOffline(true);

  const isOffline = () => monitor.getState().status === 'offline';
  const api = withOfflineTill(online, till, {
    enabled: () => ui.getState().enabled,
    offline: isOffline,
  });

  let timer: ReturnType<typeof setInterval> | null = null;
  let started = false;
  let running: Promise<void> | null = null;
  const cleanups: (() => void)[] = [];

  async function refreshCounts() {
    const outbox = await store.outbox();
    const pending = outbox.filter((e) => e.status === 'pending');
    const oldest = pending.map((e) => e.record.createdAt).sort()[0] ?? null;
    ui.getState().setSync({
      pending: pending.length,
      rejected: outbox.length - pending.length,
      oldestPendingAt: oldest,
      stale: !!oldest && Date.now() - new Date(oldest).getTime() > STALE_AFTER_MS,
      lastPullAt: (await store.getMeta<string>('lastPullAt')) ?? null,
      lastPushAt: (await store.getMeta<string>('lastPushAt')) ?? null,
    });
  }

  async function checkReady(): Promise<ReadyChecks> {
    const lastPullAt = await store.getMeta<string>('lastPullAt');
    const tillInfo = await store.getWhole<SyncTill>('till');
    const employees = (await store.rows('employee')) as OfflineEmployee[];
    const persisted =
      typeof navigator !== 'undefined' && navigator.storage?.persisted
        ? await navigator.storage.persisted().catch(() => false)
        : false;
    const installed =
      typeof window !== 'undefined' && !!window.matchMedia?.('(display-mode: standalone)').matches;
    const ready: ReadyChecks = {
      fresh: !!lastPullAt && Date.now() - new Date(lastPullAt).getTime() < FRESH_MS,
      tillCode: !!tillInfo?.offlineTill && isTillCode(tillInfo.tillCode),
      pins: employees.some(
        (e) =>
          e.isActive &&
          !!e.offlinePinCheck &&
          MANAGER_PERMISSIONS.some((p) => e.permissions.includes(p)),
      ),
      persisted,
      installed,
    };
    ui.getState().setReady(ready);
    return ready;
  }

  /** Upload, then bring the copy up to date, then say how the till is. One at a time. */
  function syncNow(opts: { snapshot?: boolean } = {}): Promise<void> {
    if (running) return running;
    running = (async () => {
      if (!ui.getState().enabled || isOffline()) return;
      ui.getState().setSync({ syncing: true, lastError: null });
      try {
        await withLock(async () => {
          const deviceId = (await till.reads.me().catch(() => null))?.device?.id ?? '';
          if ((await store.outbox()).length) {
            await pushOutbox(online.sync, store, { deviceId, appVersion });
          }
          const lastSnapshot = await store.getMeta<string>('generatedAt');
          const old =
            !lastSnapshot || Date.now() - new Date(lastSnapshot).getTime() > SNAPSHOT_EVERY_MS;
          if (opts.snapshot || old) await pullSnapshot(online.sync, store);
          else await pullChanges(online.sync, store);
          await pruneOld(store);
          await refreshCounts();
          const ready = await checkReady();
          const sync = ui.getState().sync;
          await online.sync
            .heartbeat({
              deviceId,
              pendingRecords: sync.pending,
              oldestPendingAt: sync.oldestPendingAt,
              appVersion,
              catalogVersion: (await store.getMeta<string>('catalogVersion')) ?? null,
              offlineReady: isReady(ready),
            })
            .catch(() => undefined);
        });
      } catch (error) {
        ui.getState().setSync({
          lastError: error instanceof Error ? error.message : String(error),
        });
      } finally {
        ui.getState().setSync({ syncing: false });
        await refreshCounts().catch(() => undefined);
        running = null;
      }
    })();
    return running;
  }

  /** Queries keep running while offline on an offline till: they are answered from the copy (B3). */
  function bindOnlineManager(enabled: boolean) {
    if (enabled) {
      onlineManager.setEventListener((setOnline) => {
        setOnline(true);
        return () => undefined;
      });
    } else {
      onlineManager.setEventListener((setOnline) => {
        const on = () => setOnline(true);
        const off = () => setOnline(false);
        window.addEventListener('online', on);
        window.addEventListener('offline', off);
        setOnline(navigator.onLine);
        return () => {
          window.removeEventListener('online', on);
          window.removeEventListener('offline', off);
        };
      });
    }
  }

  function start() {
    if (started || typeof window === 'undefined') return;
    started = true;
    bindOnlineManager(true);
    const onOnline = () => monitor.setBrowserOnline(true);
    const onOffline = () => monitor.setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    cleanups.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    });
    let wasOffline = isOffline();
    cleanups.push(
      monitor.subscribe((s) => {
        ui.getState().setConnection({ status: s.status, reason: s.reason, since: s.since });
        // Back online: upload what was made offline straight away.
        if (wasOffline && s.status === 'online') void syncNow();
        wasOffline = s.status === 'offline';
      }),
    );
    const s = monitor.getState();
    ui.getState().setConnection({ status: s.status, reason: s.reason, since: s.since });
    // Keep the copy on disk when space runs low (plan §5.5).
    void navigator.storage?.persist?.().catch(() => false);
    timer = setInterval(() => void syncNow(), SYNC_EVERY_MS);
    void refreshCounts();
    void syncNow({ snapshot: true });
  }

  function stop() {
    if (!started) return;
    started = false;
    if (timer) clearInterval(timer);
    timer = null;
    for (const c of cleanups.splice(0)) c();
    bindOnlineManager(false);
  }

  /**
   * Called with every fresh /me: is this device an offline till of a business with offline
   * selling on? A copy left by another business or location is cleared (if nothing waits).
   */
  async function updateFromMe(me: MeResponse) {
    const enabled =
      !!me.tenant.offlineSelling && !!me.device?.offlineTill && isTillCode(me.device.tillCode);
    const owner = await store.getMeta<{ tenantId: string; locationId: string | null }>('owner');
    if (
      owner &&
      (owner.tenantId !== me.tenant.id || owner.locationId !== (me.currentLocation?.id ?? null)) &&
      !(await store.outbox()).length
    ) {
      await store.clearAll();
    }
    if (enabled !== ui.getState().enabled) ui.getState().setEnabled(enabled);
    if (enabled) {
      start();
      return;
    }
    stop();
    // No longer an offline till (device removed, switched off, or the shop turned offline
    // selling off): the copy holds customers' names and phones, so it goes once nothing waits.
    if (owner && !(await store.outbox()).length) await store.clearAll();
  }

  // Opened offline on an offline till: queries must run (from the copy) before /me answers (B1).
  if (ui.getState().enabled && typeof window !== 'undefined') bindOnlineManager(true);

  return {
    api,
    store,
    till,
    monitor,
    start,
    stop,
    syncNow,
    updateFromMe,
    checkReady,
    refreshCounts,
    /** Records the server refused after every try, for the sync panel (FRONTEND_TICKET_OFFLINE_05). */
    async refused(): Promise<RefusedRecord[]> {
      return (await store.outbox())
        .filter((e) => e.status === 'rejected')
        .sort((a, b) => a.seq - b.seq)
        .map((e) => ({
          id: e.id,
          kind: e.kind,
          label: recordLabel(e.record),
          createdAt: e.record.createdAt,
          error: e.lastError ?? null,
          message: e.result?.result === 'REJECTED' ? (e.result.error.message ?? null) : null,
        }));
    },
    /** Send refused records again with a fresh set of tries (all of them without ids). */
    async retry(ids?: string[]) {
      const n = await retryRejected(store, ids);
      await refreshCounts();
      if (n && !isOffline()) void syncNow();
      return n;
    },
    /** Feed for the api client's `onRequestDone`. */
    report: (info: RequestDoneInfo) => {
      if (info.path.endsWith('/health')) return;
      monitor.report(info);
    },
    setManualOffline(manual: boolean) {
      ui.getState().setManual(manual);
      monitor.setManualOffline(manual);
    },
    /** D18: someone switches in at the till with their PIN. */
    async switchEmployee(pin: string) {
      const e = await till.switchEmployee(pin);
      ui.getState().setActiveEmployee(e);
      return e;
    },
    async clearEmployee() {
      await store.setMeta('activeEmployee', null);
      ui.getState().setActiveEmployee(null);
    },
  };
}

export type OfflineRuntime = ReturnType<typeof createOfflineRuntime>;

export interface RefusedRecord {
  id: string;
  kind: OutboxKind;
  /** The receipt / return / payment number when it has one. */
  label: string | null;
  createdAt: string;
  error: string | null;
  message: string | null;
}

function recordLabel(record: UploadRecord): string | null {
  switch (record.kind) {
    case 'order':
      return record.data.order.number;
    case 'return':
    case 'customerPayment':
      return record.data.number;
    case 'customer':
      return record.data.customer.name;
    default:
      return null;
  }
}
export { NOT_READY };
